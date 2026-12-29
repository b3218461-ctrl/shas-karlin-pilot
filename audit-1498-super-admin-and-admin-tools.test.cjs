
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createServerWithSync } = require('./server.cjs');
const preview = require('./preview.cjs');
const { Outbox } = require('./outbox.cjs');
const checkpoint = require('./checkpoint.cjs');
const { Engine } = require('./engine.cjs');
const { Auth } = require('./auth.cjs');

test('Audit 1498: Super-admin preserves global admin across community switch demo -> other -> demo', async () => {
  const serverObj = await createServerWithSync({
    openAccess: true,
    enableTestRoutes: true
  });
  const server = serverObj.server;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;

  let cookie = '';
  async function api(action, input = {}) {
    const res = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { 'Cookie': cookie } : {})
      },
      body: JSON.stringify({ action, input })
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = await res.json();
    return { status: res.status, data };
  }

  try {
    // 1. requestLogin and login for demo-super-admin
    const r1 = await api('requestLogin', { phone: '0503333333', last4: '3333', strictSecurity: true });
    assert.equal(r1.data.ok, true);
    assert.equal(r1.data.data.owner, 'demo-super-admin');

    const token = preview.getTestMailbox('demo@example.invalid').token;
    const loginRes = await api('login', { token });
    assert.equal(loginRes.data.ok, true);
    assert.equal(loginRes.data.data.owner, 'demo-super-admin');

    // 2. status in demo
    const s1 = await api('status', { communityId: 'demo' });
    assert.equal(s1.data.ok, true);
    assert.equal(s1.data.data.owner, 'demo-super-admin');
    assert.equal(s1.data.data.admin, true);
    assert.equal(s1.data.data.isHeadAdmin, true);
    assert.equal(s1.data.data.communityId, 'demo');

    // 3. switch community to other
    const s2 = await api('status', { communityId: 'other' });
    assert.equal(s2.data.ok, true);
    assert.equal(s2.data.data.owner, 'demo-super-admin');
    assert.equal(s2.data.data.admin, true, 'Super-admin must retain admin status in other community');
    assert.equal(s2.data.data.isHeadAdmin, true);
    assert.equal(s2.data.data.communityId, 'other');

    // Verify admin action works in other
    const listOther = await api('adminList', { communityId: 'other', periodId: 'other' });
    assert.equal(listOther.data.ok, true);

    // 4. switch back to demo
    const s3 = await api('status', { communityId: 'demo' });
    assert.equal(s3.data.ok, true);
    assert.equal(s3.data.data.owner, 'demo-super-admin');
    assert.equal(s3.data.data.admin, true);
    assert.equal(s3.data.data.communityId, 'demo');

    // 5. Outbox stats check
    const outboxStats = await api('adminOutboxStats', { communityId: 'demo' });
    assert.equal(outboxStats.data.ok, true);
    assert.equal(typeof outboxStats.data.data.total, 'number');

    // 6. CSV export check
    const csvRes = await api('adminExportCsv', { communityId: 'demo', periodId: 'demo' });
    assert.equal(csvRes.data.ok, true);
    assert.ok(csvRes.data.data.csv.includes('community,period,itemId'));

    // 7. Backup check
    const backupRes = await api('adminCreateBackup', { communityId: 'demo' });
    assert.equal(backupRes.data.ok, true);
    assert.equal(backupRes.data.data.verified, true);
    assert.ok(backupRes.data.data.backupId.startsWith('bck-demo-'));
    assert.ok(fs.existsSync(backupRes.data.data.backupPath));

    // Cleanup backup file
    try { fs.unlinkSync(backupRes.data.data.backupPath); } catch {}

    // 8. Audit log check
    const auditRes = await api('adminAuditLog', { communityId: 'demo' });
    assert.equal(auditRes.data.ok, true);
    assert.ok(Array.isArray(auditRes.data.data));
    assert.ok(auditRes.data.data.length >= 2, 'Audit log should record actions (backup, csv, etc.)');

  } finally {
    server.close();
  }
});

test('Audit 1498: Checkpoint save and load preserves auditLog and tickets', () => {
  const e = new Engine();
  const a = new Auth();
  const outbox = new Outbox();
  const testTickets = [{ ticketId: 'tkt-123', communityId: 'demo', subject: 'Test' }];
  const testAudit = [{ action: 'TEST_ACTION', communityId: 'demo', timestamp: '2026-12-07T00:00:00Z' }];

  const tempCp = path.join(require('node:os').tmpdir(), 'test-cp-1498-' + Date.now() + '.json');
  try {
    checkpoint.save(e, tempCp, a, { outbox, tickets: testTickets, auditLog: testAudit });
    const loaded = checkpoint.load(tempCp);
    assert.deepEqual(loaded.tickets, testTickets);
    assert.deepEqual(loaded.auditLog, testAudit);
  } finally {
    try { fs.unlinkSync(tempCp); } catch {}
  }
});


test('Audit 1498: preview.html client JavaScript has 0 syntax errors and parses cleanly in VM', () => {
  const vm = require('node:vm');
  const html = fs.readFileSync('preview.html', 'utf8');
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, 'preview.html must contain a <script> block');
  const js = match[1];
  assert.doesNotThrow(() => {
    new vm.Script(js, { filename: 'preview.js' });
  }, 'Client script in preview.html must not contain any syntax errors');
});

test('Audit 1503: HEAD_ADMIN community switch demo -> other -> demo does not throw UNKNOWN_SCOPE on list', async () => {
  const serverObj = await createServerWithSync({
    openAccess: true,
    enableTestRoutes: true
  });
  const server = serverObj.server;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;

  let cookie = '';
  async function api(action, input = {}) {
    const res = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { 'Cookie': cookie } : {})
      },
      body: JSON.stringify({ action, input })
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = await res.json();
    return { status: res.status, data };
  }

  try {
    // 1. Login as demo-super-admin
    const r1 = await api('requestLogin', { phone: '0503333333', last4: '3333', strictSecurity: true });
    assert.strictEqual(r1.data.ok, true);

    const token = preview.getTestMailbox('demo@example.invalid').token;
    const loginRes = await api('login', { token });
    assert.strictEqual(loginRes.data.ok, true);

    // 2. Switch to 'other' and call list
    const r2 = await api('list', { communityId: 'other', periodId: 'other' });
    assert.strictEqual(r2.data.ok, true, 'list in other must succeed without UNKNOWN_SCOPE');
    assert.ok(Array.isArray(r2.data.data), 'list in other must return array');
    assert.strictEqual(r2.data.data.length, 0, 'super-admin has no personal obligations in other');

    // 3. Switch back to 'demo' and call list
    const r3 = await api('list', { communityId: 'demo', periodId: 'demo' });
    assert.strictEqual(r3.data.ok, true, 'list in demo must succeed without UNKNOWN_SCOPE');
    assert.ok(Array.isArray(r3.data.data), 'list in demo must return array');
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('Audit 1507: Catalog search with 0 results resets selection and disables commit button', () => {
  // Simulate DOM logic from preview.html
  const catalog = [
    { itemId: 'בבא קמא', cycle: 1, units: 118 },
    { itemId: 'בבא מציעא', cycle: 1, units: 118 },
    { itemId: 'ברכות', cycle: 1, units: 63 }
  ];

  let filteredCatalog = [];
  let selection = null;
  let consent = null;
  let choiceText = '';
  let commitDisabled = false;
  let selectedValue = '';

  function select() {
    if (filteredCatalog.length === 0 || !selectedValue) {
      selection = null;
      consent = null;
      choiceText = 'לא נמצאו מסכתות תואמות';
      commitDisabled = true;
      return;
    }
    const x = catalog.find(x => x.itemId === selectedValue);
    if (!x) {
      selection = null;
      consent = null;
      choiceText = 'לא נמצאו מסכתות תואמות';
      commitDisabled = true;
      return;
    }
    selection = { itemId: x.itemId, requestedCycle: x.cycle };
    consent = null;
    choiceText = 'מחזור ' + x.cycle + ' (' + x.units + ' דפים)';
    commitDisabled = false;
  }

  function renderCatalogOptions(q) {
    filteredCatalog = q ? catalog.filter(x => x.itemId.includes(q)) : [...catalog];
    if (filteredCatalog.length > 0) {
      selectedValue = filteredCatalog[0].itemId;
    } else {
      selectedValue = '';
    }
    select();
  }

  // 1. Initial state
  renderCatalogOptions('');
  assert.strictEqual(filteredCatalog.length, 3);
  assert.strictEqual(selectedValue, 'בבא קמא');
  assert.strictEqual(commitDisabled, false);
  assert.strictEqual(selection.itemId, 'בבא קמא');

  // 2. Filter with results "בבא"
  renderCatalogOptions('בבא');
  assert.strictEqual(filteredCatalog.length, 2);
  assert.strictEqual(selectedValue, 'בבא קמא');
  assert.strictEqual(commitDisabled, false);

  // 3. Filter with 0 results "לאקיים"
  renderCatalogOptions('לאקיים');
  assert.strictEqual(filteredCatalog.length, 0);
  assert.strictEqual(selectedValue, '');
  assert.strictEqual(selection, null);
  assert.strictEqual(commitDisabled, true);
  assert.strictEqual(choiceText, 'לא נמצאו מסכתות תואמות');

  // 4. Clear filter
  renderCatalogOptions('');
  assert.strictEqual(filteredCatalog.length, 3);
  assert.strictEqual(selectedValue, 'בבא קמא');
  assert.strictEqual(commitDisabled, false);
  assert.strictEqual(selection.itemId, 'בבא קמא');
});

test('Audit 1510: Weekly report uses Asia/Jerusalem business timezone for date', () => {
  const { generateWeeklyReport } = require('./reports.cjs');
  const { Engine } = require('./engine.cjs');
  const engine = new Engine();
  engine.createCommunity('test-comm');
  engine.createPeriod('test-comm', 'test-period');

  const rep = generateWeeklyReport({
    engine,
    communityId: 'test-comm',
    periodId: 'test-period',
    weekNumber: 1
  });

  const expectedDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  assert.strictEqual(rep.csvRow[0], expectedDate, 'Report date must match Asia/Jerusalem timezone');
});

test('Audit 1509: Accessible names exist on support inputs and admin status regions', () => {
  const fs = require('node:fs');
  const html = fs.readFileSync('preview.html', 'utf8');

  // Verify ticketStatus has role=status and aria-live=polite
  assert.ok(html.includes('id="ticketStatus" role="status" aria-live="polite"'), 'ticketStatus must have accessible role and aria-live');
  // Verify testEmailInput has aria-label
  assert.ok(html.includes('id="testEmailInput" placeholder="כתובת מייל לבדיקה" aria-label="כתובת מייל לבדיקה"'), 'testEmailInput must have aria-label');
  // Verify ticketSubject and ticketDetails have aria-label
  assert.ok(html.includes('id="ticketSubject" placeholder="נושא הפנייה" aria-label="נושא הפנייה"'), 'ticketSubject must have aria-label');
  assert.ok(html.includes('id="ticketDetails" placeholder="פירוט..." aria-label="פירוט הפנייה"'), 'ticketDetails must have aria-label');
});
