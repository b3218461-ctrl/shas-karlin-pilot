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
