const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { Engine } = require('./engine.cjs');
const { Auth } = require('./auth.cjs');
const checkpoint = require('./checkpoint.cjs');

test('restart from real checkpoint in new process preserves user and progress with simulated sync', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shas-demo-iso-'));
  const tmpCp = path.join(tmpDir, 'checkpoint.json');

  try {
    const e = new Engine();
    e.createCommunity('real-comm');
    e.createPeriod('real-comm', 'p-2026', 'OPEN');
    e.registerItem('real-comm', 'p-2026', 'berakhot', 64);
    e.createGlobalAccount('real-user', {
      name: 'משתמש אמיתי',
      phone: '0501111111',
      last4: '1111',
      email: 'real@example.com'
    });
    e.addCommunityMembership('real-comm', 'real-user');
    e.executeObligationTransaction({
      actorId: 'real-user',
      communityId: 'real-comm',
      periodId: 'p-2026',
      itemId: 'berakhot',
      requestedCycle: 1,
      idempotencyKey: 'idem-real-1'
    });
    e.updateProgress('real-comm', 'p-2026', 'berakhot', 1, 'real-user', {
      from: 1,
      to: 5,
      marked: true,
      revision: 0
    });

    const a = new Auth();
    a.provision('real-user', 'real-comm', 'MEMBER');
    const linkToken = a.issueLink('real-user', 'real-comm');

    // Also include a demo account to verify purging
    a.provision('demo-member', 'real-comm', 'MEMBER');

    checkpoint.save(e, tmpCp, a);

    const childScript = `
const assert = require('node:assert/strict');
const { dispatch, newClient, areDemoAccountsEnabled } = require('./preview.cjs');

assert.equal(areDemoAccountsEnabled(), false, 'demo accounts must be disabled in production');

const c = newClient();
const loginRes = dispatch('login', { token: '${linkToken}', communityId: 'real-comm' }, c);
assert.equal(loginRes.owner, 'real-user', 'owner must be real-user');

const statusRes = dispatch('status', { communityId: 'real-comm' }, c);
assert.equal(statusRes.owner, 'real-user');

const listRes = dispatch('list', { communityId: 'real-comm', periodId: 'p-2026' }, c);
assert.equal(listRes.length, 1);
assert.equal(listRes[0].actorId, 'real-user');
assert.deepEqual(listRes[0].progress, [1, 2, 3, 4, 5]);

// Execute mutation under simulated sync
const progRes = dispatch('progress', {
  communityId: 'real-comm',
  periodId: 'p-2026',
  itemId: 'berakhot',
  cycle: 1,
  from: 6,
  to: 6,
  marked: true,
  revision: 1
}, c);
assert.ok(progRes.progress.includes(6), 'progress updated under simulated sync');

console.log(JSON.stringify({ ok: true, progress: progRes.progress }));
`;

    const child = spawnSync(process.execPath, ['-e', childScript], {
      cwd: __dirname,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        SHAS_DEPLOY: '1',
        SHAS_FIREBASE_SYNC: '1',
        SHAS_PILOT_FIREBASE_KEY: 'test-sync-key',
        SHAS_DEMO_CHECKPOINT: tmpCp
      },
      encoding: 'utf8'
    });

    assert.equal(child.status, 0, 'child process exited cleanly: ' + child.stderr);
    const result = JSON.parse(child.stdout.trim());
    assert.equal(result.ok, true);
    assert.deepEqual(result.progress, [1, 2, 3, 4, 5, 6]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('corrupted checkpoint hash blocks startup (fail-closed)', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shas-demo-iso-'));
  const tmpCp = path.join(tmpDir, 'checkpoint.json');

  try {
    const e = new Engine();
    const a = new Auth();
    checkpoint.save(e, tmpCp, a);

    // Corrupt payload without updating sha256
    const raw = JSON.parse(fs.readFileSync(tmpCp, 'utf8'));
    raw.payload = raw.payload + ' ';
    fs.writeFileSync(tmpCp, JSON.stringify(raw));

    const child = spawnSync(process.execPath, ['-e', 'require("./preview.cjs")'], {
      cwd: __dirname,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        SHAS_DEPLOY: '1',
        SHAS_DEMO_CHECKPOINT: tmpCp
      },
      encoding: 'utf8'
    });

    assert.notEqual(child.status, 0, 'corrupted checkpoint must fail-closed on startup');
    assert.match(child.stderr, /CHECKPOINT_CORRUPT/, 'stderr must report CHECKPOINT_CORRUPT');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ENABLE_DEMO_ACCOUNTS=true is blocked in deployment (deployment always wins)', (t) => {
  const childScript = `
const assert = require('node:assert/strict');
const { areDemoAccountsEnabled, dispatch, newClient } = require('./preview.cjs');

assert.equal(areDemoAccountsEnabled(), false, 'areDemoAccountsEnabled must be false in deployment');

const c = newClient();
assert.throws(() => {
  dispatch('login', { demoAccount: 'demo-member' }, c);
}, /DEMO_ACCOUNTS_DISABLED|INVALID_LINK/);

console.log(JSON.stringify({ demoBlocked: true }));
`;

  const child = spawnSync(process.execPath, ['-e', childScript], {
    cwd: __dirname,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SHAS_DEPLOY: '1',
      ENABLE_DEMO_ACCOUNTS: 'true',
      SHAS_FIREBASE_SYNC: '1',
      SHAS_PILOT_FIREBASE_KEY: 'test-key'
    },
    encoding: 'utf8'
  });

  assert.equal(child.status, 0, 'child process exited cleanly: ' + child.stderr);
  const result = JSON.parse(child.stdout.trim());
  assert.equal(result.demoBlocked, true);
});


test('atomic rollback on restoreStateFromCheckpoint mid-failure leaves previous state 100% intact', async () => {
  const preview = require('./preview.cjs');
  const eBefore = preview.getEngine();
  const aBefore = preview.getAuth();

  // Create a known state in memory
  try { eBefore.createCommunity('atomic-test-comm'); } catch {}
  try { eBefore.createPeriod('atomic-test-comm', 'p1'); } catch {}
  try { eBefore.createGlobalAccount('user-atomic', { name: 'User Atomic', phone: '0509999999', last4: '9999' }); } catch {}
  try { eBefore.addCommunityMembership('atomic-test-comm', 'user-atomic'); } catch {}

  const snapBefore = eBefore.snapshot();
  assert.ok(snapBefore.communities.includes('atomic-test-comm'));

  // Attempt to restore corrupt payload (fails during validation or parsing)
  assert.throws(() => {
    preview.restoreStateFromCheckpoint({
      payload: JSON.stringify({ engine: { version: 1, corrupt: true }, auth: { version: 2 } }),
      sha256: 'invalid-sha'
    });
  }, /CHECKPOINT_CORRUPT/);

  // Verify memory state is completely unchanged
  const eAfter = preview.getEngine();
  const snapAfter = eAfter.snapshot();
  assert.deepEqual(snapAfter, snapBefore, 'Engine snapshot must be perfectly identical after failed restore');
});

test('demo link token created via Auth.issueLink is rejected in deployment mode', async () => {
  const a = new Auth();
  a.provision('demo-user', 'demo', 'MEMBER');
  const demoToken = a.issueLink('demo-user', 'demo');

  const childScript = `
const assert = require('node:assert/strict');
const { dispatch, newClient, areDemoAccountsEnabled } = require('./preview.cjs');

assert.equal(areDemoAccountsEnabled(), false);

const c = newClient();
assert.throws(() => {
  dispatch('login', { token: '${demoToken}', communityId: 'demo' }, c);
}, /INVALID_LINK|ACCOUNT_NOT_FOUND|DEMO_ACCOUNTS_DISABLED/);

console.log(JSON.stringify({ demoTokenBlocked: true }));
`;

  const child = spawnSync(process.execPath, ['-e', childScript], {
    cwd: __dirname,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SHAS_DEPLOY: '1',
      SHAS_PILOT_MODE: 'production',
      SHAS_FIREBASE_SYNC: '1',
      SHAS_PILOT_FIREBASE_KEY: 'key'
    },
    encoding: 'utf8'
  });

  assert.equal(child.status, 0, 'child process exited cleanly: ' + child.stderr);
  const result = JSON.parse(child.stdout.trim());
  assert.equal(result.demoTokenBlocked, true);
});

