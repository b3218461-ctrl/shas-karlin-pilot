const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('./preview.cjs');

test('Live HTTP: Server serves clean index.html on GET / and handles POST /api', async () => {
  const server = createServer({ openAccess: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;

  try {
    // 1. GET /
    const res = await fetch(baseUrl + '/');
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy');
    assert.ok(csp.includes("connect-src 'self'"), 'CSP must restrict connect-src to self');
    assert.equal(csp.includes('firebaseio'), false, 'CSP must not contain firebaseio');
    assert.equal(csp.includes('api.contreal.io'), false, 'CSP must not contain contreal');

    const body = await res.text();
    assert.ok(body.includes('058-4218461'), 'Body must contain Srulik phone 058-4218461');
    assert.ok(body.includes('אבחון עסקי'), 'Body must contain diagnosis CTA');
    assert.ok(body.includes("fetch('/api'"), 'Body must contain same-origin fetch');

    // 2. POST /api catalog
    const catRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'catalog', input: { communityId: 'demo', periodId: 'demo' } })
    });
    assert.equal(catRes.status, 200);
    const catData = await catRes.json();
    assert.equal(catData.ok, true, 'Catalog must return ok: true');
    assert.ok(Array.isArray(catData.data), 'Catalog data must be an array');
    assert.ok(catData.data.length >= 40, 'Catalog must contain at least 40 tractates');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
