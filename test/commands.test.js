'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSlash, classifyCommand, decideApproval } = require('../src/lib/commands');

test('parseSlash handles commands, handoff, mode, and plain text', () => {
  assert.deepEqual(parseSlash('fix the bug'), { type: 'message', text: 'fix the bug' });
  assert.equal(parseSlash('/plan split the work').type, 'plan');
  const handoff = parseSlash('/handoff Reviewer check the diff');
  assert.equal(handoff.botName, 'Reviewer');
  assert.equal(handoff.text, 'check the diff');
  assert.equal(parseSlash('/mode auto-safe').mode, 'auto-safe');
  assert.equal(parseSlash('/nope hi').type, 'unknown');
});

test('classifyCommand separates safe, compound, and risky', () => {
  assert.equal(classifyCommand('git status --short'), 'safe');
  assert.equal(classifyCommand('npm test'), 'script');
  assert.equal(classifyCommand('git status && rm -rf .'), 'risky');
  assert.equal(classifyCommand('npm test; echo done'), 'compound');
  assert.equal(classifyCommand('git push origin main'), 'risky');
  assert.equal(classifyCommand('echo hi > file.txt'), 'risky');
  assert.equal(classifyCommand('python script.py'), 'unknown');
});

test('approval modes: ask queues, auto-safe allows allowlist, read-only blocks', () => {
  assert.equal(decideApproval('ask', 'git status').action, 'queue');
  assert.equal(decideApproval('auto-safe', 'git status').action, 'allow');
  assert.equal(decideApproval('auto-safe', 'npm test').action, 'queue');
  assert.equal(decideApproval('auto-safe', 'python script.py').action, 'queue');
  assert.equal(decideApproval('auto-safe', 'git push').action, 'queue');
  assert.equal(decideApproval('read-only', 'git diff').action, 'allow');
  assert.equal(decideApproval('read-only', 'npm install').action, 'block');
  assert.equal(decideApproval('bogus-mode', 'git status').action, 'queue');
});

test('regression: prefix allowlist bypasses are not safe', () => {
  const { parseArgv } = require('../src/lib/commands');
  for (const cmd of [
    'git status $(Set-Content pwned.txt hi)',
    'git branch -D main',
    'git log --output=x.txt',
    'git diff --output=x.txt',
    'npm test && rm -rf .',
    'git status `whoami`',
  ]) {
    assert.notEqual(classifyCommand(cmd), 'safe', cmd);
    assert.equal(decideApproval('read-only', cmd).action, 'block', cmd);
    assert.equal(decideApproval('auto-safe', cmd).action, 'queue', cmd);
  }
  assert.equal(parseArgv('git status $(x)'), null);
  assert.deepEqual(parseArgv('git status --short'), ['git', 'status', '--short']);
  assert.equal(classifyCommand('git branch -a'), 'safe');
  assert.equal(classifyCommand('git log --oneline -n 5'), 'safe');
});

test('regression: test/run scripts are code execution, never auto-approved', () => {
  for (const cmd of [
    'npm test', 'npm t', 'npm run test', 'npm run check', 'npm run lint',
    'npm run build', 'npm.cmd test', 'node --test', 'node --test test/x.test.js',
    'yarn test', 'pnpm run check', 'bun run test', 'npx vitest',
  ]) {
    assert.equal(classifyCommand(cmd), 'script', cmd);
    assert.equal(decideApproval('auto-safe', cmd).action, 'queue', cmd);
    assert.equal(decideApproval('ask', cmd).action, 'queue', cmd);
    assert.equal(decideApproval('read-only', cmd).action, 'block', cmd);
  }
  assert.equal(classifyCommand('npm --version'), 'safe');
  assert.equal(classifyCommand('node --version'), 'safe');
});

test('regression: main execution gate requires approved === true for non-safe', () => {
  const { decideExecution } = require('../src/lib/commands');
  // Unapproved non-safe commands are blocked, never fall through to shell.
  for (const approved of [false, undefined, null, 'true', 1]) {
    assert.equal(decideExecution('ask', 'npm test', approved).action, 'block');
    assert.equal(decideExecution('auto-safe', 'python script.py', approved).action, 'block');
  }
  // Explicit approval (queue item or manual terminal) reaches the shell.
  assert.equal(decideExecution('ask', 'npm test', true).action, 'shell');
  assert.equal(decideExecution('auto-safe', 'npm test', true).action, 'shell');
  // Read-only blocks non-safe even when approved.
  assert.equal(decideExecution('read-only', 'npm test', true).action, 'block');
  assert.equal(decideExecution('read-only', 'echo hi', true).action, 'block');
  // Allowlisted read-only commands run without a shell in auto-safe/read-only.
  assert.equal(decideExecution('auto-safe', 'git status', false).action, 'exec-safe');
  assert.equal(decideExecution('read-only', 'git diff', false).action, 'exec-safe');
  // In ask mode even safe commands need the queue approval first.
  assert.equal(decideExecution('ask', 'git status', false).action, 'block');
  assert.equal(decideExecution('ask', 'git status', true).action, 'exec-safe');
});
