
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

test('Audit 1525: Point 2 - isStale safe check for generation 0, missing parameter, and event objects', () => {
  const env = createEnv();

  // Initial generation is 0
  assert.equal(env.evalIn('currentNavGeneration'), 0);
  assert.equal(env.evalIn('isStale(0)'), false);
  assert.equal(env.evalIn('isStale(1)'), true);

  // Missing or non-number parameters must not be falsely treated as stale
  assert.equal(env.evalIn('isStale()'), false);
  assert.equal(env.evalIn('isStale(undefined)'), false);
  assert.equal(env.evalIn('isStale(null)'), false);
  assert.equal(env.evalIn('isStale({ type: "click" })'), false);
  assert.equal(env.evalIn('isStale("0")'), false);

  // When generation advances to 3
  env.evalIn('currentNavGeneration = 3');
  assert.equal(env.evalIn('isStale(0)'), true);
  assert.equal(env.evalIn('isStale(2)'), true);
  assert.equal(env.evalIn('isStale(3)'), false);
  assert.equal(env.evalIn('isStale(4)'), true);
  assert.equal(env.evalIn('isStale(undefined)'), false);
  assert.equal(env.evalIn('isStale({ type: "click" })'), false);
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
