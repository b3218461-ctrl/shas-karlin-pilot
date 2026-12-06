const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Auth } = require('./auth.cjs');
const { Engine } = require('./engine.cjs');
const { Service } = require('./service.cjs');
const checkpoint = require('./checkpoint.cjs');
const { message } = require('./mail.cjs');

test('security suite: 1. token reuse blocked (single use)', () => {
  const auth = new Auth();
  auth.provision('user-1', 'comm-1', 'MEMBER');
  const token = auth.issueLink('user-1', 'comm-1');
  const session1 = auth.consumeLink(token);
  assert.ok(session1);
  assert.throws(() => auth.consumeLink(token), /INVALID_LINK/);
});

test('security suite: 2. token expiry enforced (7 days)', () => {
  let currentTime = 1000000000000;
  const mockClock = () => currentTime;
  const auth = new Auth(mockClock);
  auth.provision('user-1', 'comm-1', 'MEMBER');
  const token = auth.issueLink('user-1', 'comm-1');
  
  // Advance 6 days - should succeed
  currentTime += 6 * 24 * 60 * 60 * 1000;
  const session = auth.consumeLink(token);
  assert.ok(session);
  
  // Issue another token and advance 8 days - should fail
  const token2 = auth.issueLink('user-1', 'comm-1');
  currentTime += 8 * 24 * 60 * 60 * 1000;
  assert.throws(() => auth.consumeLink(token2), /INVALID_LINK/);
});

test('security suite: 3. session expiry enforced (1 hour)', () => {
  let currentTime = 1000000000000;
  const mockClock = () => currentTime;
  const auth = new Auth(mockClock);
  auth.provision('user-1', 'comm-1', 'MEMBER');
  const token = auth.issueLink('user-1', 'comm-1');
  const session = auth.consumeLink(token);
  assert.equal(auth.identity(session, 'comm-1'), 'user-1');

  // Advance 61 minutes
  currentTime += 61 * 60 * 1000;
  assert.throws(() => auth.identity(session, 'comm-1'), /DENIED/);
  assert.throws(() => auth.authorize(session, 'READ_OWN', 'comm-1'), /DENIED/);
});

test('security suite: 4. revocation is immediate and durable across restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shas-sec-'));
  const ckPath = path.join(dir, 'state.json');
  try {
    const engine = new Engine();
    const auth = new Auth();
    auth.provision('user-1', 'comm-1', 'MEMBER');
    const token = auth.issueLink('user-1', 'comm-1');
    const session = auth.consumeLink(token);
    assert.equal(auth.identity(session, 'comm-1'), 'user-1');

    // Revoke session
    auth.revoke(session);
    assert.throws(() => auth.identity(session, 'comm-1'), /DENIED/);
    assert.throws(() => auth.authorize(session, 'READ_OWN', 'comm-1'), /DENIED/);

    // Save checkpoint and restore
    checkpoint.save(engine, ckPath, auth);
    const restored = checkpoint.load(ckPath);
    assert.throws(() => restored.auth.identity(session, 'comm-1'), /DENIED/);
    assert.throws(() => restored.auth.authorize(session, 'READ_OWN', 'comm-1'), /DENIED/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('security suite: 5. rate limiting blocks credential guessing', () => {
  const auth = new Auth();
  const phone = '0501234567';
  
  // 5 failed attempts
  for (let i = 0; i < 5; i++) {
    auth.checkRateLimit(phone);
    auth.recordFailedAttempt(phone);
  }
  
  // 6th attempt should be blocked
  assert.throws(() => auth.checkRateLimit(phone), /RATE_LIMITED/);
  
  // Successful reset clears rate limit
  auth.resetRateLimit(phone);
  assert.doesNotThrow(() => auth.checkRateLimit(phone));
});

test('security suite: 6. unauthorized cross-role access blocked', () => {
  const engine = new Engine();
  const auth = new Auth();
  const service = new Service(engine, auth);
  
  engine.createCommunity('c1');
  engine.createPeriod('c1', 'p1');
  engine.registerItem('c1', 'p1', 'berachot', 64);
  
  auth.provision('member-1', 'c1', 'MEMBER');
  auth.provision('admin-1', 'c1', 'LOCAL_ADMIN', true, { adminPassword: 'secret' });
  
  const memberToken = auth.issueLink('member-1', 'c1');
  const memberSession = auth.consumeLink(memberToken);
  
  const adminToken = auth.issueLink('admin-1', 'c1');
  const adminSession = auth.consumeLink(adminToken);
  
  // Member cannot perform admin actions
  assert.throws(() => service.adminList(memberSession, { communityId: 'c1', periodId: 'p1' }), /DENIED/);
  assert.throws(() => service.adminRegister(memberSession, { communityId: 'c1', periodId: 'p1', owner: 'other', profile: { name: 't' } }), /DENIED/);
  
  // Admin without secondary verification cannot perform admin actions
  assert.throws(() => service.adminList(adminSession, { communityId: 'c1', periodId: 'p1' }), /DENIED/);
  
  // Verify admin password
  auth.verifyAdmin(adminSession, 'secret');
  assert.doesNotThrow(() => service.adminList(adminSession, { communityId: 'c1', periodId: 'p1' }));
});

test('security suite: 7. anonymous and forged session access rejected', () => {
  const engine = new Engine();
  const auth = new Auth();
  const service = new Service(engine, auth);
  
  const fakeSession = crypto.randomBytes(32).toString('hex');
  assert.throws(() => service.list(fakeSession, { communityId: 'c1', periodId: 'p1', owner: 'user-1' }), /DENIED/);
  assert.throws(() => service.create(fakeSession, { communityId: 'c1', periodId: 'p1', itemId: 'berachot', requestedCycle: 1, idempotencyKey: 'k' }), /DENIED/);
});

test('security suite: 8. section 122 shared phone/email separate accounts isolation', () => {
  const engine = new Engine();
  const auth = new Auth();
  const service = new Service(engine, auth);
  
  engine.createCommunity('c1');
  engine.createPeriod('c1', 'p1');
  engine.registerItem('c1', 'p1', 'berachot', 64);
  
  // Father and son sharing same phone and email, but different last4 and accounts
  engine.createGlobalAccount('father-id', { name: 'אבא', phone: '0509999999', last4: '1111', email: 'family@example.invalid' });
  engine.addCommunityMembership('c1', 'father-id');
  auth.provision('father-id', 'c1', 'MEMBER');

  engine.createGlobalAccount('son-id', { name: 'בן', phone: '0509999999', last4: '2222', email: 'family@example.invalid' });
  engine.addCommunityMembership('c1', 'son-id');
  auth.provision('son-id', 'c1', 'MEMBER');
  
  const tokenFather = auth.issueLink('father-id', 'c1');
  const tokenSon = auth.issueLink('son-id', 'c1');
  
  const sessionFather = auth.consumeLink(tokenFather);
  const sessionSon = auth.consumeLink(tokenSon);
  
  assert.equal(auth.identity(sessionFather, 'c1'), 'father-id');
  assert.equal(auth.identity(sessionSon, 'c1'), 'son-id');
  
  // Father cannot access Son list
  assert.throws(() => service.list(sessionFather, { communityId: 'c1', periodId: 'p1', owner: 'son-id' }), /DENIED/);
  // Son cannot access Father list
  assert.throws(() => service.list(sessionSon, { communityId: 'c1', periodId: 'p1', owner: 'father-id' }), /DENIED/);
});

test('security suite: 9. section 123 no credentials or last4 in email preview', () => {
  const valid64Token = crypto.randomBytes(32).toString('hex');
  const mail = message({
    email: 'test@example.invalid',
    token: valid64Token,
    baseUrl: 'https://example.invalid',
    sender: { email: 'sender@example.invalid' }
  });
  // Token in fragment
  assert.ok(mail.htmlContent.includes('#login=' + valid64Token));
  // Never query param
  assert.ok(!mail.htmlContent.includes('?token='));
  // No ID numbers or passwords
  assert.ok(!mail.htmlContent.includes('last4'));
  assert.ok(!mail.htmlContent.includes('password'));
});

test('security suite: 10. section 124 remembered device detection', () => {
  const auth = new Auth();
  auth.provision('u1', 'c1', 'MEMBER');
  
  const devA = 'device-a-uuid';
  const devB = 'device-b-uuid';
  
  assert.equal(auth.isDeviceRemembered('u1', devA), false);
  auth.rememberDevice('u1', devA);
  assert.equal(auth.isDeviceRemembered('u1', devA), true);
  assert.equal(auth.isDeviceRemembered('u1', devB), false);
  
  auth.forgetDevice('u1', devA);
  assert.equal(auth.isDeviceRemembered('u1', devA), false);
});

test('security suite: 11. checkpoint stores SHA-256 digests only, not plaintext tokens', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shas-tokens-'));
  const ckPath = path.join(dir, 'state.json');
  try {
    const engine = new Engine();
    const auth = new Auth();
    auth.provision('u1', 'c1', 'MEMBER');
    const token = auth.issueLink('u1', 'c1');
    checkpoint.save(engine, ckPath, auth);
    
    const fileContent = fs.readFileSync(ckPath, 'utf8');
    // The plaintext token must NOT appear anywhere in the saved file!
    assert.equal(fileContent.includes(token), false);
    
    // But the SHA-256 digest of the token SHOULD appear
    const hash = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
    assert.equal(fileContent.includes(hash), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
