const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Audit 1638: index.html static security scan and contract verification', () => {
  const indexPath = path.join(__dirname, 'index.html');
  assert.ok(fs.existsSync(indexPath), 'index.html must exist');
  const content = fs.readFileSync(indexPath, 'utf8');

  // 1. Prohibited strings (External leaks, legacy Firebase, Contreal secrets, hardcoded PIN)
  assert.equal(content.includes('firebaseio.com'), false, 'Prohibited: firebaseio.com found in index.html');
  assert.equal(content.includes('mishnayot-eisenstein'), false, 'Prohibited: mishnayot-eisenstein found in index.html');
  assert.equal(content.includes('api.contreal.io'), false, 'Prohibited: api.contreal.io found in index.html');
  assert.equal(content.includes('ctk_'), false, 'Prohibited: Contreal token found in index.html');
  assert.equal(content.includes('7700'), false, 'Prohibited: hardcoded PIN 7700 found in index.html');

  // 2. Required contract elements
  assert.ok(content.includes("fetch('/api'"), 'Must contain same-origin fetch(/api)');
  assert.ok(content.includes('058-4218461'), 'Must preserve Srulik personal phone 058-4218461');
  assert.ok(content.includes('srulik-eisenstein.surge.sh'), 'Must preserve Srulik personal site link');
  assert.ok(content.includes('אבחון עסקי'), 'Must preserve Srulik business diagnosis CTA');
  assert.ok(content.includes('ש\"ס בבלי') || content.includes('ש"ס בבלי'), 'Must preserve Shas header');
  assert.ok(content.includes('ברכות'), 'Must contain tractate Berachot');
  assert.ok(content.includes('סדר טהרות'), 'Must contain tractate Seder Taharot');
});

