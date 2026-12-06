const test = require('node:test');
const assert = require('node:assert/strict');

test('Audit 1495: Cross-community commit persistence and sequential login without isolation lockout', async () => {
  const { createServerWithSync } = require('./server.cjs');
  const preview = require('./preview.cjs');
  const serverObj = await createServerWithSync({
    openAccess: true,
    enableTestRoutes: true
  });
  const server = serverObj.server;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;

  let cookie = '';
  async function call(action, input = {}) {
    const res = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { 'Cookie': cookie } : {})
      },
      body: JSON.stringify({ action, input })
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      cookie = setCookie.split(';')[0];
    }
    return { status: res.status, data: await res.json() };
  }

  try {
    // 1. Initial login for all 5 accounts
    const allAccounts = [
      { phone: '0501111111', last4: '1111', expectedOwner: 'demo-member', comm: 'demo' },
      { phone: '0502222222', last4: '2222', expectedOwner: 'demo-admin', comm: 'demo' },
      { phone: '0501111112', last4: '1112', expectedOwner: 'demo-member-2', comm: 'demo' },
      { phone: '0504111111', last4: '4111', expectedOwner: 'demo-member-other', comm: 'other' },
      { phone: '0503333333', last4: '3333', expectedOwner: 'demo-super-admin', comm: 'demo' }
    ];

    for (const acc of allAccounts) {
      const res = await call('requestLogin', { phone: acc.phone, last4: acc.last4, strictSecurity: true });
      assert.equal(res.data.ok, true, 'Initial requestLogin for ' + acc.expectedOwner);
      assert.equal(res.data.data.owner, acc.expectedOwner);
    }

    // 2. Login as demo-member-other and commit Horayot in other
    await call('requestLogin', { phone: '0504111111', last4: '4111', strictSecurity: true });
    const otherToken = preview.getTestMailbox('shas.karlin@gmail.com').token;
    const loginRes = await call('login', { token: otherToken });
    assert.equal(loginRes.data.ok, true);
    assert.equal(loginRes.data.data.owner, 'demo-member-other');
    assert.equal(loginRes.data.data.communityId, 'other');

    // Commit Horayot in other
    const commitRes = await call('commit', { communityId: 'other', periodId: 'other', itemId: 'הוריות' });
    assert.equal(commitRes.data.ok, true, 'Commit in other must succeed');
    assert.equal(commitRes.data.data.status, 'COMMITTED');

    // Simulate page refresh (call status)
    const statusRes = await call('status', { communityId: 'other' });
    assert.equal(statusRes.data.ok, true);
    assert.equal(statusRes.data.data.owner, 'demo-member-other');

    // 3. Logout
    const logoutRes = await call('logout', {});
    assert.equal(logoutRes.data.ok, true);

    // 4. Request login as demo-admin in demo - MUST SUCCEED (Audit 1495 fix)
    const adminReq = await call('requestLogin', { phone: '0502222222', last4: '2222', strictSecurity: true });
    assert.equal(adminReq.data.ok, true, 'demo-admin must succeed after other commit & logout');
    assert.equal(adminReq.data.data.owner, 'demo-admin');
    assert.equal(adminReq.data.data.communityId, 'demo');

    // 5. Request login as demo-member in demo - MUST SUCCEED
    const memberReq = await call('requestLogin', { phone: '0501111111', last4: '1111', strictSecurity: true });
    assert.equal(memberReq.data.ok, true, 'demo-member must succeed after other commit & logout');
    assert.equal(memberReq.data.data.owner, 'demo-member');
    assert.equal(memberReq.data.data.communityId, 'demo');

    // 6. Concurrency test: concurrent mutations between both communities
    const p1 = call('commit', { communityId: 'demo', periodId: 'demo', itemId: 'ברכות' });
    const p2 = call('commit', { communityId: 'other', periodId: 'other', itemId: 'שבת' });
    const [c1, c2] = await Promise.all([p1, p2]);
    // Both should either process or reject cleanly without corrupting the accounts index
    assert.ok(c1.status === 200);
    assert.ok(c2.status === 200);

    // Verify all accounts still login cleanly after concurrent commits
    for (const acc of allAccounts) {
      const res = await call('requestLogin', { phone: acc.phone, last4: acc.last4, strictSecurity: true });
      assert.equal(res.data.ok, true, 'Post-concurrency requestLogin for ' + acc.expectedOwner);
    }

  } finally {
    server.close();
  }
});

