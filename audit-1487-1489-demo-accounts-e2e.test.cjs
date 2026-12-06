const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Audit 1487 & 1489: All 5 demo accounts requestLogin, redeem, isolation and session persistence', async () => {
  const { createServerWithSync } = require('./server.cjs');
  const serverObj = await createServerWithSync({
    openAccess: true,
    enableTestRoutes: true
  });
  const server = serverObj.server;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;

  const preview = require('./preview.cjs');

  try {
    // 1. Verify all 5 demo accounts can requestLogin
    const demoAccounts = [
      { phone: '0501111111', last4: '1111', expectedOwner: 'demo-member' },
      { phone: '0502222222', last4: '2222', expectedOwner: 'demo-admin' },
      { phone: '0501111112', last4: '1112', expectedOwner: 'demo-member-2' },
      { phone: '0504111111', last4: '4111', expectedOwner: 'demo-member-other' },
      { phone: '0503333333', last4: '3333', expectedOwner: 'demo-super-admin' }
    ];

    for (const acc of demoAccounts) {
      const res = await fetch(baseUrl + '/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'requestLogin',
          input: { phone: acc.phone, last4: acc.last4 }
        })
      });
      const data = await res.json();
      assert.equal(res.status, 200, 'requestLogin status for ' + acc.expectedOwner);
      assert.equal(data.ok, true, 'requestLogin ok for ' + acc.expectedOwner);
      assert.equal(data.data.emailSent, true, 'emailSent for ' + acc.expectedOwner);
      assert.equal(data.data.owner, acc.expectedOwner, 'owner match for ' + acc.expectedOwner);
    }

    // 2. Audit 1487: demo-member-other flow in community 'other'
    // Step A: Request login
    await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'requestLogin',
        input: { phone: '0504111111', last4: '4111' }
      })
    });
    const mailbox = preview.getTestMailbox('shas.karlin@gmail.com');
    assert.ok(mailbox && mailbox.token, 'login link must be generated');
    const otherToken = mailbox.token;

    // Step B: Redeem token
    const loginRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'login',
        input: { token: otherToken }
      })
    });
    const setCookie = loginRes.headers.get('set-cookie');
    assert.ok(setCookie, 'must receive session cookie on login');
    const cookie = setCookie.split(';')[0];
    const loginData = await loginRes.json();
    assert.equal(loginData.ok, true);
    assert.equal(loginData.data.owner, 'demo-member-other');
    assert.equal(loginData.data.communityId, 'other', 'login response must return communityId: other');

    // Step C: Verify status with session cookie
    const statusRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cookie': cookie },
      body: JSON.stringify({ action: 'status', input: { communityId: 'other' } })
    });
    const statusData = await statusRes.json();
    assert.equal(statusData.ok, true);
    assert.equal(statusData.data.owner, 'demo-member-other');
    assert.equal(statusData.data.communityId, 'other');

    // Step D: Verify community isolation - regular member only sees allowed communities
    const commsRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cookie': cookie },
      body: JSON.stringify({ action: 'listCommunities' })
    });
    const commsData = await commsRes.json();
    assert.equal(commsData.ok, true);
    assert.deepEqual(commsData.data, ['other'], 'demo-member-other must only see other community');

    // Step E: Page refresh simulation (status called without communityId or with demo fallback)
    const refreshRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cookie': cookie },
      body: JSON.stringify({ action: 'status', input: { communityId: 'demo' } })
    });
    const refreshData = await refreshRes.json();
    assert.equal(refreshData.ok, true);
    assert.equal(refreshData.data.owner, 'demo-member-other', 'refresh must NOT log out user');
    assert.equal(refreshData.data.communityId, 'other', 'refresh must retain session community other');

    // 3. Verify Admin and SuperAdmin roles
    // demo-admin
    await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'requestLogin', input: { phone: '0502222222', last4: '2222' } })
    });
    const adminToken = preview.getTestMailbox('shas.karlin@gmail.com').token;
    const adminLogin = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', input: { token: adminToken } })
    });
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
    const adminStatus = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cookie': adminCookie },
      body: JSON.stringify({ action: 'status', input: { communityId: 'demo' } })
    });
    const adminStatusData = await adminStatus.json();
    assert.equal(adminStatusData.data.owner, 'demo-admin');
    assert.equal(adminStatusData.data.admin, true, 'demo-admin must have admin=true');

    // demo-super-admin
    await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'requestLogin', input: { phone: '0503333333', last4: '3333' } })
    });
    const superToken = preview.getTestMailbox('shas.karlin@gmail.com').token;
    const superLogin = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', input: { token: superToken } })
    });
    const superCookie = superLogin.headers.get('set-cookie').split(';')[0];
    const superStatus = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cookie': superCookie },
      body: JSON.stringify({ action: 'status', input: { communityId: 'demo' } })
    });
    const superStatusData = await superStatus.json();
    assert.equal(superStatusData.data.owner, 'demo-super-admin');
    assert.equal(superStatusData.data.isHeadAdmin, true, 'demo-super-admin must have isHeadAdmin=true');

    // SuperAdmin sees all communities
    const superComms = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cookie': superCookie },
      body: JSON.stringify({ action: 'listCommunities' })
    });
    const superCommsData = await superComms.json();
    assert.ok(superCommsData.data.includes('demo') && superCommsData.data.includes('other'));

  } finally {
    server.close();
  }
});

