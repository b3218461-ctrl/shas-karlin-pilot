const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { dispatch, newClient, getTestMailbox } = require('./preview.cjs');

test('HTTP: getTestMailbox blocked completely via dispatch with or without isHttp', () => {
  const c = newClient();
  // 1. Direct dispatch
  assert.throws(() => dispatch('getTestMailbox', { email: 'test@example.invalid' }, c), /DENIED|UNKNOWN_ACTION|FORBIDDEN/);
  // 2. HTTP dispatch
  assert.throws(() => dispatch('getTestMailbox', { email: 'test@example.invalid', isHttp: true }, c), /DENIED|UNKNOWN_ACTION|FORBIDDEN/);
  // 3. Trying to forge internal flag
  assert.throws(() => dispatch('getTestMailbox', { email: 'test@example.invalid', isHttp: false, isInternal: true }, c), /DENIED|UNKNOWN_ACTION|FORBIDDEN/);
});

test('HTTP: selfRegister name trimming and length validation', () => {
  const c = newClient();
  // Whitespace only
  assert.throws(() => dispatch('selfRegister', {
    name: '   ',
    phone: '0501234567',
    last4: '1234',
    email: 'valid@example.invalid',
    isHttp: true
  }, c), /INVALID_PROFILE|INVALID_NAME/);

  // Single character surrounded by spaces (trimmed length = 1)
  assert.throws(() => dispatch('selfRegister', {
    name: '  א  ',
    phone: '0501234567',
    last4: '1234',
    email: 'valid@example.invalid',
    isHttp: true
  }, c), /INVALID_PROFILE|INVALID_NAME/);

  // Valid 2-character name succeeds
  const res = dispatch('selfRegister', {
    name: '  אב  ',
    phone: '0509998877',
    last4: '8877',
    email: 'twochar@example.invalid',
    isHttp: true
  }, c);
  assert.equal(res.ok, true);
  assert.equal(res.token, undefined); // Token never leaked!
});

test('HTTP: client cannot bypass strict validation by forging isHttp: false or strictValidation: false', () => {
  const c = newClient();
  // Malicious client sends phone and email but tries to disable validation or pass 1-char name
  assert.throws(() => dispatch('selfRegister', {
    name: 'א',
    phone: '0501112233',
    last4: '2233',
    email: 'forger@example.invalid',
    isHttp: true,
    strictValidation: false
  }, c), /INVALID_PROFILE|INVALID_NAME/);
});

test('Internal: getTestMailbox functions correctly via direct module import only', () => {
  // getTestMailbox is a function exported on the module for test harnesses
  assert.equal(typeof getTestMailbox, 'function');
  const dummy = getTestMailbox('nonexistent@example.invalid');
  assert.equal(dummy, null);
});
