// בדיקות לחמשת התיקונים: מצב לכל מחזור, כניסת גבאי, פניות, מיילים מיידיים ומעבר מחזור. הדואר מדומה.
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.SHAS_OPEN_ACCESS = '1';
const v = require('./preview.cjs');
const reports = require('./reports.cjs');
const { Outbox } = require('./outbox.cjs');

const C = 'green-park', P = 'green-park';
let base, server, sent = [], failWith = null, syncFail = null;
const realHoliday = reports.isShabbatOrHoliday;
const settle = () => new Promise(r => setTimeout(r, 40));

function person(id, n, role = 'MEMBER', adminPassword) {
  const profile = { name: 'לומד ' + n, phone: '05200000' + String(n).padStart(2, '0'), last4: '1111', email: `u${n}@example.invalid` };
  v.getEngine().createGlobalAccount(id, profile);
  v.getEngine().addCommunityMembership(C, id);
  v.getAuth().provision(id, C, role, true, { ...profile, profile, adminPassword });
}
async function loginAs(id) {
  let cookie = '';
  const call = async (action, input = {}) => {
    const r = await fetch(base + '/api', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ action, input: { communityId: C, periodId: P, ...input } }) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return r.json();
  };
  if (id) { const r = await call('login', { token: v.getAuth().issueLink(id, C) }); assert.equal(r.ok, true, JSON.stringify(r)); }
  return call;
}
const take = (call, itemId, requestedCycle, key) => call('create', { itemId, requestedCycle, idempotencyKey: key });

test.before(async () => {
  reports.isShabbatOrHoliday = () => false;
  v.setMailTransport(async m => { if (failWith) throw Error(failWith); sent.push(m); return { messageId: 'x' }; });
  server = v.createServer({ openAccess: true, onMutationSync: async () => { if (syncFail) throw Error(syncFail); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  person('u1', 1); person('u2', 2); person('u3', 3); person('g1', 9, 'LOCAL_ADMIN', 'local-test-only');
});
test.after(() => { reports.isShabbatOrHoliday = realHoliday; v.setMailTransport(null); server.close(); });
test.beforeEach(() => { sent = []; failWith = null; syncFail = null; });

test('אישור התחייבות נשלח פעם אחת, וכל מחזור נספר לבד', async () => {
  const [a, b, c] = [await loginAs('u1'), await loginAs('u2'), await loginAs('u3')];
  assert.equal((await take(a, 'תענית', 1, 'k1')).data.success, true);
  await take(a, 'תענית', 1, 'k1');
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'u1@example.invalid');
  assert.ok(sent[0].htmlContent.includes('מסכת תענית') && sent[0].htmlContent.includes('דפים'));
  assert.ok(!sent[0].htmlContent.includes('1111'), 'ארבע הספרות לא מופיעות במייל');
  await take(b, 'תענית', 2, 'k2'); await take(c, 'תענית', 3, 'k3');
  const { data } = await (await loginAs())('stats');
  assert.deepEqual(data.byCycle.map(x => [x.cycle, x.assigned]), [[1, 1], [2, 1], [3, 1]]);
});

test('ביטול מזיז את כל המחזורים הבאים, וכל לומד והגבאי מקבלים מייל', async () => {
  const a = await loginAs('u1'), g = await loginAs('g1');
  assert.equal((await g('status')).data.adminPending, true);
  assert.equal((await g('adminVerify', { password: 'local-test-only' })).ok, true);
  const st = (await g('status')).data;
  assert.equal(st.admin, true); assert.equal(st.adminPending, undefined);
  const own = (await a('list')).data.find(x => x.itemId === 'תענית');
  await a('cancel', { itemId: 'תענית', cycle: 1, revision: own.revision });
  sent = [];
  const r = await g('approve', { itemId: 'תענית', cycle: 1, owner: 'u1' });
  assert.equal(r.ok, true, JSON.stringify(r));
  await settle();
  assert.deepEqual(sent.map(m => m.to).sort(), ['u2@example.invalid', 'u3@example.invalid', 'u9@example.invalid', 'u9@example.invalid']);
  assert.ok(sent.find(m => m.to.startsWith('u3')).htmlContent.includes('ממחזור 3 למחזור 2'));
});

test('סיום שולח מזל טוב, ובסדר זרעים הניסוח הוא סדר ולא מסכת', async () => {
  const a = await loginAs('u1');
  await take(a, 'סדר זרעים', 1, 'z1');
  await settle();
  assert.ok(sent[0].subject.includes('סדר זרעים') && !sent[0].subject.includes('מסכת'));
  let own = (await a('list')).data.find(x => x.itemId === 'סדר זרעים');
  own = (await a('progress', { itemId: 'סדר זרעים', cycle: 1, revision: own.revision, from: 1, to: v.getItems()['סדר זרעים'], marked: true })).data;
  sent = [];
  const r = await a('complete', { itemId: 'סדר זרעים', cycle: 1, revision: own.revision });
  assert.equal(r.ok, true, JSON.stringify(r));
  await settle();
  assert.equal(sent.length, 1);
  assert.ok(sent[0].subject.includes('מזל טוב'));
});

test('תקלה במייל לא פוגעת ברישום, והמייל יוצא בפעולה הבאה', async () => {
  const a = await loginAs('u2'); failWith = 'BREVO_SEND_FAILED_500';
  assert.equal((await take(a, 'מגילה', 1, 'm1')).data.success, true);
  await settle(); assert.equal(sent.length, 0);
  failWith = null;
  await take(a, 'מכות', 1, 'm2'); await settle();
  assert.equal(sent.length, 2);
});

test('פעולה שלא נשמרה בענן לא שולחת מייל', async () => {
  const a = await loginAs('u3'); syncFail = '412';
  assert.equal((await take(a, 'הוריות', 1, 'h1')).ok, false);
  await settle(); assert.equal(sent.length, 0);
  syncFail = null;
  await take(a, 'הוריות', 1, 'h1'); await settle();
  assert.equal(sent.length, 1);
});

test('בשבת ובחג המייל ממתין, ותזכורות שבועיות לא נשלחות יחד איתו', async () => {
  const a = await loginAs('u3');
  reports.isShabbatOrHoliday = () => true;
  await take(a, 'תמיד', 1, 't1'); await settle(); assert.equal(sent.length, 0);
  reports.isShabbatOrHoliday = () => false;
  v.getOutbox().enqueue({ to: 'u3@example.invalid', subject: 'שבועי', htmlContent: 'x', type: 'PERSONAL_WEEKLY_REPORT', category: 'REPORTS' });
  await a('logout'); await settle();
  assert.equal(sent.length, 1); assert.ok(sent[0].subject.includes('תמיד'));
});

test('מי שביקש להפסיק מיילים לא מקבל אישורים', async () => {
  const a = await loginAs('u2');
  await a('unsubscribe', { account: 'u2' });
  await take(a, 'ערכין', 1, 'e1'); await settle();
  assert.equal(sent.length, 0);
});

test('פנייה בלי כניסה: דורשת טלפון, מוגבלת, ורק הגבאי רואה', async () => {
  const x = await loginAs(), u = await loginAs('u1'), g = await loginAs('g1');
  await g('adminVerify', { password: 'local-test-only' });
  assert.equal((await x('ticketSubmit', { subject: 'שאלה' })).error, 'INVALID_PHONE');
  assert.equal((await x('ticketSubmit', { subject: 'א'.repeat(121), phone: '0520000050' })).error, 'TICKET_TOO_LONG');
  assert.equal((await x('ticketSubmit', { subject: 'שאלה', phone: '0520000050', communityId: 'no-such' })).ok, false);
  assert.equal((await x('ticketSubmit', { subject: 'שאלה', details: 'פרטים', name: 'אורח', phone: '0520000050' })).ok, true);
  assert.equal((await u('ticketSubmit', { subject: 'מלומד' })).ok, true);
  for (const c of [x, u]) assert.equal((await c('adminListTickets')).ok, false);
  const list = (await g('adminListTickets')).data;
  assert.deepEqual(list.map(t => [t.subject, t.name, t.phone]), [['שאלה', 'אורח', '0520000050'], ['מלומד', 'לומד 1', '0520000001']]);
  assert.equal((await u('adminResolveTicket', { ticketId: list[0].ticketId })).ok, false);
  assert.equal((await g('adminResolveTicket', { ticketId: list[0].ticketId })).ok, true);
  assert.equal((await g('adminListTickets')).data[0].status, 'RESOLVED');
  for (let i = 0; i < 4; i++) await u('ticketSubmit', { subject: 'עוד' });
  assert.equal((await u('ticketSubmit', { subject: 'עוד' })).error, 'TICKET_LIMIT');
});

test('אקסל עם שמות וגיבוי שיורד: רק לגבאי, בלי 4 ספרות וסודות', async () => {
  const u = await loginAs('u1'), g = await loginAs('g1');
  for (const c of [await loginAs(), u, g]) assert.equal((await c('adminExportFull', { kind: 'backup' })).ok, false);
  await g('adminVerify', { password: 'local-test-only' });
  const { rows } = (await g('adminExportFull', { kind: 'excel' })).data;
  assert.ok(rows.length && rows.every(r => r.name.startsWith('לומד ') && r.total > 0 && !('participantId' in r)));
  const res = await g('adminExportFull', { kind: 'backup' }), text = JSON.stringify(res);
  assert.equal(res.data.participants.length, 4);
  assert.equal(res.data.commitments.length, rows.length);
  assert.ok(Array.isArray(res.data.commitments[0].progress));
  for (const bad of ['last4', '1111', 'assword', 'token', 'session']) assert.ok(!text.includes(bad), bad);
  const file = require('node:path').join(__dirname, 'should-not-exist.json');
  const old = await g('adminCreateBackup', { backupPath: file });
  assert.equal(require('node:fs').existsSync(file), false);
  require('node:fs').unlinkSync(old.data.backupPath);
});

test('גבאי מסיים מסכת במקום לומד, ורק כשהכול סומן', async () => {
  const u = await loginAs('u1'), g = await loginAs('g1');
  await g('adminVerify', { password: 'local-test-only' });
  await take(u, 'קינים', 1, 'q1');
  let r = (await g('adminList')).data.find(x => x.itemId === 'קינים');
  const q = { itemId: 'קינים', cycle: 1, owner: 'u1' };
  assert.equal((await u('adminComplete', { ...q, revision: r.revision })).ok, false);
  assert.equal((await g('adminComplete', { ...q, revision: r.revision })).error, 'INCOMPLETE');
  r = (await g('adminProgress', { ...q, revision: r.revision, from: 1, to: v.getItems()['קינים'], marked: true })).data;
  await settle(); sent = [];
  assert.equal((await g('adminComplete', { ...q, revision: r.revision })).data.status, 'COMPLETED');
  await settle();
  assert.deepEqual(sent.map(m => m.to), ['u1@example.invalid']);
});

test('דוגמאות מיילים נשלחות רק לגבאי עצמו, ולא שוב תוך 10 דקות', async () => {
  const u = await loginAs('u1'), g = await loginAs('g1');
  assert.equal((await u('adminSendSamples')).ok, false);
  await g('adminVerify', { password: 'local-test-only' });
  sent = [];
  assert.equal((await g('adminSendSamples')).data.count, 6);
  await settle();
  assert.equal(sent.length, 6);
  assert.ok(sent.every(m => m.to === 'u9@example.invalid' && m.subject.startsWith('דוגמה: ') && m.htmlContent.includes('dir="rtl"')));
  assert.equal((await g('adminSendSamples')).error, 'SAMPLES_LIMIT');
});

test('הודעה שנתפסה לשליחה לא נשלחת שוב אחרי הפעלה מחדש', () => {
  const o = new Outbox();
  reports.sendImmediateNotification({ outbox: o, to: 'a@example.invalid', type: 'COMPLETION_MILESTONE', payload: { tractateName: 'ברכות' } });
  assert.equal(o.claimNotifications().length, 1);
  assert.equal(Outbox.restore(JSON.parse(JSON.stringify(o.snapshot()))).claimNotifications().length, 0);
});

test('מחשבון שבועי: מדלג על חגים, פורים וכל חודש אב', () => {
  const { studyWeeks, weeklyPaceText } = require('./reports.cjs');
  const w = d => studyWeeks(new Date(d + 'T10:00:00Z'));
  assert.deepEqual([w('2027-07-25').weeks - w('2027-09-05').weeks, w('2027-07-25').rest - w('2027-09-05').rest], [1, 5], 'חודש אב לא נספר');
  assert.equal(w('2027-03-21').weeks, w('2027-03-28').weeks, 'שבוע פורים לא נספר');
  assert.equal(w('2027-02-21').weeks, w('2027-02-28').weeks + 1, 'פורים קטן כן נספר');
  assert.equal(w('2027-04-18').weeks, w('2027-05-02').weeks, 'פסח וחול המועד לא נספרים');
  assert.equal(w('2027-12-18').weeks, 1);
  assert.equal(w('2027-12-19'), null);
  assert.equal(weeklyPaceText('ברכות', 63, { weeks: 40 }), '2 דפים בשבוע');
  assert.equal(weeklyPaceText('סדר זרעים', 5, { weeks: 40 }), 'פרק אחד בשבוע');
  assert.equal(weeklyPaceText('ברכות', 0, { weeks: 40 }), '');
});

test('המייל השבועי כולל קצב ותמונת מצב קהילתית, בלי שמות של אחרים', () => {
  const { generatePersonalProgressReport } = require('./reports.cjs');
  const mine = { itemId: 'ברכות', cycleNumber: 1, status: 'COMMITTED', progress: [1], actorId: 'me' };
  const make = other => generatePersonalProgressReport({ communityId: 'c', periodId: 'p', participantId: 'me', participantName: 'אני', participantEmail: 'a@example.invalid', baseUrl: 'https://x.example.invalid', now: new Date('2027-01-02T19:00:00Z'),
    engine: { listOwn: () => [mine], publicStats: () => ({ itemCount: 46 }), adminList: () => [mine, other] } }).htmlContent;
  const a = make({ itemId: 'תענית', cycleNumber: 1, status: 'COMPLETED', progress: [1, 2], actorId: 'secret-person' });
  assert.ok(a.includes('כדי לסיים ברוגע') && a.includes('2 מתוך 46') && a.includes('הדרן עלך') && a.includes('מסכת תענית'));
  assert.ok(!a.includes('secret-person'));
  const v2 = require('./reports.cjs').communitySummary({ adminList: () => [{ ...mine, status: 'COMPLETED' }], publicStats: () => ({ itemCount: 46 }) }, 'c', 'p', () => 'החפץ בעילום שם');
  assert.equal(v2.completed[0].name, 'החפץ בעילום שם');
  const b = make({ itemId: 'תענית', cycleNumber: 1, status: 'COMMITTED', progress: [], actorId: 'z' });
  assert.ok(!b.includes('הושלמו'), 'בלי סיומים לא מציגים אפס');
});

test('שמות המסיימים מופיעים, ומי שביקש עילום שם לא דולף לא לאתר ולא למייל', async () => {
  const g = await loginAs('g1');
  await g('adminVerify', { password: 'local-test-only' });
  const add = (id, name, anonymous) => { const e = v.getEngine(); e.createGlobalAccount(id, { name, phone: '0529999999', email: id + '@example.invalid', anonymous }); e.addCommunityMembership('green-park', id); };
  assert.equal(typeof v.getEngine, 'function');
  add('open1', 'פלוני הגלוי', false); add('hide1', 'אלמוני הנסתר', true);
  const e = v.getEngine();
  for (const [id, itemId] of [['open1', 'מכות'], ['hide1', 'הוריות']]) {
    const cycle = e.findFirstFreeCycle('green-park', 'green-park', itemId);
    e.createObligation?.({ actorId: id, communityId: 'green-park', periodId: 'green-park', itemId, requestedCycle: cycle, idempotencyKey: 'fin-' + id }) ?? e.executeObligationTransaction({ actorId: id, communityId: 'green-park', periodId: 'green-park', itemId, requestedCycle: cycle, idempotencyKey: 'fin-' + id });
    const n = v.getItems()[itemId];
    const p = e.updateProgress('green-park', 'green-park', itemId, cycle, id, { from: 1, to: n, marked: true, revision: e.getObligation('green-park', 'green-park', itemId, cycle).revision });
    e.complete('green-park', 'green-park', itemId, cycle, id, p.revision);
  }
  const stats = (await g('stats')).data, catalog = (await g('catalog')).data;
  assert.equal(stats.finished.find(x => x.itemId === 'מכות').name, 'פלוני הגלוי');
  assert.equal(stats.finished.find(x => x.itemId === 'הוריות').name, 'החפץ בעילום שם');
  assert.ok(!JSON.stringify([stats, catalog]).includes('אלמוני הנסתר'));
  assert.ok(!JSON.stringify(stats).includes('0529999999'));
});
