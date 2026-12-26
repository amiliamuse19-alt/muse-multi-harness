'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const bots = require('../src/lib/bots');

test('default roster has planner/coder/reviewer/tester', () => {
  assert.deepEqual(bots.defaultBots().map((b) => b.role), ['planner', 'coder', 'reviewer', 'tester']);
});

test('auto-routing picks the account with most remaining quota', () => {
  const accounts = [
    { id: 'account-aaa', label: 'low', quota: { usedPercent: 90 } },
    { id: 'account-bbb', label: 'high', quota: { usedPercent: 10 } },
    { id: 'account-ccc', label: 'unknown', quota: {} },
  ];
  const auto = bots.createBot({ name: 'Coder', role: 'coder' });
  const routed = bots.routeBotToAccount(auto, accounts);
  assert.equal(routed.account.label, 'high');
  assert.equal(routed.reason, 'most-remaining-quota');

  const bound = bots.createBot({ name: 'Coder', role: 'coder', accountId: 'account-aaa' });
  assert.equal(bots.routeBotToAccount(bound, accounts).account.label, 'low');
  assert.equal(bots.routeBotToAccount(auto, []).account, null);
});

test('task transitions follow the lifecycle', () => {
  const task = bots.createTask({ title: 'Fix login' });
  assert.equal(task.status, 'inbox');
  const working = bots.transitionTask(task, 'working');
  assert.equal(bots.transitionTask(working, 'done').status, 'done');
  assert.throws(() => bots.transitionTask({ ...task, status: 'done' }, 'working'), /cannot move/);
});

test('handoff creates a new inbox task for the target bot', () => {
  const reviewer = bots.createBot({ name: 'Reviewer', role: 'reviewer' });
  const task = bots.createTask({ title: 'Fix login', detail: 'stack trace…' });
  const handed = bots.handoffTask(task, reviewer, 'Please check the diff.');
  assert.equal(handed.botId, reviewer.id);
  assert.equal(handed.status, 'inbox');
  assert.equal(handed.handoffFrom, task.id);
  assert.match(handed.detail, /Please check the diff/);
});

test('bot status derives from its tasks', () => {
  const bot = bots.createBot({ name: 'Coder', role: 'coder' });
  const tasks = [bots.createTask({ title: 'a', botId: bot.id, status: 'working' })];
  assert.equal(bots.botStatusFromTasks(bot, tasks), 'working');
  tasks.push(bots.createTask({ title: 'b', botId: bot.id, status: 'blocked' }));
  assert.equal(bots.botStatusFromTasks(bot, tasks), 'blocked');
  assert.equal(bots.botStatusFromTasks(bot, []), 'idle');
});

test('routines are due when never run or interval elapsed', () => {
  const now = new Date('2026-12-26T12:00:00Z');
  const bot = bots.createBot({ name: 'Tester', role: 'tester', routineMinutes: 30 });
  assert.equal(bots.dueRoutines([bot], now).length, 1);
  bot.routine.lastRunAt = '2026-12-26T11:45:00Z';
  assert.equal(bots.dueRoutines([bot], now).length, 0);
  bot.routine.lastRunAt = '2026-12-26T11:29:00Z';
  assert.equal(bots.dueRoutines([bot], now).length, 1);
  assert.throws(() => bots.createBot({ name: '' }), /name is required/);
});

test('regression: mergeState keeps CLI-added work when desktop saves', () => {
  const disk = {
    bots: bots.defaultBots(),
    tasks: [bots.createTask({ title: 'from CLI' })],
    events: [],
    mode: 'ask',
  };
  const incoming = { bots: disk.bots, tasks: [], events: [], mode: 'auto-safe' };
  const merged = bots.mergeState(disk, incoming);
  assert.equal(merged.tasks.length, 1);
  assert.equal(merged.tasks[0].title, 'from CLI');
  assert.equal(merged.mode, 'auto-safe');
});
