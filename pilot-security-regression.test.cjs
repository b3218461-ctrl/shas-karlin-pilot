const { test } = require('node:test');
const assert = require('node:assert/strict');
const preview = require('./preview.cjs');

async function listen(server) {
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', err => err ? reject(err) : resolve()));
  return `http://127.0.0.1:${server.address().port}`;
}

function client(base) {
  let cookie = '';
  return async (action, input = {}, headers = {}) => {
    const response = await fetch(base + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
      body: JSON.stringify({ action, input })
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';', 1)[0];
    return { status: response.status, body: await response.json() };
  };
}

async function login(api, phone, last4) {
  await api('requestLogin', { phone, last4, communityId: 'demo' });
  const mail = preview.getTestMailbox('demo@example.invalid');
  assert.ok(mail?.token, 'expected an internal test token');
  const result = await api('login', { token: mail.token, communityId: 'demo' });
  assert.equal(result.body.ok, true);
}

test('reconcile is restricted to verified head admin, audited, and origin-protected', async () => {
  let calls = 0;
  const server = preview.createServer({
    openAccess: true,
    reconcile: async () => ({ reconciled: true, call: ++calls })
  });
  const base = await listen(server);
  try {
    const member = client(base);
    await login(member, '0501111111', '1111');
    let result = await member('reconcile', { communityId: 'demo' });
    assert.equal(result.status, 403);
    assert.equal(calls, 0);

    const localAdmin = client(base);
    await login(localAdmin, '0502222222', '2222');
    result = await localAdmin('adminReconcile', { communityId: 'demo' });
    assert.equal(result.status, 403);
    assert.equal(calls, 0);

    const headAdmin = client(base);
    await login(headAdmin, '0503333333', '3333');
    result = await headAdmin('adminReconcile', { communityId: 'demo' });
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true);
    assert.equal(calls, 1);

    result = await headAdmin('adminReconcile', { communityId: 'demo' }, { origin: 'https://evil.example.invalid' });
    assert.equal(result.status, 403);
    assert.equal(result.body.error, 'ORIGIN_DENIED');
    assert.equal(calls, 1);

    await headAdmin('logout', { communityId: 'demo' });
    result = await headAdmin('adminReconcile', { communityId: 'demo' });
    assert.equal(result.status, 401);
    assert.equal(calls, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
