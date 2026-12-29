const test = require('node:test');
const assert = require('node:assert/strict');
const { Engine } = require('./engine.cjs');
const { Auth } = require('./auth.cjs');
const { Outbox } = require('./outbox.cjs');
const checkpoint = require('./checkpoint.cjs');
const {
  SubscriptionManager,
  BrandingManager,
  TicketManager,
  MaintenanceManager,
  FeatureFlagManager,
  AccountLifecycle,
  SuperAdminExporter,
  SlaMonitor,
  calculatePace,
  getAdaptiveWeeklyTarget,
  aggregateChartData,
  projectCompletionDate,
  AdminAnnouncements,
  evaluateAchievements,
  recommendNextTractate,
  generateCommunityQrPayload,
  generatePwaManifest,
  generateCrossCommunityDashboard,
  generateAdminTasksQueue,
  AuditRollback,
  renderInAppWeeklyReportHtml,
  UsageAnalytics,
  checkSystemHealth
} = require('./extensions.cjs');

test('Stage E: 1. Community Subscriptions, Pricing, Manual Billing, and Renewal Alerts (Clauses 71-75, 77, 78)', () => {
  const sm = new SubscriptionManager();

  // Clause 74: Request join
  const req = sm.requestJoin('comm-tiberias', {
    name: 'קהילת טבריה',
    contactName: 'משה כהן',
    contactEmail: 'tiberias@example.invalid'
  });
  assert.equal(req.status, 'PENDING_APPROVAL');

  // Approval requires super admin
  assert.throws(() => sm.approveJoin(req.requestId, false), /SUPER_ADMIN_REQUIRED/);

  // Clause 74 & 78: Super admin approves with 60 days trial
  const { subscription: sub } = sm.approveJoin(req.requestId, true, {
    annualPrice: 1500, // Clause 72: per-community price
    isTrial: true,
    trialDays: 60
  });

  assert.equal(sub.communityId, 'comm-tiberias');
  assert.equal(sub.annualPrice, 1500);
  assert.equal(sub.participantFee, 0); // Clause 71: free for participants
  assert.equal(sub.isTrial, true);
  assert.equal(sub.status, 'TRIAL');
  assert.equal(sub.autoLockBlocked, true); // Clause 75: no auto lock

  // Clause 73: Record manual payment in management interface
  const payRes = sm.recordManualPayment('comm-tiberias', 1500, {
    receivedBy: 'SUPER_ADMIN',
    reference: 'BANK-TRANSFER-9988'
  });
  assert.equal(payRes.success, true);
  assert.equal(sub.status, 'ACTIVE');
  assert.equal(sub.isTrial, false);
  assert.equal(sub.lastPaymentAmount, 1500);

  // Clause 77: 30-day renewal alerts
  // Mock time near expiration
  const nearExpiryDate = new Date(new Date(sub.expiresAt).getTime() - 20 * 24 * 3600 * 1000);
  const alerts30 = sm.checkRenewalAlerts(nearExpiryDate);
  assert.equal(alerts30.length, 1);
  assert.equal(alerts30[0].type, 'RENEWAL_REMINDER_30_DAYS');
  assert.ok(alerts30[0].recipients.includes('LOCAL_ADMIN'));
  assert.ok(alerts30[0].recipients.includes('SUPER_ADMIN'));

  // Clause 75: Expired non-renewal alert (super-admin decides, no auto-lock)
  const afterExpiryDate = new Date(new Date(sub.expiresAt).getTime() + 5 * 24 * 3600 * 1000);
  const alertsExpired = sm.checkRenewalAlerts(afterExpiryDate);
  assert.equal(alertsExpired.length, 1);
  assert.equal(alertsExpired[0].type, 'EXPIRED_NON_RENEWAL');
  assert.equal(alertsExpired[0].noAutoLock, true);
  assert.ok(alertsExpired[0].recipients.includes('SUPER_ADMIN'));
});

test('Stage E: 2. Community Branding (Clause 76)', () => {
  const bm = new BrandingManager();

  // Set custom branding
  const b = bm.setBranding('comm-tsfat', {
    name: 'קהילת צפת עיה״ק',
    logoUrl: '/logos/tsfat.png',
    primaryColor: '#0f766e',
    welcomeTitle: 'ברוכים הבאים לש״ס צפת'
  });

  assert.equal(b.communityId, 'comm-tsfat');
  assert.equal(b.name, 'קהילת צפת עיה״ק');
  assert.equal(b.primaryColor, '#0f766e');

  const retrieved = bm.getBranding('comm-tsfat');
  assert.equal(retrieved.welcomeTitle, 'ברוכים הבאים לש״ס צפת');

  // Fallback defaults for unconfigured community
  const defaultBranding = bm.getBranding('comm-default');
  assert.equal(defaultBranding.primaryColor, '#1e3a8a');
  assert.equal(defaultBranding.welcomeTitle, 'חלוקת הש״ס המרכזית');
});

test('Stage E: 3. Support Inquiries, Bug Reports, and Sanitized Technical Diagnostics (Clauses 79, 99)', () => {
  const tm = new TicketManager();

  // Clause 79 & 99: Create bug report with diagnostics
  const ticket = tm.createTicket('user-123', 'comm-tiberias', {
    type: 'BUG',
    subject: 'איטיות בסימון דפים',
    description: 'בעת לחיצה על דף בברכות לוקח כמה שניות להגיב',
    userAgent: 'Mozilla/5.0 Chrome/120',
    platform: 'Linux x86_64',
    technicalDetails: {
      screenResolution: '1920x1080',
      sensitiveKey: 'super-secret-password-123', // Must be sanitized out!
      networkState: 'online'
    }
  });

  assert.ok(ticket.ticketId.startsWith('tkt-'));
  assert.equal(ticket.status, 'OPEN');
  assert.equal(ticket.technicalDetails.platform, 'Linux x86_64');
  assert.equal(ticket.technicalDetails.sensitiveKey, undefined, 'Sensitive keys must be sanitized out per Clause 99');
  assert.equal(ticket.technicalDetails.networkState, 'online');

  // Status updates
  tm.updateTicketStatus(ticket.ticketId, 'IN_PROGRESS', 'החל טיפול של צוות הפיתוח');
  assert.equal(ticket.status, 'IN_PROGRESS');
  assert.equal(ticket.adminNotes.length, 1);

  tm.updateTicketStatus(ticket.ticketId, 'RESOLVED', 'טופל בהצלחה');
  assert.equal(ticket.status, 'RESOLVED');

  const openTickets = tm.listTickets({ status: 'OPEN' });
  assert.equal(openTickets.length, 0);

  const resolvedTickets = tm.listTickets({ status: 'RESOLVED' });
  assert.equal(resolvedTickets.length, 1);
});

test('Stage E: 4. Maintenance Mode Read-Only & Legacy System Safeguards (Clauses 95, 129)', () => {
  const mm = new MaintenanceManager();

  assert.equal(mm.isReadOnly('comm-1'), false);
  assert.doesNotThrow(() => mm.checkMutationAllowed('comm-1'));

  // Community-specific maintenance
  mm.setCommunityMaintenance('comm-1', true, 'עבודות שדרוג בקהילה');
  assert.equal(mm.isReadOnly('comm-1'), true);
  assert.equal(mm.isReadOnly('comm-2'), false);
  assert.throws(() => mm.checkMutationAllowed('comm-1'), /MAINTENANCE_MODE.*עבודות שדרוג/);
  assert.doesNotThrow(() => mm.checkMutationAllowed('comm-2'));

  // System-wide maintenance
  mm.setSystemMaintenance(true, 'שדרוג שרתים כללי');
  assert.equal(mm.isReadOnly('comm-2'), true);
  assert.throws(() => mm.checkMutationAllowed('comm-2'), /MAINTENANCE_MODE.*שדרוג שרתים כללי/);

  // Clause 129: Legacy system status strictly untouched
  const legacy = MaintenanceManager.getLegacySystemStatus();
  assert.equal(legacy.legacyActive, false);
  assert.equal(legacy.legacyTouched, false);
  assert.equal(legacy.status, 'PRESERVED_UNTOUCHED_PER_CLAUSE_129');
});

test('Stage E: 5. Feature Flags per System and Community (Clause 84)', () => {
  const ffm = new FeatureFlagManager();

  ffm.setGlobalFlag('NEW_DASHBOARD', true);
  ffm.setGlobalFlag('EXPERIMENTAL_CHAT', false);

  assert.equal(ffm.isEnabled('NEW_DASHBOARD'), true);
  assert.equal(ffm.isEnabled('EXPERIMENTAL_CHAT'), false);

  // Community override
  ffm.setCommunityFlag('comm-beta', 'EXPERIMENTAL_CHAT', true);
  assert.equal(ffm.isEnabled('EXPERIMENTAL_CHAT', 'comm-beta'), true);
  assert.equal(ffm.isEnabled('EXPERIMENTAL_CHAT', 'comm-standard'), false);
});

test('Stage E: 6. User Account Deletion with Statistical Integrity (Clause 89)', () => {
  const engine = new Engine();
  engine.createCommunity('c1');
  engine.createPeriod('c1', 'p1');
  engine.registerItem('c1', 'p1', 'berakhot', 63);

  engine.createGlobalAccount('user-del', {
    name: 'ישראל ישראלי',
    phone: '0521234567',
    last4: '4567',
    email: 'yisrael@example.invalid'
  });
  engine.addCommunityMembership('c1', 'user-del');

  // Allocate and complete daf
  engine.executeObligationTransaction({
    actorId: 'user-del',
    communityId: 'c1',
    periodId: 'p1',
    itemId: 'berakhot',
    requestedCycle: 1,
    idempotencyKey: 'idem-del-1'
  });
  engine.updateProgress('c1', 'p1', 'berakhot', 1, 'user-del', { from: 1, to: 3, marked: true, revision: 0 });

  // Before deletion stats
  const statsBefore = engine.publicStats('c1', 'p1');
  assert.equal(statsBefore.commitments, 1);
  assert.equal(statsBefore.learnedUnits, 3);

  // Perform GDPR / Clause 89 Anonymization
  const res = AccountLifecycle.anonymizeUserAccount(engine, 'user-del');
  assert.equal(res.success, true);
  assert.equal(res.statisticalIntegrityPreserved, true);
  assert.equal(res.anonymizedAccount.phone, '0000000000');
  assert.equal(res.anonymizedAccount.last4, '0000');
  assert.ok(res.anonymizedAccount.isAnonymized);
  assert.ok(res.anonymizedAccount.name.includes('משתמש שהוסר'));

  // Statistical integrity preserved!
  const statsAfter = engine.publicStats('c1', 'p1');
  assert.equal(statsAfter.commitments, 1);
  assert.equal(statsAfter.learnedUnits, 3);
});

test('Stage E: 7. Super-Admin Full Data Export (Clause 83)', () => {
  const engine = new Engine();
  engine.createCommunity('c1');
  engine.createPeriod('c1', 'p1');
  const auth = new Auth();

  const exported = SuperAdminExporter.exportAllData(engine, auth, { notes: 'full-backup' });
  assert.equal(exported.version, '14.0.0-stage-e');
  assert.ok(exported.exportTimestamp);
  assert.deepEqual(exported.communities, ['c1']);
  assert.ok(exported.engineSnapshot);
  assert.ok(exported.authSnapshot);
  assert.equal(exported.extra.notes, 'full-backup');
});

test('Stage E: 8. SLA Reminders: Cancellations and Permanent Email Failures (Clauses 93, 96)', () => {
  const engine = new Engine();
  engine.createCommunity('c1');
  engine.createPeriod('c1', 'p1');
  engine.registerItem('c1', 'p1', 'berakhot', 63);
  engine.createGlobalAccount('user-sla', { name: 'לומד', phone: '0501111111', last4: '1111', email: 'sla@test.invalid' });
  engine.addCommunityMembership('c1', 'user-sla');
  engine.executeObligationTransaction({
    actorId: 'user-sla',
    communityId: 'c1',
    periodId: 'p1',
    itemId: 'berakhot',
    requestedCycle: 1,
    idempotencyKey: 'idem-sla-1'
  });

  // Request cancel
  engine.requestCancel('c1', 'p1', 'berakhot', 1, 'user-sla');

  const recordKey = JSON.stringify(['c1', 'p1', 'berakhot', 1]);
  const overrideDates = new Map();

  // Simulate 4 days elapsed -> Local admin reminder
  overrideDates.set(recordKey, new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString());
  const alerts4 = SlaMonitor.checkPendingCancellations(engine, new Date(), overrideDates);
  assert.equal(alerts4.length, 1);
  assert.equal(alerts4[0].severity, 'LOCAL_ADMIN_REMINDER');
  assert.equal(alerts4[0].recipient, 'LOCAL_ADMIN');

  // Simulate 8 days elapsed -> Super admin alert
  overrideDates.set(recordKey, new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString());
  const alerts8 = SlaMonitor.checkPendingCancellations(engine, new Date(), overrideDates);
  assert.equal(alerts8.length, 1);
  assert.equal(alerts8[0].severity, 'SUPER_ADMIN_ALERT');
  assert.equal(alerts8[0].recipient, 'SUPER_ADMIN');

  // Clause 96: Permanent email failure
  const emailFailures = new Map();
  const bounceNotice = SlaMonitor.recordEmailFailure(emailFailures, 'bounced@test.invalid');
  assert.ok(bounceNotice.personalAreaAlert.includes('אינה מקבלת הודעות'));
  assert.ok(bounceNotice.adminAlert.includes('כשל דיוור קבוע'));
  assert.equal(emailFailures.get('bounced@test.invalid').status, 'PERMANENT_FAILURE');
});

test('Stage E: 9. 15 Conditional Extensions Verification (Extensions 1-15)', () => {
  // Ext 1: calculatePace
  const pace = calculatePace(100, 20, new Date(Date.now() + 10 * 24 * 3600 * 1000));
  assert.equal(pace.remainingUnits, 80);
  assert.equal(pace.dailyPaceRequired, 8);

  // Ext 2: getAdaptiveWeeklyTarget
  const adaptive = getAdaptiveWeeklyTarget(63, 13, 2, 6);
  assert.equal(adaptive.remainingUnits, 50);
  assert.equal(adaptive.remainingWeeks, 5);
  assert.equal(adaptive.targetThisWeek, 10);

  // Ext 3: aggregateChartData
  const charts = aggregateChartData([
    { timestamp: '2026-12-01T10:00:00Z', unitsCount: 5 },
    { timestamp: '2026-12-01T12:00:00Z', unitsCount: 3 }
  ]);
  assert.ok(charts.weeklySeries.length >= 1);
  assert.ok(charts.monthlySeries.length >= 1);

  // Ext 4: projectCompletionDate
  const projection = projectCompletionDate(60, 20, 2, new Date('2026-12-01'));
  assert.equal(projection.daysNeeded, 20);
  assert.equal(projection.projectedDate, '2026-12-21');

  // Ext 5: AdminAnnouncements
  const announcements = new AdminAnnouncements();
  const ann = announcements.publish('c1', 'מסיבת סיום', 'מסיבת סיום ביום ראשון');
  assert.equal(announcements.getActive('c1').length, 1);
  announcements.dismiss(ann.id);
  assert.equal(announcements.getActive('c1').length, 0);

  // Ext 6: evaluateAchievements
  const ach = evaluateAchievements(35, 63, 1);
  assert.equal(ach.totalBadgesCount, 3); // FIRST_DAF, HALFWAY, SIYUM_MESECHTA
  assert.ok(ach.earnedBadges.some(b => b.id === 'SIYUM_MESECHTA'));

  // Ext 7: recommendNextTractate
  const rec = recommendNextTractate([
    { item: 'bava_metzia', units: 118 },
    { item: 'makkot', units: 23 }
  ], { preferShort: true });
  assert.equal(rec.item, 'makkot');

  // Ext 8: generateCommunityQrPayload
  const qr = generateCommunityQrPayload('tiberias-shas');
  assert.ok(qr.qrPayload.includes('SHAS_JOIN:tiberias-shas'));

  // Ext 9: generatePwaManifest
  const manifest = generatePwaManifest('ש״ס טבריה');
  assert.equal(manifest.name, 'ש״ס טבריה');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.dir, 'rtl');

  // Ext 10: generateCrossCommunityDashboard
  const dash = generateCrossCommunityDashboard([
    { communityId: 'c1', name: 'קהילה א', totalUnits: 100, learnedUnits: 50, participantsCount: 20 }
  ]);
  assert.equal(dash[0].completionPct, 50);

  // Ext 11: generateAdminTasksQueue
  const tasksQueue = generateAdminTasksQueue(new Engine(), [
    { severity: 'SUPER_ADMIN_ALERT', communityId: 'c1', message: 'SLA' }
  ]);
  assert.equal(tasksQueue.length, 1);
  assert.equal(tasksQueue[0].priority, 'HIGH');

  // Ext 12: AuditRollback
  const audit = new AuditRollback();
  const logEntry = audit.recordAction('STATUS_CHANGE', 'admin-1', { status: 'OLD' }, { status: 'NEW' }, 'test');
  const rollbackRes = audit.rollback(logEntry.id);
  assert.equal(rollbackRes.success, true);
  assert.deepEqual(rollbackRes.restoredState, { status: 'OLD' });

  // Ext 13: renderInAppWeeklyReportHtml
  const html = renderInAppWeeklyReportHtml({
    communityId: 'c1',
    periodId: 'p1',
    participantsCount: 50,
    learnedUnits: 250,
    completionPct: 65.5
  });
  assert.ok(html.includes('דוח התקדמות שבועי'));
  assert.ok(html.includes('65.5%'));

  // Ext 14: UsageAnalytics
  const usage = new UsageAnalytics();
  usage.recordLogin('user-1', 'c1', 'PHONE_LAST4');
  usage.recordLogin('user-2', 'c1', 'TOKEN_LINK');
  const stats = usage.getStats('c1');
  assert.equal(stats.totalLogins, 2);
  assert.equal(stats.loginsByMethod.PHONE_LAST4, 1);
  assert.equal(stats.loginsByMethod.TOKEN_LINK, 1);

  // Ext 15: checkSystemHealth
  const health = checkSystemHealth(new Engine(), new Auth(), new Outbox());
  assert.equal(health.overallStatus, 'HEALTHY');
  assert.equal(health.checks.length, 4);
});

test('Stage E: 10. Checkpoint persistence with extensions metadata', () => {
  const engine = new Engine();
  engine.createCommunity('c-chk');
  engine.createPeriod('c-chk', 'p-chk');
  const auth = new Auth();
  const sm = new SubscriptionManager();
  sm.initSubscription('c-chk', { annualPrice: 1800 });

  const tempPath = require('node:path').join(require('node:os').tmpdir(), 'checkpoint-stage-e-test.json');
  checkpoint.save(engine, tempPath, auth, {
    meta: {
      subscriptions: sm.snapshot(),
      version: '14.0.0-stage-e'
    }
  });

  const loaded = checkpoint.load(tempPath);
  assert.ok(loaded.engine);
  assert.ok(loaded.auth);
  assert.ok(loaded.meta);
  assert.equal(loaded.meta.version, '14.0.0-stage-e');

  const restoredSm = SubscriptionManager.restore(loaded.meta.subscriptions);
  assert.equal(restoredSm.getSubscription('c-chk').annualPrice, 1800);
});
