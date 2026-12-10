
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { launchDeployServer } = require('./deploy-server.cjs');

test('Audit 1736: Deploy Path Wiring Verification (login link to provider, PROCESSING before send, crash and dedup across instances)', async () => {
  const STAGING_USER = 'admin';
  const STAGING_PASS = 'secret123';
  const RUNNER_SECRET = 'runner-audit1736-secret';
  const quotaFile = path.join(os.tmpdir(), 'quota-audit1736-' + Date.now() + '.json');
  const tempCheckpoint = path.join(os.tmpdir(), 'cp-audit1736-' + Date.now() + '.json');
  process.env.SHAS_DEMO_CHECKPOINT = tempCheckpoint;

  const sharedStore = new Map();
  const sentMessages = [];
  let processingObservedBeforeSend = false;

  const mockTransport = async (msg) => {
    // Check if PROCESSING is already saved in shared Firebase store BEFORE this provider call
    const remoteState = sharedStore.get('pilot_state');
    if (remoteState && remoteState.data && remoteState.data.lastAction === 'adminReportProcessing') {
      processingObservedBeforeSend = true;
    }
    sentMessages.push({ ...msg, time: Date.now() });
    return { messageId: 'msg-audit1736-' + Date.now() };
  };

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

  // Launch Server 1 via deploy path: mockStore passed, NO fbClient injected
  const { server: server1 } = await launchDeployServer({
    openAccess: true,
    stagingUser: STAGING_USER,
    stagingPass: STAGING_PASS,
    runnerSecret: RUNNER_SECRET,
    mockStore: sharedStore,
    sheetsClient: mockSheets,
    transport: mockTransport,
    quotaFilePath: quotaFile, isTest: true, mailTransport: true
  });

  await new Promise(r => server1.listen(0, '127.0.0.1', r));
  const port1 = server1.address().port;
  const baseUrl1 = 'http://127.0.0.1:' + port1;

  try {
    // 1. Verify health
    const health = await fetch(baseUrl1 + '/healthz');
    assert.equal(health.status, 200);

    // 2. User registers -> login magic link must reach provider via deploy wiring
    const regRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'לומד אודיט', phone: '0541112233', last4: '2233', email: 'audit1736@example.com', communityId: 'green-park' }
      })
    });
    const regData = await regRes.json();
    assert.equal(regData.ok, true, 'Registration must succeed');
    const regCookie = regRes.headers.get('set-cookie');

    // Assert: Login link actually reached the provider transport
    const loginMails = sentMessages.filter(m => m.isLoginLink || (m.subject && m.subject.includes('קישור כניסה')));
    assert.equal(loginMails.length, 1, 'Login link must reach provider');
    assert.equal(loginMails[0].to, 'audit1736@example.com');

    // Assert: Quota CAS was updated in shared Firebase store by deploy-created client
    const quotaEntry = sharedStore.get('quota/brevo');
    assert.ok(quotaEntry, 'quota/brevo must exist in shared Firebase store');
    assert.equal(quotaEntry.data.sentToday, 1, 'Quota in Firebase must record the sent login link');

    // Extract token and log in
    const token = loginMails[0].htmlContent.match(/#login=([a-f0-9]{64})/)?.[1];
    assert.ok(token, 'Token extracted from email');

    const loginRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: regCookie },
      body: JSON.stringify({ action: 'login', input: { token } })
    });
    const authCookie = loginRes.headers.get('set-cookie') || regCookie;

    // 3. User commits and progresses
    const commitRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: authCookie },
      body: JSON.stringify({
        action: 'create',
        input: { itemId: 'ברכות', requestedCycle: 1, idempotencyKey: 'idem-audit1736-1' }
      })
    });
    const commitData = await commitRes.json();
    assert.equal(commitData.ok, true);

    const progRes = await fetch(baseUrl1 + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: authCookie },
      body: JSON.stringify({
        action: 'progress',
        input: { itemId: 'ברכות', cycle: 1, revision: 0, from: 1, to: 5, marked: true }
      })
    });
    const progData = await progRes.json();
    assert.equal(progData.ok, true);

    // 4. Trigger runner on Server 1
    const runner1Res = await fetch(baseUrl1 + '/api/runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-runner-secret': RUNNER_SECRET },
      body: JSON.stringify({
        now: '2026-12-12T19:00:00Z',
        reconcile: true
      })
    });
    assert.equal(runner1Res.status, 200);
    const runner1Data = await runner1Res.json();
    assert.equal(runner1Data.ok, true);

    // Assert: PROCESSING was saved in Firebase before provider call
    assert.equal(processingObservedBeforeSend, true, 'PROCESSING must be saved to Firebase BEFORE provider call');

    // Assert: Report email was delivered to provider
    const reportMails = sentMessages.filter(m => m.subject && m.subject.includes('דוח לימוד'));
    assert.equal(reportMails.length, 1, 'Exactly one report email must be sent to provider');

  } finally {
    // 5. Simulate Server 1 crash/shutdown after message received
    await new Promise(r => server1.close(r));
  }

  // --- PHASE 2: Launch Server 2 from SAME shared mockStore (deploy path, no fbClient) ---
  const { server: server2 } = await launchDeployServer({
    openAccess: true,
    stagingUser: STAGING_USER,
    stagingPass: STAGING_PASS,
    runnerSecret: RUNNER_SECRET,
    mockStore: sharedStore,
    sheetsClient: mockSheets,
    transport: mockTransport,
    quotaFilePath: quotaFile, isTest: true, mailTransport: true
  });

  await new Promise(r => server2.listen(0, '127.0.0.1', r));
  const port2 = server2.address().port;
  const baseUrl2 = 'http://127.0.0.1:' + port2;

  try {
    const health2 = await fetch(baseUrl2 + '/healthz');
    assert.equal(health2.status, 200);

    // Verify Server 2 restored state
    const snap2Res = await fetch(baseUrl2 + '/api/runner/snapshot', {
      headers: { 'x-runner-secret': RUNNER_SECRET }
    });
    assert.equal(snap2Res.status, 200);
    const snap2Data = await snap2Res.json();
    assert.equal(snap2Data.count, 1);
    assert.equal(snap2Data.rows[0].name, 'לומד אודיט');

    // 6. Rerun runner on Server 2 with reconcile: true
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

    // Assert: No duplicate report emails sent to provider
    const reportMailsAfter = sentMessages.filter(m => m.subject && m.subject.includes('דוח לימוד'));
    assert.equal(reportMailsAfter.length, 1, 'No duplicate report email on rerun after restart');

  } finally {
    await new Promise(r => server2.close(r));
  }
});

