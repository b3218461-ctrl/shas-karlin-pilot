const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { Engine, hash } = require('./engine.cjs');
const { Auth } = require('./auth.cjs');
const { checkpoint, save, load } = require('./checkpoint.cjs');
const { MockFirebase, MockBrevo, MockSheets, MockDrive } = require('./adapters.cjs');
const { Outbox, PRIORITY } = require('./outbox.cjs');
const {
  generateWeeklyReport,
  syncReportToSheets,
  scheduleWeeklyReport,
  sendImmediateNotification
} = require('./reports.cjs');

test('Stage D: 1. Mock Adapters - Firebase tenant isolation, transactions, and batches', async () => {
  const fbA = new MockFirebase('community-A');
  const fbB = new MockFirebase('community-B');

  // Multi-tenant isolation
  await fbA.collection('participants').doc('p1').set({ name: 'משתתף א', role: 'MEMBER' });
  await fbB.collection('participants').doc('p2').set({ name: 'משתתף ב', role: 'MEMBER' });

  const getA = await fbA.collection('participants').doc('p1').get();
  const getCross = await fbA.collection('participants').doc('p2').get();
  assert.equal(getA.exists, true);
  assert.equal(getA.data().name, 'משתתף א');
  assert.equal(getCross.exists, false);

  // Queries (where, orderBy, limit)
  await fbA.collection('obligations').doc('ob1').set({ cycle: 1, units: 10, status: 'COMMITTED' });
  await fbA.collection('obligations').doc('ob2').set({ cycle: 2, units: 25, status: 'COMMITTED' });
  await fbA.collection('obligations').doc('ob3').set({ cycle: 1, units: 5, status: 'COMPLETED' });

  const qRes = await fbA.collection('obligations').where('cycle', '==', 1).get();
  assert.equal(qRes.size, 2);

  const orderRes = await fbA.collection('obligations').orderBy('units', 'desc').limit(2).get();
  assert.equal(orderRes.size, 2);
  assert.equal(orderRes.docs[0].data().units, 25);
  assert.equal(orderRes.docs[1].data().units, 10);

  // Batch commit
  const batch = fbA.batch();
  batch.set(fbA.collection('obligations').doc('ob4'), { cycle: 3, units: 15, status: 'COMMITTED' });
  batch.update(fbA.collection('obligations').doc('ob1'), { units: 12 });
  batch.delete(fbA.collection('obligations').doc('ob3'));
  await batch.commit();

  const ob1Check = await fbA.collection('obligations').doc('ob1').get();
  assert.equal(ob1Check.data().units, 12);
  const ob3Check = await fbA.collection('obligations').doc('ob3').get();
  assert.equal(ob3Check.exists, false);
  const ob4Check = await fbA.collection('obligations').doc('ob4').get();
  assert.equal(ob4Check.exists, true);

  // Snapshot & restore
  const snap = fbA.snapshot();
  const fbRestored = MockFirebase.restore(snap);
  const restoredDoc = await fbRestored.collection('obligations').doc('ob4').get();
  assert.equal(restoredDoc.exists, true);
  assert.equal(restoredDoc.data().units, 15);
});

test('Stage D: 2. Mock Adapters - Brevo quota enforcement, failure simulation, and error sanitization', async () => {
  const brevo = new MockBrevo({ apiKey: 'test-key', quotaLimit: 3 });

  const qStatus1 = brevo.getQuotaStatus();
  assert.equal(qStatus1.limit, 3);
  assert.equal(qStatus1.sentToday, 0);
  assert.equal(qStatus1.remaining, 3);

  // Send within quota
  const res1 = await brevo.sendTransacEmail({
    to: [{ email: 'user1@example.invalid' }],
    subject: 'בדיקה 1',
    htmlContent: '<p>שלום</p>'
  });
  assert.equal(res1.success, true);
  assert.match(res1.messageId, /@mock.brevo.local>$/);

  await brevo.sendTransacEmail({
    to: [{ email: 'user2@example.invalid' }],
    subject: 'בדיקה 2',
    htmlContent: '<p>שלום</p>'
  });

  await brevo.sendTransacEmail({
    to: [{ email: 'user3@example.invalid' }],
    subject: 'בדיקה 3',
    htmlContent: '<p>שלום</p>'
  });

  const qStatus2 = brevo.getQuotaStatus();
  assert.equal(qStatus2.sentToday, 3);
  assert.equal(qStatus2.remaining, 0);
  assert.equal(qStatus2.isExceeded, true);

  // Sending beyond quota throws QUOTA_EXCEEDED
  await assert.rejects(
    () => brevo.sendTransacEmail({
      to: [{ email: 'user4@example.invalid' }],
      subject: 'בדיקה 4 חריגה',
      htmlContent: '<p>שלום</p>'
    }),
    /QUOTA_EXCEEDED/
  );

  // Reset quota
  brevo.resetDailyQuota();
  assert.equal(brevo.getQuotaStatus().remaining, 3);

  // Failure simulation (transient provider error)
  brevo.simulateFailure(1); // fail once
  await assert.rejects(
    () => brevo.sendTransacEmail({
      to: [{ email: 'retry@example.invalid' }],
      subject: 'ניסיון כשל',
      htmlContent: '<p>תוכן</p>'
    }),
    /MAIL_DELIVERY_FAILED/
  );

  // Next call succeeds
  const resAfterFail = await brevo.sendTransacEmail({
    to: [{ email: 'retry@example.invalid' }],
    subject: 'ניסיון חוזר',
    htmlContent: '<p>תוכן</p>'
  });
  assert.equal(resAfterFail.success, true);

  // Invalid email input validation
  await assert.rejects(
    () => brevo.sendTransacEmail({
      to: [{ email: 'not-an-email' }],
      subject: 'שגוי',
      htmlContent: '<p>תוכן</p>'
    }),
    /INVALID_MAIL/
  );
});

test('Stage D: 3. Mock Adapters - Sheets & Drive tabular reports and verified backups', async () => {
  // Sheets test
  const sheets = new MockSheets();
  const sp = sheets.createSpreadsheet('חלוקת הש״ס - דוחות');
  sheets.addSheet(sp.spreadsheetId, 'מעקב שבועי', ['תאריך', 'מחזור', 'מסכתות']);
  sheets.appendRows(sp.spreadsheetId, 'מעקב שבועי', [
    ['2026-12-04', '1', 'ברכות, שבת'],
    ['2026-12-11', '1', 'עירובין, פסחים']
  ]);

  const rows = sheets.getRows(sp.spreadsheetId, 'מעקב שבועי');
  assert.equal(rows.rows.length, 2);
  assert.equal(rows.headers.length, 3);

  const csv = sheets.exportToCsv(sp.spreadsheetId, 'מעקב שבועי');
  assert.match(csv, /תאריך,מחזור,מסכתות/);
  assert.match(csv, /ברכות/);

  // Drive test
  const drive = new MockDrive();
  const backupData = { engineVer: 1, obligationsCount: 40, hash: 'abc123' };
  const backup = drive.createBackup('backup-stage-d.json', backupData);
  assert.ok(backup.backupId);

  const restoredData = drive.restoreBackup(backup.backupId);
  assert.deepEqual(restoredData, backupData);

  // Drive corruption check
  const fileRecord = drive.downloadFile(backup.backupId);
  fileRecord.content += ' corrupted';
  // Re-upload corrupted file under same ID
  drive.uploadFile({
    name: 'corrupted-backup.json',
    content: 'corrupted content',
    metadata: { isBackup: true }
  });
  // If content does not match sha256 metadata:
  const badFile = drive.uploadFile({
    name: 'bad.json',
    content: 'original content'
  });
  // 1. Bitrot in sha256 metadata:
  drive.tamperFile(badFile.fileId, { sha256: 'tampered-hash-0000000000000000000000000000000000000000000000000000000000' });
  assert.throws(() => drive.restoreBackup(badFile.fileId), /CHECKPOINT_CORRUPT/);

  // 2. Corrupted content bitrot:
  const badContentBackup = drive.createBackup('bad2.json', { ok: true });
  drive.tamperFile(badContentBackup.backupId, f => { f.content += ' corrupted'; });
  assert.throws(() => drive.restoreBackup(badContentBackup.backupId), /CHECKPOINT_CORRUPT/);
});

test('Stage D: 4. Durable Outbox - Priority queueing, deduplication, and unsubscribe suppression', async () => {
  const outbox = new Outbox();

  // 1. Deduplication
  const enqueue1 = outbox.enqueue({
    to: 'dedup@example.invalid',
    subject: 'הודעה ראשונה',
    htmlContent: '<p>תוכן</p>',
    dedupKey: 'unique-key-123'
  });
  assert.equal(enqueue1.queued, true);

  const enqueue2 = outbox.enqueue({
    to: 'dedup@example.invalid',
    subject: 'הודעה חוזרת זהה',
    htmlContent: '<p>תוכן חוזר</p>',
    dedupKey: 'unique-key-123'
  });
  assert.equal(enqueue2.queued, false);
  assert.equal(enqueue2.duplicate, true);
  assert.equal(enqueue2.messageId, enqueue1.messageId);

  // 2. Opt-out (הסרה)
  outbox.optOut('unsub@example.invalid', 'REPORTS');

  // Non-critical report skipped
  const enqReport = outbox.enqueue({
    to: 'unsub@example.invalid',
    subject: 'דוח שבועי',
    htmlContent: '<p>דוח</p>',
    category: 'REPORTS',
    critical: false
  });
  assert.equal(enqReport.queued, false);
  assert.equal(enqReport.skipped, true);
  assert.equal(enqReport.reason, 'OPT_OUT');

  // Critical authentication message bypasses opt-out
  const enqAuth = outbox.enqueue({
    to: 'unsub@example.invalid',
    subject: 'קישור כניסה דחוף',
    htmlContent: '<p>כניסה</p>',
    category: 'AUTH',
    critical: true,
    priority: 'IMMEDIATE'
  });
  assert.equal(enqAuth.queued, true);
  assert.equal(enqAuth.duplicate, false);

  // 3. Priority ordering
  // Enqueue LOW, then NORMAL, then IMMEDIATE
  outbox.enqueue({
    to: 'low@example.invalid',
    subject: 'עדיפות נמוכה',
    htmlContent: '<p>נמוך</p>',
    priority: 'LOW'
  });
  outbox.enqueue({
    to: 'normal@example.invalid',
    subject: 'עדיפות רגילה',
    htmlContent: '<p>רגיל</p>',
    priority: 'NORMAL'
  });
  outbox.enqueue({
    to: 'imm@example.invalid',
    subject: 'עדיפות מיידית',
    htmlContent: '<p>מיידי</p>',
    priority: 'IMMEDIATE'
  });

  const pending = outbox.getPendingMessages();
  // Check that IMMEDIATE (10) comes first, then NORMAL (50), then LOW (80)
  assert.equal(pending[0].priority, PRIORITY.IMMEDIATE);
  const priorities = pending.map(m => m.priority);
  for (let i = 1; i < priorities.length; i++) {
    assert.ok(priorities[i] >= priorities[i - 1], 'Pending messages must be ordered by priority asc');
  }

  // 4. Batch processing with MockBrevo
  const brevo = new MockBrevo({ quotaLimit: 100 });
  const batchRes = await outbox.processBatch({ limit: 10, mockBrevo: brevo });
  assert.equal(batchRes.paused, false);
  assert.ok(batchRes.processed >= 4);

  const metrics = outbox.getMetrics();
  assert.ok(metrics.delivered >= 4);
  assert.equal(metrics.skippedOptOut, 1);
  assert.equal(metrics.duplicatesBlocked, 1);
});

test('Stage D: 5. Outbox Provider Failure, Retries, Dead-Letter and Quota Pause', async () => {
  const outbox = new Outbox();
  let callsCount = 0;

  // Simulate transport that fails 2 times then succeeds
  const flakyTransport = async () => {
    callsCount++;
    if (callsCount <= 2) {
      throw Error('SIMULATED_NETWORK_DOWN');
    }
    return { ok: true };
  };

  const { messageId } = outbox.enqueue({
    to: 'flaky@example.invalid',
    subject: 'בדיקת התאוששות',
    htmlContent: '<p>הודעה</p>',
    maxRetries: 3
  });

  // Attempt 1 -> fails, remains pending with attempts = 1
  const b1 = await outbox.processBatch({ limit: 1, transport: flakyTransport });
  assert.equal(b1.results[0].success, false);
  assert.equal(b1.results[0].retry, true);
  assert.equal(outbox.getMessage(messageId).status, 'PENDING');
  assert.equal(outbox.getMessage(messageId).attempts, 1);

  // Attempt 2 -> fails, remains pending with attempts = 2
  const b2 = await outbox.processBatch({ limit: 1, transport: flakyTransport });
  assert.equal(b2.results[0].success, false);
  assert.equal(b2.results[0].retry, true);
  assert.equal(outbox.getMessage(messageId).attempts, 2);

  // Attempt 3 -> succeeds!
  const b3 = await outbox.processBatch({ limit: 1, transport: flakyTransport });
  assert.equal(b3.results[0].success, true);
  assert.equal(outbox.getMessage(messageId).status, 'DELIVERED');

  // Test dead-letter after exceeding maxRetries
  const alwaysFailTransport = async () => { throw Error('PERMANENT_ERROR'); };
  const enqDead = outbox.enqueue({
    to: 'dead@example.invalid',
    subject: 'נידון לכשלון',
    htmlContent: '<p>כשלון</p>',
    maxRetries: 2
  });

  await outbox.processBatch({ limit: 1, transport: alwaysFailTransport }); // attempt 1
  await outbox.processBatch({ limit: 1, transport: alwaysFailTransport }); // attempt 2 -> dead letter
  assert.equal(outbox.getMessage(enqDead.messageId).status, 'DEAD_LETTER');

  // Manual retry of failed
  const retryRes = outbox.retryFailed();
  assert.equal(retryRes.retriedCount, 1);
  assert.equal(outbox.getMessage(enqDead.messageId).status, 'PENDING');

  // Quota pause test
  const exhaustedBrevo = new MockBrevo({ quotaLimit: 1 });
  await exhaustedBrevo.sendTransacEmail({
    to: [{ email: 'fill@example.invalid' }],
    subject: 'מילוי מכסה',
    htmlContent: '<p>מלא</p>'
  });
  // Now quota is exceeded
  const pauseRes = await outbox.processBatch({ limit: 5, mockBrevo: exhaustedBrevo });
  assert.equal(pauseRes.paused, true);
  assert.equal(pauseRes.reason, 'QUOTA_EXCEEDED');
});

test('Stage D: 6. Restart Durability & Checkpoint Recovery across process restart', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shas-stage-d-'));
  const ckPath = path.join(tmpDir, 'checkpoint-stage-d.json');

  try {
    const engine = new Engine();
    engine.createCommunity('c-restart');
    engine.createPeriod('c-restart', 'p1');
    engine.registerItem('c-restart', 'p1', 'berachot', 63);
    engine.createGlobalAccount('user-1', { name: 'לומד א', phone: '0509999999', last4: '9999' });
    engine.addCommunityMembership('c-restart', 'user-1');

    const auth = new Auth();
    auth.provision('user-1', 'c-restart', 'MEMBER');
    const token = auth.issueLink('user-1', 'c-restart');

    const outbox = new Outbox();
    outbox.optOut('optout@example.invalid', 'REPORTS');
    outbox.enqueue({
      to: 'pending-restart@example.invalid',
      subject: 'ממתין באתחול',
      htmlContent: '<p>הודעה</p>',
      priority: 'HIGH'
    });

    const sheets = new MockSheets();
    const sp = sheets.createSpreadsheet('גיליון אתחול');

    // Save full snapshot
    save(engine, ckPath, auth, { outbox, sheets });

    // Verify tamper detection
    const raw = JSON.parse(fs.readFileSync(ckPath, 'utf8'));
    const tampered = JSON.stringify({ payload: raw.payload + ' ', sha256: raw.sha256 });
    const badPath = path.join(tmpDir, 'bad-ck.json');
    fs.writeFileSync(badPath, tampered);
    assert.throws(() => load(badPath), /CHECKPOINT_CORRUPT/);

    // Cross-process recovery test via child_process
    const code = `
      const { load } = require('./checkpoint.cjs');
      const loaded = load(process.env.CK_PATH);
      const own = loaded.engine.listOwn('c-restart', 'p1', 'user-1');
      const tokenValid = !!loaded.auth.consumeLink('${token}');
      const outboxPending = loaded.outbox.getPendingMessages().length;
      const isOptedOut = loaded.outbox.isOptedOut('optout@example.invalid', 'REPORTS');
      console.log(JSON.stringify({ tokenValid, outboxPending, isOptedOut }));
    `;

    const outStr = execFileSync(process.execPath, ['-e', code], {
      cwd: __dirname,
      env: { ...process.env, CK_PATH: ckPath },
      encoding: 'utf8'
    });

    const recovered = JSON.parse(outStr.trim());
    assert.equal(recovered.tokenValid, true);
    assert.equal(recovered.outboxPending, 1);
    assert.equal(recovered.isOptedOut, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Stage D: 7. Weekly Report generation and notification dispatchers', () => {
  const engine = new Engine();
  engine.createCommunity('comm-rep');
  engine.createPeriod('comm-rep', 'per-1');
  engine.registerItem('comm-rep', 'per-1', 'berachot', 63);
  engine.registerItem('comm-rep', 'per-1', 'shabbat', 156);

  engine.createGlobalAccount('u1');
  engine.addCommunityMembership('comm-rep', 'u1');
  engine.executeObligationTransaction({
    actorId: 'u1',
    communityId: 'comm-rep',
    periodId: 'per-1',
    itemId: 'berachot',
    requestedCycle: 1,
    idempotencyKey: 'k-rep-1'
  });
  engine.updateProgress('comm-rep', 'per-1', 'berachot', 1, 'u1', {
    from: 1,
    to: 63,
    marked: true,
    revision: 0
  });
  engine.complete('comm-rep', 'per-1', 'berachot', 1, 'u1', 1);

  // Generate weekly report
  const rep = generateWeeklyReport({
    engine,
    communityId: 'comm-rep',
    periodId: 'per-1',
    weekNumber: 3
  });

  assert.equal(rep.weekNumber, 3);
  assert.equal(rep.stats.participants, 1);
  assert.equal(rep.stats.completed, 1);
  assert.equal(rep.stats.learnedUnits, 63);
  assert.match(rep.subject, /דוח שבועי - מצב חלוקת הש״ס - שבוע 3/);
  // Verify clean Hebrew RTL formatting and short hyphens (-) only
  assert.match(rep.htmlContent, /dir="rtl"/);
  assert.doesNotMatch(rep.htmlContent, /[–—]/, 'Must use short hyphens only, never em-dash or en-dash');

  // Schedule and sync to sheets
  const sheets = new MockSheets();
  const sp = sheets.createSpreadsheet('דוחות ש״ס');
  const outbox = new Outbox();

  const schedRes = scheduleWeeklyReport({
    outbox,
    sheets,
    spreadsheetId: sp.spreadsheetId,
    engine,
    communityId: 'comm-rep',
    periodId: 'per-1',
    recipientEmails: ['gabbai@example.invalid', 'rav@example.invalid'],
    weekNumber: 3
  });

  assert.equal(schedRes.enqueued.length, 2);
  assert.equal(outbox.getPendingMessages().length, 2);

  const sheetRows = sheets.getRows(sp.spreadsheetId, 'דוח שבועי');
  assert.equal(sheetRows.rows.length, 1);
  assert.equal(sheetRows.rows[0][1], 'comm-rep');

  // Immediate notification dispatcher
  const notif = sendImmediateNotification({
    outbox,
    to: 'student@example.invalid',
    type: 'COMPLETION_MILESTONE',
    payload: { tractateName: 'ברכות' }
  });
  assert.equal(notif.queued, true);
  assert.equal(notif.priority, PRIORITY.HIGH);
});

test('Stage D: 8. Load Test: 70 Families Load Simulation and Measured Metrics', () => {
  const startTime = performance.now();
  const startMem = process.memoryUsage().heapUsed;

  const engine = new Engine();
  const communityId = 'comm-70-families';
  const periodId = 'per-families';
  engine.createCommunity(communityId);
  engine.createPeriod(communityId, periodId);

  // Register catalog items
  const catalog = require('./catalog.cjs');
  for (const [itemId, units] of catalog) {
    engine.registerItem(communityId, periodId, itemId, units);
  }

  // Simulate 70 families, each with 3 members (Father, Mother/Spouse, Son/Daughter) -> 210 participants
  const TOTAL_FAMILIES = 70;
  const MEMBERS_PER_FAMILY = 3;
  let totalParticipants = 0;
  let totalObligations = 0;

  for (let f = 1; f <= TOTAL_FAMILIES; f++) {
    const familyPhone = '052' + String(1000000 + f).padStart(7, '0');
    for (let m = 1; m <= MEMBERS_PER_FAMILY; m++) {
      const participantId = `fam-${f}-mbr-${m}`;
      engine.createGlobalAccount(participantId, {
        name: `משפחת ${f} חבר ${m}`,
        phone: familyPhone, // Shared contact per Section 122
        last4: String(1000 + f).slice(-4)
      });
      engine.addCommunityMembership(communityId, participantId);
      totalParticipants++;

      // Allocate tractate
      const itemId = catalog[(f * MEMBERS_PER_FAMILY + m) % catalog.length][0];
      const res = engine.executeObligationTransaction({
        actorId: participantId,
        communityId,
        periodId,
        itemId,
        requestedCycle: engine.findFirstFreeCycle(communityId, periodId, itemId),
        idempotencyKey: `idem-${participantId}-${itemId}-${Date.now()}`
      });
      if (res.success) {
        totalObligations++;
        // Update some progress
        engine.updateProgress(communityId, periodId, itemId, res.assignedCycle, participantId, {
          from: 1,
          to: 2,
          marked: true,
          revision: 0
        });
      }
    }
  }

  const elapsedMs = performance.now() - startTime;
  const memDeltaMb = (process.memoryUsage().heapUsed - startMem) / (1024 * 1024);

  const stats = engine.publicStats(communityId, periodId);
  assert.equal(stats.participants, totalParticipants);
  assert.equal(stats.commitments, totalObligations);
  assert.ok(stats.learnedUnits > 0);

  // Measure and print real metrics separated from estimate
  console.log('\n======================================================');
  console.log('--- 70 Families Simulation Benchmark Results ---');
  console.log(`Measured execution time: ${elapsedMs.toFixed(2)} ms (Estimate threshold: < 2000 ms)`);
  console.log(`Measured heap delta: ${memDeltaMb.toFixed(2)} MB (Estimate threshold: < 30 MB)`);
  console.log(`Families simulated: ${TOTAL_FAMILIES} (Total members: ${totalParticipants})`);
  console.log(`Total obligations allocated & progressed: ${totalObligations}`);
  console.log('======================================================');

  assert.ok(elapsedMs < 2000, `Execution time ${elapsedMs}ms exceeded threshold 2000ms`);
});

test('Stage D: 9. Scale Simulation: 3000 Participants Benchmark and Measured vs Estimates', async () => {
  const startTime = performance.now();
  const startMem = process.memoryUsage().heapUsed;

  const engine = new Engine();
  const communityId = 'comm-3000';
  const periodId = 'per-3000';
  engine.createCommunity(communityId);
  engine.createPeriod(communityId, periodId);

  const catalog = require('./catalog.cjs');
  for (const [itemId, units] of catalog) {
    engine.registerItem(communityId, periodId, itemId, units);
  }

  const outbox = new Outbox();
  const brevo = new MockBrevo({ quotaLimit: 5000 });

  const TOTAL_PARTICIPANTS = 3000;
  let successfulCommitments = 0;

  // 1. Participant accounts creation & community membership
  const regStart = performance.now();
  for (let i = 1; i <= TOTAL_PARTICIPANTS; i++) {
    const actorId = `p3k-${i}`;
    engine.createGlobalAccount(actorId, { name: `לומד ${i}` });
    engine.addCommunityMembership(communityId, actorId);
  }
  const regDuration = performance.now() - regStart;

  // 2. Commitments allocation across cycles
  const allocStart = performance.now();
  for (let i = 1; i <= TOTAL_PARTICIPANTS; i++) {
    const actorId = `p3k-${i}`;
    const itemIndex = (i - 1) % catalog.length;
    const itemId = catalog[itemIndex][0];
    const firstFree = engine.findFirstFreeCycle(communityId, periodId, itemId);
    const res = engine.executeObligationTransaction({
      actorId,
      communityId,
      periodId,
      itemId,
      requestedCycle: firstFree,
      idempotencyKey: `k-3k-${i}`
    });
    if (res.success) {
      successfulCommitments++;
    }
  }
  const allocDuration = performance.now() - allocStart;

  // 3. Batch notification enqueue in outbox
  const enqStart = performance.now();
  for (let i = 1; i <= 500; i++) {
    outbox.enqueue({
      to: `learner${i}@example.invalid`,
      subject: 'אישור קבלת מסכת - ש״ס',
      htmlContent: '<p>שלום וברכה, התחייבותך נקלטה בהצלחה.</p>',
      priority: i % 10 === 0 ? 'IMMEDIATE' : 'NORMAL',
      category: 'NOTIFICATIONS'
    });
  }
  const enqDuration = performance.now() - enqStart;

  // 4. Outbox batch processing
  const procStart = performance.now();
  const processedBatch = await outbox.processBatch({ limit: 500, mockBrevo: brevo });
  const procDuration = performance.now() - procStart;

  const totalDuration = performance.now() - startTime;
  const endMem = process.memoryUsage().heapUsed;
  const memDeltaMb = (endMem - startMem) / (1024 * 1024);

  const stats = engine.publicStats(communityId, periodId);
  assert.equal(stats.participants, TOTAL_PARTICIPANTS);
  assert.equal(stats.commitments, successfulCommitments);
  assert.equal(processedBatch.processed, 500);

  // Present measured results distinctly separated from estimates
  console.log('\n======================================================');
  console.log('--- 3000 Participants Scale Benchmark (Stage D) ---');
  console.log('ESTIMATES VS MEASURED COMPARISON:');
  console.log(`1. 3000 Accounts Registration: Measured = ${regDuration.toFixed(2)} ms | Estimated bound < 1000 ms`);
  console.log(`2. 3000 Obligation Allocations: Measured = ${allocDuration.toFixed(2)} ms | Estimated bound < 2500 ms`);
  console.log(`3. 500 Outbox Notifications Enqueue: Measured = ${enqDuration.toFixed(2)} ms | Estimated bound < 200 ms`);
  console.log(`4. 500 Outbox Batch Deliveries: Measured = ${procDuration.toFixed(2)} ms | Estimated bound < 500 ms`);
  console.log(`5. Total Benchmark Execution Time: Measured = ${totalDuration.toFixed(2)} ms | Estimated bound < 5000 ms`);
  console.log(`6. Total Heap Memory Delta: Measured = ${memDeltaMb.toFixed(2)} MB | Estimated bound < 50 MB`);
  console.log('======================================================\n');

  assert.ok(totalDuration < 5000, `Total duration ${totalDuration}ms exceeded limit 5000ms`);
  assert.ok(memDeltaMb < 50, `Memory delta ${memDeltaMb}MB exceeded limit 50MB`);
});

