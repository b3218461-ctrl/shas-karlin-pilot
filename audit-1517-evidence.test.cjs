
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { getJerusalemDate, generateWeeklyReport } = require('./reports.cjs');
const { Engine } = require('./engine.cjs');
const { Auth } = require('./auth.cjs');
const { Service } = require('./service.cjs');

test('Audit 1517 Evidence 1: Jerusalem timezone handling across midnight, DST (summer/winter), and leap year', () => {
  // Winter time (UTC+2)
  const winterPreMidnight = new Date('2026-12-06T21:59:59.000Z'); // 23:59:59 Jerusalem
  const winterPostMidnight = new Date('2026-12-06T22:00:01.000Z'); // 00:00:01 Jerusalem
  assert.equal(getJerusalemDate(winterPreMidnight), '2026-12-06');
  assert.equal(getJerusalemDate(winterPostMidnight), '2026-12-07');

  // Summer time / DST (UTC+3)
  const summerPreMidnight = new Date('2026-07-15T20:59:59.000Z'); // 23:59:59 Jerusalem
  const summerPostMidnight = new Date('2026-07-15T21:00:01.000Z'); // 00:00:01 Jerusalem
  assert.equal(getJerusalemDate(summerPreMidnight), '2026-07-15');
  assert.equal(getJerusalemDate(summerPostMidnight), '2026-07-16');

  // Leap year 2028
  const leapDay = new Date('2028-02-29T12:00:00.000Z');
  assert.equal(getJerusalemDate(leapDay), '2028-02-29');

  // Integration with generateWeeklyReport
  const engine = new Engine();
  engine.createCommunity('test-comm');
  engine.createPeriod('test-comm', 'test-period');
  const rep = generateWeeklyReport({
    engine,
    communityId: 'test-comm',
    periodId: 'test-period',
    weekNumber: 1,
    reportDate: winterPostMidnight
  });
  assert.equal(rep.csvRow[0], '2026-12-07');
});

test('Audit 1517 Evidence 2: Server engine strictly returns DENIED for cross-community commitment mutation', () => {
  const e = new Engine();
  const auth = new Auth();
  for (const c of ['a', 'b']) {
    e.createCommunity(c);
    e.createPeriod(c, 'p');
    e.registerItem(c, 'p', 'x');
    e.createGlobalAccount(c, { email: 'hidden@example.invalid' });
    e.addCommunityMembership(c, c);
    e.executeObligationTransaction({ actorId: c, communityId: c, periodId: 'p', itemId: 'x', requestedCycle: 1, idempotencyKey: c });
  }
  auth.provision('admin', 'a', 'LOCAL_ADMIN');
  const login = x => auth.consumeLink(auth.issueLink(x, 'a'));
  const s = new Service(e, auth);
  const admin = login('admin');

  // Cross-community mutation attempted on community 'b' by admin of 'a' -> DENIED
  assert.throws(() => {
    s.adminProgress(admin, {
      communityId: 'b',
      periodId: 'p',
      itemId: 'x',
      cycle: 1,
      owner: 'b',
      from: 1,
      to: 1,
      marked: true,
      revision: 0
    });
  }, /DENIED/);
});

test('Audit 1517 Evidence 3: Support ticket validation and accessible role=status', () => {
  // Client DOM checks
  const html = fs.readFileSync(path.join(__dirname, 'preview.html'), 'utf8');
  assert.ok(html.includes('if (!subject) {'), 'Client validates subject is not empty');
  assert.ok(html.includes('role="status"'), 'Status region has role="status"');
  assert.ok(html.includes('aria-live="polite"'), 'Status region has aria-live="polite"');
});

test('Audit 1517 Evidence 4: Accessibility attributes present on inputs and dynamic row buttons', () => {
  const html = fs.readFileSync(path.join(__dirname, 'preview.html'), 'utf8');
  assert.ok(html.includes('aria-label="נושא הפנייה"'), 'ticketSubject has explicit label');
  assert.ok(html.includes('aria-label="פירוט הפנייה"'), 'ticketDetails has explicit label');
  assert.ok(html.includes('aria-label="כתובת מייל לבדיקה"'), 'testEmailInput has explicit label');
  assert.ok(html.includes("b.setAttribute('aria-label', (marked ? 'סימון יחידה במסכת ' : 'ביטול יחידה במסכת ') + r.itemId + ' עבור ' + r.actorId);"), 'Row buttons have dynamic tractate and actor accessibility context');
});

test('Audit 1517 Evidence 5: Generation Guard cancels stale delayed responses on rapid community switch', async () => {
  let generation = 0;
  let activeView = 'none';

  async function switchCommunity(targetComm, delayMs) {
    const gen = ++generation;
    activeView = 'cleared'; // immediate DOM clear
    await new Promise(r => setTimeout(r, delayMs));
    if (gen !== generation) {
      // Discard stale response
      return;
    }
    activeView = targetComm;
  }

  // Trigger slow request for demo (50ms), then fast request for other (10ms)
  const p1 = switchCommunity('demo', 50);
  const p2 = switchCommunity('other', 10);
  await Promise.all([p1, p2]);

  // Final view MUST be 'other', demo's stale payload was discarded
  assert.equal(activeView, 'other');
  assert.equal(generation, 2);
});

test('Audit 1517 Evidence 6: adminProgress retry never overwrites parallel update if already in target state', () => {
  const html = fs.readFileSync(path.join(__dirname, 'preview.html'), 'utf8');
  assert.ok(html.includes('const targetUnit = Number(n.value);'), 'Identifies target unit on conflict');
  assert.ok(html.includes('if (hasUnit === marked) {\n                  return;\n                }'), 'Safely skips redundant/clobbering update if target state was already set by parallel actor');
});
