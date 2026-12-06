
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createServerWithSync } = require('./server.cjs');
const { createServer: createPreviewServer } = require('./preview.cjs');

const TEST_USER = 'test-pilot-user';
const TEST_PASS = 'test-pilot-pass-secure';
const basicAuthHeader = 'Basic ' + Buffer.from(TEST_USER + ':' + TEST_PASS).toString('base64');
const badAuthHeader = 'Basic ' + Buffer.from(TEST_USER + ':wrong-password').toString('base64');

async function withTestServer(fn, serverOpts = {}) {
  const { server } = await createServerWithSync({
    stagingUser: TEST_USER,
    stagingPass: TEST_PASS,
    ...serverOpts
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;
  try {
    await fn({ baseUrl, server });
  } finally {
    await new Promise(r => server.close(r));
  }
}

test('NEGATIVE 1: All endpoints without Basic Auth return 401', async () => {
  await withTestServer(async ({ baseUrl }) => {
    // 1. Root HTML
    const r1 = await fetch(baseUrl + '/');
    assert.equal(r1.status, 401, 'GET / without auth must be 401');
    assert.ok(r1.headers.get('www-authenticate'), 'Must challenge with Basic Auth');

    // 2. API endpoint
    const r2 = await fetch(baseUrl + '/api', { method: 'POST', body: '{}' });
    assert.equal(r2.status, 401, 'POST /api without auth must be 401');

    // 3. /_test/wait-sync (ChatGPT specific finding in 1425)
    const r3 = await fetch(baseUrl + '/_test/wait-sync');
    assert.equal(r3.status, 401, 'GET /_test/wait-sync without auth must be 401');

    // 4. /_test/token (ChatGPT specific finding in 1425)
    const r4 = await fetch(baseUrl + '/_test/token', {
      headers: { 'x-test-email': 'test@example.com' }
    });
    assert.equal(r4.status, 401, 'GET /_test/token without auth must be 401');

    // 5. Arbitrary path
    const r5 = await fetch(baseUrl + '/arbitrary/path');
    assert.equal(r5.status, 401, 'Arbitrary path without auth must be 401');
  });
});

test('NEGATIVE 2: Bad credentials return 401 on all endpoints', async () => {
  await withTestServer(async ({ baseUrl }) => {
    const r1 = await fetch(baseUrl + '/', { headers: { authorization: badAuthHeader } });
    assert.equal(r1.status, 401);

    const r2 = await fetch(baseUrl + '/_test/wait-sync', { headers: { authorization: badAuthHeader } });
    assert.equal(r2.status, 401);

    const r3 = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { authorization: badAuthHeader, 'content-type': 'application/json' },
      body: '{}'
    });
    assert.equal(r3.status, 401);
  });
});

test('NEGATIVE 3: Fail-closed when credentials not configured', async () => {
  const { server } = await createServerWithSync({ stagingUser: '', stagingPass: '' });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  try {
    const res = await fetch(baseUrl + '/');
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.error, 'UNAUTHORIZED_CONFIG');
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('NEGATIVE 4: In production/deploy mode, _test endpoints are completely disabled (404)', async () => {
  const oldEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');
  const mockClient = new FirebasePilotClient({ mockStore: new Map() });
  try {
    await withTestServer(async ({ baseUrl }) => {
      // Even WITH valid auth, _test endpoints must return 404 in production!
      const r1 = await fetch(baseUrl + '/_test/wait-sync', {
        headers: { authorization: basicAuthHeader }
      });
      assert.equal(r1.status, 404, 'wait-sync must be 404 in production');

      const r2 = await fetch(baseUrl + '/_test/token', {
        headers: { authorization: basicAuthHeader, 'x-test-email': 'test@example.com' }
      });
      assert.equal(r2.status, 404, 'token must be 404 in production');
    }, { fbClient: mockClient });
  } finally {
    process.env.NODE_ENV = oldEnv;
  }
});

test('NEGATIVE 4b: In production/deploy mode without sync client, startup fails closed immediately', async () => {
  const oldEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    await assert.rejects(
      async () => createServerWithSync({ stagingUser: TEST_USER, stagingPass: TEST_PASS }),
      /DEPLOYMENT_SYNC_REQUIRED/
    );
  } finally {
    process.env.NODE_ENV = oldEnv;
  }
});

test('NEGATIVE 5: In staging mode, test endpoints are Default Closed (404) unless enableTestRoutes is explicitly set', async () => {
  await withTestServer(async ({ baseUrl }) => {
    const r1 = await fetch(baseUrl + '/_test/wait-sync', { headers: { authorization: basicAuthHeader } });
    assert.equal(r1.status, 404, 'wait-sync must be 404 by default');

    const r2 = await fetch(baseUrl + '/_test/token', {
      headers: { authorization: basicAuthHeader, 'x-test-email': 'test@example.com' }
    });
    assert.equal(r2.status, 404, 'token must be 404 by default');
  });
});

test('POSITIVE 1: Valid auth succeeds on permitted endpoints in staging/test mode when enabled', async () => {
  await withTestServer(async ({ baseUrl }) => {
    // 1. Root HTML
    const r1 = await fetch(baseUrl + '/', { headers: { authorization: basicAuthHeader } });
    assert.equal(r1.status, 200);
    assert.ok(r1.headers.get('content-type').includes('text/html'));

    // 2. /_test/wait-sync with auth
    const r2 = await fetch(baseUrl + '/_test/wait-sync', { headers: { authorization: basicAuthHeader } });
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.ok, true);

    // 3. /_test/token with auth
    const r3 = await fetch(baseUrl + '/_test/token', {
      headers: { authorization: basicAuthHeader, 'x-test-email': 'nonexistent@example.com' }
    });
    assert.equal(r3.status, 200);
    const j3 = await r3.json();
    assert.equal(j3.ok, true);
    assert.equal(j3.token, null);
  }, { enableTestRoutes: true });
});
