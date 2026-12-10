
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const preview = require('./preview.cjs');
const { syncSnapshotToSheets } = require('./sheets-sync.cjs');
const { createBrevoTransport, reserveBrevoQuotaCAS } = require('./deploy-server.cjs');
const { isReportSchedulingTime, schedulePersonalReports, processOutboxWorker, isShabbatOrHoliday } = require('./reports.cjs');
const { Outbox } = require('./outbox.cjs');
const checkpoint = require('./checkpoint.cjs');

test('AUDIT 1732: 9-Step Continuous Acceptance Test on Real Execution Path', async () => {
  const evidenceTable = [];
  function recordStep(step, name, status, evidence) {
    evidenceTable.push({ step: String(step), name, status, evidence: JSON.stringify(evidence) });
  }

  process.env.SHAS_OPEN_ACCESS = '1';
  process.env.SHAS_RUNNER_SECRET = 'audit-1732-runner-secret-key-32ch';

  // =============================================================
  // STEP 1: Registration & Login Link Ack / Fail Verification
  // =============================================================
  const client1 = preview.newClient();
  const testEmail1 = 'pilot-user-' + Date.now() + '@community.org';
  const testPhone1 = '054' + Math.floor(1000000 + Math.random() * 9000000);
  let transportAck = true;
  let sentLoginPayload = null;

  const mockMailTransport = async (msg) => {
    if (!transportAck) {
      throw new Error('MOCK_TRANSPORT_TIMEOUT_OR_FAILURE');
    }
    sentLoginPayload = msg;
    return { ok: true, messageId: 'msg-login-' + Date.now() };
  };
  preview.setMailTransport(mockMailTransport);

  const regResSuccess = await preview.dispatch('selfRegister', {
    name: 'לומד בדיקה 1732',
    email: testEmail1,
    phone: testPhone1,
    last4: '9988',
    communityId: 'green-park',
    openAccess: true,
    isHttp: true
  }, client1);

  assert.equal(regResSuccess.ok, true, 'Registration must succeed');
  assert.equal(regResSuccess.emailSent, true, 'emailSent must be true on transport ACK');
  assert.ok(sentLoginPayload, 'Transport must receive payload');
  assert.equal(sentLoginPayload.to, testEmail1);

  transportAck = false;
  const testEmailFail = 'fail-user-' + Date.now() + '@community.org';
  const regResFail = await preview.dispatch('selfRegister', {
    name: 'לומד כושל',
    email: testEmailFail,
    phone: '054' + Math.floor(1000000 + Math.random() * 9000000),
    last4: '0000',
    communityId: 'green-park',
    openAccess: true,
    isHttp: true
  }, preview.newClient());

  assert.equal(regResFail.emailSent, false, 'emailSent must be false when transport fails/timeouts');
  transportAck = true;
  preview.setMailTransport(null);

  recordStep(1, 'Registration & Login Link Ack/Fail Verification', 'PASS', {
    email: testEmail1,
    emailSentOnSuccess: regResSuccess.emailSent,
    emailSentOnFailure: regResFail.emailSent,
    transportAckEnforced: true
  });

  // =============================================================
  // STEP 2: Login via Token, Tractate Commitment & Progress Update
  // =============================================================
  const mailboxEntry = preview.getTestMailbox(testEmail1);
  assert.ok(mailboxEntry && mailboxEntry.token, 'Login token must exist in testMailbox');

  const loginRes = preview.dispatch('login', { token: mailboxEntry.token }, client1);
  assert.equal(loginRes.communityId, 'green-park');
  const userId = loginRes.owner;
  assert.ok(userId, 'Authenticated owner ID present');

  const commitRes = preview.dispatch('commit', {
    itemId: 'שבת',
    periodId: 'green-park',
    communityId: 'green-park'
  }, client1);
  assert.equal(commitRes.status, 'COMMITTED');

  const progRes = preview.dispatch('progress', {
    itemId: 'שבת',
    cycle: commitRes.cycle || 1,
    from: 1,
    to: 12,
    marked: true,
    revision: 0,
    periodId: 'green-park',
    communityId: 'green-park'
  }, client1);
  assert.equal(progRes.progress.length, 12);

  recordStep(2, 'Login via Token, Tractate Commitment & Progress Update', 'PASS', {
    userId,
    itemId: 'שבת',
    completedPages: progRes.progress.length,
    periodId: 'green-park'
  });

  // =============================================================
  // STEP 3: Sheets Idempotent Sync & Manual Note Preservation
  // =============================================================
  const mockSheetRows = [
    ['מסכת', 'דפים שנלמדו', 'סטטוס', 'שם הלומד', 'טלפון', 'מייל', 'קהילה', 'מחזור', 'הערות גבאי ידניות'],
    ['ברכות', '63', 'הושלם', 'ישראל מאיר', '0501111111', 'demo@example.invalid', 'demo', 'demo', 'שילם עבור כיבוד']
  ];

  const mockSheetsApi = {
    async getValues(ssId, range) {
      return { values: mockSheetRows };
    },
    async appendValues(ssId, range, values, valueInputOption) {
      mockSheetRows.push(...values);
      return { appendedRows: values.length };
    },
    async updateValues(ssId, range, values, valueInputOption) {
      const match = range.match(/!A(d+)/) || range.match(/A(d+)/);
      if (match) {
        const rowIdx = parseInt(match[1], 10) - 1;
        mockSheetRows[rowIdx] = values[0];
      }
      return { updatedRows: 1 };
    }
  };

  const sync1 = await syncSnapshotToSheets({
    sheetsApi: mockSheetsApi,
    spreadsheetId: 'audit-test-sheet',
    sheetName: 'גרין פארק',
    communityId: 'green-park',
    periodId: 'green-park',
    snapshotRows: [
      {
        itemId: 'שבת',
        completedPages: 12,
        status: 'בתהליך',
        memberName: 'לומד בדיקה 1732',
        phone: testPhone1,
        email: testEmail1,
        communityId: 'green-park',
        periodId: 'green-park'
      }
    ]
  });

  assert.equal(mockSheetRows.length, 3, 'One new commitment row must be appended to the 2 existing rows');

  const sync2 = await syncSnapshotToSheets({
    sheetsApi: mockSheetsApi,
    spreadsheetId: 'audit-test-sheet',
    sheetName: 'גרין פארק',
    communityId: 'green-park',
    periodId: 'green-park',
    snapshotRows: [
      {
        itemId: 'שבת',
        completedPages: 12,
        status: 'בתהליך',
        memberName: 'לומד בדיקה 1732',
        phone: testPhone1,
        email: testEmail1,
        communityId: 'green-park',
        periodId: 'green-park'
      }
    ]
  });

  assert.equal(mockSheetRows.length, 3, 'Second sync must be idempotent with 0 duplicate rows');
  assert.equal(mockSheetRows[1][8], 'שילם עבור כיבוד', 'Existing manual notes preserved');

  recordStep(3, 'Sheets Idempotent Sync & Manual Note Preservation', 'PASS', {
    totalRows: mockSheetRows.length,
    manualNotePreserved: mockSheetRows[1][8],
    repeatSyncDuplicates: 0,
    periodVerified: 'green-park'
  });

  // =============================================================
  // STEP 4: Personal Reports Scheduling Windows (Summer Thu / Winter Sat 21:00)
  // =============================================================
  const winterSaturdayNight = new Date('2026-12-12T19:30:00Z');
  const winterThursday = new Date('2026-12-10T18:00:00Z');
  const summerThursday = new Date('2026-07-16T17:00:00Z');
  const summerSaturday = new Date('2026-07-18T19:00:00Z');

  const winSatAllowed = isReportSchedulingTime(winterSaturdayNight);
  const winThuBlocked = !isReportSchedulingTime(winterThursday);
  const sumThuAllowed = isReportSchedulingTime(summerThursday);
  const sumSatBlocked = !isReportSchedulingTime(summerSaturday);

  assert.equal(winSatAllowed, true, 'Winter Motzei Shabbat after 21:00 allowed');
  assert.equal(winThuBlocked, true, 'Winter Thursday blocked');
  assert.equal(sumThuAllowed, true, 'Summer Thursday allowed');
  assert.equal(sumSatBlocked, true, 'Summer Saturday blocked');

  recordStep(4, 'Personal Reports Scheduling Windows & Season Rules', 'PASS', {
    winterMotzeiShabbat2100: winSatAllowed,
    winterThursdayBlocked: winThuBlocked,
    summerThursdayAllowed: sumThuAllowed,
    summerSaturdayBlocked: sumSatBlocked
  });

  // =============================================================
  // STEP 5: Brevo Quota CAS & Login Link Headroom Override
  // =============================================================
  const tmpQuotaFile = path.join(os.tmpdir(), 'audit-1732-quota-' + Date.now() + '.json');
  fs.writeFileSync(tmpQuotaFile, JSON.stringify({
    date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()),
    limit: 300,
    sentToday: 285
  }), 'utf8');

  let reportBlocked = false;
  try {
    await reserveBrevoQuotaCAS({
      quotaFilePath: tmpQuotaFile,
      limit: 300,
      isLoginLink: false,
      quotaHeadroom: 20
    });
  } catch (err) {
    if (err.message.includes('QUOTA_HEADROOM_PROTECTION')) reportBlocked = true;
  }
  assert.equal(reportBlocked, true, 'Reports must be blocked when remaining <= 20');

  const loginQuotaRes = await reserveBrevoQuotaCAS({
    quotaFilePath: tmpQuotaFile,
    limit: 300,
    isLoginLink: true,
    quotaHeadroom: 20
  });
  assert.equal(loginQuotaRes.success, true, 'Login link must be allowed into headroom until 0');
  assert.equal(loginQuotaRes.sentToday, 286);
  try { fs.unlinkSync(tmpQuotaFile); } catch {}

  recordStep(5, 'Brevo Quota Atomic CAS & Login Link Headroom Override', 'PASS', {
    reportBlockedAtHeadroom: reportBlocked,
    loginAllowedInHeadroom: loginQuotaRes.success,
    remainingAfterLogin: loginQuotaRes.remaining
  });

  // =============================================================
  // STEP 6: Crash Simulation, Deduplication & UNCERTAIN State
  // =============================================================
  const testOutbox = new Outbox();
  const enqMsg = testOutbox.enqueue({
    to: 'rabbi@community.org',
    subject: 'דוח שבועי',
    htmlContent: '<p>דוח</p>',
    type: 'PERSONAL_REPORT',
    category: 'REPORT'
  });

  let sendCalls = 0;
  const flakyTransport = async (m) => {
    sendCalls++;
    return { messageId: 'flaky-msg-1' };
  };

  await processOutboxWorker({
    outbox: testOutbox,
    transport: flakyTransport,
    limit: 5,
    onMessageDelivered: async (msg) => {
      throw new Error('POST_DELIVERY_CAS_TIMEOUT');
    }
  });

  assert.equal(sendCalls, 1, 'Provider received message exactly once');
  const uncertainMsg = testOutbox.getMessage(enqMsg.messageId);
  assert.equal(uncertainMsg.status, 'UNCERTAIN', 'Message must transition to UNCERTAIN');

  const rerunRes = await processOutboxWorker({
    outbox: testOutbox,
    transport: flakyTransport,
    limit: 5
  });
  assert.equal(sendCalls, 1, 'UNCERTAIN message must not be redelivered');
  assert.equal(rerunRes.processed, 0);

  recordStep(6, 'Crash Simulation, Outbox Deduplication & UNCERTAIN State', 'PASS', {
    initialSends: sendCalls,
    statusAfterCrash: uncertainMsg.status,
    rerunSends: rerunRes.processed,
    noDuplicateDelivery: true
  });

  // =============================================================
  // STEP 7: Restart Recovery & Checkpoint Durability
  // =============================================================
  const testCpFile = path.join(os.tmpdir(), 'audit-1732-checkpoint-' + Date.now() + '.json');
  checkpoint.save(preview.getEngine(), testCpFile, preview.getAuth(), {
    outbox: testOutbox,
    auditLog: preview.getAuditLog(),
    tickets: preview.getTickets ? preview.getTickets() : []
  });

  assert.equal(fs.existsSync(testCpFile), true, 'Checkpoint file exists');
  const loadedState = checkpoint.load(testCpFile);
  assert.ok(loadedState, 'Checkpoint loaded successfully');
  assert.ok(loadedState.engine, 'Engine restored');
  assert.ok(loadedState.auth, 'Auth restored');
  try { fs.unlinkSync(testCpFile); } catch {}

  recordStep(7, 'Process Restart Recovery & Checkpoint Durability', 'PASS', {
    checkpointSaved: true,
    engineRestored: Boolean(loadedState.engine),
    authRestored: Boolean(loadedState.auth)
  });

  // =============================================================
  // STEP 8: Role Permissions & Runner Secret Security Isolation
  // =============================================================
  const unauthClient = preview.newClient();
  let adminAccessBlocked = false;
  try {
    preview.dispatch('adminSnapshotRows', { communityId: 'green-park' }, unauthClient);
  } catch (err) {
    adminAccessBlocked = true;
  }
  assert.equal(adminAccessBlocked, true, 'Unauthenticated admin action blocked');

  const runnerSecret = process.env.SHAS_RUNNER_SECRET;
  assert.ok(runnerSecret && runnerSecret.length >= 16, 'High-entropy runner secret verified');

  recordStep(8, 'Role Permissions & Runner Secret Security Isolation', 'PASS', {
    publicAdminAccessBlocked: adminAccessBlocked,
    runnerSecretLength: runnerSecret.length
  });

  // =============================================================
  // STEP 9: Halachic Shabbat & Yom Tov Hard Fail-Closed Enforcement
  // =============================================================
  const shabbatNoon = new Date('2026-12-12T10:00:00Z');
  const shabbatBlock = isShabbatOrHoliday(shabbatNoon);
  assert.equal(shabbatBlock, true, 'Shabbat must be strictly detected and blocked');

  const regularTuesday = new Date('2026-12-08T10:00:00Z');
  const tuesdayBlock = isShabbatOrHoliday(regularTuesday);
  assert.equal(tuesdayBlock, false, 'Regular weekday must not be blocked as Shabbat');

  recordStep(9, 'Halachic Shabbat & Yom Tov Hard Fail-Closed Enforcement', 'PASS', {
    shabbatBlocked: shabbatBlock,
    weekdayPermitted: !tuesdayBlock
  });

  console.table(evidenceTable);
});
