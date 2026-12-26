'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isAllowedWebviewUrl } = require('../src/lib/navigation');
const { isInside } = require('../src/lib/paths');
const { createCappedOutput } = require('../src/lib/output');
const { withFileLock, withFileLockSync } = require('../src/lib/filelock');
const { validateAccountsImportWithReport } = require('../src/lib/accounts');

test('webview navigation allowlist: muse.ai and IdPs only', () => {
  for (const url of [
    'https://muse.ai',
    'https://muse.ai/chat/abc',
    'https://auth.muse.ai/login',
    'https://accounts.google.com/o/oauth2/auth',
    'https://appleid.apple.com/auth/authorize',
    'https://login.microsoftonline.com/common/oauth2',
  ]) assert.equal(isAllowedWebviewUrl(url), true, url);
  for (const url of [
    'https://evil.example.com',
    'https://muse.ai.evil.example.com',
    'https://notmuse.ai',
    'http://muse.ai',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'not a url',
    '',
  ]) assert.equal(isAllowedWebviewUrl(url), false, url);
});

test('isInside confines paths to the workspace root', () => {
  const root = path.join(os.tmpdir(), 'ws');
  assert.equal(isInside(root, root), true);
  assert.equal(isInside(root, path.join(root, 'a', 'b.txt')), true);
  assert.equal(isInside(root, path.join(os.tmpdir(), 'ws-evil', 'b.txt')), false);
  assert.equal(isInside(root, path.join(root, '..', 'escape.txt')), false);
});

test('realpath check catches a symlink escaping the workspace', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-'));
  const root = path.join(base, 'ws');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  try {
    fs.symlinkSync(outside, path.join(root, 'link'), 'junction');
  } catch {
    t.skip('symlink creation not permitted');
    return;
  }
  const candidateReal = fs.realpathSync(path.join(root, 'link', 'secret.txt'));
  assert.equal(isInside(fs.realpathSync(root), candidateReal), false);
  fs.rmSync(base, { recursive: true, force: true });
});

test('capped output discards excess as it arrives', () => {
  const out = createCappedOutput(10);
  out.push('12345');
  out.push('67890ABCDE');
  out.push('more');
  assert.equal(out.truncated, true);
  assert.equal(out.total, 19);
  assert.match(out.toString(), /^1234567890\n…output truncated at 10 chars \(19 received\)…$/);
  const small = createCappedOutput(10);
  small.push('hi');
  assert.equal(small.toString(), 'hi');
  assert.equal(small.truncated, false);
});

test('file lock serializes holders and cleans up', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-lock-'));
  const target = path.join(base, 'state.json');
  const order = [];
  await Promise.all([
    withFileLock(target, async () => {
      order.push('a-start');
      await new Promise((resolve) => setTimeout(resolve, 60));
      order.push('a-end');
    }),
    withFileLock(target, async () => { order.push('b'); }),
  ]);
  assert.deepEqual(order, ['a-start', 'a-end', 'b']);
  assert.equal(fs.existsSync(`${target}.lock`), false);
  assert.equal(withFileLockSync(target, () => 42), 42);
  assert.equal(fs.existsSync(`${target}.lock`), false);
  fs.rmSync(base, { recursive: true, force: true });
});

test('import report counts dropped rows', () => {
  const report = validateAccountsImportWithReport([
    { id: 'account-1', label: 'One' },
    { id: 'account-1', label: 'Duplicate' },
    { label: '' },
    null,
    { label: 'Two' },
  ]);
  assert.equal(report.accounts.length, 2);
  assert.equal(report.total, 5);
  assert.equal(report.dropped, 3);
});
