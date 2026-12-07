const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createServer, newClient, dispatch, getTestMailbox, clearTestMailbox } = require('./preview.cjs');
const { brevo, APPROVED_PILOT_RECIPIENTS } = require('./mail.cjs');

const STAGING_USER = process.env.SHAS_PILOT_STAGING_USER || "pilot-staging-default-user";
const STAGING_PASS = process.env.SHAS_PILOT_STAGING_PASSWORD || "pilot-staging-default-pass-123";

const basicAuthHeader = 'Basic ' + Buffer.from(STAGING_USER + ':' + STAGING_PASS).toString('base64');
const badAuthHeader = 'Basic ' + Buffer.from(STAGING_USER + ':wrong-password-12345').toString('base64');

// Helper to start test server on random loopback port
async function withServer(fn, customOpts = {}) {
  const opts = { stagingUser: STAGING_USER, stagingPass: STAGING_PASS, ...customOpts };
  const srv = createServer(opts);
  await new Promise((res, rej) => srv.listen(0, '127.0.0.1', err => err ? rej(err) : res()));
  const port = srv.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;
  try {
    await fn({ baseUrl, srv });
  } finally {
    await new Promise(r => srv.close(r));
  }
}

// Helper to register and perform HTTP magic link login
async function registerAndLoginHttp(baseUrl, { name, phone, last4, email, communityId = 'demo' }) {
  clearTestMailbox();
  const regRes = await fetch(baseUrl + '/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
    body: JSON.stringify({
      action: 'selfRegister',
      input: { name, phone, last4, email, communityId }
    })
  });
  const cookie = regRes.headers.get('set-cookie');
  const regData = await regRes.json();
  assert.equal(regData.ok, true, 'Registration must succeed: ' + JSON.stringify(regData));
  assert.equal(regData.data.token, undefined, 'Raw token must not be in public response');

  // Retrieve token from isolated test mailbox (simulating email delivery)
  const mail = getTestMailbox(email);
  assert.ok(mail, 'Email must have been delivered to outbox for ' + email);
  const token = mail.htmlContent.match(/#login=([a-f0-9]{64})/)?.[1];
  assert.ok(token, 'Token must be present in email link');

  // Complete login via HTTP POST /api
  const loginRes = await fetch(baseUrl + '/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: basicAuthHeader, cookie },
    body: JSON.stringify({
      action: 'login',
      input: { token }
    })
  });
  const loginData = await loginRes.json();
  assert.equal(loginData.ok, true, 'HTTP login must succeed: ' + JSON.stringify(loginData));
  return { cookie, owner: loginData.data.owner, token };
}

test('1. HTTP Gate: Basic Auth staging gate blocks unauthenticated and invalid requests', async () => {
  await withServer(async ({ baseUrl }) => {
    // 1.1 Unauthenticated GET /
    const r1 = await fetch(baseUrl + '/');
    assert.equal(r1.status, 401);
    assert.equal(r1.headers.get('www-authenticate'), 'Basic realm="Pilot Staging Area"');

    // 1.2 Invalid password GET /
    const r2 = await fetch(baseUrl + '/', {
      headers: { authorization: badAuthHeader }
    });
    assert.equal(r2.status, 401);

    // 1.3 Authenticated GET /
    const r3 = await fetch(baseUrl + '/', {
      headers: { authorization: basicAuthHeader }
    });
    assert.equal(r3.status, 200);
    const html = await r3.text();
    assert.match(html, /חלוקת הש״ס/);

    // 1.4 Unauthenticated POST /api
    const r4 = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'catalog', input: {} })
    });
    assert.equal(r4.status, 401);

    // 1.5 Authenticated POST /api
    const r5 = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({ action: 'catalog', input: {} })
    });
    assert.equal(r5.status, 200);
    const data5 = await r5.json();
    assert.equal(data5.ok, true);
    assert.ok(Array.isArray(data5.data));
  });
});

test('2. HTTP Security: Test flag tampering and forbidden internal actions blocked over HTTP', async () => {
  await withServer(async ({ baseUrl }) => {
    // 2.1 Attempting to call internal getTestMailbox via HTTP POST
    const r1 = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({ action: 'getTestMailbox', input: { email: 'test@example.invalid' } })
    });
    assert.equal(r1.status, 200);
    const d1 = await r1.json();
    assert.equal(d1.ok, false);
    assert.match(d1.error, /DENIED|UNKNOWN_ACTION/);

    // 2.2 Attempting to forge isHttp: false to expose token in requestLogin
    const r2 = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({
        action: 'requestLogin',
        input: { phone: '0501111111', last4: '1111', isHttp: false, strictValidation: false }
      })
    });
    const d2 = await r2.json();
    assert.equal(d2.ok, true);
    assert.equal(d2.data.token, undefined, 'Token must never be returned over HTTP');
    assert.equal(d2.data.mailPreview, undefined, 'mailPreview must never be returned over HTTP');

    // 2.3 Attempting to forge isHttp: false to bypass name trimming in selfRegister
    const r3 = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: '  א  ', phone: '0548811223', last4: '1223', email: 'forged@example.invalid', isHttp: false }
      })
    });
    const d3 = await r3.json();
    assert.equal(d3.ok, false);
    assert.match(d3.error, /INVALID_PROFILE|INVALID_NAME/);
  });
});

test('3. HTTP Community Isolation: Tenant separation enforced across requests', async () => {
  await withServer(async ({ baseUrl }) => {
    // 3.1 Register in demo community
    const regRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'משתמש בדיקה', phone: '0548822334', last4: '2334', email: 'test-iso@example.invalid', communityId: 'demo' }
      })
    });
    const cookie = regRes.headers.get('set-cookie');
    assert.ok(cookie, 'Cookie must be assigned');

    // 3.2 Attempting cross-community admin action
    const crossRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader, cookie },
      body: JSON.stringify({
        action: 'adminList',
        input: { communityId: 'karlin' }
      })
    });
    const crossData = await crossRes.json();
    assert.equal(crossData.ok, false);
    assert.match(crossData.error, /DENIED/);
  });
});

test('4. HTTP Registration & Session Cookie flow: valid registration maintains session and hides secrets', async () => {
  await withServer(async ({ baseUrl }) => {
    const regRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({
        action: 'selfRegister',
        input: { name: 'לומד פיילוט', phone: '0548833445', last4: '3445', email: 'pilot-student@example.invalid', communityId: 'demo' }
      })
    });
    assert.equal(regRes.status, 200);
    const regData = await regRes.json();
    assert.equal(regData.ok, true);
    assert.equal(regData.data.token, undefined);
    assert.ok(regData.data.owner);

    const cookie = regRes.headers.get('set-cookie');
    assert.ok(cookie.includes('demo_client='));
    assert.ok(cookie.includes('HttpOnly'));

    // Status check with session cookie
    const statusRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader, cookie },
      body: JSON.stringify({ action: 'status', input: {} })
    });
    const statusData = await statusRes.json();
    assert.equal(statusData.ok, true);
  });
});

test('5. HTTP New-Device Login: Email required on new device and raw token withheld', async () => {
  await withServer(async ({ baseUrl }) => {
    // 5.1 Account with email: requestLogin indicates email sent, token withheld
    const r1 = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({
        action: 'requestLogin',
        input: { phone: '0501111111', last4: '1111' }
      })
    });
    const d1 = await r1.json();
    assert.equal(d1.ok, true);
    assert.equal(d1.data.newDevice, true);
    assert.equal(d1.data.emailSent, true);
    assert.equal(d1.data.token, undefined);

    // 5.2 Account without email on new device: requestLogin fails
    const r2 = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({
        action: 'requestLogin',
        input: { phone: '0000000000', last4: '0000' }
      })
    });
    const d2 = await r2.json();
    assert.equal(d2.ok, false);
    assert.match(d2.error, /EMAIL_REQUIRED_FOR_NEW_DEVICE|INVALID_CREDENTIALS/);
  });
});

test('6. HTTP Commitments & Daf Progress: selecting, saving, and updating page progress', async () => {
  await withServer(async ({ baseUrl }) => {
    // Register and authenticate via magic link
    const { cookie } = await registerAndLoginHttp(baseUrl, {
      name: 'לומד התמדה',
      phone: '0548844556',
      last4: '4556',
      email: 'hasmada@example.invalid'
    });

    // Get catalog
    const catRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader, cookie },
      body: JSON.stringify({ action: 'catalog', input: {} })
    });
    const cat = (await catRes.json()).data;
    const item = cat[2];

    // Create commitment over HTTP
    const commitRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader, cookie },
      body: JSON.stringify({
        action: 'create',
        input: { itemId: item.itemId, requestedCycle: item.cycle, idempotencyKey: 'http-commit-key-1' }
      })
    });
    const commitData = await commitRes.json();
    assert.equal(commitData.ok, true, 'Commitment must succeed: ' + JSON.stringify(commitData));
    assert.equal(commitData.data.success, true);

    // Update progress on Daf 2
    const progRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader, cookie },
      body: JSON.stringify({
        action: 'progress',
        input: { itemId: item.itemId, cycle: item.cycle, revision: 0, from: 1, to: 1, marked: true }
      })
    });
    const progData = await progRes.json();
    assert.equal(progData.ok, true);
    assert.deepEqual(progData.data.progress, [1]);
  });
});

test('7. HTTP Concurrency & Collisions: concurrent commits on same unit trigger collision resolution', async () => {
  await withServer(async ({ baseUrl }) => {
    // Register and login Client A
    const clientA = await registerAndLoginHttp(baseUrl, {
      name: 'לומד א',
      phone: '0548855667',
      last4: '5667',
      email: 'a@example.invalid'
    });

    // Register and login Client B
    const clientB = await registerAndLoginHttp(baseUrl, {
      name: 'לומד ב',
      phone: '0548866778',
      last4: '6778',
      email: 'b@example.invalid'
    });

    const cat = (await (await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({ action: 'catalog', input: {} })
    })).json()).data;
    const targetItem = cat[5];

    // Client A commits
    const commitA = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader, cookie: clientA.cookie },
      body: JSON.stringify({
        action: 'create',
        input: { itemId: targetItem.itemId, requestedCycle: targetItem.cycle, idempotencyKey: 'concurrent-key-A' }
      })
    });
    const dataA = await commitA.json();
    assert.equal(dataA.ok, true);
    assert.equal(dataA.data.success, true);

    // Client B attempts same cycle without consent -> collision resolution
    const commitB = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader, cookie: clientB.cookie },
      body: JSON.stringify({
        action: 'create',
        input: { itemId: targetItem.itemId, requestedCycle: targetItem.cycle, idempotencyKey: 'concurrent-key-B' }
      })
    });
    const dataB = await commitB.json();
    assert.equal(dataB.ok, true);
    assert.equal(dataB.data.success, false);
    assert.equal(dataB.data.status, 'CYCLE_CONFLICT');
    assert.equal(dataB.data.suggestedCycle, 2);
  });
});

test('8. HTTP Cancellations Flow: member cancellation request and tracking', async () => {
  await withServer(async ({ baseUrl }) => {
    // Register and login member
    const member = await registerAndLoginHttp(baseUrl, {
      name: 'לומד ביטול',
      phone: '0548877889',
      last4: '7889',
      email: 'cancel-user@example.invalid'
    });

    const cat = (await (await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({ action: 'catalog', input: {} })
    })).json()).data;
    const item = cat[8];

    // Commit unit
    const commitRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader, cookie: member.cookie },
      body: JSON.stringify({
        action: 'create',
        input: { itemId: item.itemId, requestedCycle: item.cycle, idempotencyKey: 'to-cancel-1' }
      })
    });
    assert.equal((await commitRes.json()).ok, true);

    // Member requests cancellation over HTTP using action: 'cancel'
    const cancelReq = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader, cookie: member.cookie },
      body: JSON.stringify({
        action: 'cancel',
        input: { itemId: item.itemId, cycle: item.cycle, reason: 'שינוי תוכנית לימוד' }
      })
    });
    const cancelData = await cancelReq.json();
    assert.equal(cancelData.ok, true);
    assert.equal(cancelData.data.status, 'PENDING_CANCEL');
    assert.equal(cancelData.data.previousStatus, 'COMMITTED');
  });
});

test('9. HTTP Load Simulation: 50 concurrent requests over network loopback', async () => {
  await withServer(async ({ baseUrl }) => {
    const start = Date.now();
    const concurrency = 50;
    const tasks = Array.from({ length: concurrency }, (_, i) => {
      return fetch(baseUrl + '/api', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
        body: JSON.stringify({ action: 'catalog', input: {} })
      }).then(async r => {
        const d = await r.json();
        return { status: r.status, ok: d.ok, count: d.data.length };
      });
    });

    const results = await Promise.all(tasks);
    const elapsed = Date.now() - start;

    assert.equal(results.length, 50);
    for (const r of results) {
      assert.equal(r.status, 200);
      assert.equal(r.ok, true);
      assert.equal(r.count, 40);
    }

    // Benchmark performance: 50 concurrent requests must complete quickly
    assert.ok(elapsed < 2000, '50 concurrent requests completed in ' + elapsed + 'ms');
  });
});

test('10. Brevo Routing Policy: Strict test recipient allowlist enforced in pilot mode', async () => {
  // Test both approved recipients
  const approvedList = Array.from(APPROVED_PILOT_RECIPIENTS);
  assert.ok(approvedList.includes('demo@example.invalid'));
  assert.ok(approvedList.includes('pilot2@example.invalid'));

  // Test custom Brevo instance with enforceWhitelist = true
  const mockTransport = async (url, opts) => ({ ok: true });
  const pilotBrevo = brevo({
    apiKey: 'pilot-test-key',
    transport: mockTransport,
    enforceWhitelist: true
  });

  // Approved 1
  const r1 = await pilotBrevo({
    to: [{ email: 'demo@example.invalid' }],
    subject: 'בדיקת פיילוט 1',
    htmlContent: '<p>בדיקה</p>'
  });
  assert.equal(r1, true);

  // Approved 2
  const r2 = await pilotBrevo({
    to: [{ email: 'pilot2@example.invalid' }],
    subject: 'בדיקת פיילוט 2',
    htmlContent: '<p>בדיקה</p>'
  });
  assert.equal(r2, true);

  // Unauthorized recipient rejected
  await assert.rejects(
    async () => {
      await pilotBrevo({
        to: [{ email: 'unauthorized-recipient@random.com' }],
        subject: 'ספאם חסום',
        htmlContent: '<p>חסום</p>'
      });
    },
    /MAIL_ROUTING_RESTRICTED/
  );
});
