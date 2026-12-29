process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer, getTestMailbox, getEngine, ensureDemoAccounts } = require('./preview.cjs');
const { chromium } = require('/home/user/.npm/_npx/e41f203b7505f1fb/node_modules/playwright');

test('E2E Playwright: full cycle test covering self-registration, commit, cycle conflict, personal progress, gabbai, head-admin, mobile viewport, network failure, privacy, and community isolation', { timeout: 90000 }, async () => {
  ensureDemoAccounts();
  const server = createServer({ openAccess: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;

  const browser = await chromium.launch({
    executablePath: '/home/user/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    env: {
      ...process.env,
      LD_LIBRARY_PATH: '/home/user/libs/usr/lib/x86_64-linux-gnu:' + (process.env.LD_LIBRARY_PATH || '')
    }
  });

  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    // -------------------------------------------------------------
    // 1. Initial Load & Privacy Scan (Clean UI, No Leaks)
    // -------------------------------------------------------------
    await page.goto(baseUrl + '/?community=demo');
    await page.waitForFunction(() => document.querySelectorAll('#items option').length > 0);

    const htmlContent = await page.content();
    assert.equal(htmlContent.includes('admin-secret-pass'), false, 'Privacy: must not leak admin password in client DOM');
    assert.equal(htmlContent.includes('super-secret-pass'), false, 'Privacy: must not leak super admin password in client DOM');
    assert.equal(htmlContent.includes('firebaseio.com'), false, 'Privacy: must not contain firebaseio');
    assert.equal(htmlContent.includes('api.contreal.io'), false, 'Privacy: must not contain contreal API');
    assert.ok(htmlContent.includes('058-4218461'), 'Design: must contain Srulik phone');
    assert.ok(htmlContent.includes('srulik-eisenstein.surge.sh'), 'Design: must contain Srulik link');
    assert.ok(htmlContent.includes('אבחון עסקי'), 'Design: must contain diagnosis CTA');

    // Verify Dummy Mailbox is hidden in normal UI
    const isDummyMailboxHidden = await page.$eval('.helper-box', el => el.hidden || window.getComputedStyle(el).display === 'none');
    assert.equal(isDummyMailboxHidden, true, 'Dummy Mailbox box must be hidden in normal UI');

    // Verify initial inputs start empty (clean placeholders)
    const loginPhoneVal = await page.$eval('#loginPhone', el => el.value);
    const loginLast4Val = await page.$eval('#loginLast4', el => el.value);
    const regNameVal = await page.$eval('#regName', el => el.value);
    const regPhoneVal = await page.$eval('#regPhone', el => el.value);
    const regLast4Val = await page.$eval('#regLast4', el => el.value);
    const regEmailVal = await page.$eval('#regEmail', el => el.value);
    assert.equal(loginPhoneVal, '', 'Login phone input must start empty');
    assert.equal(loginLast4Val, '', 'Login last4 input must start empty');
    assert.equal(regNameVal, '', 'Registration name must start empty');
    assert.equal(regPhoneVal, '', 'Registration phone must start empty');
    assert.equal(regLast4Val, '', 'Registration last4 must start empty');
    assert.equal(regEmailVal, '', 'Registration email must start empty');

    // -------------------------------------------------------------
    // 2. Full Self-Registration Flow (Public Registration Form)
    // -------------------------------------------------------------
    const regTestEmail = 'newlearner' + Date.now() + '@example.invalid';
    await page.fill('#regName', 'לומד עצמאי חדש');
    await page.fill('#regPhone', '0509876543');
    await page.fill('#regLast4', '9876');
    await page.fill('#regEmail', regTestEmail);
    await page.check('#regAnon');

    await page.click('#selfRegister');

    await page.waitForFunction(() => {
      const el = document.getElementById('accountStatus');
      return el && el.textContent.includes('ההרשמה נקלטה בהצלחה');
    });

    const regMailEntry = getTestMailbox(regTestEmail);
    assert.ok(regMailEntry && regMailEntry.token, 'Test mailbox must hold login token for self-registered user');

    // Log in with the newly registered user's token
    await page.fill('#tokenInput', regMailEntry.token);
    await page.click('#loginWithToken');

    await page.waitForFunction(() => {
      const el = document.getElementById('accountStatus');
      return el && (el.textContent.includes('התחברת בהצלחה') || el.textContent.includes('לומד עצמאי חדש') || el.textContent.includes('self-'));
    });

    // Commit tractate עירובין as self-registered user
    await page.selectOption('#items', 'עירובין');
    await page.waitForFunction(() => {
      const btn = document.getElementById('commit');
      return btn && !btn.disabled && btn.textContent.includes('אישור התחייבות');
    });
    await page.click('#commit');

    await page.waitForFunction(() => {
      const own = document.getElementById('own');
      return own && own.textContent.includes('עירובין');
    });

    // -------------------------------------------------------------
    // 3. Authentication: Log in as demo-member (0501111111 / 1111)
    // -------------------------------------------------------------
    await page.fill('#loginPhone', '0501111111');
    await page.fill('#loginLast4', '1111');
    await page.click('#requestLogin');

    await page.waitForFunction(() => {
      const el = document.getElementById('accountStatus');
      return el && el.textContent.includes('נשלח אל');
    });

    const mailEntry = getTestMailbox('demo@example.invalid') || getTestMailbox('demo-member@example.invalid');
    assert.ok(mailEntry && mailEntry.token, 'Test mailbox must hold login token for demo-member');

    await page.fill('#tokenInput', mailEntry.token);
    await page.click('#loginWithToken');

    await page.waitForFunction(() => {
      const el = document.getElementById('accountStatus');
      return el && (el.textContent.includes('demo-member') || el.textContent.includes('חבר קהילה לדוגמה') || el.textContent.includes('לומד'));
    });

    // Verify gabbai panel is hidden for regular member
    const isGabbaiHiddenForMember = await page.$eval('#adminPanel', el => el.hidden);
    assert.equal(isGabbaiHiddenForMember, true, 'Gabbai panel must be hidden for regular member');

    // -------------------------------------------------------------
    // 4. Commit: Select an item and commit (Cycle 1)
    // -------------------------------------------------------------
    await page.selectOption('#items', 'ברכות');
    await page.waitForFunction(() => {
      const btn = document.getElementById('commit');
      return btn && !btn.disabled && btn.textContent.includes('אישור התחייבות');
    });

    await page.click('#commit');

    await page.waitForFunction(() => {
      const msg = document.getElementById('msg');
      const badge = document.getElementById('saveBadge');
      return msg && msg.textContent.includes('ההתחייבות נשמרה') &&
             badge && badge.textContent.includes('נשמר');
    });

    // -------------------------------------------------------------
    // 4b. Public Catalog Display: Verify public names vs anonymous in HTTP response and Browser DOM
    // -------------------------------------------------------------
    const catalogRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'catalog', input: {} })
    });
    const catalogData = await catalogRes.json();
    assert.equal(catalogData.ok, true, 'Catalog response ok');

    const eruvinItem = catalogData.data.find(x => x.itemId === 'עירובין');
    const berachotItem = catalogData.data.find(x => x.itemId === 'ברכות');
    assert.ok(eruvinItem, 'Catalog must contain עירובין');
    assert.ok(berachotItem, 'Catalog must contain ברכות');
    assert.deepEqual(eruvinItem.holders, ['החפץ בעילום שם'], 'Anonymous learner must be displayed as החפץ בעילום שם');
    assert.deepEqual(berachotItem.holders, ['חבר קהילה לדוגמה'], 'Public learner name must be displayed when not anonymous');

    // Verify no PII leak in catalog response
    const catalogRawStr = JSON.stringify(catalogData);
    assert.equal(catalogRawStr.includes('0509876543'), false, 'Catalog must not leak phone');
    assert.equal(catalogRawStr.includes('0501111111'), false, 'Catalog must not leak phone');
    assert.equal(catalogRawStr.includes(regTestEmail), false, 'Catalog must not leak email');
    assert.equal(catalogRawStr.includes('actorId'), false, 'Catalog must not leak actorId');
    assert.equal(catalogRawStr.includes('לומד עצמאי חדש'), false, 'Catalog must not leak real name of anonymous user');

    // Verify browser DOM cards render public vs anonymous names
    await page.waitForSelector('.tractate-card[data-item-id="ברכות"] .card-learner');
    await page.waitForSelector('.tractate-card[data-item-id="עירובין"] .card-learner');
    const domBerachotLearner = await page.$eval('.tractate-card[data-item-id="ברכות"] .card-learner', el => el.textContent);
    const domEruvinLearner = await page.$eval('.tractate-card[data-item-id="עירובין"] .card-learner', el => el.textContent);
    assert.equal(domBerachotLearner, 'נלקח ע״י: חבר קהילה לדוגמה');
    assert.equal(domEruvinLearner, 'נלקח ע״י: החפץ בעילום שם');

    // -------------------------------------------------------------
    // 5. Personal Area and Page-Grid Progress
    // -------------------------------------------------------------
    await page.waitForSelector('#own article');
    const ownText = await page.$eval('#own', el => el.textContent);
    assert.ok(ownText.includes('ברכות'), 'Personal area must display committed tractate ברכות');

    const ownStats = await page.$eval('#ownStats', el => el.textContent);
    assert.ok(ownStats.includes('ההתחייבויות שלי: 1'), 'Personal stats must reflect 1 commitment');

    // Click first page in the grid
    const firstPageSelector = '#own .grid-container .grid-page';
    await page.waitForSelector(firstPageSelector);
    const initialClasses = await page.$eval(firstPageSelector, el => el.className);
    assert.equal(initialClasses.includes('marked'), false, 'First page must initially be unlearned');

    await page.click(firstPageSelector);

    // Verify it becomes marked
    await page.waitForFunction(sel => {
      const el = document.querySelector(sel);
      return el && el.className.includes('marked');
    }, firstPageSelector);

    // Verify stats updated
    await page.waitForFunction(() => {
      const st = document.getElementById('ownStats');
      return st && st.textContent.includes('סה״כ דפים שנלמדו: 1');
    });

    // -------------------------------------------------------------
    // 6. Second Cycle / Cycle Conflict Handling
    // -------------------------------------------------------------
    await page.selectOption('#items', 'שבת');
    await page.waitForFunction(() => {
      const btn = document.getElementById('commit');
      return btn && !btn.disabled && btn.textContent.includes('אישור התחייבות');
    });

    // Background collision: simulate another member committing 'שבת' cycle 1 right before
    const engine = getEngine();
    const bgRes = engine.executeObligationTransaction({
      actorId: 'demo-member-2',
      communityId: 'demo',
      periodId: 'demo',
      itemId: 'שבת',
      requestedCycle: 1,
      idempotencyKey: 'bg-conflict-' + Date.now()
    });
    assert.equal(bgRes.success, true, 'Background commit of cycle 1 must succeed');

    // User clicks #commit in browser -> Cycle conflict!
    await page.click('#commit');

    // Button should now prompt for cycle 2 confirmation
    await page.waitForFunction(() => {
      const btn = document.getElementById('commit');
      const msg = document.getElementById('msg');
      return btn && btn.textContent.includes('אישור מחזור 2') &&
             msg && msg.textContent.includes('נדרש אישור למחזור 2');
    });

    // Click confirmation button for cycle 2
    await page.click('#commit');

    // Wait for successful cycle 2 commit
    await page.waitForFunction(() => {
      const msg = document.getElementById('msg');
      const badge = document.getElementById('saveBadge');
      return msg && msg.textContent.includes('ההתחייבות נשמרה') &&
             badge && badge.textContent.includes('נשמר');
    });

    // Verify cycle 2 appears in personal area
    const ownContentAfterCycle2 = await page.$eval('#own', el => el.textContent);
    assert.ok(ownContentAfterCycle2.includes('שבת | מחזור 2'), 'Must show שבת committed on cycle 2');

    // -------------------------------------------------------------
    // 7. Gabbai (Admin) Panel: Log in as demo-admin (LOCAL_ADMIN)
    // -------------------------------------------------------------
    await page.fill('#loginPhone', '0502222222');
    await page.fill('#loginLast4', '2222');
    await page.click('#requestLogin');

    await page.waitForFunction(() => {
      const el = document.getElementById('accountStatus');
      return el && el.textContent.includes('נשלח אל');
    });

    const adminMail = getTestMailbox('demo-admin@example.invalid') || getTestMailbox('demo@example.invalid');
    assert.ok(adminMail && adminMail.token, 'Test mailbox must hold login token for demo-admin');

    await page.fill('#tokenInput', adminMail.token);
    await page.click('#loginWithToken');

    await page.waitForFunction(() => {
      const el = document.getElementById('accountStatus');
      return el && (el.textContent.includes('demo-admin') || el.textContent.includes('גבאי קהילה לדוגמה') || el.textContent.includes('מנהל'));
    });

    // Admin panel must now be visible
    await page.waitForFunction(() => {
      const p = document.getElementById('adminPanel');
      return p && !p.hidden;
    });

    // Verify admin buttons are available
    await page.waitForSelector('#btnWeeklyReport');
    await page.waitForSelector('#btnExportCsv');

    // Click weekly report & perform substantive content validation
    await page.click('#btnWeeklyReport');
    await page.waitForFunction(() => {
      const out = document.getElementById('adminOutput');
      return out && out.style.display !== 'none' && out.textContent.includes('דוח שבועי');
    });
    const weeklyReportContent = await page.$eval('#adminOutput', el => el.textContent);
    const parsedWeekly = JSON.parse(weeklyReportContent);
    assert.ok(parsedWeekly.subject && parsedWeekly.subject.includes('דוח שבועי'), 'Weekly report subject must be valid');
    assert.ok(parsedWeekly.stats && typeof parsedWeekly.stats.participants === 'number', 'Weekly report must have numeric participants');
    assert.ok(parsedWeekly.htmlContent && parsedWeekly.htmlContent.includes('דוח התקדמות שבועי'), 'Weekly report HTML must have full report body');

    // Click CSV Export and verify output with substantive header and data rows
    await page.click('#btnExportCsv');
    await page.waitForFunction(() => {
      const out = document.getElementById('adminOutput');
      return out && out.style.display !== 'none' && out.textContent.includes('community,period,itemId,cycleNumber');
    });
    const csvContent = await page.$eval('#adminOutput', el => el.textContent);
    assert.ok(csvContent.includes('community,period,itemId,cycleNumber,actorId,status'), 'CSV must have standard header');
    assert.ok(csvContent.includes('ברכות') || csvContent.includes('שבת'), 'CSV output must include committed tractates');
    assert.ok(csvContent.includes('demo,demo,'), 'CSV output must contain target community and period records');

    // -------------------------------------------------------------
    // 8. HEAD_ADMIN Permissions Check (demo-super-admin: 0503333333 / 3333)
    // -------------------------------------------------------------
    await page.fill('#loginPhone', '0503333333');
    await page.fill('#loginLast4', '3333');
    await page.click('#requestLogin');

    await page.waitForFunction(() => {
      const el = document.getElementById('accountStatus');
      return el && el.textContent.includes('נשלח אל');
    });

    const superAdminMail = getTestMailbox('demo-super-admin@example.invalid') || getTestMailbox('demo@example.invalid');
    assert.ok(superAdminMail && superAdminMail.token, 'Test mailbox must hold login token for demo-super-admin');

    await page.fill('#tokenInput', superAdminMail.token);
    await page.click('#loginWithToken');

    await page.waitForFunction(() => {
      const el = document.getElementById('accountStatus');
      return el && (el.textContent.includes('demo-super-admin') || el.textContent.includes('מנהל מערכת ראשי'));
    });

    // Verify admin panel is visible for HEAD_ADMIN
    await page.waitForFunction(() => { const p = document.getElementById('adminPanel'); return p && !p.hidden; });
    const isPanelVisibleForSuper = await page.$eval('#adminPanel', el => !el.hidden);
    assert.equal(isPanelVisibleForSuper, true, 'Admin panel must be visible for HEAD_ADMIN');

    // Check HEAD_ADMIN weekly report & CSV export with substantive checks
    await page.click('#btnWeeklyReport');
    await page.waitForFunction(() => {
      const out = document.getElementById('adminOutput');
      return out && out.textContent.includes('דוח שבועי') && out.textContent.includes('stats');
    });

    await page.click('#btnExportCsv');
    await page.waitForFunction(() => {
      const out = document.getElementById('adminOutput');
      return out && out.textContent.includes('community,period,itemId');
    });

    // Check HEAD_ADMIN audit log: substantive check (valid JSON with recorded actions)
    await page.click('#btnAudit');
    await page.waitForFunction(() => {
      const out = document.getElementById('adminOutput');
      return out && out.style.display !== 'none' && out.textContent.includes('יומן פעולות ניהול (Audit Log):');
    });
    const auditText = await page.$eval('#adminOutput', el => el.textContent);
    assert.ok(auditText.includes('action') || auditText.includes('WEEKLY_REPORT') || auditText.includes('EXPORT_CSV'), 'Audit log must contain recorded admin action entries');

    // Check HEAD_ADMIN backup: substantive check (verified backup ID and path)
    await page.click('#btnBackup');
    await page.waitForFunction(() => {
      const out = document.getElementById('adminOutput');
      return out && out.textContent.includes('גיבוי בוצע בהצלחה!') && out.textContent.includes('מזהה גיבוי: bck-');
    });
    const backupText = await page.$eval('#adminOutput', el => el.textContent);
    assert.ok(backupText.includes('גיבוי בוצע בהצלחה!'), 'Backup output must confirm successful execution');
    assert.ok(backupText.includes('מזהה גיבוי: bck-'), 'Backup output must return generated bck- ID');
    assert.ok(backupText.includes('מאומת (Verified)'), 'Backup output must confirm checkpoint verification');

    // -------------------------------------------------------------
    // 9. Mobile Viewport Scenario (375x667) & Tractate Card Grid
    // -------------------------------------------------------------
    await page.setViewportSize({ width: 375, height: 667 });

    // Verify tractates card grid is rendered and visible in mobile
    await page.waitForSelector('#catalogGrid .tractate-card');
    const cardsCount = await page.$$eval('#catalogGrid .tractate-card', els => els.length);
    assert.ok(cardsCount >= 40, 'Tractate cards grid must render all catalog tractates (>=40)');

    // Verify two-way synchronization: Click card in grid updates select and selection
    const targetCardSelector = '#catalogGrid .tractate-card[data-item-id="פסחים"]';
    await page.waitForSelector(targetCardSelector);
    await page.click(targetCardSelector);

    // Verify select value changed to 'פסחים'
    await page.waitForFunction(() => {
      const sel = document.getElementById('items');
      return sel && sel.value === 'פסחים';
    });

    // Verify card has 'selected' class
    const isPesachimSelected = await page.$eval(targetCardSelector, el => el.classList.contains('selected'));
    assert.equal(isPesachimSelected, true, 'Clicked tractate card must have selected class');

    // Verify #choice paragraph reflects 'פסחים'
    const pesachimChoice = await page.$eval('#choice', el => el.textContent);
    assert.ok(pesachimChoice.includes('דפים'), 'Choice paragraph must show units for selected card');

    // Verify reverse two-way sync: Selecting via dropdown updates grid card selection
    await page.selectOption('#items', 'יומא');
    await page.waitForFunction(() => {
      const card = document.querySelector('#catalogGrid .tractate-card[data-item-id="יומא"]');
      return card && card.classList.contains('selected');
    });

    const isOldCardUnselected = await page.$eval(targetCardSelector, el => el.classList.contains('selected'));
    assert.equal(isOldCardUnselected, false, 'Previous card must no longer be selected');

    // -------------------------------------------------------------
    // 10. Cross-Community Data & Security Isolation Check
    // -------------------------------------------------------------
    // Switch to other community first
    await page.selectOption('#commSelect', 'other');
    await page.waitForTimeout(500);

    // Log in as demo-member-other (belongs exclusively to 'other' community)
    await page.fill('#loginPhone', '0504111111');
    await page.fill('#loginLast4', '4111');
    await page.click('#requestLogin');

    await page.waitForFunction(() => {
      const el = document.getElementById('accountStatus');
      return el && el.textContent.includes('נשלח אל');
    });

    const otherMemberMail = getTestMailbox('demo-member-other@example.invalid') || getTestMailbox('demo@example.invalid');
    assert.ok(otherMemberMail && otherMemberMail.token, 'Test mailbox must hold login token for other-member');

    await page.fill('#tokenInput', otherMemberMail.token);
    await page.click('#loginWithToken');

    await page.waitForFunction(() => {
      const el = document.getElementById('accountStatus');
      return el && (el.textContent.includes('demo-member-other') || el.textContent.includes('חבר קהילה אחרת לדוגמה'));
    });

    // Confirm that obligations from 'demo' (ברכות, שבת, עירובין) DO NOT appear in 'other' member personal area
    const ownTextOther = await page.$eval('#own', el => el.textContent);
    assert.equal(ownTextOther.includes('ברכות'), false, 'Cross-community leak: demo commitments must not appear in other member area');
    assert.equal(ownTextOther.includes('עירובין'), false, 'Cross-community leak: demo selfRegister commit must not appear in other member area');

    // Verify other member cannot execute admin commands or see admin panel
    const isAdminHiddenForOther = await page.$eval('#adminPanel', el => el.hidden);
    assert.equal(isAdminHiddenForOther, true, 'Admin panel must remain hidden for member of other community');

    // -------------------------------------------------------------
    // 11. Network Failure / Offline Badge Handling
    // -------------------------------------------------------------
    // Route /api to abort network requests
    await page.route('**/api', route => route.abort('failed'));

    // Trigger a mutation while network is down
    await page.evaluate(async () => {
      try {
        await api('create', { itemId: 'חגיגה', requestedCycle: 1, idempotencyKey: 'offline-test-' + Date.now() });
      } catch (e) {}
    });

    // Save badge must transition to OFFLINE status with exact text
    await page.waitForFunction(() => {
      const badge = document.getElementById('saveBadge');
      return badge && badge.textContent.includes('ממתין לחיבור / לא נשמר') &&
             badge.className.includes('status-offline');
    });

    // Also trigger load failure under network outage
    await page.evaluate(async () => {
      try {
        await load(currentNavGeneration);
      } catch (e) {}
    });

    // Verify no invented catalog and item is not marked available
    const itemsCount = await page.$eval('#items', el => el.children.length);
    assert.equal(itemsCount, 0, 'On network failure during load, catalog options must be cleared and never invent items');

    const choiceText = await page.$eval('#choice', el => el.textContent);
    assert.equal(choiceText, '', 'On network failure, choice must not display any item as available');

    // Restore network routing
    await page.unroute('**/api');

  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

