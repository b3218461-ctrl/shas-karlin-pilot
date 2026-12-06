
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('./preview.cjs');
const { dispatch, newClient } = require('./preview.cjs');

const TEST_USER = 'admin';
const TEST_PASS = 'secret';
const authHeader = 'Basic ' + Buffer.from(TEST_USER + ':' + TEST_PASS).toString('base64');

test('DURABLE SYNC: Provider sync failure triggers 503 and rolls back local state', async () => {
  let syncAttempts = 0;
  // Simulated failing onMutationSync hook
  const failingSync = async (action, chk) => {
    syncAttempts++;
    throw new Error('SIMULATED_RTDB_UNAVAILABLE');
  };

  const srv = createServer({
    stagingUser: TEST_USER,
    stagingPass: TEST_PASS,
    onMutationSync: failingSync
  });

  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + srv.address().port;

  try {
    const res = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: authHeader
      },
      body: JSON.stringify({
        action: 'selfRegister',
        input: {
          name: 'Rollback Tester',
          phone: '0528889900',
          last4: '9900',
          email: 'rollback@karlin.test',
          communityId: 'demo'
        }
      })
    });

    assert.equal(res.status, 503, 'Must return 503 when Firebase sync fails');
    const json = await res.json();
    assert.equal(json.ok, false);
    assert.equal(json.error, 'FIREBASE_SYNC_FAILED');
    assert.ok(json.message.includes('SIMULATED_RTDB_UNAVAILABLE'));
    assert.equal(syncAttempts, 1, 'Sync hook was called');

    // Verify local state was NOT committed: login throws INVALID_CREDENTIALS because user was rolled back
    const client = newClient();
    assert.throws(
      () => dispatch('requestLogin', { phone: '0528889900', last4: '9900' }, client),
      /INVALID_CREDENTIALS/
    );
  } finally {
    await new Promise(r => srv.close(r));
  }
});
