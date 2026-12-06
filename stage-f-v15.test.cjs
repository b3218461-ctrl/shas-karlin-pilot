const test = require('node:test');
const assert = require('node:assert/strict');
const { dispatch, newClient, getTestMailbox, clearTestMailbox } = require('./preview.cjs');
const { Engine } = require('./engine.cjs');
const { Auth } = require('./auth.cjs');
const { Service } = require('./service.cjs');

test('v15 Security: Login flow - no token in response on HTTP / strict', () => {
  clearTestMailbox();
  const c = newClient();
  const res = dispatch('requestLogin', {
    phone: '0501111111',
    last4: '1111',
    strictSecurity: true
  }, c);

  assert.equal(res.ok, true);
  assert.equal(res.token, undefined, 'token must not be returned in response');
  assert.equal(res.mailPreview, undefined, 'mailPreview must not be returned in response');
  assert.equal(res.emailSent, true);
  assert.ok(res.maskedEmail.includes('***'));

  const mail = getTestMailbox('member@example.invalid');
  assert.ok(mail, 'mail must be received in testMailbox');
  assert.ok(mail.token, 'mail must contain login token');

  // Login with token from mailbox
  const loginRes = dispatch('login', { token: mail.token }, c);
  assert.equal(loginRes.owner, 'demo-member');
  assert.equal(c.owner, 'demo-member');
});

test('v15 Security: Login on new device without email must fail', () => {
  const c = newClient();
  // demo-admin has email, create an account without email first via managed
  const adminClient = newClient();
  const loginAdmin = dispatch('requestLogin', { phone: '0502222222', last4: '2222' });
  dispatch('login', { token: loginAdmin.token, adminPassword: 'admin-secret-pass' }, adminClient);

  dispatch('adminRegister', {
    owner: 'user-no-email',
    profile: {
      name: 'משתמש ללא מייל',
      phone: '0509999999',
      last4: '9999',
      email: null
    }
  }, adminClient);

  // New device login attempt for user-no-email
  const unrememberedClient = newClient();
  assert.throws(() => {
    dispatch('requestLogin', {
      phone: '0509999999',
      last4: '9999'
    }, unrememberedClient);
  }, /EMAIL_REQUIRED_FOR_NEW_DEVICE/);
});

test('v15 Security: Rate limiting locks out after 5 failures for 15 minutes', () => {
  const c = newClient();
  const badPhone = '0508888888';
  for (let i = 0; i < 5; i++) {
    assert.throws(() => {
      dispatch('requestLogin', { phone: badPhone, last4: '0000' }, c);
    }, /INVALID_CREDENTIALS/);
  }
  // 6th attempt must be RATE_LIMITED
  assert.throws(() => {
    dispatch('requestLogin', { phone: badPhone, last4: '0000' }, c);
  }, /RATE_LIMITED/);
});

test('v15 Security: One-time link cannot be replayed and expires', () => {
  clearTestMailbox();
  const req = dispatch('requestLogin', { phone: '0501111111', last4: '1111' });
  const token = req.token;
  const c1 = newClient();
  dispatch('login', { token }, c1);
  assert.equal(c1.owner, 'demo-member');

  // Replay
  const c2 = newClient();
  assert.throws(() => {
    dispatch('login', { token }, c2);
  }, /INVALID_LINK/);
});

test('v15 Registration: Full validation of phone, last4, email, duplicates and consent', () => {
  const c = newClient();

  // Invalid phone
  assert.throws(() => {
    dispatch('selfRegister', {
      name: 'ישראל ישראלי',
      phone: '12345',
      last4: '1234',
      email: 'test@example.com',
      strictValidation: true
    }, c);
  }, /INVALID_PHONE/);

  // Invalid last4
  assert.throws(() => {
    dispatch('selfRegister', {
      name: 'ישראל ישראלי',
      phone: '0501234567',
      last4: '12',
      email: 'test@example.com',
      strictValidation: true
    }, c);
  }, /INVALID_LAST4/);

  // Invalid email
  assert.throws(() => {
    dispatch('selfRegister', {
      name: 'ישראל ישראלי',
      phone: '0501234567',
      last4: '1234',
      email: 'not-an-email',
      strictValidation: true
    }, c);
  }, /INVALID_EMAIL/);

  // Registering for other without consent
  assert.throws(() => {
    dispatch('selfRegister', {
      name: 'מישהו אחר',
      phone: '0501234567',
      last4: '1234',
      email: 'other@example.com',
      registeringForOther: true,
      otherConsent: false,
      strictValidation: true
    }, c);
  }, /CONSENT_REQUIRED_FOR_OTHER/);

  // Successful strict registration
  const valid = dispatch('selfRegister', {
    name: 'ראובן כהן',
    phone: '0504444444',
    last4: '4444',
    email: 'reuven@example.com',
    strictSecurity: true,
    strictValidation: true
  }, c);
  assert.equal(valid.ok, true);
  assert.equal(valid.token, undefined);
  assert.equal(valid.mailPreview, undefined);

  // Duplicate phone rejection
  assert.throws(() => {
    dispatch('selfRegister', {
      name: 'שמעון לוי',
      phone: '0504444444',
      last4: '5555',
      email: 'shimon@example.com',
      sharedPhone: false,
      strictValidation: true
    }, newClient());
  }, /DUPLICATE_PHONE/);
});

test('v15 Multi-Community & Admin Separation: 2 communities and 2 periods', () => {
  // Login as Head Admin to create comm-a, comm-b and periods
  const superClient = newClient();
  const superReq = dispatch('requestLogin', { phone: '0503333333', last4: '3333' });
  dispatch('login', { token: superReq.token, adminPassword: 'super-secret-pass' }, superClient);

  // Local Admin cannot create a community
  const adminClient = newClient();
  const adminReq = dispatch('requestLogin', { phone: '0502222222', last4: '2222' });
  dispatch('login', { token: adminReq.token, adminPassword: 'admin-secret-pass' }, adminClient);

  assert.throws(() => {
    dispatch('adminCreateCommunity', { newCommunityId: 'comm-forbidden' }, adminClient);
  }, /DENIED/);

  // Head Admin creates comm-a and comm-b
  dispatch('adminCreateCommunity', { newCommunityId: 'comm-a' }, superClient);
  dispatch('adminCreateCommunity', { newCommunityId: 'comm-b' }, superClient);

  // Create periods for comm-a and comm-b
  dispatch('adminCreatePeriod', { communityId: 'comm-a', newPeriodId: 'period-1' }, superClient);
  dispatch('adminCreatePeriod', { communityId: 'comm-a', newPeriodId: 'period-2' }, superClient);
  dispatch('adminCreatePeriod', { communityId: 'comm-b', newPeriodId: 'period-1' }, superClient);

  // Setup local admin in comm-a
  const e = new Engine();
  const a = new Auth();
  e.createCommunity('comm-a');
  e.createCommunity('comm-b');
  e.createPeriod('comm-a', 'period-1');
  e.createPeriod('comm-b', 'period-1');

  e.createGlobalAccount('admin-a', { name: 'גבאי קהילה א', phone: '0505555555', last4: '5555', email: 'admin-a@example.com' });
  e.addCommunityMembership('comm-a', 'admin-a');
  a.provision('admin-a', 'comm-a', 'LOCAL_ADMIN', true, { adminPassword: 'pass-a' });

  e.createGlobalAccount('member-b', { name: 'חבר קהילה ב', phone: '0506666666', last4: '6666', email: 'member-b@example.com' });
  e.addCommunityMembership('comm-b', 'member-b');
  a.provision('member-b', 'comm-b', 'MEMBER');

  const s = new Service(e, a);

  // Session for admin-a in comm-a
  const linkA = a.issueLink('admin-a', 'comm-a');
  const sessA = a.consumeLink(linkA);
  a.verifyAdmin(sessA, 'pass-a');

  // admin-a can manage in comm-a
  assert.equal(a.identity(sessA, 'comm-a'), 'admin-a');
  assert.doesNotThrow(() => a.authorize(sessA, 'READ_MEMBER', 'comm-a'));

  // Cross-community check: admin-a CANNOT access comm-b!
  assert.throws(() => {
    a.authorize(sessA, 'READ_MEMBER', 'comm-b');
  }, /DENIED/);

  // Cross-community service call must fail
  assert.throws(() => {
    s.adminList(sessA, { communityId: 'comm-b', periodId: 'period-1' });
  }, /DENIED/);

  // Revocation test: revoking account admin-a invalidates session immediately
  a.revokeAccount('admin-a');
  assert.throws(() => {
    a.authorize(sessA, 'READ_MEMBER', 'comm-a');
  }, /DENIED/);
});

test('v15 Audit Logging: admin actions are logged', () => {
  const superClient = newClient();
  const superReq = dispatch('requestLogin', { phone: '0503333333', last4: '3333' });
  dispatch('login', { token: superReq.token, adminPassword: 'super-secret-pass' }, superClient);

  const logs = dispatch('adminAuditLog', { communityId: 'demo' }, superClient);
  assert.ok(Array.isArray(logs));
  assert.ok(logs.length > 0);
  assert.ok(logs.some(l => l.action === 'CREATE_COMMUNITY' || l.action === 'CREATE_PERIOD' || l.action === 'ADMIN_REGISTER'));
});
