const test = require('node:test');
const assert = require('node:assert/strict');
const { isReportSchedulingTime, processOutboxWorker } = require('./reports.cjs');
const { Outbox } = require('./outbox.cjs');

test('Reports Scheduler: Season auto-detection for summer (Thursday) and winter (Motzei Shabbat 21:00)', () => {
  // Winter date: Dec 12, 2026 is Saturday
  // 21:30 Jerusalem time (19:30 UTC)
  const winterSaturdayNight = new Date('2026-12-12T19:30:00Z');
  assert.equal(isReportSchedulingTime(winterSaturdayNight), true, 'Winter Motzei Shabbat after 21:00 must be permitted');

  // Winter Thursday evening (not permitted in winter)
  const winterThursday = new Date('2026-12-10T18:00:00Z');
  assert.equal(isReportSchedulingTime(winterThursday), false, 'Winter Thursday must NOT be permitted');

  // Summer date: July 16, 2026 is Thursday
  // 20:00 Jerusalem time (17:00 UTC)
  const summerThursday = new Date('2026-07-16T17:00:00Z');
  assert.equal(isReportSchedulingTime(summerThursday), true, 'Summer Thursday evening must be permitted via auto-detection');

  // Summer Saturday night (not permitted in summer)
  const summerSaturday = new Date('2026-07-18T19:00:00Z');
  assert.equal(isReportSchedulingTime(summerSaturday), false, 'Summer Saturday night must NOT be permitted');
});

test('Reports Outbox: Live Quota Headroom Protection and atomic onMessageDelivered', async () => {
  const outbox = new Outbox();
  outbox.enqueue({
    to: 'test@example.invalid',
    subject: 'Report',
    htmlContent: '<p>Report</p>',
    type: 'PERSONAL_REPORT',
    category: 'REPORT'
  });

  // 1. Live transport with custom getQuotaStatus reporting remaining <= headroom
  const liveTransportWithQuota = async (msg) => ({ messageId: 'msg-1' });
  liveTransportWithQuota.getQuotaStatus = () => ({
    isExceeded: false,
    remaining: 15 // Under the default 20 headroom limit!
  });

  const workerRes = await processOutboxWorker({
    outbox,
    transport: liveTransportWithQuota,
    limit: 10,
    quotaHeadroom: 20
  });

  assert.equal(workerRes.paused, true, 'Worker must pause due to live transport quota headroom');
  assert.equal(workerRes.reason, 'QUOTA_HEADROOM_PROTECTION');
  assert.equal(outbox.getPendingMessages().length, 1, 'Message remains pending');

  // 2. Transport with sufficient quota and atomic onMessageDelivered verification
  liveTransportWithQuota.getQuotaStatus = () => ({
    isExceeded: false,
    remaining: 100
  });

  const deliveredEvents = [];
  const workerRes2 = await processOutboxWorker({
    outbox,
    transport: liveTransportWithQuota,
    limit: 10,
    onMessageDelivered: async (msg) => {
      deliveredEvents.push({ id: msg.id, status: msg.status });
    }
  });

  assert.equal(workerRes2.processed, 1, 'Message delivered successfully');
  assert.equal(deliveredEvents.length, 1, 'onMessageDelivered called synchronously upon delivery');
  assert.equal(deliveredEvents[0].status, 'DELIVERED', 'Status was DELIVERED when hook called');
  assert.equal(outbox.getPendingMessages().length, 0, 'No pending messages left');
});

test("Reports Outbox: Post-delivery CAS failure moves to UNCERTAIN without auto-retry", async () => {
  const outbox = new Outbox();
  const enq = outbox.enqueue({
    to: "rabbi@example.invalid",
    subject: "Personal Progress",
    htmlContent: "<p>Progress</p>",
    type: "PERSONAL_REPORT",
    category: "REPORT"
  });

  let externalSendCount = 0;
  const mockTransport = async (msg) => {
    externalSendCount++;
    return { messageId: "ext-12345" };
  };
  mockTransport.getQuotaStatus = () => ({ isExceeded: false, remaining: 100, isUnknown: false });

  // CAS failure after external send succeeds!
  const res = await processOutboxWorker({
    outbox,
    transport: mockTransport,
    limit: 10,
    onMessageDelivered: async (msg) => {
      throw new Error("FIREBASE_CAS_WRITE_TIMEOUT");
    }
  });

  assert.equal(externalSendCount, 1, "Message was sent via provider");
  const msg = outbox.getMessage(enq.messageId);
  assert.equal(msg.status, "UNCERTAIN", "Must transition to UNCERTAIN to prevent duplicate email send");
  assert.equal(outbox.getPendingMessages().length, 0, "Must NOT remain in PENDING");
  assert.match(msg.lastError, /POST_DELIVERY_CAS_FAILED/, "Error should reflect post-delivery CAS failure");

  // Subsequent worker run must NOT re-send uncertain message
  const res2 = await processOutboxWorker({
    outbox,
    transport: mockTransport,
    limit: 10
  });
  assert.equal(externalSendCount, 1, "Must NOT re-send uncertain message");
  assert.equal(res2.processed, 0, "Processed count is 0");
});

test("Reports Outbox: Concurrent multi-process CAS protection prevents duplicate delivery", async () => {
  const outbox = new Outbox();
  const enq = outbox.enqueue({
    to: "dual-learner@example.invalid",
    subject: "Shas Summary",
    htmlContent: "<p>Summary</p>",
    type: "WEEKLY_SUMMARY",
    category: "REPORT"
  });

  let sendInvocations = 0;
  const slowTransport = async (msg) => {
    sendInvocations++;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { messageId: "slow-send-" + sendInvocations };
  };
  slowTransport.getQuotaStatus = () => ({ isExceeded: false, remaining: 100, isUnknown: false });

  // Simulate two concurrent worker processes trying to process the same outbox
  const [proc1, proc2] = await Promise.all([
    processOutboxWorker({ outbox, transport: slowTransport, limit: 1 }),
    processOutboxWorker({ outbox, transport: slowTransport, limit: 1 })
  ]);

  assert.equal(sendInvocations, 1, "Strictly exactly 1 send call across concurrent processes");
  const msg = outbox.getMessage(enq.messageId);
  assert.equal(msg.status, "DELIVERED", "Message ends in DELIVERED state");
});

test("Deploy Server: createBrevoTransport has built-in getQuotaStatus and fail-closed", async () => {
  const { createBrevoTransport } = require("./deploy-server.cjs");

  // 1. Missing API key fails closed
  const noKeyTransport = createBrevoTransport("");
  const quotaNoKey = noKeyTransport.getQuotaStatus();
  assert.equal(quotaNoKey.isUnknown, true, "Missing API key must report unknown quota");
  assert.equal(quotaNoKey.isExceeded, true, "Missing API key must report exceeded to fail closed");

  // 2. Valid transport with custom quota file
  const tmpQuotaFile = require("node:path").join(require("node:os").tmpdir(), "test-brevo-quota-" + Date.now() + ".json");
  const validTransport = createBrevoTransport("dummy-api-key-12345", undefined, {
    quotaLimit: 300,
    quotaHeadroom: 20,
    quotaFilePath: tmpQuotaFile
  });

  const initialStatus = validTransport.getQuotaStatus();
  assert.equal(initialStatus.isUnknown, false);
  assert.equal(initialStatus.limit, 300);
  assert.equal(initialStatus.sentToday, 0);
  assert.equal(initialStatus.remaining, 300);

  // Clean up
  try { fs.unlinkSync(tmpQuotaFile); } catch {}
});
