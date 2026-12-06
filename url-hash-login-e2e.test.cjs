const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');

test('URL Hash Login: preview.html contains secure hash parser and history.replaceState', () => {
  const html = fs.readFileSync(__dirname + '/preview.html', 'utf8');
  assert.ok(html.includes('handleUrlLoginToken'), 'must define handleUrlLoginToken');
  assert.ok(html.includes('#login='), 'must parse #login= fragment');
  assert.ok(html.includes('history.replaceState'), 'must use history.replaceState to wipe token from address bar');
  assert.ok(html.includes('window.addEventListener("hashchange", handleUrlLoginToken)'), 'must listen for hashchange events');
});

test('URL Hash Login: E2E login token consumption, cookie session and single-use fail-closed', async () => {
  const { createServerWithSync } = require('./server.cjs');
  const serverObj = await createServerWithSync({
    openAccess: true,
    enableTestRoutes: true
  });
  const server = serverObj.server;

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;

  try {
    // 1. Request login link for demo-member
    const reqLoginRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'requestLogin',
        input: { phone: '0501111111', last4: '1111' }
      })
    });
    const reqLoginData = await reqLoginRes.json();
    assert.equal(reqLoginRes.status, 200);
    assert.equal(reqLoginData.ok, true);
    assert.equal(reqLoginData.data.emailSent, true);

    // Get the issued token directly from internal preview module for test
    const preview = require('./preview.cjs');
    const mail = preview.getTestMailbox('shas.karlin@gmail.com');
    assert.ok(mail && mail.token, 'login link must be generated');
    const token = mail.token;

    // 2. Consume token via login action
    const loginRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'login',
        input: { token }
      })
    });
    const setCookie = loginRes.headers.get('set-cookie');
    assert.ok(setCookie, 'must receive session cookie on login');
    const loginData = await loginRes.json();
    assert.equal(loginData.ok, true);
    assert.equal(loginData.data.owner, 'demo-member');

    // 3. Verify session status with session cookie
    const cookie = setCookie.split(';')[0];
    const statusRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cookie': cookie
      },
      body: JSON.stringify({
        action: 'status'
      })
    });
    const statusData = await statusRes.json();
    assert.equal(statusData.ok, true);
    assert.equal(statusData.data.owner, 'demo-member');

    // 4. Single-use enforcement: replaying the same token must fail
    const replayRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'login',
        input: { token }
      })
    });
    const replayData = await replayRes.json();
    assert.equal(replayData.ok, false, 'replaying single-use token must fail');

    // 5. Malformed/invalid token must fail closed
    const invalidRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'login',
        input: { token: 'invalid_malformed_token_123' }
      })
    });
    const invalidData = await invalidRes.json();
    assert.equal(invalidData.ok, false, 'invalid token must fail closed');
  } finally {
    server.close();
  }
});
