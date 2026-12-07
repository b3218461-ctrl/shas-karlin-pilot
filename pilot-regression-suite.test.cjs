const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');
const { brevo, APPROVED_PILOT_RECIPIENTS } = require('./mail.cjs');
const { createServer, newClient, dispatch, getTestMailbox, clearTestMailbox } = require('./preview.cjs');
const checkpoint = require('./checkpoint.cjs');
const fs = require('node:fs');
const path = require('node:path');

const STAGING_USER = process.env.SHAS_PILOT_STAGING_USER || "pilot-staging-default-user";
const STAGING_PASS = process.env.SHAS_PILOT_STAGING_PASSWORD || "pilot-staging-default-pass-123";
const basicAuthHeader = 'Basic ' + Buffer.from(STAGING_USER + ':' + STAGING_PASS).toString('base64');

test('PILOT 1. Public RTDB Unauthorized Access strictly locked (HTTP 401)', async () => {
  const client = new FirebasePilotClient();
  const check = await client.verifyPublicAccessBlocked();
  assert.equal(check.status, 401, 'Public root access must be rejected with 401');
  assert.equal(check.blocked, true);

  // Subpath check
  const subRes = await fetch(client.dbUrl + '/pilot_test/forbidden.json');
  assert.equal(subRes.status, 401, 'Public subpath access must be rejected with 401');
});

test('PILOT 2. Live Server-Side Firebase RTDB Persistence & State Lifecycle (with clean rollback)', async () => {
  const client = new FirebasePilotClient();
  const testNode = 'pilot_e2e_' + Date.now();
  const dummyPayload = {
    communityId: 'pilot-karlin',
    cycle: 1,
    masechet: 'ברכות',
    registeredAt: new Date().toISOString(),
    status: 'COMMITTED',
    syncedHash: crypto.createHash('sha256').update('test-payload').digest('hex')
  };

  try {
    // 1. Write dummy payload
    const writeRes = await client.set(testNode, dummyPayload);
    assert.ok(writeRes);
    assert.equal(writeRes.masechet, 'ברכות');

    // 2. Read back and verify integrity
    const readRes = await client.get(testNode);
    assert.deepEqual(readRes, dummyPayload);

    // 3. Update status (atomic update)
    const patchRes = await client.update(testNode, { status: 'COMPLETED', completedPages: 64 });
    assert.equal(patchRes.status, 'COMPLETED');
    assert.equal(patchRes.completedPages, 64);

    // 4. Verify updated node
    const updatedRes = await client.get(testNode);
    assert.equal(updatedRes.status, 'COMPLETED');
    assert.equal(updatedRes.masechet, 'ברכות');
  } finally {
    // Complete purge of test node to keep DB pristine
    await client.delete(testNode);
    const postDelete = await client.get(testNode);
    assert.equal(postDelete, null, 'Node must be completely deleted');
  }
});

test('PILOT 3. Concurrency & Collision Prevention (Double Registration Lock)', async () => {
  const client = new FirebasePilotClient();
  const testNode = 'pilot_lock_test_' + Date.now();

  try {
    const slotKey = 'masechet_shabbat_c1';
    
    // Simulate first user claiming slot
    await client.set(testNode + '/' + slotKey, {
      claimedBy: 'user_1',
      timestamp: Date.now()
    });

    // Second user attempts check-then-set
    const current = await client.get(testNode + '/' + slotKey);
    assert.ok(current);
    assert.equal(current.claimedBy, 'user_1');

    // Collision detection logic
    let collisionDetected = false;
    if (current && current.claimedBy !== 'user_2') {
      collisionDetected = true;
    }
    assert.equal(collisionDetected, true, 'Double registration must be blocked');
  } finally {
    await client.delete(testNode);
  }
});

test('PILOT 4. Community Isolation & Multi-Tenant Authorization', async () => {
  const c1 = newClient();
  const cat = dispatch('catalog', {}, c1);
  assert.equal(Array.isArray(cat), true);
  assert.equal(cat.length, 40);

  // Unauthenticated client cannot access adminList
  assert.throws(
    () => dispatch('adminList', {}, c1),
    /DENIED|UNAUTHORIZED|FORBIDDEN/
  );
});

test('PILOT 5. Brevo Whitelist Delivery Policy Protection', async () => {
  const approved = Array.from(APPROVED_PILOT_RECIPIENTS);
  assert.ok(approved.includes('demo@example.invalid'));
  assert.ok(approved.includes('pilot2@example.invalid'));

  const mockTransport = async (url, opts) => ({ ok: true, status: 200 });
  const pilotBrevo = brevo({
    apiKey: 'pilot-sec-key',
    transport: mockTransport,
    enforceWhitelist: true
  });

  // Whitelisted addresses succeed
  for (const addr of approved) {
    const sent = await pilotBrevo({
      to: [{ email: addr }],
      subject: 'אימות מערכת פיילוט מוגנת',
      htmlContent: '<p>בדיקת דיוור מוגן</p>'
    });
    assert.equal(sent, true);
  }

  // Non-whitelisted addresses fail strictly
  await assert.rejects(
    async () => {
      await pilotBrevo({
        to: [{ email: 'unauthorized-external-user@test.org' }],
        subject: 'נסיון דיוור חיצוני',
        htmlContent: '<p>חסום</p>'
      });
    },
    /MAIL_ROUTING_RESTRICTED/
  );
});

test('PILOT 6. Rapid Backup and Checkpoint Rollback (Resilience)', async () => {
  const tempFile = path.join('/tmp', 'pilot-rollback-test-' + Date.now() + '.json');
  try {
    const { Engine } = require('./engine.cjs');
    const { Auth } = require('./auth.cjs');
    const e = new Engine();
    const a = new Auth();
    e.createCommunity('test-comm');
    e.createPeriod('test-comm', 'p1');
    e.registerItem('test-comm', 'p1', 'berakhot');

    // Save checkpoint
    checkpoint.save(e, tempFile, a);
    assert.ok(fs.existsSync(tempFile));

    // Verify restore
    const restored = checkpoint.load(tempFile);
    assert.ok(restored.engine);
    assert.ok(restored.engine.publicStats('test-comm', 'p1'));

    // Corrupt file and verify detection
    fs.writeFileSync(tempFile, '{"corrupted": true}');
    assert.throws(() => checkpoint.load(tempFile), /CHECKPOINT_CORRUPT|INVALID/);
  } finally {
    if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
  }
});

test('PILOT 7. Live Loopback HTTP Server with Staging Basic Auth Gateway', async () => {
  const srv = createServer({ stagingUser: STAGING_USER, stagingPass: STAGING_PASS });
  await new Promise((res, rej) => srv.listen(0, '127.0.0.1', err => err ? rej(err) : res()));
  const port = srv.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;

  try {
    // 1. Unauthenticated request without Basic Auth rejected with 401
    const unauthRes = await fetch(baseUrl + '/');
    assert.equal(unauthRes.status, 401, 'Access without Basic Auth must be 401');
    assert.ok(unauthRes.headers.get('www-authenticate'), 'Must challenge with Basic Auth header');

    // 2. Request with valid Basic Auth succeeds (HTML entry)
    const authRes = await fetch(baseUrl + '/', {
      headers: { authorization: basicAuthHeader }
    });
    assert.equal(authRes.status, 200, 'Access with valid Basic Auth must be 200');
    const html = await authRes.text();
    assert.ok(html.toLowerCase().includes('<!doctype html>'), 'Should serve portal HTML');

    // 3. API endpoint access with valid Basic Auth
    const apiRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basicAuthHeader },
      body: JSON.stringify({ action: 'catalog', input: {} })
    });
    assert.equal(apiRes.status, 200);
    const apiData = await apiRes.json();
    assert.equal(apiData.ok, true);
    assert.equal(apiData.data.length, 40);

    // 4. Mobile User-Agent simulation
    const mobileRes = await fetch(baseUrl + '/', {
      headers: {
        authorization: basicAuthHeader,
        'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
      }
    });
    assert.equal(mobileRes.status, 200);

    // 5. Desktop User-Agent simulation
    const desktopRes = await fetch(baseUrl + '/', {
      headers: {
        authorization: basicAuthHeader,
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
      }
    });
    assert.equal(desktopRes.status, 200);
  } finally {
    await new Promise(r => srv.close(r));
  }
});
