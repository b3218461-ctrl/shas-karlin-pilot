const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');
const { createServerWithSync } = require('./server.cjs');
const { launchDeployServer } = require('./deploy-server.cjs');

// Helper to create a loopback HTTP Mock RTDB server that records actual network headers
function createMockRtdbServer() {
  let cloudData = null;
  let cloudETag = 'null_etag';
  let omitResponseETag = false;
  const recordedHeaders = [];

  const server = http.createServer((req, res) => {
    const url = req.url;
    recordedHeaders.push({
      method: req.method,
      url,
      ifMatch: req.headers['if-match'],
      xFirebaseEtag: req.headers['x-firebase-etag'],
      authorization: req.headers['authorization']
    });

    if (req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'ETag': cloudETag
      });
      return res.end(JSON.stringify(cloudData));
    }

    if (req.method === 'PUT') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const ifMatch = req.headers['if-match'];

        // Strict CAS check on actual HTTP header
        if (ifMatch !== cloudETag) {
          res.writeHead(412, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Precondition Failed' }));
        }

        cloudData = JSON.parse(body);
        cloudETag = '"etag_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8) + '"';

        const headers = { 'Content-Type': 'application/json' };
        if (!omitResponseETag) {
          headers['ETag'] = cloudETag;
        }

        res.writeHead(200, headers);
        res.end(JSON.stringify(cloudData));
      });
      return;
    }

    res.writeHead(405);
    res.end();
  });

  return {
    server,
    getCloudData: () => cloudData,
    getCloudETag: () => cloudETag,
    setCloudData: (d, e) => { cloudData = d; cloudETag = e; },
    setOmitResponseETag: (v) => { omitResponseETag = v; },
    getRecordedHeaders: () => recordedHeaders,
    clearHeaders: () => { recordedHeaders.length = 0; }
  };
}

test('STAGE-I AUDIT: 1. Simulated HTTP transport - Two parallel instances against empty cloud prevent mutual overwrite on first write', async () => {
  const rtdb = createMockRtdbServer();
  await new Promise(r => rtdb.server.listen(0, '127.0.0.1', r));
  const rtdbPort = rtdb.server.address().port;
  const dbUrl = 'http://127.0.0.1:' + rtdbPort;

  // Create two real FirebasePilotClients configured with dbUrl and bypassed OAuth
  const fb1 = new FirebasePilotClient({ dbUrl, serviceAccountKey: { project_id: 'shas-15ad1', client_email: 'x@x.com', private_key: 'x' } });
  fb1.getAccessToken = async () => 'test-token';
  const fb2 = new FirebasePilotClient({ dbUrl, serviceAccountKey: { project_id: 'shas-15ad1', client_email: 'x@x.com', private_key: 'x' } });
  fb2.getAccessToken = async () => 'test-token';

  // Initialize both server instances against empty cloud
  const { server: s1 } = await createServerWithSync({ fbClient: fb1, stagingUser: 'u', stagingPass: 'p' });
  const { server: s2 } = await createServerWithSync({ fbClient: fb2, stagingUser: 'u', stagingPass: 'p' });

  await new Promise(r => s1.listen(0, '127.0.0.1', r));
  await new Promise(r => s2.listen(0, '127.0.0.1', r));

  const url1 = 'http://127.0.0.1:' + s1.address().port;
  const url2 = 'http://127.0.0.1:' + s2.address().port;
  const auth = 'Basic ' + Buffer.from('u:p').toString('base64');

  try {
    rtdb.clearHeaders();

    // Instance 1 registers User One on empty cloud (First Write)
    const r1 = await fetch(url1 + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'User One', phone: '0521111111', last4: '1111', email: 'u1@example.com' }
      })
    });
    const j1 = await r1.json();
    assert.equal(r1.status, 200);
    assert.equal(j1.ok, true);

    // Verify Instance 1 sent If-Match: null_etag across HTTP network
    const putHeaders1 = rtdb.getRecordedHeaders().filter(h => h.method === 'PUT');
    assert.ok(putHeaders1.length >= 1, 'Must have at least one PUT');
    assert.equal(putHeaders1[0].ifMatch, 'null_etag', 'First write must send If-Match: null_etag');
    assert.equal(putHeaders1[0].xFirebaseEtag, 'true', 'First write must send X-Firebase-ETag: true');

    // Instance 2 attempts to register User Two with stale initial ETag (null_etag)
    const r2 = await fetch(url2 + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'User Two', phone: '0522222222', last4: '2222', email: 'u2@example.com' }
      })
    });
    const j2 = await r2.json();
    assert.equal(r2.status, 503, 'Conflict must trigger 503 Service Unavailable');
    assert.equal(j2.ok, false);
    assert.ok(j2.message.includes('FIREBASE_CONFLICT_DETECTED'), 'Must detect conflict');

    // Verify Instance 2 also sent If-Match: null_etag which was rejected with 412
    const putHeaders2 = rtdb.getRecordedHeaders().filter(h => h.method === 'PUT');
    assert.equal(putHeaders2.length, 2);
    assert.equal(putHeaders2[1].ifMatch, 'null_etag');
    assert.equal(putHeaders2[1].xFirebaseEtag, 'true', 'Conflict write must send X-Firebase-ETag: true');

    // Verify Cloud state integrity: only User One exists, User Two was NOT written
    const cloud = rtdb.getCloudData();
    assert.ok(cloud && cloud.checkpoint);
    const parsedCheckpoint = typeof cloud.checkpoint.payload === 'string' ? JSON.parse(cloud.checkpoint.payload) : cloud.checkpoint.payload;
    const accounts = (parsedCheckpoint.engine && parsedCheckpoint.engine.accounts) || [];
    assert.equal(accounts.some(([_, a]) => a && a.profile && a.profile.phone === '0521111111'), true);
    assert.equal(accounts.some(([_, a]) => a && a.profile && a.profile.phone === '0522222222'), false);

  } finally {
    s1.close();
    s2.close();
    rtdb.server.close();
  }
});

test('STAGE-I AUDIT: 2. Simulated HTTP transport - Missing ETag in server response triggers closed failure', async () => {
  const rtdb = createMockRtdbServer();
  rtdb.setOmitResponseETag(true); // Omit ETag in PUT response
  await new Promise(r => rtdb.server.listen(0, '127.0.0.1', r));
  const rtdbPort = rtdb.server.address().port;
  const dbUrl = 'http://127.0.0.1:' + rtdbPort;

  const fb = new FirebasePilotClient({ dbUrl, serviceAccountKey: { project_id: 'shas-15ad1', client_email: 'x@x.com', private_key: 'x' } });
  fb.getAccessToken = async () => 'test-token';

  const { server } = await createServerWithSync({ fbClient: fb, stagingUser: 'u', stagingPass: 'p' });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port;
  const auth = 'Basic ' + Buffer.from('u:p').toString('base64');

  try {
    const res = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'Test User', phone: '0523333333', last4: '3333', email: 'test@example.com' }
      })
    });
    const body = await res.json();
    assert.equal(res.status, 503, 'Missing response ETag must trigger fail-closed 503');
    assert.equal(body.ok, false);
    assert.ok(body.message.includes('FIREBASE_ETAG_MISSING') || body.message.includes('RTDB_ETAG_MISSING'));
  } finally {
    server.close();
    rtdb.server.close();
  }
});

test('STAGE-I AUDIT: 3. Simulated HTTP transport - 412 Precondition Failed directly triggers rollback and 503', async () => {
  const rtdb = createMockRtdbServer();
  // Initialize cloud with pre-existing version and ETag
  rtdb.setCloudData({ version: 5 }, '"etag_version_5"');
  await new Promise(r => rtdb.server.listen(0, '127.0.0.1', r));
  const rtdbPort = rtdb.server.address().port;
  const dbUrl = 'http://127.0.0.1:' + rtdbPort;

  const fb = new FirebasePilotClient({ dbUrl, serviceAccountKey: { project_id: 'shas-15ad1', client_email: 'x@x.com', private_key: 'x' } });
  fb.getAccessToken = async () => 'test-token';

  // Server starts with version 5 and ETag "etag_version_5"
  const { server } = await createServerWithSync({ fbClient: fb, stagingUser: 'u', stagingPass: 'p' });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port;
  const auth = 'Basic ' + Buffer.from('u:p').toString('base64');

  try {
    // Cloud state changed out-of-band to ETag "etag_version_6"
    rtdb.setCloudData({ version: 6 }, '"etag_version_6"');

    const res = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'Conflict User', phone: '0524444444', last4: '4444', email: 'c@example.com' }
      })
    });
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.ok, false);
    assert.ok(body.message.includes('FIREBASE_CONFLICT_DETECTED'));
  } finally {
    server.close();
    rtdb.server.close();
  }
});

test('STAGE-I AUDIT: 4. Deployment Launcher - Strict fail-closed startup validation', async () => {
  const origSync = process.env.SHAS_FIREBASE_SYNC;
  const origKey = process.env.SHAS_PILOT_FIREBASE_KEY;
  const origUser = process.env.SHAS_PILOT_STAGING_USER;
  const origPass = process.env.SHAS_PILOT_STAGING_PASSWORD;

  try {
    // 1. Missing sync variables
    delete process.env.SHAS_FIREBASE_SYNC;
    delete process.env.SHAS_PILOT_FIREBASE_KEY;
    process.env.SHAS_PILOT_STAGING_USER = 'u';
    process.env.SHAS_PILOT_STAGING_PASSWORD = 'p';
    await assert.rejects(
      async () => launchDeployServer(),
      /DEPLOY_FATAL: Mandatory deployment requires SHAS_FIREBASE_SYNC=1/
    );

    // 2. Missing staging credentials
    process.env.SHAS_FIREBASE_SYNC = '1';
    process.env.SHAS_PILOT_FIREBASE_KEY = '{"project_id":"shas-15ad1"}';
    delete process.env.SHAS_PILOT_STAGING_USER;
    delete process.env.SHAS_PILOT_STAGING_PASSWORD;
    await assert.rejects(
      async () => launchDeployServer(),
      /DEPLOY_FATAL: Mandatory deployment requires staging credentials/
    );

    // 3. In deploy mode, test endpoints are strictly disabled (404)
    process.env.SHAS_PILOT_STAGING_USER = 'deployuser';
    process.env.SHAS_PILOT_STAGING_PASSWORD = 'deploypass';
    const mockStore = new Map();
    const fb = new FirebasePilotClient({ mockStore });

    const { server } = await launchDeployServer({ fbClient: fb });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const url = 'http://127.0.0.1:' + server.address().port;
    const auth = 'Basic ' + Buffer.from('deployuser:deploypass').toString('base64');

    try {
      const res = await fetch(url + '/_test/token', {
        headers: { authorization: auth, 'x-test-email': 'test@example.com' }
      });
      assert.equal(res.status, 404, 'Test routes must return 404 in deployment launcher');
    } finally {
      server.close();
    }
  } finally {
    if (origSync !== undefined) process.env.SHAS_FIREBASE_SYNC = origSync; else delete process.env.SHAS_FIREBASE_SYNC;
    if (origKey !== undefined) process.env.SHAS_PILOT_FIREBASE_KEY = origKey; else delete process.env.SHAS_PILOT_FIREBASE_KEY;
    if (origUser !== undefined) process.env.SHAS_PILOT_STAGING_USER = origUser; else delete process.env.SHAS_PILOT_STAGING_USER;
    if (origPass !== undefined) process.env.SHAS_PILOT_STAGING_PASSWORD = origPass; else delete process.env.SHAS_PILOT_STAGING_PASSWORD;
  }
});

test('STAGE-K REV2 AUDIT: 5. Simulated HTTP transport - setWithETag transmits both If-Match and X-Firebase-ETag wire headers', async () => {
  const rtdb = createMockRtdbServer();
  await new Promise(r => rtdb.server.listen(0, '127.0.0.1', r));
  const rtdbPort = rtdb.server.address().port;
  const dbUrl = 'http://127.0.0.1:' + rtdbPort;

  const fb = new FirebasePilotClient({ dbUrl, serviceAccountKey: { project_id: 'shas-15ad1', client_email: 'x@x.com', private_key: 'x' } });
  fb.getAccessToken = async () => 'test-token';

  try {
    rtdb.clearHeaders();
    rtdb.setCloudData({ initial: true }, 'etag_audit_1450');
    const payload = { test: 'rev2_transport', timestamp: Date.now() };
    const res = await fb.setWithETag('test_path', payload, 'etag_audit_1450');
    assert.ok(res);
    assert.deepEqual(res.data, payload);
    assert.ok(res.etag);

    const putHeaders = rtdb.getRecordedHeaders().filter(h => h.method === 'PUT');
    assert.equal(putHeaders.length, 1, 'Exactly one PUT must be sent');
    assert.equal(putHeaders[0].ifMatch, 'etag_audit_1450', 'If-Match header must match expectedETag');
    assert.equal(putHeaders[0].xFirebaseEtag, 'true', 'X-Firebase-ETag header must be true');
  } finally {
    await new Promise(r => rtdb.server.close(r));
  }
});

