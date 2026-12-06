
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const preview = require('./preview.cjs');
const { createServerWithSync } = require('./server.cjs');

test('Audit Infrastructure 1: demo-member-2 exists, logs in via magic link to shas.karlin@gmail.com and commits', async () => {
  const client2 = preview.newClient();
  const req = preview.dispatch('requestLogin', {
    phone: '0501111112',
    last4: '1112',
    strictSecurity: true
  }, client2);

  assert.equal(req.ok, true);
  assert.equal(req.owner, 'demo-member-2');
  assert.equal(req.communityId, 'demo');
  assert.equal(req.token, undefined, 'Strict security must not return token in body');

  const mailbox = preview.getTestMailbox('shas.karlin@gmail.com');
  assert.ok(mailbox, 'Token must be delivered to shas.karlin@gmail.com');
  const token = mailbox.token;

  const loginRes = preview.dispatch('login', { token }, client2);
  assert.equal(loginRes.owner, 'demo-member-2');
  assert.equal(loginRes.communityId, 'demo');

  // Verify status
  const st = preview.dispatch('status', {}, client2);
  assert.equal(st.owner, 'demo-member-2');
  assert.equal(st.admin, false);

  // Commit on berakhot
  const commit = preview.dispatch('commit', { itemId: 'ברכות' }, client2);
  assert.equal(commit.status, 'COMMITTED');
  assert.equal(commit.itemId, 'ברכות');
});

test('Audit Infrastructure 2: Concurrency & collision between demo-member and demo-member-2', async () => {
  const c1 = preview.newClient();
  const c2 = preview.newClient();

  // Login member 1
  preview.dispatch('requestLogin', { phone: '0501111111', last4: '1111' }, c1);
  const token1 = preview.getTestMailbox('shas.karlin@gmail.com').token;
  preview.dispatch('login', { token: token1 }, c1);

  // Login member 2
  preview.dispatch('requestLogin', { phone: '0501111112', last4: '1112' }, c2);
  const token2 = preview.getTestMailbox('shas.karlin@gmail.com').token;
  preview.dispatch('login', { token: token2 }, c2);

  // Member 1 commits on shabbat
  const commit1 = preview.dispatch('commit', { itemId: 'שבת' }, c1);
  assert.equal(commit1.cycle, 1);

  // Member 2 commits on shabbat - should be allocated cycle 2 without error or collision
  const commit2 = preview.dispatch('commit', { itemId: 'שבת' }, c2);
  assert.equal(commit2.cycle, 2);
  assert.equal(commit2.itemId, 'שבת');
});

test('Audit Infrastructure 3 & 4: Community "other" isolation and permissions', async () => {
  const cOther = preview.newClient();
  const cDemo = preview.newClient();
  const cAdmin = preview.newClient();
  const cSuper = preview.newClient();

  // Login demo-member-other
  preview.dispatch('requestLogin', { phone: '0504111111', last4: '4111' }, cOther);
  const tokenOther = preview.getTestMailbox('shas.karlin@gmail.com').token;
  const loginOther = preview.dispatch('login', { token: tokenOther }, cOther);
  assert.equal(loginOther.owner, 'demo-member-other');
  assert.equal(loginOther.communityId, 'other');

  // demo-member-other can commit in "other"
  const commitOther = preview.dispatch('commit', { itemId: 'ברכות', communityId: 'other', periodId: 'other' }, cOther);
  assert.equal(commitOther.status, 'COMMITTED');

  // demo-member-other cannot commit in "demo"
  assert.throws(() => {
    preview.dispatch('commit', { itemId: 'עירובין', communityId: 'demo', periodId: 'demo' }, cOther);
  }, /DENIED/);

  // Login demo-member in "demo"
  preview.dispatch('requestLogin', { phone: '0501111111', last4: '1111' }, cDemo);
  const tokenDemo = preview.getTestMailbox('shas.karlin@gmail.com').token;
  preview.dispatch('login', { token: tokenDemo }, cDemo);

  // demo-member cannot commit in "other"
  assert.throws(() => {
    preview.dispatch('commit', { itemId: 'עירובין', communityId: 'other', periodId: 'other' }, cDemo);
  }, /DENIED/);

  // Login demo-admin (LOCAL_ADMIN of demo)
  preview.dispatch('requestLogin', { phone: '0502222222', last4: '2222' }, cAdmin);
  const tokenAdmin = preview.getTestMailbox('shas.karlin@gmail.com').token;
  preview.dispatch('login', { token: tokenAdmin }, cAdmin);

  // demo-admin has admin in demo
  const adminDemo = preview.dispatch('adminList', { communityId: 'demo', periodId: 'demo' }, cAdmin);
  assert.ok(Array.isArray(adminDemo));

  // demo-admin is DENIED in "other"
  assert.throws(() => {
    preview.dispatch('adminList', { communityId: 'other', periodId: 'other' }, cAdmin);
  }, /DENIED/);

  // Login demo-super-admin (HEAD_ADMIN)
  preview.dispatch('requestLogin', { phone: '0503333333', last4: '3333' }, cSuper);
  const tokenSuper = preview.getTestMailbox('shas.karlin@gmail.com').token;
  preview.dispatch('login', { token: tokenSuper }, cSuper);

  // demo-super-admin CAN read admin list in "other"
  const superOther = preview.dispatch('adminList', { communityId: 'other', periodId: 'other' }, cSuper);
  assert.ok(Array.isArray(superOther));
});

test('Audit Infrastructure 5 & 6: Password-free secure admin login via magic link', async () => {
  const cAdmin = preview.newClient();
  preview.dispatch('requestLogin', { phone: '0502222222', last4: '2222', strictSecurity: true }, cAdmin);
  const tokenAdmin = preview.getTestMailbox('shas.karlin@gmail.com').token;

  // Login WITHOUT adminPassword passed
  const res = preview.dispatch('login', { token: tokenAdmin }, cAdmin);
  assert.equal(res.owner, 'demo-admin');

  // Verify status reflects admin privileges
  const st = preview.dispatch('status', {}, cAdmin);
  assert.equal(st.owner, 'demo-admin');
  assert.equal(st.admin, true);

  // Execute admin action
  const list = preview.dispatch('adminList', {}, cAdmin);
  assert.ok(Array.isArray(list));

  // Super admin login without password
  const cSuper = preview.newClient();
  preview.dispatch('requestLogin', { phone: '0503333333', last4: '3333', strictSecurity: true }, cSuper);
  const tokenSuper = preview.getTestMailbox('shas.karlin@gmail.com').token;

  const resSuper = preview.dispatch('login', { token: tokenSuper }, cSuper);
  assert.equal(resSuper.owner, 'demo-super-admin');

  const stSuper = preview.dispatch('status', {}, cSuper);
  assert.equal(stSuper.isHeadAdmin, true);
  assert.equal(stSuper.admin, true);
});

test('Audit Infrastructure 7: adminSafeCleanup requires confirmation and head admin', async () => {
  const cSuper = preview.newClient();
  preview.dispatch('requestLogin', { phone: '0503333333', last4: '3333' }, cSuper);
  const tokenSuper = preview.getTestMailbox('shas.karlin@gmail.com').token;
  preview.dispatch('login', { token: tokenSuper }, cSuper);

  // Without confirmation
  assert.throws(() => {
    preview.dispatch('adminSafeCleanup', {}, cSuper);
  }, /CONFIRMATION_REQUIRED/);

  // With wrong confirmation
  assert.throws(() => {
    preview.dispatch('adminSafeCleanup', { confirmation: 'wrong' }, cSuper);
  }, /CONFIRMATION_REQUIRED/);

  // With exact confirmation
  const res = preview.dispatch('adminSafeCleanup', { confirmation: 'CONFIRM_CLEANUP_CHECKPOINT_4' }, cSuper);
  assert.equal(res.ok, true);
  assert.equal(res.message, 'CLEANUP_COMPLETED');
});

test('Audit Infrastructure 8: HTTP /healthz endpoint returns 200 OK', async () => {
  const { server } = await createServerWithSync({ openAccess: true, enableTestRoutes: true });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    const res = await fetch('http://127.0.0.1:' + port + '/healthz');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.status, 'healthy');
  } finally {
    await new Promise(r => server.close(r));
  }
});
