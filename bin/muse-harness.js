#!/usr/bin/env node
'use strict';

/**
 * CLI companion (Codex-CLI side of the hybrid).
 *
 *   muse-harness bots
 *   muse-harness bots add <name> [--role coder]
 *   muse-harness tasks
 *   muse-harness task add <title...> [--bot Coder]
 *   muse-harness quota [--accounts path/to/accounts.json]
 *
 * State lives in a JSON file: --data <path>, $MUSE_HARNESS_DATA, or
 * ./muse-harness-state.json. Point --data at the desktop app's
 * harness-state.json to share bots/tasks with the GUI.
 */

const fs = require('node:fs');
const path = require('node:path');
const botsLib = require('../src/lib/bots');
const quotaLib = require('../src/lib/quota');
const { withFileLockSync } = require('../src/lib/filelock');

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      flags[arg.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function dataPath(flags) {
  return path.resolve(flags.data || process.env.MUSE_HARNESS_DATA || 'muse-harness-state.json');
}

function loadState(flags) {
  const file = dataPath(flags);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      bots: botsLib.normalizeBots(raw.bots),
      tasks: botsLib.normalizeTasks(raw.tasks),
      events: botsLib.normalizeEvents(raw.events),
      mode: raw.mode || 'ask',
    };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { bots: botsLib.defaultBots(), tasks: [], events: [], mode: 'ask' };
    }
    if (error instanceof SyntaxError) {
      // Back up the corrupt file before reporting, never silently reset it.
      const backup = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      try { fs.copyFileSync(file, backup); } catch { /* report original error */ }
      throw new Error(`State file is corrupt JSON; backed up to ${backup}. Fix or remove it, then retry.`);
    }
    throw error;
  }
}

function saveState(flags, state) {
  const file = dataPath(flags);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Lock across read-merge-write so a concurrent desktop save cannot
  // interleave and lose work (same lockfile the main process uses).
  withFileLockSync(file, () => {
    let disk = null;
    try { disk = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new file */ }
    const merged = disk ? botsLib.mergeState(disk, state) : state;
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    fs.renameSync(temp, file);
  });
}

function printBots(state) {
  for (const bot of state.bots) {
    const status = botsLib.botStatusFromTasks(bot, state.tasks);
    const account = bot.accountId ? `account:${bot.accountId}` : 'account:auto(quota)';
    const routine = bot.routine ? ` routine:${bot.routine.everyMinutes}m` : '';
    console.log(`${bot.name.padEnd(14)} ${bot.role.padEnd(11)} ${status.padEnd(8)} ${account}${routine}`);
  }
}

function printTasks(state) {
  if (!state.tasks.length) return console.log('(no tasks)');
  const botName = (id) => state.bots.find((b) => b.id === id)?.name || '-';
  for (const task of state.tasks) {
    console.log(`[${task.status}] ${task.title}  (@${botName(task.botId)})`);
  }
}

function printQuota(flags) {
  const file = path.resolve(flags.accounts || process.env.MUSE_HARNESS_ACCOUNTS || 'accounts.json');
  let accounts;
  try {
    accounts = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    console.log(`No accounts file at ${file}. Export one from the desktop app or pass --accounts.`);
    process.exitCode = 1;
    return;
  }
  for (const account of quotaLib.sortByRemaining(accounts)) {
    const q = quotaLib.computeQuota(account.quota);
    const remaining = q.remainingPercent === null ? 'unknown' : `${q.remainingPercent.toFixed(1)}% left`;
    const tokens = q.estimatedRemainingTokens === null ? '' : ` (~${quotaLib.formatTokens(q.estimatedRemainingTokens)} tokens)`;
    console.log(`${String(account.label).padEnd(20)} ${q.plan.padEnd(12)} ${remaining}${tokens}${q.stale ? '  [stale snapshot]' : ''}`);
  }
}

function main(argv) {
  const { positional, flags } = parseArgs(argv);
  const [command, sub, ...rest] = positional;

  if (!command || command === 'help' || flags.help) {
    console.log('Usage: muse-harness <bots|tasks|task add|quota> [--data state.json] [--accounts accounts.json]');
    return;
  }
  if (command === 'quota') return printQuota(flags);

  const state = loadState(flags);

  if (command === 'bots' && sub === 'add') {
    const bot = botsLib.createBot({ name: rest.join(' '), role: flags.role, instructions: flags.instructions, accountId: flags['account-id'] || null });
    state.bots.push(bot);
    saveState(flags, state);
    console.log(`Added bot ${bot.name} (${bot.role}).`);
    return;
  }
  if (command === 'bots') return printBots(state);
  if (command === 'tasks') return printTasks(state);
  if (command === 'task' && sub === 'add') {
    const bot = flags.bot
      ? state.bots.find((b) => b.name.toLowerCase() === String(flags.bot).toLowerCase())
      : state.bots[0];
    if (flags.bot && !bot) throw new Error(`No bot named ${flags.bot}.`);
    const task = botsLib.createTask({ title: rest.join(' '), botId: bot?.id || null });
    state.tasks.push(task);
    state.events.push(botsLib.createEvent({ type: 'task', botId: task.botId, taskId: task.id, text: `Task created via CLI: ${task.title}` }));
    saveState(flags, state);
    console.log(`Task added for @${bot?.name || '-'}: ${task.title}`);
    return;
  }
  console.error(`Unknown command: ${positional.join(' ')}`);
  process.exitCode = 1;
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, loadState, saveState };
