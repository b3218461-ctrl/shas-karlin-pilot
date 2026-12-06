const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');
const { createServerWithSync } = require('./server.cjs');
const preview = require('./preview.cjs');

// Loopback HTTP Mock RTDB server with network disruption simulation capabilities
function createMockRtdbServer() {
  let cloudData = null;
  let cloudETag = 'null_etag';
  let omitResponseETag = false;
  let dropConnectionOnPut = false;
  let delayPutMs = 0;
  const recordedHeaders = [];

  const server = http.createServer((req, res) => {
    recordedHeaders.push({
      method: req.method,
      url: req.url,
      ifMatch: req.headers['if-match'],
      xFirebaseEtag: req.headers['x-firebase-etag'],
      authorization: req.headers['authorization']
    });

    if (req.method === 'GET') {
      const headers = { 'Content-Type': 'application/json' };
      if (cloudETag && cloudETag !== 'null_etag') {
        headers['ETag'] = cloudETag;
      }
      res.writeHead(200, headers);
      return res.end(JSON.stringify(cloudData));
    }

    if (req.method === 'PUT') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        if (delayPutMs > 0) {
          await new Promise(r => setTimeout(r, delayPutMs));
        }

        const ifMatch = req.headers['if-match'];
        if (ifMatch !== cloudETag) {
          res.writeHead(412, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Precondition Failed' }));
        }

        cloudData = JSON.parse(body);
        cloudETag = '"etag_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8) + '"';

        if (dropConnectionOnPut) {
          // Commit happened in cloud, but connection dropped right after!
          req.socket.destroy();
          return;
        }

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
    setDropConnectionOnPut: (v) => { dropConnectionOnPut = v; },
    setDelayPutMs: (v) => { delayPutMs = v; },
    getRecordedHeaders: () => recordedHeaders,
    clearHeaders: () => { recordedHeaders.length = 0; }
  };
}

test('STAGE-K AUDIT 1433: 1. getWithETag fail-closed on missing ETag when non-null data exists', async () => {
  // A. Mock path validation
  const mockStore = new Map();
  mockStore.set('test_null', { data: null, etag: null });
  mockStore.set('test_nonnull_no_etag', { data: { foo: 'bar' }, etag: null });
  mockStore.set('test_nonnull_null_etag', { data: { foo: 'bar' }, etag: 'null_etag' });

  const fbMock = new FirebasePilotClient({ mockStore });
  
  // Null data with no etag returns null_etag cleanly
  const resNull = await fbMock.getWithETag('test_null');
  assert.equal(resNull.data, null);
  assert.equal(resNull.etag, 'null_etag');

  // Non-null data with no etag must fail closed immediately
  await assert.rejects(
    async () => fbMock.getWithETag('test_nonnull_no_etag'),
    /RTDB_ETAG_MISSING/
  );

  // Non-null data with 'null_etag' must also fail closed immediately
  await assert.rejects(
    async () => fbMock.getWithETag('test_nonnull_null_etag'),
    /RTDB_ETAG_MISSING/
  );

  // B. Real HTTP transport validation
  const rtdb = createMockRtdbServer();
  await new Promise(r => rtdb.server.listen(0, '127.0.0.1', r));
  const rtdbPort = rtdb.server.address().port;
  const dbUrl = 'http://127.0.0.1:' + rtdbPort;

  const fbHttp = new FirebasePilotClient({ dbUrl, serviceAccountKey: { project_id: 'shas-15ad1', client_email: 'x@x.com', private_key: 'x' } });
  fbHttp.getAccessToken = async () => 'test-token';

  try {
    // 1. HTTP returns non-null data without ETag header -> MUST throw RTDB_ETAG_MISSING
    rtdb.setCloudData({ item: 123 }, null);
    await assert.rejects(
      async () => fbHttp.getWithETag('some_path'),
      /RTDB_ETAG_MISSING/
    );

    // 2. HTTP returns null data without ETag header -> returns null_etag
    rtdb.setCloudData(null, null);
    const rNullHttp = await fbHttp.getWithETag('some_path');
    assert.equal(rNullHttp.data, null);
    assert.equal(rNullHttp.etag, 'null_etag');
  } finally {
    rtdb.server.close();
  }
});

test('STAGE-K AUDIT 1433: 2. Uncertain Commit - Missing ETag on PUT 200 freezes system with NO rollback', async () => {
  const rtdb = createMockRtdbServer();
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
    // Simulate RTDB accepting write but omitting ETag header in 200 response
    rtdb.setOmitResponseETag(true);

    const res1 = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'Uncertain User', phone: '0525555555', last4: '5555', email: 'unc@example.com' }
      })
    });
    const body1 = await res1.json();
    assert.equal(res1.status, 503, 'Uncertain commit must return 503');
    assert.equal(body1.error, 'RECONCILIATION_REQUIRED');
    assert.equal(preview.isReconciliationRequired(), true, 'Must flag reconciliationRequired');

    // Split-Brain check: local state MUST NOT have been rolled back!
    // "Uncertain User" should remain in memory because cloud commit may have succeeded.
    const userInMem = preview.getTestMailbox('unc@example.com') !== null;
    assert.ok(userInMem, 'Local in-memory state must NOT be rolled back on uncertain commit');

    // Subsequent normal requests MUST be blocked by the freeze gate
    const res2 = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'Blocked User', phone: '0526666666', last4: '6666', email: 'blk@example.com' }
      })
    });
    const body2 = await res2.json();
    assert.equal(res2.status, 503);
    assert.equal(body2.error, 'RECONCILIATION_REQUIRED');
  } finally {
    server.close();
    rtdb.server.close();
  }
});

test('STAGE-K AUDIT 1433: 3. Reconciliation via GET with ETag clears freeze and restores normal operations', async () => {
  const rtdb = createMockRtdbServer();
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
    // 1. Provoke freeze via uncertain commit
    rtdb.setOmitResponseETag(true);
    await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'Recon Target', phone: '0527777777', last4: '7777', email: 'rt@example.com' }
      })
    });
    assert.equal(preview.isReconciliationRequired(), true, 'Must be frozen');

    // Restore normal ETag generation in cloud
    rtdb.setOmitResponseETag(false);

    // 2. Perform reconciliation via reconcile action
    const resRecon = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'reconcile' })
    });
    const bodyRecon = await resRecon.json();
    assert.equal(resRecon.status, 200, 'Reconciliation endpoint must succeed with 200');
    assert.equal(bodyRecon.ok, true);
    assert.equal(preview.isReconciliationRequired(), false, 'Freeze must be cleared after reconciliation');

    // 3. System returns to normal operation: new mutation succeeds with 200
    const resPostRecon = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'Healthy User', phone: '0528888888', last4: '8888', email: 'healthy@example.com' }
      })
    });
    const bodyPostRecon = await resPostRecon.json();
    assert.equal(resPostRecon.status, 200, 'Operations must succeed normally after reconciliation');
    assert.equal(bodyPostRecon.ok, true);
  } finally {
    server.close();
    rtdb.server.close();
  }
});

test('STAGE-K AUDIT 1433: 4. Transport test: Network drop after cloud state commit and verified reconciliation', async () => {
  const rtdb = createMockRtdbServer();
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
    // Cloud accepts write, but socket abruptly disconnects during response transmission
    rtdb.setDropConnectionOnPut(true);

    const resDrop = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'Dropped User', phone: '0529999999', last4: '9999', email: 'drop@example.com' }
      })
    });
    const bodyDrop = await resDrop.json();
    assert.equal(resDrop.status, 503);
    assert.equal(bodyDrop.error, 'RECONCILIATION_REQUIRED');
    assert.equal(preview.isReconciliationRequired(), true);

    // Verify Cloud actually HAS the data (commit succeeded before drop)
    const cloud = rtdb.getCloudData();
    assert.ok(cloud && cloud.checkpoint);
    const cloudCheckpoint = typeof cloud.checkpoint.payload === 'string' ? JSON.parse(cloud.checkpoint.payload) : cloud.checkpoint.payload;
    const accounts = (cloudCheckpoint.engine && cloudCheckpoint.engine.accounts) || [];
    assert.ok(accounts.some(([_, a]) => a && a.profile && a.profile.phone === '0529999999'), 'Cloud has committed write');

    // Turn off network drop for reconciliation
    rtdb.setDropConnectionOnPut(false);

    // Trigger reconciliation
    const reconRes = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'reconcile' })
    });
    const reconBody = await reconRes.json();
    assert.equal(reconRes.status, 200);
    assert.equal(reconBody.ok, true);
    assert.equal(preview.isReconciliationRequired(), false);

    // Confirm system works cleanly after reconciliation
    const resFinal = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'Post-Drop User', phone: '0520000000', last4: '0000', email: 'final@example.com' }
      })
    });
    const bodyFinal = await resFinal.json();
    assert.equal(resFinal.status, 200);
    assert.equal(bodyFinal.ok, true);
  } finally {
    server.close();
    rtdb.server.close();
  }
});

test('STAGE-K AUDIT 1433: 5. Stale state recovery (CAS 412) with rollback and subsequent sync', async () => {
  const rtdb = createMockRtdbServer();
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
    // Cloud state changed out-of-band to a new ETag
    rtdb.setCloudData({ version: 99 }, '"etag_version_99"');

    // Local mutation fails with 412 CAS mismatch -> rolls back cleanly
    const resConflict = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'Conflict Recovery User', phone: '0521234567', last4: '4567', email: 'cr@example.com' }
      })
    });
    const bodyConflict = await resConflict.json();
    assert.equal(resConflict.status, 503);
    assert.equal(bodyConflict.error, 'FIREBASE_SYNC_FAILED');
    assert.ok(bodyConflict.message.includes('FIREBASE_CONFLICT_DETECTED'));

    // Safe rollback check: conflicting mutation was rolled back locally
    assert.equal(preview.isReconciliationRequired(), false, '412 is a certain failure, not frozen in uncertain commit');

    // Reconcile to pull the latest state and advance ETag
    const reconRes = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'reconcile' })
    });
    const reconBody = await reconRes.json();
    assert.equal(reconRes.status, 200);
    assert.equal(reconBody.ok, true);

    // Now mutations succeed against the updated ETag
    const resSuccess = await fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'After Conflict User', phone: '0527654321', last4: '4321', email: 'ac@example.com' }
      })
    });
    const bodySuccess = await resSuccess.json();
    assert.equal(resSuccess.status, 200);
    assert.equal(bodySuccess.ok, true);
  } finally {
    server.close();
    rtdb.server.close();
  }
});
