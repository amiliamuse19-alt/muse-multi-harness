(function (root, factory) {
  const api = factory(root && root.MuseQuota ? root.MuseQuota : null);
  if (typeof module === 'object' && module.exports) {
    api._setQuota(require('./quota'));
    module.exports = api;
  }
  if (root) root.MuseBots = api;
})(typeof window !== 'undefined' ? window : null, function (quotaLib) {
  'use strict';

  let quota = quotaLib;
  const ROLES = ['planner', 'coder', 'reviewer', 'tester', 'researcher', 'custom'];
  const BOT_STATUSES = ['idle', 'working', 'waiting', 'blocked', 'done'];
  const TASK_STATUSES = ['inbox', 'queued', 'working', 'waiting-approval', 'blocked', 'done'];
  const TRANSITIONS = {
    inbox: ['queued', 'working', 'blocked', 'done'],
    queued: ['working', 'blocked', 'done'],
    working: ['waiting-approval', 'blocked', 'done'],
    'waiting-approval': ['working', 'blocked', 'done'],
    blocked: ['inbox', 'queued', 'working', 'done'],
    done: ['inbox'],
  };

  function id() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return `id-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  }

  function cleanText(value, max) {
    return String(value || '').trim().replace(/\s+/g, ' ').slice(0, max);
  }

  function createBot(input = {}) {
    const name = cleanText(input.name, 40);
    if (!name) throw new Error('Bot name is required.');
    const role = ROLES.includes(input.role) ? input.role : 'custom';
    const everyMinutes = Number(input.routineMinutes);
    return {
      id: input.id && /^[a-zA-Z0-9-]{8,80}$/.test(input.id) ? input.id : id(),
      name,
      role,
      instructions: cleanText(input.instructions, 500),
      accountId: input.accountId || null, // null = auto-route by remaining quota
      status: BOT_STATUSES.includes(input.status) ? input.status : 'idle',
      routine: Number.isFinite(everyMinutes) && everyMinutes >= 5
        ? { label: cleanText(input.routineLabel, 120) || `${name} routine check`, everyMinutes, enabled: true, lastRunAt: null }
        : (input.routine && typeof input.routine === 'object' ? input.routine : null),
      createdAt: input.createdAt || new Date().toISOString(),
    };
  }

  function defaultBots() {
    return [
      createBot({ name: 'Planner', role: 'planner', instructions: 'Break the task into a small, verifiable plan before any edits.' }),
      createBot({ name: 'Coder', role: 'coder', instructions: 'Make the smallest safe change and explain how to verify it.' }),
      createBot({ name: 'Reviewer', role: 'reviewer', instructions: 'Review the diff for bugs, regressions, and missing tests. Be specific.' }),
      createBot({ name: 'Tester', role: 'tester', instructions: 'Run or design the checks that prove the change works; report exact output.' }),
    ];
  }

  function normalizeBots(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    const bots = [];
    for (const item of value) {
      try {
        const bot = createBot(item || {});
        if (seen.has(bot.id)) continue;
        seen.add(bot.id);
        bots.push(bot);
      } catch { /* skip malformed row */ }
    }
    return bots;
  }

  function createTask(input = {}) {
    const title = cleanText(input.title, 160);
    if (!title) throw new Error('Task title is required.');
    const now = new Date().toISOString();
    return {
      id: input.id && /^[a-zA-Z0-9-]{8,80}$/.test(input.id) ? input.id : id(),
      title,
      detail: String(input.detail || '').trim().slice(0, 4000),
      botId: input.botId || null,
      accountId: input.accountId || null,
      status: TASK_STATUSES.includes(input.status) ? input.status : 'inbox',
      handoffFrom: input.handoffFrom || null,
      createdAt: input.createdAt || now,
      updatedAt: input.updatedAt || now,
    };
  }

  function normalizeTasks(value) {
    if (!Array.isArray(value)) return [];
    const tasks = [];
    for (const item of value) {
      try { tasks.push(createTask(item || {})); } catch { /* skip */ }
    }
    return tasks.slice(-300);
  }

  function transitionTask(task, nextStatus) {
    if (!TASK_STATUSES.includes(nextStatus)) throw new Error(`Unknown task status: ${nextStatus}`);
    const allowed = TRANSITIONS[task.status] || [];
    if (task.status !== nextStatus && !allowed.includes(nextStatus)) {
      throw new Error(`Task cannot move from ${task.status} to ${nextStatus}.`);
    }
    return { ...task, status: nextStatus, updatedAt: new Date().toISOString() };
  }

  function handoffTask(task, toBot, note = '') {
    if (!toBot) throw new Error('Handoff target bot is required.');
    return createTask({
      title: task.title,
      detail: [note.trim(), task.detail].filter(Boolean).join('\n\n'),
      botId: toBot.id,
      accountId: toBot.accountId || null,
      status: 'inbox',
      handoffFrom: task.id,
    });
  }

  /** Pick the account a bot should use. Explicit binding wins; auto = most remaining quota. */
  function routeBotToAccount(bot, accounts) {
    if (!accounts || !accounts.length) return { account: null, reason: 'no-accounts' };
    if (bot && bot.accountId) {
      const bound = accounts.find((a) => a.id === bot.accountId);
      if (bound) return { account: bound, reason: 'bound' };
    }
    if (!quota) return { account: accounts[0], reason: 'first' };
    const sorted = quota.sortByRemaining(accounts);
    const best = sorted[0];
    const view = quota.computeQuota(best.quota);
    return {
      account: best,
      reason: view.remainingPercent === null ? 'quota-unknown' : 'most-remaining-quota',
    };
  }

  function botStatusFromTasks(bot, tasks) {
    const mine = tasks.filter((t) => t.botId === bot.id);
    if (mine.some((t) => t.status === 'blocked')) return 'blocked';
    if (mine.some((t) => t.status === 'waiting-approval')) return 'waiting';
    if (mine.some((t) => t.status === 'working')) return 'working';
    if (mine.length && mine.every((t) => t.status === 'done')) return 'done';
    return 'idle';
  }

  function dueRoutines(bots, now = new Date()) {
    return bots.filter((bot) => {
      const r = bot.routine;
      if (!r || !r.enabled || !(r.everyMinutes >= 5)) return false;
      if (!r.lastRunAt) return true;
      return now.getTime() - new Date(r.lastRunAt).getTime() >= r.everyMinutes * 60_000;
    });
  }

  function createEvent(input = {}) {
    return {
      id: id(),
      ts: input.ts || new Date().toISOString(),
      type: cleanText(input.type, 40) || 'note',
      botId: input.botId || null,
      taskId: input.taskId || null,
      text: String(input.text || '').slice(0, 8000),
    };
  }

  function normalizeEvents(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((e) => e && typeof e.text === 'string').slice(-500).map((e) => createEvent(e));
  }

  /**
   * Merge the on-disk state with the renderer's state so work added by the
   * CLI while the desktop app is open is not overwritten on the next save.
   * Bots/tasks/events union by id; the incoming copy wins for the same id.
   */
  function mergeState(disk, incoming) {
    const union = (a, b) => {
      const byId = new Map();
      for (const item of [...(a || []), ...(b || [])]) if (item && item.id) byId.set(item.id, item);
      return [...byId.values()];
    };
    return {
      bots: union(disk?.bots, incoming?.bots),
      tasks: union(disk?.tasks, incoming?.tasks),
      events: union(disk?.events, incoming?.events).slice(-500),
      mode: incoming?.mode || disk?.mode || 'ask',
    };
  }

  return {
    ROLES, BOT_STATUSES, TASK_STATUSES, mergeState,
    createBot, defaultBots, normalizeBots,
    createTask, normalizeTasks, transitionTask, handoffTask,
    routeBotToAccount, botStatusFromTasks, dueRoutines,
    createEvent, normalizeEvents,
    _setQuota(lib) { quota = lib; },
  };
});
