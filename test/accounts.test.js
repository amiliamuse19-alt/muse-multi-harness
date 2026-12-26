'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccount, normalizeAccounts, partitionFor } = require('../src/lib/accounts');

test('createAccount assigns an id and an isolated partition name', () => {
  const account = createAccount({ label: '  主帳戶  ', quota: { usedPercent: 12 } });
  assert.equal(account.label, '主帳戶');
  assert.match(partitionFor(account.id), /^persist:muse-/);
  assert.equal(account.quota.usedPercent, 12);
  assert.equal(account.quota.source, 'manual');
});

test('invalid quota values are rejected', () => {
  assert.throws(() => createAccount({ label: 'x', quota: { usedPercent: 101 } }), /between 0 and 100/);
  assert.throws(() => createAccount({ label: 'x', quota: { allowanceTokens: -1 } }), /non-negative/);
  assert.throws(() => createAccount({ label: '' }), /label is required/);
});

test('normalizeAccounts skips malformed and duplicate imported rows', () => {
  const accounts = normalizeAccounts([
    { id: 'account-1', label: 'One', quota: { usedPercent: 20 } },
    { id: 'account-1', label: 'Duplicate', quota: {} },
    { id: 'account-2', label: '', quota: {} },
    null,
    { label: 'Generated id', quota: { plan: 'Power' } },
  ]);
  assert.equal(accounts.length, 2);
  assert.equal(accounts[0].label, 'One');
  assert.equal(accounts[1].label, 'Generated id');
});

test('partitionFor rejects path-like account ids', () => {
  assert.throws(() => partitionFor('../escape'), /Invalid account id/);
});

test('regression: malformed import is rejected, not turned into an empty list', () => {
  const { validateAccountsImport } = require('../src/lib/accounts');
  assert.throws(() => validateAccountsImport({ accounts: [{ label: 'x' }] }), /JSON array/);
  assert.throws(() => validateAccountsImport([]), /no usable accounts/);
  assert.throws(() => validateAccountsImport([{ label: '' }]), /no usable accounts/);
  assert.equal(validateAccountsImport([{ label: 'One' }]).length, 1);
});
