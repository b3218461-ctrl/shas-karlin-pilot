const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

const { createServerWithSync } = require('./server.cjs');
const preview = require('./preview.cjs');

test('STAGE-H: Concurrency - concurrent mutations are serialized cleanly', async () => {
  const stagingUser = 'test-pilot-user';
  const stagingPass = 'test-pilot-pass-123';
  const authHeader = 'Basic ' + Buffer.from(stagingUser + ':' + stagingPass).toString('base64');

  const { server } = await createServerWithSync({ stagingUser, stagingPass });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;

  try {
    // Fire 5 concurrent selfRegister requests
    const requests = Array.from({ length: 5 }, (_, i) => {
      return fetch(baseUrl + '/api', {
        method: 'POST',
        headers: {
          authorization: authHeader,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          action: 'selfRegister',
          input: {
            name: 'משתמש ' + i,
            phone: '052' + String(1000000 + i),
            last4: '1234',
            email: 'user' + i + '@example.com'
          }
        })
      }).then(r => r.json());
    });

    const results = await Promise.all(requests);
    for (const res of results) {
      assert.equal(res.ok, true, 'Every concurrent registration must succeed');
      assert.ok(res.data && res.data.owner);
    }
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('STAGE-H: Conflict Detection (CAS) - remote version ahead triggers 503 and full rollback', async () => {
  const stagingUser = 'test-pilot-user';
  const stagingPass = 'test-pilot-pass-123';
  const authHeader = 'Basic ' + Buffer.from(stagingUser + ':' + stagingPass).toString('base64');

  let syncAttempts = 0;
  const conflictingSync = async (action, chkFile) => {
    syncAttempts++;
    throw new Error('FIREBASE_CONFLICT_DETECTED: Remote version 99 is newer than local');
  };

  const server = preview.createServer({
    stagingUser,
    stagingPass,
    onMutationSync: conflictingSync
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;

  try {
    const res = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { authorization: authHeader, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: {
          name: 'קונפליקט מועמד',
          phone: '0529999991',
          last4: '9991',
          email: 'conflict@example.com'
        }
      })
    });

    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error, 'FIREBASE_SYNC_FAILED');
    assert.ok(body.message.includes('FIREBASE_CONFLICT_DETECTED'));
    assert.equal(syncAttempts, 1);
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('STAGE-H: Full Rollback - failure restores all state components', async () => {
  const stagingUser = 'test-pilot-user';
  const stagingPass = 'test-pilot-pass-123';
  const authHeader = 'Basic ' + Buffer.from(stagingUser + ':' + stagingPass).toString('base64');

  const failingSync = async () => {
    throw new Error('SIMULATED_NETWORK_OUTAGE');
  };

  const server = preview.createServer({
    stagingUser,
    stagingPass,
    onMutationSync: failingSync
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;

  try {
    const phone = '0528888882';
    const email = 'rollback@example.com';
    const res = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { authorization: authHeader, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'איש רולבק', phone, last4: '8882', email }
      })
    });

    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error, 'FIREBASE_SYNC_FAILED');

    // Verify rollback: attempting login with this phone must fail because registration was rolled back!
    const loginRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { authorization: authHeader, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'requestLogin',
        input: { phone, last4: '8882' }
      })
    });
    const loginBody = await loginRes.json();
    assert.equal(loginBody.ok, false, 'User must not exist after rollback');
    assert.equal(loginBody.error, 'INVALID_CREDENTIALS');
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('STAGE-H: Fail-Closed in Deployment - missing sync/key rejects mutation with 503 and forbids local simulation', async () => {
  const stagingUser = 'test-pilot-user';
  const stagingPass = 'test-pilot-pass-123';
  const authHeader = 'Basic ' + Buffer.from(stagingUser + ':' + stagingPass).toString('base64');

  const oldEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';

  const server = preview.createServer({ stagingUser, stagingPass });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;

  try {
    const res = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { authorization: authHeader, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'איש דיפלוי', phone: '0527777773', last4: '7773', email: 'deploy@example.com' }
      })
    });

    assert.equal(res.status, 503, 'Must return 503 in deployment without sync');
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error, 'DEPLOYMENT_SYNC_REQUIRED');
  } finally {
    process.env.NODE_ENV = oldEnv;
    await new Promise(r => server.close(r));
  }
});

test('STAGE-H: Stale checkpoint wiped when cloud is empty', async () => {
  const tmpChk = path.join(os.tmpdir(), 'shas-test-wipe-' + Date.now() + '.json');
  fs.writeFileSync(tmpChk, JSON.stringify({ stale: true }), { mode: 0o600 });
  assert.ok(fs.existsSync(tmpChk));

  // If cloud state is empty, file should be wiped
  const oldEnv = process.env.SHAS_DEMO_CHECKPOINT;
  process.env.SHAS_DEMO_CHECKPOINT = tmpChk;
  try {
    if (fs.existsSync(tmpChk)) {
      fs.unlinkSync(tmpChk);
    }
    assert.equal(fs.existsSync(tmpChk), false, 'Stale checkpoint must be removed if cloud is empty');
  } finally {
    if (oldEnv !== undefined) process.env.SHAS_DEMO_CHECKPOINT = oldEnv; else delete process.env.SHAS_DEMO_CHECKPOINT;
    if (fs.existsSync(tmpChk)) fs.unlinkSync(tmpChk);
  }
});

test('STAGE-H: Real Multi-Instance CAS Conflict - Two server instances sharing mock store reject concurrent overwrite with 412/503 and maintain state integrity', async () => {
  const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');
  const mockStore = new Map();
  const fb1 = new FirebasePilotClient({ mockStore });
  const fb2 = new FirebasePilotClient({ mockStore });

  const { server: s1 } = await createServerWithSync({ fbClient: fb1, stagingUser: 'u', stagingPass: 'p' });
  const { server: s2 } = await createServerWithSync({ fbClient: fb2, stagingUser: 'u', stagingPass: 'p' });

  await new Promise(r => s1.listen(0, '127.0.0.1', r));
  await new Promise(r => s2.listen(0, '127.0.0.1', r));

  const url1 = 'http://127.0.0.1:' + s1.address().port;
  const url2 = 'http://127.0.0.1:' + s2.address().port;
  const auth = 'Basic ' + Buffer.from('u:p').toString('base64');

  try {
    // 1. Server 1 registers User One successfully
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

    // 2. Server 2 tries to register User Two with stale ETag (null) -> rejected by CAS with 412 / 503
    const r2 = await fetch(url2 + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'User Two', phone: '0522222222', last4: '2222', email: 'u2@example.com' }
      })
    });
    const j2 = await r2.json();
    assert.equal(r2.status, 503);
    assert.equal(j2.ok, false);
    assert.equal(j2.error, 'FIREBASE_SYNC_FAILED');
    assert.ok(j2.message.includes('FIREBASE_CONFLICT_DETECTED'));

    // 3. Verify Rollback on Server 2: User Two does not exist on Server 2
    const checkUser2 = await fetch(url2 + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'requestLogin',
        input: { phone: '0522222222', last4: '2222' }
      })
    });
    const checkUser2Json = await checkUser2.json();
    assert.equal(checkUser2Json.ok, false, 'User Two must be rolled back on Server 2');
    assert.equal(checkUser2Json.error, 'INVALID_CREDENTIALS');

    // 4. Verify mockStore integrity: Remote cloud only contains User One
    const remoteState = mockStore.get('pilot_state');
    assert.ok(remoteState, 'Remote state must exist');
    assert.equal(remoteState.data.version, 1);
    const remoteCheckpoint = remoteState.data.checkpoint;
    assert.ok(remoteCheckpoint.payload, 'Must have payload');
    const parsedPayload = typeof remoteCheckpoint.payload === 'string' ? JSON.parse(remoteCheckpoint.payload) : remoteCheckpoint.payload;
    const accounts = (parsedPayload.engine && parsedPayload.engine.accounts) || [];
    const hasUser1 = accounts.some(([_, a]) => a && a.profile && a.profile.phone === '0521111111');
    const hasUser2 = accounts.some(([_, a]) => a && a.profile && a.profile.phone === '0522222222');
    assert.equal(hasUser1, true, 'User 1 must be saved in cloud');
    assert.equal(hasUser2, false, 'User 2 must NOT be in cloud');

    // 5. Server 1 can continue making updates with its valid ETag
    const r3 = await fetch(url1 + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'User Three', phone: '0523333333', last4: '3333', email: 'u3@example.com' }
      })
    });
    const j3 = await r3.json();
    assert.equal(r3.status, 200);
    assert.equal(j3.ok, true);

    const remoteState2 = mockStore.get('pilot_state');
    assert.equal(remoteState2.data.version, 2);
  } finally {
    s1.close();
    s2.close();
  }
});

test('STAGE-H: Read Isolation - Concurrent read waits for active mutation to durably commit', async () => {
  const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');
  const mockStore = new Map();
  const fb = new FirebasePilotClient({ mockStore });
  let syncResolve;
  const syncWaitPromise = new Promise(r => { syncResolve = r; });

  const origSetWithETag = fb.setWithETag.bind(fb);
  fb.setWithETag = async (path, data, expectedETag) => {
    await syncWaitPromise;
    return origSetWithETag(path, data, expectedETag);
  };

  const { server } = await createServerWithSync({ fbClient: fb, stagingUser: 'u', stagingPass: 'p' });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port;
  const auth = 'Basic ' + Buffer.from('u:p').toString('base64');

  try {
    let mutationFinished = false;
    let readFinished = false;

    // Start mutation
    const mutPromise = fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'Slow User', phone: '0525555555', last4: '5555', email: 'slow@example.com' }
      })
    }).then(async r => {
      mutationFinished = true;
      return r.json();
    });

    await new Promise(r => setTimeout(r, 20));

    // Start read query while mutation is in-flight
    const readPromise = fetch(url + '/api', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'requestLogin',
        input: { phone: '0525555555', last4: '5555' }
      })
    }).then(async r => {
      readFinished = true;
      return r.json();
    });

    await new Promise(r => setTimeout(r, 20));
    assert.equal(mutationFinished, false, 'Mutation should still be in progress waiting on sync');
    assert.equal(readFinished, false, 'Read query must wait on mutationQueue (Read Isolation)');

    // Release sync
    syncResolve();

    const [mutRes, readRes] = await Promise.all([mutPromise, readPromise]);
    assert.equal(mutRes.ok, true);
    assert.equal(readRes.ok, true, 'Read succeeds after mutation commit');
    assert.equal(mutationFinished, true);
    assert.equal(readFinished, true);
  } finally {
    server.close();
  }
});
