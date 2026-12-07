const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');

const root = path.join(__dirname, 'src');
const html = fs.readFileSync(path.join(root, 'preview.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

function response(data, ok = true, error = 'ERR') {
  return { ok, json: async () => ok ? ({ ok: true, data }) : ({ ok: false, error }) };
}

function makeEnv(fetchHandler) {
  const elements = {};
  function el(id) {
    return elements[id] ||= {
      id, value: '', textContent: '', disabled: false, hidden: false, checked: false,
      style: {}, dataset: {}, children: [],
      classList: { add() {}, remove() {}, contains() { return false; } },
      addEventListener() {}, removeEventListener() {}, replaceChildren(...x) { this.children = x; },
      append(...x) { this.children.push(...x); }, appendChild(x) { this.children.push(x); },
      removeChild(x) { this.children = this.children.filter(y => y !== x); }, remove() {}, focus() {},
      setAttribute(k,v) { this[k] = v; }, getAttribute(k) { return this[k]; }, click() { return this.onclick?.(); }
    };
  }
  const context = {
    document: { getElementById: el, createElement: t => el('new-' + t + Math.random()), createTextNode: t => ({textContent:t}), body: el('body') },
    window: { location:{hash:'',pathname:'/',search:''}, history:{replaceState(){}}, addEventListener(){}, removeEventListener(){} },
    localStorage: { getItem(){return null;}, setItem(){}, removeItem(){} },
    Option: function(text,value){this.text=text;this.value=value;}, fetch: fetchHandler,
    crypto:{randomUUID:()=> 'uuid-' + Math.random()}, confirm:()=>true, setTimeout, clearTimeout,
    console:{log(){},warn(){},error(){}}, Blob:function(){}, URL:{createObjectURL:()=> 'blob:test',revokeObjectURL(){}}
  };
  vm.createContext(context); vm.runInContext(script, context);
  return { el, run: code => vm.runInContext(code, context) };
}

function bootResponse(action) {
  if (action === 'listCommunities') return response(['demo']);
  if (action === 'listPeriods') return response([{periodId:'demo',status:'ACTIVE'}]);
  if (action === 'stats') return response({participants:0,commitments:0,completed:0});
  if (action === 'status') return response({owner:null,admin:false});
  return response([]);
}

test('parallel mutation failure cannot be masked by a later success in same scope', async () => {
  const failGate = deferred(), successGate = deferred();
  const e = makeEnv(async (_url, opts) => {
    const { action } = JSON.parse(opts.body);
    if (action === 'willFail') { await failGate.promise; return response(null, false, 'NETWORK'); }
    if (action === 'willSucceed') { await successGate.promise; return response({success:true}); }
    return bootResponse(action);
  });
  await new Promise(r => setTimeout(r, 10));
  const failing = e.run(`api('willFail')`).catch(() => {});
  const succeeding = e.run(`api('willSucceed')`);
  failGate.resolve(); await failing;
  assert.equal(e.el('saveBadge').textContent, 'ממתין לחיבור / לא נשמר');
  successGate.resolve(); await succeeding;
  assert.equal(e.el('saveBadge').textContent, 'ממתין לחיבור / לא נשמר');
});

test('parallel business failure success:false cannot be masked by later success', async () => {
  const failGate = deferred(), successGate = deferred();
  const e = makeEnv(async (_url, opts) => {
    const { action } = JSON.parse(opts.body);
    if (action === 'businessFail') { await failGate.promise; return response({success:false,suggestedCycle:2}); }
    if (action === 'success') { await successGate.promise; return response({success:true}); }
    return bootResponse(action);
  });
  await new Promise(r => setTimeout(r, 10));
  const failed = e.run(`api('businessFail')`);
  const succeeded = e.run(`api('success')`);
  failGate.resolve(); await failed;
  successGate.resolve(); await succeeded;
  assert.equal(e.el('saveBadge').textContent, 'ממתין לחיבור / לא נשמר');
});

test('real HTTP responses carry headers and Secure cookie', async () => {
  const preview = require(path.join(root, 'preview.cjs'));
  const server = preview.createServer({ openAccess: true });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', e => e ? reject(e) : resolve()));
  const port = server.address().port;
  try {
    const page = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');

    const api = await fetch(`http://127.0.0.1:${port}/api`, {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({action:'status',input:{communityId:'demo',periodId:'demo'}})
    });
    assert.equal(api.status, 200);
    const cookie = api.headers.get('set-cookie') || '';
    assert.match(cookie, /HttpOnly/i); assert.match(cookie, /SameSite=Strict/i); assert.match(cookie, /Secure/i);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('anonymous HTTP client cannot invoke reconciliation', async () => {
  const preview = require(path.join(root, 'preview.cjs'));
  let reconcileCalls = 0;
  const server = preview.createServer({
    openAccess: true,
    reconcile: async () => { reconcileCalls++; return { ok:true, version:99 }; }
  });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', e => e ? reject(e) : resolve()));
  const port = server.address().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api`, {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({action:'reconcile',input:{communityId:'demo',periodId:'demo'}})
    });
    const body = await res.json();
    assert.equal(reconcileCalls, 0);
    assert.equal(body.ok, false);
    assert.match(String(body.error), /DENIED|UNAUTHORIZED/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
