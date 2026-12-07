
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, 'preview.html'), 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
if (!scriptMatch) throw new Error('No script tag found in preview.html');
const previewScript = scriptMatch[1];

function createEnv(fetchHandler) {
  const elements = {};
  function makeEl(id) {
    return {
      id,
      value: '',
      textContent: '',
      disabled: false,
      hidden: false,
      style: {},
      dataset: {},
      children: [],
      classList: { add() {}, remove() {}, contains() { return false; } },
      addEventListener() {},
      removeEventListener() {},
      replaceChildren(...nodes) { this.children = nodes; },
      append(...nodes) { this.children.push(...nodes); },
      appendChild(child) { this.children.push(child); },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
      },
      remove() {},
      setAttribute(k, v) { this[k] = v; },
      getAttribute(k) { return this[k]; },
      focus() {},
      click() { if (this.onclick) this.onclick(); }
    };
  }
  function $(id) {
    if (!elements[id]) elements[id] = makeEl(id);
    return elements[id];
  }

  const document = {
    getElementById: $,
    createElement(tag) { return makeEl(tag); },
    body: makeEl('body')
  };

  const window = {
    location: { hash: '', pathname: '/', search: '' },
    history: { replaceState() {} },
    addEventListener() {},
    removeEventListener() {}
  };

  const storage = {};
  const localStorage = {
    getItem(k) { return storage[k] || null; },
    setItem(k, v) { storage[k] = String(v); },
    removeItem(k) { delete storage[k]; }
  };

  const defaultFetch = async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : {};
    return {
      ok: true,
      json: async () => {
        if (body.action === 'listCommunities') return { ok: true, data: ['demo'] };
        if (body.action === 'listPeriods') return { ok: true, data: [{ periodId: 'demo', status: 'ACTIVE' }] };
        if (body.action === 'catalog') return { ok: true, data: [] };
        if (body.action === 'list') return { ok: true, data: [] };
        if (body.action === 'adminList') return { ok: true, data: [] };
        return { ok: true, data: {} };
      }
    };
  };

  const context = {
    document,
    window,
    $,
    Option: function(text, val) { this.text = text; this.value = val; },
    fetch: fetchHandler || defaultFetch,
    localStorage,
    crypto: { randomUUID: () => 'mock-uuid-' + Math.random().toString(36).slice(2) },
    confirm: () => true,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    console: { log: () => {}, warn: () => {}, error: () => {} },
    Blob: function() {},
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} }
  };

  vm.createContext(context);
  vm.runInContext(previewScript, context);
  const evalIn = (expr) => vm.runInContext(expr, context);
  return { context, elements, $, evalIn };
}

test('Audit 1525: Point 1 - api wrapper preserves explicit communityId and periodId scope', async () => {
  let capturedPayload = null;
  const env = createEnv(async (url, opts) => {
    const parsed = JSON.parse(opts.body);
    if (parsed.action === 'testExplicitScope') {
      capturedPayload = parsed.input;
      return { ok: true, json: async () => ({ ok: true, data: {} }) };
    }
    return {
      ok: true,
      json: async () => {
        if (parsed.action === 'catalog') return { ok: true, data: [] };
        if (parsed.action === 'listCommunities') return { ok: true, data: ['demo'] };
        if (parsed.action === 'listPeriods') return { ok: true, data: [{ periodId: 'demo', status: 'ACTIVE' }] };
        return { ok: true, data: [] };
      }
    };
  });

  // Call api directly with explicit scope
  await env.evalIn("api('testExplicitScope', { communityId: 'explicit-comm', periodId: 'explicit-period', foo: 'bar' })");
  assert.equal(capturedPayload.communityId, 'explicit-comm');
  assert.equal(capturedPayload.periodId, 'explicit-period');
  assert.equal(capturedPayload.foo, 'bar');

  // Call api without explicit scope: should default to currentCommunity & currentPeriod ('demo')
  await env.evalIn("api('testExplicitScope', { foo: 'baz' })");
  assert.equal(capturedPayload.communityId, 'demo');
  assert.equal(capturedPayload.periodId, 'demo');
  assert.equal(capturedPayload.foo, 'baz');
});

test('Audit 1529: Point 1 & 5 - isStale strict check treating undefined, non-numbers or wrong gen as stale', () => {
  const env = createEnv();

  // Initial generation is 0
  assert.equal(env.evalIn('currentNavGeneration'), 0);
  assert.equal(env.evalIn('isStale(0)'), false);
  assert.equal(env.evalIn('isStale(1)'), true);

  // Audit 1529: If gen is not a valid number, it must be treated as stale/invalid by default
  assert.equal(env.evalIn('isStale()'), true);
  assert.equal(env.evalIn('isStale(undefined)'), true);
  assert.equal(env.evalIn('isStale(null)'), true);
  assert.equal(env.evalIn('isStale({ type: "click" })'), true);
  assert.equal(env.evalIn('isStale("0")'), true);

  // When generation advances to 3
  env.evalIn('currentNavGeneration = 3');
  assert.equal(env.evalIn('isStale(0)'), true);
  assert.equal(env.evalIn('isStale(2)'), true);
  assert.equal(env.evalIn('isStale(3)'), false);
  assert.equal(env.evalIn('isStale(4)'), true);
  assert.equal(env.evalIn('isStale(undefined)'), true);
  assert.equal(env.evalIn('isStale({ type: "click" })'), true);
});

test('Audit 1525: Point 3 & 8 - periodSelect.onchange passes generation and disables controls', async () => {
  const env = createEnv(async (url, opts) => {
    const parsed = JSON.parse(opts.body);
    return {
      ok: true,
      json: async () => {
        if (parsed.action === 'catalog') return { ok: true, data: [] };
        if (parsed.action === 'list') return { ok: true, data: [] };
        if (parsed.action === 'listCommunities') return { ok: true, data: ['demo'] };
        if (parsed.action === 'listPeriods') return { ok: true, data: [{ periodId: 'demo', status: 'ACTIVE' }] };
        return { ok: true, data: [] };
      }
    };
  });

  env.evalIn('currentNavGeneration = 5');

  const periodSelect = env.$('periodSelect');
  periodSelect.value = 'next-period';
  await periodSelect.onchange();

  // Generation should have bumped to 6
  assert.equal(env.evalIn('currentNavGeneration'), 6);
  // Controls re-enabled after completion
  assert.equal(periodSelect.disabled, false);
  assert.equal(env.$('commSelect').disabled, false);
});

test('Audit 1525: Point 5 - admin.onclick handles manual click with Event object without stale rejection', async () => {
  let adminListCommReceived = null;

  const env = createEnv(async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.action === 'adminList') {
      adminListCommReceived = body.input.communityId;
      return { ok: true, json: async () => ({ ok: true, data: [{ id: 1, itemId: 'ברכות', actorId: 'u1', status: 'COMMITTED', progress: [] }] }) };
    }
    return {
      ok: true,
      json: async () => {
        if (body.action === 'catalog') return { ok: true, data: [] };
        if (body.action === 'listCommunities') return { ok: true, data: ['demo'] };
        if (body.action === 'listPeriods') return { ok: true, data: [{ periodId: 'demo', status: 'ACTIVE' }] };
        return { ok: true, data: [] };
      }
    };
  });

  env.evalIn('currentNavGeneration = 4');
  env.evalIn('currentCommunity = "karlin"');

  // Manual click passes a MouseEvent / Event object
  const fakeEvent = { type: 'click', preventDefault: () => {} };
  await env.$('admin').onclick(fakeEvent);

  assert.equal(adminListCommReceived, 'karlin');
  // Rows rendered
  assert.equal(env.$('rows').children.length > 0, true);
});

test('Audit 1525: Point 4 & 9 - Inverted out-of-order network responses discarded by generation guard', async () => {
  let resolveReq1 = null;
  const req1Promise = new Promise(res => { resolveReq1 = res; });

  const env = createEnv(async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.action === 'list') {
      if (body.input.communityId === 'slow-comm') {
        await req1Promise;
        return { ok: true, json: async () => ({ ok: true, data: [{ id: 'stale-unit', title: 'ישן' }] }) };
      }
      return { ok: true, json: async () => ({ ok: true, data: [{ id: 'fresh-unit', title: 'חדש' }] }) };
    }
    return {
      ok: true,
      json: async () => {
        if (body.action === 'catalog') return { ok: true, data: [] };
        if (body.action === 'listCommunities') return { ok: true, data: ['demo'] };
        if (body.action === 'listPeriods') return { ok: true, data: [{ periodId: 'demo', status: 'ACTIVE' }] };
        return { ok: true, data: [] };
      }
    };
  });

  // Start Gen 1 (slow)
  const gen1 = env.evalIn('++currentNavGeneration');
  env.evalIn('currentCommunity = "slow-comm"');
  const refresh1Promise = env.evalIn('refresh(' + gen1 + ')');

  // Start Gen 2 immediately (fast)
  const gen2 = env.evalIn('++currentNavGeneration');
  env.evalIn('currentCommunity = "fast-comm"');
  await env.evalIn('refresh(' + gen2 + ')');

  // Now resolve Gen 1 response
  resolveReq1();
  await refresh1Promise;

  // Stale response must not have overwritten currentCommunity
  assert.equal(env.evalIn('currentCommunity'), 'fast-comm');
});

test('Audit 1525: Point 6 & 7 - Community switch during retry suppresses stale DOM writes', async () => {
  let retryTriggered = false;
  const env = createEnv(async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.action === 'adminList') {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          data: [
            { itemId: 'שבת', actorId: 'user1', cycleNumber: 1, unitId: 1, status: 'COMMITTED', progress: [1], revision: 1 }
          ]
        })
      };
    }
    if (body.action === 'adminProgress') {
      if (!retryTriggered) {
        retryTriggered = true;
        // Simulate REVISION_CONFLICT
        return { ok: false, status: 409, json: async () => ({ ok: false, error: 'REVISION_CONFLICT', revision: 2 }) };
      }
      return { ok: true, json: async () => ({ ok: true, data: { success: true, revision: 2 } }) };
    }
    return {
      ok: true,
      json: async () => {
        if (body.action === 'catalog') return { ok: true, data: [] };
        if (body.action === 'listCommunities') return { ok: true, data: ['comm-a', 'comm-b'] };
        if (body.action === 'listPeriods') return { ok: true, data: [{ periodId: 'demo', status: 'ACTIVE' }] };
        return { ok: true, data: [] };
      }
    };
  });

  env.evalIn('currentCommunity = "comm-a"');
  await env.evalIn('renderAdmin(currentNavGeneration, "comm-a")');
  assert.equal(env.$('rows').children.length > 0, true);

  // Now switch community mid-flight
  env.evalIn('currentCommunity = "comm-b"');
  env.evalIn('currentNavGeneration = 99');

  // Stale renderAdmin on previous generation must not write to DOM
  env.$('rows').children = [];
  await env.evalIn('renderAdmin(1, "comm-a")');
  assert.equal(env.$('rows').children.length, 0); // Preserved empty, no stale render
});

test('Audit 1525: Point 8 & 9 - Login and Logout bump generation and isolate session state', async () => {
  const env = createEnv(async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.action === 'login') {
      return { ok: true, json: async () => ({ ok: true, data: { owner: 'test-user', communityId: 'comm-login' } }) };
    }
    if (body.action === 'logout') {
      return { ok: true, json: async () => ({ ok: true, data: {} }) };
    }
    return {
      ok: true,
      json: async () => {
        if (body.action === 'catalog') return { ok: true, data: [] };
        if (body.action === 'listCommunities') return { ok: true, data: ['comm-login', 'demo'] };
        if (body.action === 'listPeriods') return { ok: true, data: [{ periodId: 'demo', status: 'ACTIVE' }] };
        return { ok: true, data: [] };
      }
    };
  });

  const genStart = env.evalIn('currentNavGeneration');
  env.$('tokenInput').value = 'valid-token';
  await env.$('loginWithToken').onclick();

  const genAfterLogin = env.evalIn('currentNavGeneration');
  assert.ok(genAfterLogin > genStart);
  assert.equal(env.evalIn('currentCommunity'), 'comm-login');

  // Stale call on previous generation should be rejected
  assert.equal(env.evalIn('isStale(' + genStart + ')'), true);

  // Logout bumps generation again and clears state
  await env.$('logout').onclick();
  const genAfterLogout = env.evalIn('currentNavGeneration');
  assert.ok(genAfterLogout > genAfterLogin);
  assert.equal(env.evalIn('currentCommunity'), 'demo');
  assert.equal(env.evalIn('isStale(' + genAfterLogin + ')'), true);
});

test('Audit 1525: Point 9 - Network failure handled gracefully without throwing unhandled rejection', async () => {
  const env = createEnv(async () => {
    throw new Error('NETWORK_TIMEOUT');
  });

  // Call admin onclick with failing network - should be caught and status reported
  await env.$('admin').onclick();
  assert.ok(env.$('msg').textContent.includes('שגיאה'));
});

test('Audit 1529: Load failure with old selection and no owner keeps commit disabled and clears selection', async () => {
  let failCatalog = false;
  const env = createEnv(async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.action === 'status') {
      return { ok: true, json: async () => ({ ok: true, data: { owner: null, admin: false } }) };
    }
    if (body.action === 'catalog') {
      if (failCatalog) {
        return { ok: false, error: 'CATALOG_FETCH_ERROR' };
      }
      return { ok: true, json: async () => ({ ok: true, data: [{ itemId: 'ברכות', units: 64, cycle: 1 }] }) };
    }
    if (body.action === 'listCommunities') return { ok: true, json: async () => ({ ok: true, data: ['demo'] }) };
    if (body.action === 'listPeriods') return { ok: true, json: async () => ({ ok: true, data: [{ periodId: 'demo', status: 'ACTIVE' }] }) };
    if (body.action === 'stats') return { ok: true, json: async () => ({ ok: true, data: { participants: 0, commitments: 0, completed: 0 } }) };
    return { ok: true, json: async () => ({ ok: true, data: [] }) };
  });

  // Step 1: Initial successful load and setup of a selection
  await env.evalIn('load(currentNavGeneration)');
  env.$('items').value = 'ברכות';
  env.evalIn('select()');
  assert.ok(env.evalIn('selection') !== null);

  // But user is not logged in / not owner, so commit must remain disabled or gated
  await env.evalIn('refresh(currentNavGeneration)');
  assert.equal(env.$('commit').disabled, true);
  assert.equal(env.evalIn('currentOwner'), null);

  // Step 2: Now simulate a period change where catalog load fails
  failCatalog = true;
  env.$('periodSelect').value = 'period-fail';
  await env.$('periodSelect').onchange();

  // Commit must stay disabled, selection must be cleared, msg must display error
  assert.equal(env.$('commit').disabled, true);
  assert.equal(env.evalIn('selection'), null);
  assert.equal(env.evalIn('catalog').length, 0);
  assert.ok(env.$('msg').textContent.includes('שגיאה'));
});

test('Audit 1529: Mid-flight period switch discards late network responses', async () => {
  let resolveSlowReq = null;
  const slowReqPromise = new Promise(res => { resolveSlowReq = res; });

  const env = createEnv(async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.action === 'catalog') {
      if (body.input.periodId === 'slow-period') {
        await slowReqPromise;
        return { ok: true, json: async () => ({ ok: true, data: [{ itemId: 'מסכת-ישנה', units: 10, cycle: 1 }] }) };
      }
      return { ok: true, json: async () => ({ ok: true, data: [{ itemId: 'מסכת-חדשה', units: 20, cycle: 1 }] }) };
    }
    if (body.action === 'listCommunities') return { ok: true, json: async () => ({ ok: true, data: ['demo'] }) };
    if (body.action === 'listPeriods') return { ok: true, json: async () => ({ ok: true, data: [{ periodId: 'demo', status: 'ACTIVE' }, { periodId: 'slow-period', status: 'ACTIVE' }, { periodId: 'fast-period', status: 'ACTIVE' }] }) };
    if (body.action === 'stats') return { ok: true, json: async () => ({ ok: true, data: { participants: 0, commitments: 0, completed: 0 } }) };
    if (body.action === 'status') return { ok: true, json: async () => ({ ok: true, data: { owner: 'user1', admin: false } }) };
    return { ok: true, json: async () => ({ ok: true, data: [] }) };
  });

  // Start slow period switch (Gen 1)
  env.$('periodSelect').value = 'slow-period';
  const slowChange = env.$('periodSelect').onchange();

  // Start fast period switch immediately (Gen 2)
  env.$('periodSelect').value = 'fast-period';
  await env.$('periodSelect').onchange();

  assert.equal(env.evalIn('currentPeriod'), 'fast-period');
  assert.equal(env.evalIn('catalog')[0]?.itemId, 'מסכת-חדשה');

  // Now resolve slow request from Gen 1
  resolveSlowReq();
  await slowChange;

  // Stale catalog response from Gen 1 must NOT overwrite Gen 2 catalog
  assert.equal(env.evalIn('currentPeriod'), 'fast-period');
  assert.equal(env.evalIn('catalog')[0]?.itemId, 'מסכת-חדשה');
});

test('Audit 1529: Mid-flight account logout/switch discards pending requests and resets session', async () => {
  let resolvePending = null;
  const pendingPromise = new Promise(res => { resolvePending = res; });

  const env = createEnv(async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.action === 'status') {
      if (body.input.communityId === 'pre-logout') {
        await pendingPromise;
        return { ok: true, json: async () => ({ ok: true, data: { owner: 'stale-user', admin: true } }) };
      }
      return { ok: true, json: async () => ({ ok: true, data: { owner: null, admin: false } }) };
    }
    if (body.action === 'logout') {
      return { ok: true, json: async () => ({ ok: true, data: {} }) };
    }
    if (body.action === 'listCommunities') return { ok: true, json: async () => ({ ok: true, data: ['demo'] }) };
    if (body.action === 'listPeriods') return { ok: true, json: async () => ({ ok: true, data: [{ periodId: 'demo', status: 'ACTIVE' }] }) };
    if (body.action === 'catalog') return { ok: true, json: async () => ({ ok: true, data: [] }) };
    if (body.action === 'stats') return { ok: true, json: async () => ({ ok: true, data: { participants: 0, commitments: 0, completed: 0 } }) };
    return { ok: true, json: async () => ({ ok: true, data: [] }) };
  });

  // Initial logged-in state simulation
  env.evalIn('currentOwner = "stale-user"');
  env.evalIn('currentCommunity = "pre-logout"');
  const gen1 = env.evalIn('++currentNavGeneration');
  const pendingRefresh = env.evalIn('refresh(' + gen1 + ')');

  // User logs out mid-flight
  await env.$('logout').onclick();

  // State cleared immediately
  assert.equal(env.evalIn('currentOwner'), null);
  assert.equal(env.evalIn('selection'), null);
  assert.equal(env.$('commit').disabled, true);

  // Now resolve the stale pending refresh
  resolvePending();
  await pendingRefresh;

  // Stale user must not have been restored
  assert.equal(env.evalIn('currentOwner'), null);
  assert.equal(env.$('commit').disabled, true);
});
