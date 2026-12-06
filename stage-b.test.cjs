const test = require('node:test');
const assert = require('node:assert/strict');
const { Engine, hash, canonical } = require('./engine.cjs');
const { Auth } = require('./auth.cjs');
const { Service } = require('./service.cjs');
const { dispatch, newClient } = require('./preview.cjs');

test('Stage B: 1. Two communities and two open periods in parallel with strict isolation', async () => {
  const e = new Engine();
  const a = new Auth();
  const s = new Service(e, a);

  e.createCommunity('comm-alpha');
  e.createCommunity('comm-beta');

  e.createPeriod('comm-alpha', 'period-2026', 'OPEN');
  e.createPeriod('comm-alpha', 'period-2027', 'OPEN');
  e.createPeriod('comm-beta', 'period-2026', 'OPEN');

  e.registerItem('comm-alpha', 'period-2026', 'berakhot', 64);
  e.registerItem('comm-alpha', 'period-2027', 'berakhot', 64);
  e.registerItem('comm-beta', 'period-2026', 'berakhot', 64);

  e.createGlobalAccount('user-alpha', { name: 'משתמש אלפא', phone: '0511111111', last4: '1111' });
  e.createGlobalAccount('user-beta', { name: 'משתמש בטא', phone: '0522222222', last4: '2222' });

  e.addCommunityMembership('comm-alpha', 'user-alpha');
  e.addCommunityMembership('comm-beta', 'user-beta');

  a.provision('user-alpha', 'comm-alpha', 'MEMBER');
  a.provision('user-beta', 'comm-beta', 'MEMBER');

  const sessAlpha = a.consumeLink(a.issueLink('user-alpha', 'comm-alpha'));
  const sessBeta = a.consumeLink(a.issueLink('user-beta', 'comm-beta'));

  const c1 = s.create(sessAlpha, {
    communityId: 'comm-alpha',
    periodId: 'period-2026',
    itemId: 'berakhot',
    requestedCycle: 1,
    idempotencyKey: 'id-alpha-1',
    owner: 'user-alpha'
  });
  assert.equal(c1.success, true);
  assert.equal(c1.assignedCycle, 1);
  assert.equal(c1.record.cycleNumber, 1);

  const c2 = s.create(sessAlpha, {
    communityId: 'comm-alpha',
    periodId: 'period-2027',
    itemId: 'berakhot',
    requestedCycle: 1,
    idempotencyKey: 'id-alpha-2',
    owner: 'user-alpha'
  });
  assert.equal(c2.success, true);
  assert.equal(c2.record.periodId, 'period-2027');

  assert.throws(() => {
    s.read(sessBeta, {
      communityId: 'comm-alpha',
      periodId: 'period-2026',
      itemId: 'berakhot',
      cycle: 1,
      owner: 'user-alpha'
    });
  }, /DENIED/);

  assert.throws(() => {
    s.create(sessAlpha, {
      communityId: 'comm-beta',
      periodId: 'period-2026',
      itemId: 'berakhot',
      requestedCycle: 1,
      idempotencyKey: 'cross-comm-hack',
      owner: 'user-alpha'
    });
  }, /DENIED/);

  const statsAlpha26 = s.publicStats({ communityId: 'comm-alpha', periodId: 'period-2026' });
  const statsAlpha27 = s.publicStats({ communityId: 'comm-alpha', periodId: 'period-2027' });
  const statsBeta26 = s.publicStats({ communityId: 'comm-beta', periodId: 'period-2026' });

  assert.equal(statsAlpha26.commitments, 1);
  assert.equal(statsAlpha27.commitments, 1);
  assert.equal(statsBeta26.commitments, 0);
});

test('Stage B: 2. Global account with separate memberships per community (Section 122)', async () => {
  const e = new Engine();
  const a = new Auth();
  const s = new Service(e, a);

  e.createCommunity('comm-1');
  e.createCommunity('comm-2');
  e.createPeriod('comm-1', 'p1', 'OPEN');
  e.createPeriod('comm-2', 'p1', 'OPEN');
  e.registerItem('comm-1', 'p1', 'shabbat', 157);
  e.registerItem('comm-2', 'p1', 'shabbat', 157);

  e.createGlobalAccount('shared-user', { name: 'משתמש גלובלי משותף', phone: '0509999999', last4: '9999' });

  e.addCommunityMembership('comm-1', 'shared-user');
  e.addCommunityMembership('comm-2', 'shared-user');
  a.provision('shared-user', 'comm-1', 'MEMBER');
  a.provision('shared-user', 'comm-2', 'LOCAL_ADMIN', true, { adminPassword: 'admin-pw-comm2' });

  const sess1 = a.consumeLink(a.issueLink('shared-user', 'comm-1'));
  const sess2 = a.consumeLink(a.issueLink('shared-user', 'comm-2'));
  a.verifyAdmin(sess2, 'admin-pw-comm2');

  assert.throws(() => s.adminList(sess1, { communityId: 'comm-1', periodId: 'p1' }), /DENIED/);

  const listComm2 = s.adminList(sess2, { communityId: 'comm-2', periodId: 'p1' });
  assert.ok(Array.isArray(listComm2));

  assert.throws(() => s.adminList(sess2, { communityId: 'comm-1', periodId: 'p1' }), /DENIED/);
});

test('Stage B: 3. Page and mesechta allocation: first free cycle, exact consent, and conflict handling', async () => {
  const e = new Engine();
  const a = new Auth();
  const s = new Service(e, a);

  e.createCommunity('comm-alloc');
  e.createPeriod('comm-alloc', 'p1', 'OPEN');
  e.registerItem('comm-alloc', 'p1', 'pesachim', 121);

  e.createGlobalAccount('user-1', { name: 'לומד א' });
  e.createGlobalAccount('user-2', { name: 'לומד ב' });
  e.addCommunityMembership('comm-alloc', 'user-1');
  e.addCommunityMembership('comm-alloc', 'user-2');
  a.provision('user-1', 'comm-alloc', 'MEMBER');
  a.provision('user-2', 'comm-alloc', 'MEMBER');

  const s1 = a.consumeLink(a.issueLink('user-1', 'comm-alloc'));
  const s2 = a.consumeLink(a.issueLink('user-2', 'comm-alloc'));

  assert.equal(e.findFirstFreeCycle('comm-alloc', 'p1', 'pesachim'), 1);

  const res1 = s.create(s1, {
    communityId: 'comm-alloc',
    periodId: 'p1',
    itemId: 'pesachim',
    requestedCycle: 1,
    idempotencyKey: 'u1-c1',
    owner: 'user-1'
  });
  assert.equal(res1.success, true);
  assert.equal(res1.assignedCycle, 1);

  assert.equal(e.findFirstFreeCycle('comm-alloc', 'p1', 'pesachim'), 2);

  const conflictRes = s.create(s2, {
    communityId: 'comm-alloc',
    periodId: 'p1',
    itemId: 'pesachim',
    requestedCycle: 1,
    idempotencyKey: 'u2-fail',
    owner: 'user-2'
  });
  assert.equal(conflictRes.success, false);
  assert.equal(conflictRes.status, 'CYCLE_CONFLICT');
  assert.equal(conflictRes.suggestedCycle, 2);

  const wrongConsentRes = s.create(s2, {
    communityId: 'comm-alloc',
    periodId: 'p1',
    itemId: 'pesachim',
    requestedCycle: 1,
    consentedCycle: 3,
    idempotencyKey: 'u2-wrong-consent',
    owner: 'user-2'
  });
  assert.equal(wrongConsentRes.success, false);
  assert.equal(wrongConsentRes.status, 'CONSENTED_CYCLE_CONFLICT');
  assert.equal(wrongConsentRes.suggestedCycle, 2);

  const res2 = s.create(s2, {
    communityId: 'comm-alloc',
    periodId: 'p1',
    itemId: 'pesachim',
    requestedCycle: 1,
    consentedCycle: 2,
    idempotencyKey: 'u2-exact-consent',
    owner: 'user-2'
  });
  assert.equal(res2.success, true);
  assert.equal(res2.assignedCycle, 2);
  assert.equal(res2.record.cycleNumber, 2);
});

test('Stage B: 4. Concurrency conflict, rollback (failBeforeCommit), and idempotency with UTF-8 SHA-256', async () => {
  const e = new Engine();

  e.createCommunity('comm-concur');
  e.createPeriod('comm-concur', 'p1', 'OPEN');
  e.registerItem('comm-concur', 'p1', 'megillah', 32);

  e.createGlobalAccount('user-a', { name: 'לומד ראשון' });
  e.createGlobalAccount('user-b', { name: 'לומד שני' });
  e.addCommunityMembership('comm-concur', 'user-a');
  e.addCommunityMembership('comm-concur', 'user-b');

  const payload1 = { item: 'מגילה', cycle: 1, note: 'בדיקת יוניקוד UTF-8 שפת הקודש' };
  const payload2 = { note: 'בדיקת יוניקוד UTF-8 שפת הקודש', cycle: 1, item: 'מגילה' };
  assert.equal(hash(canonical(payload1)), hash(canonical(payload2)));
  assert.equal(typeof hash('עברית'), 'string');
  assert.equal(hash('עברית').length, 64);

  assert.throws(() => {
    e.executeObligationTransaction({
      communityId: 'comm-concur',
      periodId: 'p1',
      itemId: 'megillah',
      requestedCycle: 1,
      actorId: 'user-a',
      idempotencyKey: 'roll-1'
    }, {
      failBeforeCommit: true
    });
  }, /SIMULATED_FAILURE/);

  assert.equal(e.findFirstFreeCycle('comm-concur', 'p1', 'megillah'), 1);

  const resA = e.executeObligationTransaction({
    communityId: 'comm-concur',
    periodId: 'p1',
    itemId: 'megillah',
    requestedCycle: 1,
    actorId: 'user-a',
    idempotencyKey: 'idem-key-1'
  });
  assert.equal(resA.success, true);
  assert.equal(resA.assignedCycle, 1);

  const resReplay = e.executeObligationTransaction({
    communityId: 'comm-concur',
    periodId: 'p1',
    itemId: 'megillah',
    requestedCycle: 1,
    actorId: 'user-a',
    idempotencyKey: 'idem-key-1'
  });
  assert.equal(resReplay.success, true);
  assert.equal(resReplay.isDuplicate, true);

  assert.throws(() => {
    e.executeObligationTransaction({
      communityId: 'comm-concur',
      periodId: 'p1',
      itemId: 'megillah',
      requestedCycle: 2,
      actorId: 'user-a',
      idempotencyKey: 'idem-key-1'
    });
  }, /IDEMPOTENCY_CONFLICT/);
});

test('Stage B: 5. Transfer, cancellation, and progress preservation', async () => {
  const e = new Engine();
  const a = new Auth();
  const s = new Service(e, a);

  e.createCommunity('comm-xfer');
  e.createPeriod('comm-xfer', 'p1', 'OPEN');
  e.registerItem('comm-xfer', 'p1', 'sukkah', 56);

  e.createGlobalAccount('original-owner', { name: 'בעלים מקורי' });
  e.createGlobalAccount('new-owner', { name: 'בעלים חדש' });
  e.createGlobalAccount('admin-user', { name: 'גבאי' });

  e.addCommunityMembership('comm-xfer', 'original-owner');
  e.addCommunityMembership('comm-xfer', 'new-owner');
  e.addCommunityMembership('comm-xfer', 'admin-user');

  a.provision('original-owner', 'comm-xfer', 'MEMBER');
  a.provision('new-owner', 'comm-xfer', 'MEMBER');
  a.provision('admin-user', 'comm-xfer', 'LOCAL_ADMIN', true, { adminPassword: 'admin-pass' });

  const sOrig = a.consumeLink(a.issueLink('original-owner', 'comm-xfer'));
  const sNew = a.consumeLink(a.issueLink('new-owner', 'comm-xfer'));
  const sAdmin = a.consumeLink(a.issueLink('admin-user', 'comm-xfer'));
  a.verifyAdmin(sAdmin, 'admin-pass');

  s.create(sOrig, {
    communityId: 'comm-xfer',
    periodId: 'p1',
    itemId: 'sukkah',
    requestedCycle: 1,
    idempotencyKey: 'orig-1',
    owner: 'original-owner'
  });

  const prog1 = s.progress(sOrig, {
    communityId: 'comm-xfer',
    periodId: 'p1',
    itemId: 'sukkah',
    cycle: 1,
    owner: 'original-owner',
    from: 1,
    to: 20,
    marked: true,
    revision: 0
  });
  assert.equal(prog1.progress.length, 20);

  const xfer1 = s.adminTransfer(sAdmin, {
    communityId: 'comm-xfer',
    periodId: 'p1',
    itemId: 'sukkah',
    cycle: 1,
    owner: 'original-owner',
    target: 'new-owner',
    keep: true,
    revision: 1
  });
  assert.equal(xfer1.actorId, 'new-owner');
  assert.equal(xfer1.progress.length, 20);

  assert.throws(() => {
    s.read(sOrig, {
      communityId: 'comm-xfer',
      periodId: 'p1',
      itemId: 'sukkah',
      cycle: 1,
      owner: 'original-owner'
    });
  }, /NOT_FOUND/);

  const prog2 = s.progress(sNew, {
    communityId: 'comm-xfer',
    periodId: 'p1',
    itemId: 'sukkah',
    cycle: 1,
    owner: 'new-owner',
    from: 21,
    to: 56,
    marked: true,
    revision: 2
  });
  assert.equal(prog2.progress.length, 56);

  const comp = s.complete(sNew, {
    communityId: 'comm-xfer',
    periodId: 'p1',
    itemId: 'sukkah',
    cycle: 1,
    owner: 'new-owner',
    revision: 3
  });
  assert.equal(comp.status, 'COMPLETED');

  assert.throws(() => {
    s.adminReopen(sAdmin, {
      communityId: 'comm-xfer',
      periodId: 'p1',
      itemId: 'sukkah',
      cycle: 1,
      owner: 'new-owner',
      confirmed: false,
      revision: 4
    });
  }, /CONFIRM_REQUIRED/);

  const reopened = s.adminReopen(sAdmin, {
    communityId: 'comm-xfer',
    periodId: 'p1',
    itemId: 'sukkah',
    cycle: 1,
    owner: 'new-owner',
    confirmed: true,
    revision: 4
  });
  assert.equal(reopened.status, 'COMMITTED');
});

test('Stage B: 6. approveCancel shift behavior without gaps and PENDING_TRANSFER_REVIEW', async () => {
  const e = new Engine();
  const a = new Auth();
  const s = new Service(e, a);

  e.createCommunity('comm-shift');
  e.createPeriod('comm-shift', 'p1', 'OPEN');
  e.registerItem('comm-shift', 'p1', 'taanit', 31);

  for (const u of ['u1', 'u2', 'u3', 'adm']) {
    e.createGlobalAccount(u, { name: u });
    e.addCommunityMembership('comm-shift', u);
    a.provision(u, 'comm-shift', u === 'adm' ? 'LOCAL_ADMIN' : 'MEMBER');
  }

  const s1 = a.consumeLink(a.issueLink('u1', 'comm-shift'));
  const s2 = a.consumeLink(a.issueLink('u2', 'comm-shift'));
  const s3 = a.consumeLink(a.issueLink('u3', 'comm-shift'));
  const sAdm = a.consumeLink(a.issueLink('adm', 'comm-shift'));

  s.create(s1, { communityId: 'comm-shift', periodId: 'p1', itemId: 'taanit', requestedCycle: 1, idempotencyKey: 'k1', owner: 'u1' });
  s.create(s2, { communityId: 'comm-shift', periodId: 'p1', itemId: 'taanit', requestedCycle: 2, idempotencyKey: 'k2', owner: 'u2' });
  s.create(s3, { communityId: 'comm-shift', periodId: 'p1', itemId: 'taanit', requestedCycle: 3, idempotencyKey: 'k3', owner: 'u3' });

  s.requestCancel(s1, { communityId: 'comm-shift', periodId: 'p1', itemId: 'taanit', cycle: 1, owner: 'u1' });
  s.requestCancel(s2, { communityId: 'comm-shift', periodId: 'p1', itemId: 'taanit', cycle: 2, owner: 'u2' });

  // Approving cycle 1 when cycle 2 is also pending cancel must throw PENDING_TRANSFER_REVIEW
  assert.throws(() => {
    s.approveCancel(sAdm, { communityId: 'comm-shift', periodId: 'p1', itemId: 'taanit', cycle: 1, owner: 'u1' });
  }, /PENDING_TRANSFER_REVIEW/);

  // Approve cycle 2 first, shifting cycle 3 down to cycle 2
  const cancelC2 = s.approveCancel(sAdm, { communityId: 'comm-shift', periodId: 'p1', itemId: 'taanit', cycle: 2, owner: 'u2' });
  assert.equal(cancelC2.cancelled.actorId, 'u2');
  assert.equal(cancelC2.moved.actorId, 'u3');
  assert.equal(cancelC2.moved.cycleNumber, 2);

  // Now cycle 2 has u3 with COMMITTED status. Approving cycle 1 succeeds and shifts u3 to cycle 1!
  const cancelC1 = s.approveCancel(sAdm, { communityId: 'comm-shift', periodId: 'p1', itemId: 'taanit', cycle: 1, owner: 'u1' });
  assert.equal(cancelC1.cancelled.actorId, 'u1');
  assert.equal(cancelC1.moved.actorId, 'u3');
  assert.equal(cancelC1.moved.cycleNumber, 1);

  // Verify u3 is now at cycle 1
  const finalCycle1 = s.read(sAdm, { communityId: 'comm-shift', periodId: 'p1', itemId: 'taanit', cycle: 1, owner: 'u3', admin: true });
  assert.equal(finalCycle1.actorId, 'u3');
  assert.equal(finalCycle1.cycleNumber, 1);

  // Cycles 2 and 3 no longer exist
  assert.throws(() => {
    s.read(sAdm, { communityId: 'comm-shift', periodId: 'p1', itemId: 'taanit', cycle: 2, owner: 'u3', admin: true });
  }, /NOT_FOUND/);
  assert.throws(() => {
    s.read(sAdm, { communityId: 'comm-shift', periodId: 'p1', itemId: 'taanit', cycle: 3, owner: 'u3', admin: true });
  }, /NOT_FOUND/);
});

test('Stage B: 7. Period status transition and enforcement', async () => {
  const e = new Engine();
  const a = new Auth();
  const s = new Service(e, a);

  e.createCommunity('comm-status');
  e.createPeriod('comm-status', 'p1', 'OPEN');
  e.registerItem('comm-status', 'p1', 'moed_katan', 29);

  e.createGlobalAccount('learner-1', { name: 'לומד' });
  e.addCommunityMembership('comm-status', 'learner-1');
  a.provision('learner-1', 'comm-status', 'MEMBER');

  const sess = a.consumeLink(a.issueLink('learner-1', 'comm-status'));

  assert.throws(() => e.setPeriodStatus('comm-status', 'p1', 'PENDING'), /INVALID_PERIOD/);
  assert.throws(() => e.setPeriodStatus('comm-status', 'p_nonexistent', 'CLOSED'), /UNKNOWN_PERIOD/);

  e.setPeriodStatus('comm-status', 'p1', 'CLOSED');

  assert.throws(() => {
    s.create(sess, {
      communityId: 'comm-status',
      periodId: 'p1',
      itemId: 'moed_katan',
      requestedCycle: 1,
      idempotencyKey: 'closed-fail',
      owner: 'learner-1'
    });
  }, /PERIOD_CLOSED/);

  e.setPeriodStatus('comm-status', 'p1', 'OPEN');

  const openRes = s.create(sess, {
    communityId: 'comm-status',
    periodId: 'p1',
    itemId: 'moed_katan',
    requestedCycle: 1,
    idempotencyKey: 'open-success',
    owner: 'learner-1'
  });
  assert.equal(openRes.success, true);
  assert.equal(openRes.assignedCycle, 1);
});

test('Stage B: 8. Dynamic preview dispatch: community scoping and selfRegister security', async () => {
  const c1 = newClient();
  const c2 = newClient();

  const r1 = dispatch('selfRegister', { name: 'משתמש א', phone: '0531112233', last4: '2233', owner: 'admin-takeover-hack' }, c1);
  assert.notEqual(r1.owner, 'admin-takeover-hack');
  assert.ok(r1.owner.startsWith('self-'));

  dispatch('login', { token: r1.token }, c1);
  assert.equal(c1.owner, r1.owner);

  const catDemo = dispatch('catalog', {}, c1);
  assert.ok(catDemo.length > 0);

  const reqLogin = dispatch('requestLogin', { phone: '0531112233', last4: '2233' }, c2);
  assert.equal(reqLogin.owner, r1.owner);

  assert.throws(() => {
    dispatch('requestLogin', { phone: '0531112233', last4: '2233', communityId: 'non-existent-comm' }, c2);
  }, /INVALID_CREDENTIALS/);
});
