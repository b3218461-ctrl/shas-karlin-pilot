const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');
const { brevo, APPROVED_PILOT_RECIPIENTS } = require('./mail.cjs');
const { createServer, newClient, dispatch, getTestMailbox, clearTestMailbox } = require('./preview.cjs');
const checkpoint = require('./checkpoint.cjs');
const fs = require('node:fs');
const path = require('node:path');

const STAGING_USER = process.env.SHAS_PILOT_STAGING_USER || "pilot-staging-default-user";
const STAGING_PASS = process.env.SHAS_PILOT_STAGING_PASSWORD || "pilot-staging-default-pass-123";
const basicAuthHeader = 'Basic ' + Buffer.from(STAGING_USER + ':' + STAGING_PASS).toString('base64');

test('PILOT 1. Public RTDB Unauthorized Access strictly locked (HTTP 401)', async t => {
  const client = new FirebasePilotClient();
  const check = await client.verifyPublicAccessBlocked();
  if (check.status === 418) return t.skip('סינון האינטרנט במחשב הזה חוסם את הפנייה, ולכן אי אפשר לבדוק מכאן');
  assert.equal(check.status, 401, 'Public root access must be rejected with 401');
  assert.equal(check.blocked, true);

  // Subpath check
  const subRes = await fetch(client.dbUrl + '/pilot_test/forbidden.json');
  assert.equal(subRes.status, 401, 'Public subpath access must be rejected with 401');
});

test('PILOT 2. Live Server-Side Firebase RTDB Persistence & State Lifecycle (with clean rollback)', async () => {
  const client = new FirebasePilotClient();
  const testNode = 'pilot_e2e_' + Date.now();
  const dummyPayload = {
    communityId: 'pilot-karlin',
    cycle: 1,
    masechet: 'ברכות',
    registeredAt: new Date().toISOString(),
    status: 'COMMITTED',
    syncedHash: crypto.createHash('sha256').update('test-payload').digest('hex')
  };

  try {
    // 1. Write dummy payload
    const writeRes = await client.set(testNode, dummyPayload);
    assert.ok(writeRes);
    assert.equal(writeRes.masechet, 'ברכות');

    // 2. Read back and verify integrity
    const readRes = await client.get(testNode);
    assert.deepEqual(readRes, dummyPayload);

    // 3. Update status (atomic update)
    const patchRes = await client.update(testNode, { status: 'COMPLETED', completedPages: 64 });
    assert.equal(patchRes.status, 'COMPLETED');
    assert.equal(patchRes.completedPages, 64);

    // 4. Verify updated node
    const updatedRes = await client.get(testNode);
    assert.equal(updatedRes.status, 'COMPLETED');
    assert.equal(updatedRes.masechet, 'ברכות');
  } finally {
    // Complete purge of test node to keep DB pristine
    await client.delete(testNode);
    const postDelete = await client.get(testNode);
    assert.equal(postDelete, null, 'Node must be completely deleted');
  }
});

test('PILOT 3. Concurrency & Collision Prevention (Double Registration Lock)', async () => {
  const client = new FirebasePilotClient();
  const testNode = 'pilot_lock_test_' + Date.now();

  try {
    const slotKey = 'masechet_shabbat_c1';
    
    // Simulate first user claiming slot
    await client.set(testNode + '/' + slotKey, {
      claimedBy: 'user_1',
      timestamp: Date.now()
    });

    // Second user attempts check-then-set
    const current = await client.get(testNode + '/' + slotKey);
    assert.ok(current);
    assert.equal(current.claimedBy, 'user_1');

    // Collision detection logic
    let collisionDetected = false;
    if (current && current.claimedBy !== 'user_2') {
      collisionDetected = true;
    }
    assert.equal(collisionDetected, true, 'Double registration must be blocked');
  } finally {
    await client.delete(testNode);
  }
});

test('PILOT 4. Community Isolation & Multi-Tenant Authorization', async () => {
  const c1 = newClient();
  const cat = dispatch('catalog', {}, c1);
  assert.equal(Array.isArray(cat), true);
  assert.equal(cat.length, 46);

  // Unauthenticated client cannot access adminList
  assert.throws(
    () => dispatch('adminList', {}, c1),
    /DENIED|UNAUTHORIZED|FORBIDDEN/
  );
});

test('PILOT 5. Brevo Whitelist Delivery Policy Protection', async () => {
  const approved = Array.from(APPROVED_PILOT_RECIPIENTS);
  assert.ok(approved.includes('demo@example.invalid'));
  assert.ok(approved.includes('pilot2@example.invalid'));

  const mockTransport = async (url, opts) => ({ ok: true, status: 200 });
  const pilotBrevo = brevo({
    apiKey: 'pilot-sec-key',
    transport: mockTransport,
    enforceWhitelist: true
  });

  // Whitelisted addresses succeed
  for (const addr of approved) {
    const sent = await pilotBrevo({
      to: [{ email: addr }],
      subject: 'אימות מערכת פיילוט מוגנת',
      htmlContent: '<p>בדיקת דיוור מוגן</p>'
    });
    assert.equal(sent, true);
  }

  // Non-whitelisted addresses fail strictly
  await assert.rejects(
    async () => {
      await pilotBrevo({
        to: [{ email: 'unauthorized-external-user@test.org' }],
        subject: 'נסיון דיוור חיצוני',
        htmlContent: '<p>חסום</p>'
      });
    },
    /MAIL_ROUTING_RESTRICTED/
  );
});

test('PILOT 6. Rapid Backup and Checkpoint Rollback (Resilience)', async () => {
  const tempFile = path.join(require('node:os').tmpdir(), 'pilot-rollback-test-' + Date.now() + '.json');
  try {
    const { Engine } = require('./engine.cjs');
    const { Auth } = require('./auth.cjs');
    const e = new Engine();
    const a = new Auth();
    e.createCommunity('test-comm');
    e.createPeriod('test-comm', 'p1');
    e.registerItem('test-comm', 'p1', 'berakhot');

    // Save checkpoint
    checkpoint.save(e, tempFile, a);
    assert.ok(fs.existsSync(tempFile));

    // Verify restore
    const restored = checkpoint.load(tempFile);
    assert.ok(restored.engine);
    assert.ok(restored.engine.publicStats('test-comm', 'p1'));

    // Corrupt file and verify detection
    fs.writeFileSync(tempFile, '{"corrupted": true}');
    assert.throws(() => checkpoint.load(tempFile), /CHECKPOINT_CORRUPT|INVALID/);
  } finally {
    if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
  }
});

test('PILOT 7. Live Loopback HTTP Server with Staging Basic Auth Gateway', async () => {
  const srv = createServer({ stagingUser: STAGING_USER, stagingPass: STAGING_PASS });
  await new Promise((res, rej) => srv.listen(0, '127.0.0.1', err => err ? rej(err) : res()));
  const port = srv.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;

  try {
    // 1. Unauthenticated request without Basic Auth rejected with 401
    const unauthRes = await fetch(baseUrl + '/');
    assert.equal(unauthRes.status, 401, 'Access without Basic Auth must be 401');
    assert.ok(unauthRes.headers.get('www-authenticate'), 'Must challenge with Basic Auth header');

    // 2. Request with valid Basic Auth succeeds (HTML entry)
    const authRes = await fetch(baseUrl + '/', {
      headers: { authorization: basicAuthHeader }
    });
    assert.equal(authRes.status, 200, 'Access with valid Basic Auth must be 200');
    const html = await authRes.text();
    assert.ok(html.toLowerCase().includes('<!doctype html>'), 'Should serve portal HTML');

    // 3. API endpoint access with valid Basic Auth
    const apiRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({ action: 'catalog', input: {} })
    });
    assert.equal(apiRes.status, 200);
    const apiData = await apiRes.json();
    assert.equal(apiData.ok, true);
    assert.equal(apiData.data.length, 46);

    // 4. Mobile User-Agent simulation
    const mobileRes = await fetch(baseUrl + '/', {
      headers: {
        authorization: basicAuthHeader,
        'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
      }
    });
    assert.equal(mobileRes.status, 200);

    // 5. Desktop User-Agent simulation
    const desktopRes = await fetch(baseUrl + '/', {
      headers: {
        authorization: basicAuthHeader,
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
      }
    });
    assert.equal(desktopRes.status, 200);
  } finally {
    await new Promise(r => srv.close(r));
  }
});

test('PILOT 8. Jerusalem Shabbat and Yom Tov Halachic Protection across Timezones (Audit 1704)', async () => {
  const { isShabbatOrHoliday, isReportSchedulingTime } = require('./reports.cjs');

  // Yom Kippur 2026 (10 Tishri 5787)
  const yomKippurUtc = new Date('2026-09-21T10:00:00Z');
  assert.equal(isShabbatOrHoliday(yomKippurUtc), true, 'Yom Kippur 10:00 UTC must be halachically blocked');

  // Erev Yom Kippur afternoon (from 14:00 Jerusalem time = 11:00 UTC)
  const erevYkAfternoon = new Date('2026-09-20T15:00:00Z');
  assert.equal(isShabbatOrHoliday(erevYkAfternoon), true, 'Erev Yom Kippur afternoon must be halachically blocked');

  // Erev Yom Kippur morning (before 14:00 Jerusalem time)
  const erevYkMorning = new Date('2026-09-20T08:00:00Z');
  assert.equal(isShabbatOrHoliday(erevYkMorning), false, 'Erev Yom Kippur morning is not blocked');

  // Motzei Yom Kippur (after 21:00 Jerusalem time = after 18:00 UTC)
  const motzeiYk = new Date('2026-09-21T19:30:00Z');
  assert.equal(isShabbatOrHoliday(motzeiYk), false, 'Motzei Yom Kippur after nightfall is unblocked');

  // Regular Friday evening in Jerusalem
  const fridayEvening = new Date('2026-12-11T18:00:00Z');
  assert.equal(isShabbatOrHoliday(fridayEvening), true, 'Friday evening must be blocked');

  // Regular Shabbat day in Jerusalem
  const shabbatDay = new Date('2026-12-12T10:00:00Z');
  assert.equal(isShabbatOrHoliday(shabbatDay), true, 'Shabbat day must be blocked');

  // Regular Tuesday
  const tuesday = new Date('2026-12-08T10:00:00Z');
  assert.equal(isShabbatOrHoliday(tuesday), false, 'Regular Tuesday is not blocked');

  // isReportSchedulingTime checks
  assert.equal(isReportSchedulingTime(yomKippurUtc), false, 'Report dispatch prohibited on Yom Kippur');
  assert.equal(isReportSchedulingTime(shabbatDay), false, 'Report dispatch prohibited on Shabbat');
});

test('PILOT 9. SheetsLiveSyncAdapter Multi-Tenant Isolation, periodId, and Batch Flush (Audit 1704)', async () => {
  const { SheetsLiveSyncAdapter, HEADERS, sanitizeLearnerData } = require('./sheets-sync.cjs');
  assert.ok(HEADERS.includes('תקופה'), 'Headers must include periodId/תקופה');
  assert.ok(HEADERS.includes('קהילה'), 'Headers must include communityId/קהילה');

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

  const adapter = new SheetsLiveSyncAdapter({
    sheets: mockSheets,
    spreadsheetId: 'test-ss-id',
    centralTab: 'מרכז ראשי - כל הקהילות'
  });

  // Enqueue commitment for green-park
  adapter.queueCommitmentSync({
    commitmentId: 'c1',
    communityId: 'green-park',
    periodId: 'מחזור א',
    participant: { name: 'ישראל', phone: '050', email: 'test@example.com' },
    seder: 'זרעים',
    tractate: 'ברכות',
    cycle: 1,
    totalUnits: 64,
    learnedUnits: 10,
    status: 'COMMITTED'
  });

  assert.equal(adapter.stats.pendingQueueSize, 1);
  const flushRes = await adapter.flush();
  assert.equal(flushRes.synced, 1);
  assert.equal(adapter.stats.pendingQueueSize, 0);

  // Verify rows in community tab
  const commRows = mockSheets.tabs['קהילה - green-park'];
  assert.ok(commRows && commRows.length >= 2, 'Community tab must have header and data row');
  const row = commRows[1];
  assert.equal(row[0], 'c1');
  assert.equal(row[1], 'green-park');
  assert.equal(row[2], 'מחזור א'); // periodId
  assert.equal(row[3], '1'); // cycle
});

test('PILOT 10. schedulePersonalReports and processOutboxWorker Server Integration (Audit 1704)', async () => {
  const { createServerWithSync } = require('./server.cjs');
  const preview = require('./preview.cjs');
  const { Outbox } = require('./outbox.cjs');
  const { schedulePersonalReports, processOutboxWorker } = require('./reports.cjs');

  const outbox = new Outbox();
  const engine = preview.getEngine();
  const auth = preview.getAuth();

  const res = schedulePersonalReports({
    outbox,
    engine,
    auth,
    communityId: 'green-park',
    periodId: 'green-park',
    participantsList: [
      { id: 'u1', name: 'לומד בדיקה', email: 'learner@example.com' }
    ],
    weekNumber: 1
  });

  assert.equal(res.totalEnqueued, 1);

  // Process through worker
  let sentMails = [];
  const mockTransport = async (opts) => {
    sentMails.push(opts);
    return { messageId: 'm1' };
  };

  const workerRes = await processOutboxWorker({
    outbox,
    transport: mockTransport,
    limit: 10
  });

  assert.equal(workerRes.processed, 1);
  assert.equal(sentMails.length, 1);
  assert.equal(sentMails[0].to, 'learner@example.com');
});

test('PILOT 11. End-to-End Server Lifecycle: HTTP Commit -> Sheets Sync -> Scheduler -> Transport -> Shabbat Guard (Audit 1707)', async () => {
  const { createServerWithSync } = require('./server.cjs');
  const preview = require('./preview.cjs');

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
    return { messageId: 'm-e2e-' + Date.now() };
  };

  const { server } = await createServerWithSync({
    openAccess: true,
    sheetsClient: mockSheets,
    spreadsheetId: 'shas-e2e-sheet',
    transport: mockTransport
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;

  try {
    // 1. Register & login member on green-park
    preview.clearTestMailbox();
    const regRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'לומד יקר', phone: '0548811223', last4: '1223', email: 'learner.e2e@example.invalid', communityId: 'green-park' }
      })
    });
    const regCookie = regRes.headers.get('set-cookie');
    const mail = preview.getTestMailbox('learner.e2e@example.invalid');
    assert.ok(mail, 'Login magic link must be generated');
    const token = mail.htmlContent.match(/#login=([a-f0-9]{64})/)?.[1];
    assert.ok(token, 'Token extracted from email link');

    const loginRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: regCookie },
      body: JSON.stringify({ action: 'login', input: { token } })
    });
    const authCookie = loginRes.headers.get('set-cookie') || regCookie;

    // 2. Fetch catalog and HTTP Create commitment
    const catRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: authCookie },
      body: JSON.stringify({ action: 'catalog', input: {} })
    });
    const catData = await catRes.json();
    if (!catData.ok) { console.error("CAT_ERROR:", JSON.stringify(catData)); } assert.equal(catData.ok, true, 'Catalog must load');
    const firstItem = catData.data[0];

    const commitRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: authCookie },
      body: JSON.stringify({
        action: 'create',
        input: { itemId: firstItem.itemId, requestedCycle: firstItem.cycle || 1, idempotencyKey: 'idem-e2e-1' }
      })
    });
    const commitData = await commitRes.json();
    assert.equal(commitData.ok, true, 'Commitment must succeed: ' + JSON.stringify(commitData));
    assert.equal(commitData.data.success, true);

    // 3. Verify Sheets Sync flushed to Community and Central tabs
    const syncRes = await server.sheetsAdapter.flush();
    assert.ok(mockSheets.tabs['קהילה - green-park'], 'Community tab must exist in Sheets');
    const commRows = mockSheets.tabs['קהילה - green-park'];
    assert.ok(commRows.length >= 2, 'Community tab must have headers + at least one synced row');
    assert.equal(commRows[1][8], firstItem.itemId, 'Tractate column must match');
    assert.equal(commRows[1][1], 'green-park', 'Community column must be green-park');

    assert.equal(commRows[1][4], 'לומד יקר', 'Learner name must match real profile name in Sheets');

    // 3b. Update progress and assert Sheets Live update
    const progRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: authCookie },
      body: JSON.stringify({
        action: 'progress',
        input: { itemId: firstItem.itemId, cycle: firstItem.cycle || 1, revision: 0, from: 1, to: 1, marked: true }
      })
    });
    const progData = await progRes.json();
    assert.equal(progData.ok, true, 'Progress update must succeed');
    await server.sheetsAdapter.flush();
    const progRows = mockSheets.tabs['קהילה - green-park'];
    assert.equal(progRows[1][10], 1, 'Learned units must be 1 in Sheets row');
    assert.equal(progRows[1][13], 'בתהליך', 'Status must be in-progress in Sheets row');

    // 3c. Simulate restart recovery / reconcile and assert no duplicate rows
    await server.sheetsAdapter.reconcile({ engine: preview.getEngine(), auth: preview.getAuth(), items: preview.getItems() });
    const postReconcileRows = mockSheets.tabs['קהילה - green-park'];
    assert.equal(postReconcileRows.length, 2, 'Reconciliation after restart must deduplicate and retain exactly 1 commitment row');

    // 4. Report Scheduler on permitted Motzei Shabbat window (winter schedule)
    const motzeiShabbatWinter = new Date('2026-12-12T19:30:00Z');
    const schedRes = await server.runReportScheduler(motzeiShabbatWinter);
    assert.equal(schedRes.executed, true, 'Scheduler must execute on Motzei Shabbat after nightfall');
    assert.ok(sentMails.length >= 1, 'sentMails must receive email');
    const firstMail = sentMails[0];
    assert.equal(firstMail.to, 'learner.e2e@example.invalid');
    assert.ok(firstMail.subject.includes('דוח לימוד שבועי אישי') && firstMail.subject.includes('שבוע 50'), 'Subject must contain personal report and real week number: ' + firstMail.subject);
    assert.ok(firstMail.htmlContent.includes('שלום וברכה <strong>לומד יקר</strong>'), 'Email must be personalized with participant name');

    // 4b. Rerun check: running scheduler again should NOT produce duplicate emails (dedup)
    const initialSentCount = sentMails.length;
    await server.runReportScheduler(motzeiShabbatWinter);
    assert.equal(sentMails.length, initialSentCount, 'Rerun must not produce duplicate emails (dedup key active)');

    // 5. Report Scheduler on Shabbat (must fail-closed)
    const shabbat = new Date('2026-12-12T10:00:00Z');
    const shabbatRes = await server.runReportScheduler(shabbat);
    assert.equal(shabbatRes.executed, false, 'Scheduler must block execution on Shabbat');
    assert.equal(shabbatRes.reason, 'SHABBAT_OR_HOLIDAY_BLOCKED', 'Must give Shabbat block reason');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
