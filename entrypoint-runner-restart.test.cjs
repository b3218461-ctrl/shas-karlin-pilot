const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { launchDeployServer } = require('./deploy-server.cjs');
const { MockSheets } = require('./adapters.cjs');
const preview = require('./preview.cjs');

test('Deploy Entrypoint & Runner Lifecycle with Server Restart & Reconcile', async () => {
  const STAGING_USER = 'admin';
  const STAGING_PASS = 'secret123';
  const authHeader = 'Basic ' + Buffer.from(STAGING_USER + ':' + STAGING_PASS).toString('base64');
  const tempCheckpoint = path.join(os.tmpdir(), 'shas-entrypoint-test-' + Date.now() + '.json');
  process.env.SHAS_DEMO_CHECKPOINT = tempCheckpoint;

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

  // --- PHASE 1: Launch Deploy Server 1 ---
  const { server: server1 } = await launchDeployServer({
    openAccess: true,
    stagingUser: STAGING_USER,
    stagingPass: STAGING_PASS,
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

    // 2. HTTP Self-Register
    preview.clearTestMailbox();
    const regRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: authHeader },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'לומד ייצור', phone: '0543322110', last4: '2110', email: 'learner.prod@example.invalid', communityId: 'green-park' }
      })
    });
    const regData = await regRes.json();
    assert.equal(regData.ok, true, 'Registration must succeed: ' + JSON.stringify(regData));
    const regCookie = regRes.headers.get('set-cookie');

    // Token extracted from test mailbox
    const mail = preview.getTestMailbox('learner.prod@example.invalid');
    assert.ok(mail, 'Login magic link must be generated');
    const token = mail.htmlContent.match(/#login=([a-f0-9]{64})/)?.[1];
    assert.ok(token, 'Token extracted');

    // HTTP Login
    const loginRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: authHeader, cookie: regCookie },
      body: JSON.stringify({ action: 'login', input: { token } })
    });
    const authCookie = loginRes.headers.get('set-cookie') || regCookie;

    // HTTP Commit
    const commitRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: authHeader, cookie: authCookie },
      body: JSON.stringify({
        action: 'create',
        input: { itemId: 'ברכות', requestedCycle: 1, idempotencyKey: 'idem-prod-test-1' }
      })
    });
    const commitData = await commitRes.json();
    assert.equal(commitData.ok, true, 'Commitment must succeed: ' + JSON.stringify(commitData));

    // HTTP Progress
    const progRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: authHeader, cookie: authCookie },
      body: JSON.stringify({
        action: 'progress',
        input: { itemId: 'ברכות', cycle: 1, revision: 0, from: 1, to: 5, marked: true }
      })
    });
    const progData = await progRes.json();
    assert.equal(progData.ok, true, 'Progress must succeed');

    // 3. Invoke protected /api/runner endpoint on Server 1 (winter Motzei Shabbat)
    const runnerRes = await fetch(baseUrl1 + '/api/runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: authHeader },
      body: JSON.stringify({
        now: '2026-12-12T19:30:00Z',
        reconcile: true
      })
    });
    assert.equal(runnerRes.status, 200, 'Runner endpoint must return 200');
    const runnerData = await runnerRes.json();
    assert.equal(runnerData.ok, true);
    assert.equal(runnerData.schedRes.executed, true, 'Scheduler must execute via runner');
    assert.equal(runnerData.schedRes.weekNumber, 50, 'Must calculate dynamic week 50');

    // Verify Sheets sync
    const commRows = mockSheets.tabs['קהילה - green-park'];
    assert.ok(commRows && commRows.length === 2, 'Sheets tab must contain headers + 1 row');
    assert.equal(commRows[1][4], 'לומד ייצור', 'Learner profile name must be synced to Sheets');
    assert.equal(commRows[1][10], 5, 'Progress units must be 5');

    // Verify Outbox email sent
    assert.equal(sentMails.length, 1, 'Outbox worker must send 1 email');
    assert.equal(sentMails[0].to, 'learner.prod@example.invalid');
    assert.ok(sentMails[0].subject.includes('שבוע 50'), 'Email subject must carry real week 50');
  } finally {
    // 4. Shutdown Server 1 (Simulate process termination)
    await new Promise(r => server1.close(r));
  }

  // --- PHASE 2: Restart Server 2 from persisted state ---
  const { server: server2 } = await launchDeployServer({
    openAccess: true,
    stagingUser: STAGING_USER,
    stagingPass: STAGING_PASS,
    sheetsClient: mockSheets,
    transport: mockTransport,
    isTest: true
  });

  await new Promise(r => server2.listen(0, '127.0.0.1', r));
  const port2 = server2.address().port;
  const baseUrl2 = 'http://127.0.0.1:' + port2;

  try {
    const health2 = await fetch(baseUrl2 + '/healthz');
    assert.equal(health2.status, 200, 'Server 2 must be healthy on recovery');

    // 5. Trigger runner on Server 2 with reconciliation
    const runner2Res = await fetch(baseUrl2 + '/api/runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: authHeader },
      body: JSON.stringify({
        now: '2026-12-12T19:30:00Z',
        reconcile: true
      })
    });
    assert.equal(runner2Res.status, 200);
    const runner2Data = await runner2Res.json();
    assert.equal(runner2Data.ok, true);

    // Assert: No duplicate rows in Sheets after restart reconcile
    const commRowsAfterRestart = mockSheets.tabs['קהילה - green-park'];
    assert.equal(commRowsAfterRestart.length, 2, 'Restart reconcile must NOT duplicate rows');

    // Assert: Dedup prevented duplicate emails from being sent
    assert.equal(sentMails.length, 1, 'Rerun after restart must NOT duplicate emails');

    // 6. Test Shabbat halachic fail-closed guard on Server 2 runner
    const shabbatRes = await fetch(baseUrl2 + '/api/runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: authHeader },
      body: JSON.stringify({
        now: '2026-12-12T10:00:00Z'
      })
    });
    const shabbatData = await shabbatRes.json();
    assert.equal(shabbatData.schedRes.executed, false, 'Runner must block on Shabbat');
    assert.equal(shabbatData.schedRes.reason, 'SHABBAT_OR_HOLIDAY_BLOCKED');
  } finally {
    await new Promise(r => server2.close(r));
    try { fs.unlinkSync(tempCheckpoint); } catch {}
  }
});
