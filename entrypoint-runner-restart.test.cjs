const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { launchDeployServer } = require('./deploy-server.cjs');
const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');
const preview = require('./preview.cjs');

test('Deploy Entrypoint & Runner Lifecycle with Dedicated Secret, Shared Store & Restart', async () => {
  const STAGING_USER = 'admin';
  const STAGING_PASS = 'secret123';
  const RUNNER_SECRET = 'super-secret-runner-key-2026';
  const tempCheckpoint = path.join(os.tmpdir(), 'shas-entrypoint-test-' + Date.now() + '.json');
  process.env.SHAS_DEMO_CHECKPOINT = tempCheckpoint;

  // Shared persistent store across process restart
  const sharedStore = new Map();
  const sharedFbClient = new FirebasePilotClient({ mockStore: sharedStore });

  const mockSheets = {
    tabs: {},
    getRows(ssId, tab) {
      if (!this.tabs[tab]) throw new Error('TAB_NOT_FOUND');
      return { rows: this.tabs[tab] };
    },
    addSheet(ssId, tab, headers) {
      this.tabs[tab] = [headers];
    },
    updateRow(ssId, tab, idx, row) {
      this.tabs[tab][idx] = row;
    },
    appendRows(ssId, tab, rows) {
      if (!this.tabs[tab]) this.tabs[tab] = [];
      this.tabs[tab].push(...rows);
    }
  };

  const sentMails = [];
  const mockTransport = async (opts) => {
    sentMails.push(opts);
    return { messageId: 'm-entrypoint-' + Date.now() };
  };

  // --- PHASE 1: Launch Deploy Server 1 (openAccess=true, public open site) ---
  const { server: server1 } = await launchDeployServer({
    openAccess: true,
    stagingUser: STAGING_USER,
    stagingPass: STAGING_PASS,
    runnerSecret: RUNNER_SECRET,
    fbClient: sharedFbClient,
    sheetsClient: mockSheets,
    transport: mockTransport,
    isTest: true
  });

  await new Promise(r => server1.listen(0, '127.0.0.1', r));
  const port1 = server1.address().port;
  const baseUrl1 = 'http://127.0.0.1:' + port1;

  try {
    // 1. Health check
    const health = await fetch(baseUrl1 + '/healthz');
    assert.equal(health.status, 200, 'Server 1 must be healthy');

    // 2. Security Test: Guest without runner secret MUST be rejected with 401 even in openAccess mode
    const guestRes = await fetch(baseUrl1 + '/api/runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ now: '2026-12-12T19:00:00Z' })
    });
    assert.equal(guestRes.status, 401, 'Guest call to /api/runner without secret must return 401');

    const guestSnap = await fetch(baseUrl1 + '/api/runner/snapshot');
    assert.equal(guestSnap.status, 401, 'Guest call to /api/runner/snapshot must return 401');

    const badSecretRes = await fetch(baseUrl1 + '/api/runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-runner-secret': 'wrong-secret' },
      body: JSON.stringify({ now: '2026-12-12T19:00:00Z' })
    });
    assert.equal(badSecretRes.status, 401, 'Call with invalid runner secret must return 401');

    // 3. User registers and commits via HTTP API
    preview.clearTestMailbox();
    const regRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'לומד ייצור', phone: '0543322110', last4: '2110', email: 'learner.prod@example.invalid', communityId: 'green-park' }
      })
    });
    const regData = await regRes.json();
    assert.equal(regData.ok, true, 'Registration must succeed');
    const regCookie = regRes.headers.get('set-cookie');

    const mail = preview.getTestMailbox('learner.prod@example.invalid');
    assert.ok(mail, 'Login magic link must be generated');
    const token = mail.htmlContent.match(/#login=([a-f0-9]{64})/)?.[1];
    assert.ok(token, 'Token extracted');

    const loginRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: regCookie },
      body: JSON.stringify({ action: 'login', input: { token } })
    });
    const authCookie = loginRes.headers.get('set-cookie') || regCookie;

    const commitRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: authCookie },
      body: JSON.stringify({
        action: 'create',
        input: { itemId: 'ברכות', requestedCycle: 1, idempotencyKey: 'idem-prod-test-1' }
      })
    });
    const commitData = await commitRes.json();
    assert.equal(commitData.ok, true, 'Commitment must succeed: ' + JSON.stringify(commitData));

    const progRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: authCookie },
      body: JSON.stringify({
        action: 'progress',
        input: { itemId: 'ברכות', cycle: 1, revision: 0, from: 1, to: 5, marked: true }
      })
    });
    const progData = await progRes.json();
    assert.equal(progData.ok, true, 'Progress must succeed');

    // 4. Test snapshot endpoint with valid secret
    const snapRes = await fetch(baseUrl1 + '/api/runner/snapshot', {
      headers: { 'x-runner-secret': RUNNER_SECRET }
    });
    assert.equal(snapRes.status, 200, 'Snapshot endpoint with secret must return 200');
    const snapData = await snapRes.json();
    assert.equal(snapData.ok, true);
    assert.equal(snapData.count, 1, 'Snapshot must have 1 obligation');
    assert.equal(snapData.rows[0].name, 'לומד ייצור');
    assert.equal(snapData.rows[0].progressCount, 5);

    // 5. Invoke runner with valid secret on winter Motzei Shabbat
    const runnerRes = await fetch(baseUrl1 + '/api/runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-runner-secret': RUNNER_SECRET },
      body: JSON.stringify({
        now: '2026-12-12T19:00:00Z',
        reconcile: true
      })
    });
    assert.equal(runnerRes.status, 200);
    const runnerData = await runnerRes.json();
    assert.equal(runnerData.ok, true);
    assert.equal(runnerData.schedRes.executed, true);
    assert.equal(runnerData.schedRes.weekNumber, 50);
    assert.equal(runnerData.schedRes.currentVersion, 5, 'Firebase version must bump to 5 after report dispatch');

    // Verify initial Sheets & Outbox
    const commRows = mockSheets.tabs['קהילה - green-park'];
    assert.equal(commRows.length, 2);
    assert.equal(commRows[1][4], 'לומד ייצור');
    assert.equal(commRows[1][10], 5);
    assert.equal(sentMails.length, 1);
  } finally {
    // 6. Terminate Server 1
    await new Promise(r => server1.close(r));
  }

  // --- PHASE 2: Restart Server 2 from SHARED persistent store ---
  const { server: server2 } = await launchDeployServer({
    openAccess: true,
    stagingUser: STAGING_USER,
    stagingPass: STAGING_PASS,
    runnerSecret: RUNNER_SECRET,
    fbClient: sharedFbClient, // SAME store instance!
    sheetsClient: mockSheets,
    transport: mockTransport,
    isTest: true
  });

  await new Promise(r => server2.listen(0, '127.0.0.1', r));
  const port2 = server2.address().port;
  const baseUrl2 = 'http://127.0.0.1:' + port2;

  try {
    const health2 = await fetch(baseUrl2 + '/healthz');
    assert.equal(health2.status, 200);

    // 7. Verify Server 2 immediately restored state from shared store
    const snap2Res = await fetch(baseUrl2 + '/api/runner/snapshot', {
      headers: { 'x-runner-secret': RUNNER_SECRET }
    });
    assert.equal(snap2Res.status, 200);
    const snap2Data = await snap2Res.json();
    assert.equal(snap2Data.ok, true);
    assert.equal(snap2Data.count, 1, 'Server 2 must preserve participant data across restart');
    assert.equal(snap2Data.rows[0].name, 'לומד ייצור');

    // 8. Trigger runner on Server 2 with reconcile: true
    const runner2Res = await fetch(baseUrl2 + '/api/runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-runner-secret': RUNNER_SECRET },
      body: JSON.stringify({
        now: '2026-12-12T19:00:00Z',
        reconcile: true
      })
    });
    assert.equal(runner2Res.status, 200);
    const runner2Data = await runner2Res.json();
    assert.equal(runner2Data.ok, true);

    // Assert: No duplicate rows created in Sheets after restart reconcile
    const commRowsAfter = mockSheets.tabs['קהילה - green-park'];
    assert.equal(commRowsAfter.length, 2, 'Reconcile on Server 2 must not duplicate rows');

    // Assert: Dedup prevented duplicate emails from being sent to the existing user
    assert.equal(sentMails.length, 1, 'Rerun on Server 2 must not resend email to existing user');

    // 9. Verify Shabbat fail-closed guard on Server 2 runner
    const shabbatRes = await fetch(baseUrl2 + '/api/runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-runner-secret': RUNNER_SECRET },
      body: JSON.stringify({ now: '2026-12-12T10:00:00Z' })
    });
    const shabbatData = await shabbatRes.json();
    assert.equal(shabbatData.schedRes.executed, false);
    assert.equal(shabbatData.schedRes.reason, 'SHABBAT_OR_HOLIDAY_BLOCKED');
  } finally {
    await new Promise(r => server2.close(r));
    try { fs.unlinkSync(tempCheckpoint); } catch {}
  }
});
