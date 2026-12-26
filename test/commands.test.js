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
  assert.equal(classifyCommand('npm test'), 'safe');
  assert.equal(classifyCommand('git status && rm -rf .'), 'risky');
  assert.equal(classifyCommand('npm test; echo done'), 'compound');
  assert.equal(classifyCommand('git push origin main'), 'risky');
  assert.equal(classifyCommand('echo hi > file.txt'), 'risky');
  assert.equal(classifyCommand('python script.py'), 'unknown');
});

test('approval modes: ask queues, auto-safe allows allowlist, read-only blocks', () => {
  assert.equal(decideApproval('ask', 'git status').action, 'queue');
  assert.equal(decideApproval('auto-safe', 'npm test').action, 'allow');
  assert.equal(decideApproval('auto-safe', 'python script.py').action, 'queue');
  assert.equal(decideApproval('auto-safe', 'git push').action, 'queue');
  assert.equal(decideApproval('read-only', 'git diff').action, 'allow');
  assert.equal(decideApproval('read-only', 'npm install').action, 'block');
  assert.equal(decideApproval('bogus-mode', 'git status').action, 'queue');
});
