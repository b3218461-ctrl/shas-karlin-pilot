const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'src', 'preview.html'), 'utf8');
const serverSource = fs.readFileSync(path.join(__dirname, 'src', 'preview.cjs'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function env(fetchHandler, confirmHandler = () => true) {
  const elements = {};
  function el(id) {
    return elements[id] ||= {
      id, value: '', textContent: '', disabled: false, hidden: false, checked: false,
      style: {}, dataset: {}, children: [],
      classList: { add() {}, remove() {}, contains() { return false; } },
      addEventListener() {}, removeEventListener() {},
      replaceChildren(...nodes) { this.children = nodes; },
      append(...nodes) { this.children.push(...nodes); },
      appendChild(node) { this.children.push(node); },
      removeChild(node) { this.children = this.children.filter(x => x !== node); },
      remove() {}, focus() {},
      setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k]; },
      click() { return this.onclick?.(); }
    };
  }
  const document = {
    getElementById: el,
    createElement: tag => el('created-' + tag + '-' + Math.random()),
    createTextNode: text => ({ textContent: text }),
    body: el('body')
  };
  const storage = {};
  const context = {
    document,
    window: { location: { hash: '', pathname: '/', search: '' }, history: { replaceState() {} }, addEventListener() {}, removeEventListener() {} },
    localStorage: { getItem: k => storage[k] || null, setItem: (k,v) => storage[k] = String(v), removeItem: k => delete storage[k] },
    Option: function(text, value) { this.text = text; this.value = value; },
    fetch: fetchHandler,
    crypto: { randomUUID: (() => { let n = 0; return () => 'uuid-' + (++n); })() },
    confirm: confirmHandler,
    setTimeout, clearTimeout,
    console: { log() {}, warn() {}, error() {} },
    Blob: function() {},
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} }
  };
  vm.createContext(context);
  vm.runInContext(script, context);
  return { el, run: code => vm.runInContext(code, context) };
}

function response(data, ok = true, error = 'ERR') {
  return { ok, json: async () => ok ? ({ ok: true, data }) : ({ ok: false, error }) };
}

test('business failure success:false must not display SAVED', async () => {
  const e = env(async () => response({ success: false, suggestedCycle: 2 }));
  const result = await e.run(`api('create', { itemId: 'ברכות' })`);
  assert.equal(result.success, false);
  assert.notEqual(e.el('saveBadge').textContent, 'נשמר');
});

test('successful retry after a failed mutation clears OFFLINE state', async () => {
  let createCall = 0;
  const e = env(async (_url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.action === 'create') {
      createCall++;
      return createCall === 1 ? response(null, false, 'NETWORK') : response({ success: true });
    }
    if (body.action === 'listCommunities') return response(['demo']);
    if (body.action === 'listPeriods') return response([{ periodId: 'demo', status: 'ACTIVE' }]);
    if (body.action === 'stats') return response({ participants: 0, commitments: 0, completed: 0 });
    if (body.action === 'status') return response({ owner: null, admin: false });
    return response([]);
  });
  await assert.rejects(e.run(`api('create', { itemId: 'ברכות' })`));
  assert.equal(e.el('saveBadge').textContent, 'ממתין לחיבור / לא נשמר');
  await e.run(`api('create', { itemId: 'ברכות' })`);
  assert.equal(e.el('saveBadge').textContent, 'נשמר');
});

test('managed allocation keeps one idempotency key across alternate-cycle retry', async () => {
  const keys = [];
  const e = env(async (_url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.action === 'adminCommit') {
      keys.push(body.input.idempotencyKey);
      return response(keys.length === 1 ? { success: false, suggestedCycle: 2 } : { success: true });
    }
    if (body.action === 'catalog') return response([]);
    if (body.action === 'status') return response({ owner: 'admin', admin: true });
    if (body.action === 'stats') return response({ participants: 0, commitments: 0, completed: 0 });
    if (body.action === 'list') return response([]);
    if (body.action === 'adminList') return response([]);
    return response([]);
  });
  e.run(`currentOwner='admin'; managedOwner='managed-1'; selection={itemId:'ברכות',requestedCycle:1}; inTransition=false;`);
  await e.el('managedCommit').onclick();
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
});

test('CSV download filename uses Asia/Jerusalem date, not UTC slice', () => {
  assert.doesNotMatch(html, /const dateStr = new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/);
  assert.match(html, /Asia\/Jerusalem/);
});

test('production session cookie is marked Secure', () => {
  const cookieLine = serverSource.match(/Set-Cookie[^\n]+demo_client[^\n]+/g)?.join('\n') || '';
  assert.match(cookieLine, /;\s*Secure(?:;|['"])/i);
});

test('HTML responses define baseline browser security headers', () => {
  assert.match(serverSource, /Content-Security-Policy/i);
  assert.match(serverSource, /X-Content-Type-Options/i);
  assert.match(serverSource, /(?:frame-ancestors|X-Frame-Options)/i);
  assert.match(serverSource, /Referrer-Policy/i);
});
