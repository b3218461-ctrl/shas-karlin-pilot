
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function main() {
  console.log('=== TEST: HTTP SERVER FIREBASE PERSISTENCE & RESTART ===');
  const fb = new FirebasePilotClient();
  
  // 0. Ensure clean state
  await fb.delete('');
  const initialRoot = await fb.get('');
  assert.equal(initialRoot, null, 'Firebase RTDB must start completely clean null');
  console.log('[Step 0] Firebase RTDB clean verified: null');

  const STAGING_USER = process.env.SHAS_PILOT_STAGING_USER || 'admin';
  const STAGING_PASS = process.env.SHAS_PILOT_STAGING_PASSWORD || 'secret';
  const authHeader = 'Basic ' + Buffer.from(STAGING_USER + ':' + STAGING_PASS).toString('base64');
  const PORT_1 = 8891;
  const tempCheckpoint = path.join(os.tmpdir(), 'shas-fb-test-' + Date.now() + '.json');

  // 1. Start Server Process 1
  console.log('[Step 1] Starting Server Process 1 on port ' + PORT_1);
  const p1 = spawn(process.execPath, ['server.cjs'], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT_1),
      SHAS_FIREBASE_SYNC: '1',
      SHAS_TEST_MODE: '1',
      SHAS_DEMO_CHECKPOINT: tempCheckpoint,
      SHAS_PILOT_STAGING_USER: STAGING_USER,
      SHAS_PILOT_STAGING_PASSWORD: STAGING_PASS
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  p1.stdout.on('data', d => process.stdout.write('[Srv1] ' + d));
  p1.stderr.on('data', d => process.stderr.write('[Srv1 Err] ' + d));

  await sleep(1500);

  const email = 'pilot.user@karlin.test';
  let cookie1 = '';

  try {
    // 2. Perform HTTP selfRegister
    console.log('[Step 2] Sending selfRegister over HTTP API');
    const regRes = await fetch('http://127.0.0.1:' + PORT_1 + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'רבי יוחנן סנדלר', phone: '0549998877', last4: '8877', email, communityId: 'demo' }
      })
    });
    cookie1 = regRes.headers.get('set-cookie');
    const regJson = await regRes.json();
    assert.equal(regJson.ok, true, 'selfRegister failed: ' + JSON.stringify(regJson));
    console.log('[Step 2] selfRegister OK');

    // Retrieve token via test endpoint
    const tokRes = await fetch('http://127.0.0.1:' + PORT_1 + '/_test/token', {
      headers: { 'x-test-email': email, authorization: authHeader }
    });
    const tokJson = await tokRes.json();
    const token = tokJson.token;
    assert.ok(token, 'Magic token must be retrieved: ' + JSON.stringify(tokJson));

    // Login via HTTP API
    console.log('[Step 3] Logging in via HTTP API');
    const loginRes = await fetch('http://127.0.0.1:' + PORT_1 + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader, cookie: cookie1 },
      body: JSON.stringify({ action: 'login', input: { token } })
    });
    const loginJson = await loginRes.json();
    assert.equal(loginJson.ok, true, 'login failed: ' + JSON.stringify(loginJson));
    console.log('[Step 3] Login OK');

    // 4. Register a masechet (commitment) via HTTP API
    console.log('[Step 4] Registering commitment (ברכות) via HTTP API');
    const createRes = await fetch('http://127.0.0.1:' + PORT_1 + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader, cookie: cookie1 },
      body: JSON.stringify({
        action: 'create',
        input: { itemId: 'ברכות', requestedCycle: 1, idempotencyKey: 'http-pilot-karlin-001' }
      })
    });
    const createJson = await createRes.json();
    assert.equal(createJson.ok, true, 'create failed: ' + JSON.stringify(createJson));
    console.log('[Step 4] Masechet registration OK:', createJson.data);

    // Wait for FIFO sync queue to flush to Firebase RTDB
    await fetch('http://127.0.0.1:' + PORT_1 + '/_test/wait-sync', {
      headers: { authorization: authHeader }
    });
    console.log('[Step 4.1] FIFO sync queue flushed to Firebase RTDB.');

    // 5. Verify data is physically in Firebase RTDB
    console.log('[Step 5] Checking Firebase RTDB directly...');
    const fbState = await fb.get('pilot_state');
    assert.ok(fbState, 'pilot_state must exist in Firebase RTDB');
    assert.ok(fbState.checkpoint, 'Firebase RTDB must contain checkpoint data');
    const fbPayload = JSON.parse(fbState.checkpoint.payload);
    assert.ok(fbPayload.engine, 'Engine data must exist in Firebase snapshot');
    const obligations = fbPayload.engine.obligations;
    const found = obligations.some(([k, r]) => r.itemId === 'ברכות');
    assert.equal(found, true, 'Firebase RTDB must contain the ברכות commitment!');
    console.log('[Step 5] Verified! Commitment "ברכות" is stored in live Firebase RTDB.');

  } finally {
    // 6. Stop Server Process 1
    console.log('[Step 6] Killing Server Process 1 (simulating server restart/crash)...');
    p1.kill('SIGTERM');
    await sleep(1000);
  }

  // 7. Remove local checkpoint file to guarantee that restoration comes ONLY from Firebase RTDB!
  if (fs.existsSync(tempCheckpoint)) {
    fs.unlinkSync(tempCheckpoint);
    console.log('[Step 7] Deleted local checkpoint file on disk. Next server MUST restore from Firebase RTDB.');
  }

  // 8. Start Server Process 2 on new port
  const PORT_2 = 8892;
  const newCheckpointFile = path.join(os.tmpdir(), 'shas-fb-restored-' + Date.now() + '.json');
  console.log('[Step 8] Starting Server Process 2 on port ' + PORT_2 + '...');
  const p2 = spawn(process.execPath, ['server.cjs'], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT_2),
      SHAS_FIREBASE_SYNC: '1',
      SHAS_TEST_MODE: '1',
      SHAS_DEMO_CHECKPOINT: newCheckpointFile,
      SHAS_PILOT_STAGING_USER: STAGING_USER,
      SHAS_PILOT_STAGING_PASSWORD: STAGING_PASS
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  p2.stdout.on('data', d => process.stdout.write('[Srv2] ' + d));
  p2.stderr.on('data', d => process.stderr.write('[Srv2 Err] ' + d));

  await sleep(2500);

  try {
    // 9. Verify Public Stats on Server 2 (proves engine state was reloaded without requiring session)
    console.log('[Step 9.1] Checking public stats on Server 2 after restart...');
    const statsRes = await fetch('http://127.0.0.1:' + PORT_2 + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader },
      body: JSON.stringify({ action: 'stats', input: {} })
    });
    const statsJson = await statsRes.json();
    assert.equal(statsJson.ok, true, 'stats failed: ' + JSON.stringify(statsJson));
    console.log('[Step 9.1] Stats on Server 2:', statsJson.data);
    assert.equal(statsJson.data.commitments, 1, 'Server 2 must reflect exactly 1 commitment restored from Firebase');
    assert.equal(statsJson.data.committedUnits, 63, 'Server 2 must reflect 63 committed units (ברכות) restored from Firebase');
    console.log('[Step 9.1] SUCCESS: Public stats accurately loaded commitments from Firebase RTDB!');

    // 9.2 Request login on Server 2 to inspect member list
    console.log('[Step 9.2] Logging into Server 2 using phone/last4...');
    const reqLogRes = await fetch('http://127.0.0.1:' + PORT_2 + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader },
      body: JSON.stringify({
        action: 'requestLogin',
        input: { phone: '0549998877', last4: '8877' }
      })
    });
    const cookie2 = reqLogRes.headers.get('set-cookie');
    const reqLogJson = await reqLogRes.json();
    assert.equal(reqLogJson.ok, true, 'requestLogin on Server 2 failed: ' + JSON.stringify(reqLogJson));

    const tokRes2 = await fetch('http://127.0.0.1:' + PORT_2 + '/_test/token', {
      headers: { 'x-test-email': email, authorization: authHeader }
    });
    const tokJson2 = await tokRes2.json();
    const token2 = tokJson2.token;
    assert.ok(token2, 'Magic token on Server 2 retrieved');

    const logRes2 = await fetch('http://127.0.0.1:' + PORT_2 + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader, cookie: cookie2 },
      body: JSON.stringify({ action: 'login', input: { token: token2 } })
    });
    const logJson2 = await logRes2.json();
    assert.equal(logJson2.ok, true, 'login on Server 2 failed: ' + JSON.stringify(logJson2));

    // 9.3 Query member list on Server 2
    console.log('[Step 9.3] Querying member commitments on Server 2...');
    const listRes = await fetch('http://127.0.0.1:' + PORT_2 + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader, cookie: cookie2 },
      body: JSON.stringify({ action: 'list', input: {} })
    });
    const listJson = await listRes.json();
    assert.equal(listJson.ok, true, 'list on Server 2 failed: ' + JSON.stringify(listJson));
    console.log('[Step 9.3] List from Server 2:', listJson.data);
    assert.equal(listJson.data.length, 1, 'Member must see 1 restored commitment');
    assert.equal(listJson.data[0].itemId, 'ברכות', 'Restored commitment item must be ברכות');
    console.log('[Step 9.3] SUCCESS: Member list successfully displayed restored commitment "ברכות"!');

    // 10. Clean up: Stop Server 2, then delete test data from Firebase RTDB
    console.log('[Step 10] Stopping Server 2...');
    p2.kill('SIGKILL');
    await sleep(500);
    console.log('[Step 10] Deleting test data from Firebase RTDB...');
    await fb.delete('');
    const finalRoot = await fb.get('');
    assert.equal(finalRoot, null, 'Firebase RTDB must be clean null after cleanup');
    console.log('[Step 10] Cleanup verified: Firebase RTDB is clean null!');
  } finally {
    try { p2.kill('SIGKILL'); } catch(e) {}
    await sleep(500);
    if (fs.existsSync(newCheckpointFile)) fs.unlinkSync(newCheckpointFile);
  }

  console.log('=== ALL HTTP-FIREBASE-RESTART TESTS PASSED 100% ===');
}

main().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});

