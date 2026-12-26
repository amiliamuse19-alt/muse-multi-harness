'use strict';

const $ = (id) => document.getElementById(id);
const state = {
  accounts: [],
  activeAccountId: null,
  workspace: null,
  currentFile: null,
  dirty: false,
  lastGitStatus: '',
  bots: [],
  tasks: [],
  events: [],
  mode: 'ask',
  activeBotId: null,
  approvals: [],
};

function setStatus(message, isError = false) {
  const el = $('statusLine');
  el.textContent = message;
  el.style.color = isError ? 'var(--critical)' : 'var(--ok)';
}

function activeAccount() {
  return state.accounts.find((account) => account.id === state.activeAccountId) || null;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function formatDate(iso) {
  if (!iso) return '未知';
  return new Intl.DateTimeFormat('zh-Hant', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(iso));
}

function renderAccounts() {
  $('accountCount').textContent = `${state.accounts.length} 個`;
  const list = $('accountList');
  if (!state.accounts.length) {
    list.innerHTML = '<p class="hint">還沒有帳戶。先新增一個，例如「主帳戶」。</p>';
  } else {
    list.innerHTML = state.accounts.map((account) => {
      const q = window.MuseQuota.computeQuota(account.quota);
      const remaining = q.remainingPercent === null ? '額度未知' : `剩 ${q.remainingPercent.toFixed(1)}%`;
      const tokens = q.estimatedRemainingTokens === null
        ? ''
        : ` · 約 ${window.MuseQuota.formatTokens(q.estimatedRemainingTokens)} tokens`;
      const width = q.remainingPercent === null ? 100 : q.remainingPercent;
      return `
        <button type="button" class="account-card ${account.id === state.activeAccountId ? 'active' : ''}" data-account-id="${escapeHtml(account.id)}">
          <span class="account-head">
            <span class="account-name">${escapeHtml(account.label)}</span>
            <span class="plan">${escapeHtml(q.plan)}</span>
          </span>
          <span class="quota-line"><span>${remaining}${tokens}</span><span>${q.usedPercent === null ? '' : `已用 ${q.usedPercent.toFixed(1)}%`}</span></span>
          <span class="bar ${q.status}"><span class="bar-fill" data-width="${width}"></span></span>
          <span class="meta block">
            重置：${formatDate(q.resetAt)} · 更新：${formatDate(q.updatedAt)}（${escapeHtml(q.source)}）
            ${q.expired ? '<span class="stale">· 已過重置時間，請更新</span>' : q.stale ? '<span class="stale">· 快照可能過期</span>' : ''}
            ${account.note ? `<br>${escapeHtml(account.note)}` : ''}
          </span>
        </button>`;
    }).join('');

    // The bar fill needs the status colour; set it after insertion to keep markup simple.
    list.querySelectorAll('.account-card').forEach((card, index) => {
      const q = window.MuseQuota.computeQuota(state.accounts[index].quota);
      const fill = card.querySelector('.bar-fill');
      const colours = { ok: 'var(--ok)', warn: 'var(--warn)', critical: 'var(--critical)', unknown: '#565d6d' };
      if (fill) { fill.style.background = colours[q.status]; fill.style.width = `${fill.dataset.width}%`; }
      card.addEventListener('click', () => selectAccount(card.dataset.accountId));
    });
  }

  const account = activeAccount();
  $('activeAccountTitle').textContent = account ? `Muse · ${account.label}` : 'Muse';
  fillQuotaEditor(account);
}

function fillQuotaEditor(account) {
  const q = account?.quota || {};
  $('quotaPlan').value = q.plan || '';
  $('quotaUsed').value = q.usedPercent ?? '';
  $('quotaAllowance').value = q.allowanceTokens ?? '';
  $('quotaExtra').value = q.extraTokens ?? '';
  $('quotaReset').value = q.resetAt ? toLocalInputValue(q.resetAt) : '';
}

function toLocalInputValue(iso) {
  const date = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function mountWebview(account) {
  const host = $('webviewHost');
  host.innerHTML = '';
  if (!account) {
    host.innerHTML = '<div class="empty-state">先在左邊新增或選擇一個 Muse 帳戶，再在這裡用官方頁面登入。</div>';
    return;
  }
  const webview = document.createElement('webview');
  webview.setAttribute('src', 'https://muse.ai');
  // Persistent partition = isolated cookies/local storage for this account only.
  webview.setAttribute('partition', `persist:muse-${account.id}`);
  webview.setAttribute('allowpopups', '');
  host.appendChild(webview);
}

function selectAccount(id) {
  state.activeAccountId = id;
  renderAccounts();
  mountWebview(activeAccount());
}

async function refreshAccounts(preferredId = state.activeAccountId, { remount = true } = {}) {
  state.accounts = await window.harness.listAccounts();
  state.activeAccountId = state.accounts.some((a) => a.id === preferredId)
    ? preferredId
    : state.accounts[0]?.id || null;
  renderAccounts();
  populateBotAccountSelect();
  if (remount) mountWebview(activeAccount());
}

function populateBotAccountSelect() {
  const select = $('newBotAccount');
  if (!select) return;
  const current = select.value;
  select.innerHTML = '<option value="">auto（依剩餘額度）</option>' + state.accounts
    .map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.label)}</option>`).join('');
  select.value = [...select.options].some((o) => o.value === current) ? current : '';
}

function renderFiles() {
  $('workspaceRoot').textContent = state.workspace?.root || '尚未開啟資料夾';
  const tree = $('fileTree');
  if (!state.workspace) {
    tree.innerHTML = '<p class="hint padded">開啟資料夾後顯示檔案。</p>';
    return;
  }
  tree.innerHTML = state.workspace.files.map((file) => `
    <button type="button" data-path="${escapeHtml(file.path)}" class="${state.currentFile?.path === file.path ? 'active' : ''}">
      ${escapeHtml(file.relativePath)}
    </button>`).join('') || '<p class="hint padded">沒有可顯示的檔案。</p>';

  tree.querySelectorAll('button[data-path]').forEach((button) => {
    button.addEventListener('click', () => openFile(button.dataset.path));
  });
}

async function openFile(filePath) {
  if (state.dirty && !window.confirm('目前檔案尚未儲存，確定要切換嗎？')) return;
  try {
    state.currentFile = await window.harness.readFile(filePath);
    $('editor').value = state.currentFile.content;
    $('currentFile').textContent = state.currentFile.relativePath;
    state.dirty = false;
    $('dirtyMark').textContent = '';
    renderFiles();
  } catch (error) {
    setStatus(error.message, true);
  }
}

async function saveFile(force = false) {
  if (!state.currentFile) return setStatus('尚未開啟檔案。', true);
  try {
    const result = await window.harness.writeFile(state.currentFile.path, $('editor').value, {
      eol: state.currentFile.eol,
      bom: state.currentFile.bom,
      expectedMtimeMs: state.currentFile.mtimeMs,
      force,
    });
    state.currentFile.content = $('editor').value;
    state.currentFile.mtimeMs = result.mtimeMs;
    state.dirty = false;
    $('dirtyMark').textContent = '';
    setStatus(`已儲存 ${state.currentFile.relativePath}（${state.currentFile.eol} 換行保留）`);
  } catch (error) {
    if (!force && /changed on disk/.test(error.message)
        && window.confirm('檔案已被其他程式（IDE/AI）改過。確定要覆蓋嗎？')) {
      return saveFile(true);
    }
    setStatus(error.message, true);
  }
}

function showTerminal(result, label) {
  const parts = [`$ ${label}`, result.stdout || '', result.stderr || '', `[exit ${result.code}]`]
    .filter((part) => part !== '');
  $('terminalOutput').textContent = parts.join('\n');
  return parts.join('\n');
}

async function runAndShow(command, runner) {
  $('terminalOutput').textContent = `$ ${command}\n執行中…`;
  try {
    const result = await runner();
    return showTerminal(result, command);
  } catch (error) {
    $('terminalOutput').textContent = `$ ${command}\n${error.message}`;
    return '';
  }
}

function buildPrompt() {
  const account = activeAccount();
  const task = $('taskInput').value.trim();
  if (!task) throw new Error('先寫任務內容。');
  const lines = [
    '# Coding task',
    '',
    task,
    '',
    '## Constraints',
    '- Make the smallest safe change.',
    '- Explain what changed and how to verify it.',
    '- Do not invent APIs, quota values, or test results.',
  ];
  const bot = activeBot();
  if (bot) {
    lines.push('', '## Bot', `${bot.name} (${bot.role})`);
    if (bot.instructions) lines.push(`Standing instructions: ${bot.instructions}`);
  }
  if (account) lines.push('', `## Selected Muse account`, account.label);
  if (state.workspace) lines.push('', '## Workspace', state.workspace.root);
  if ($('includeFile').checked && state.currentFile) {
    lines.push('', `## Current file: ${state.currentFile.relativePath}`, '```', $('editor').value, '```');
  }
  if ($('includeGit').checked && state.lastGitStatus) {
    lines.push('', '## git status', '```', state.lastGitStatus, '```');
  }
  return lines.join('\n');
}

function bindEvents() {
  $('addAccountBtn').addEventListener('click', async () => {
    try {
      const account = await window.harness.addAccount({
        label: $('newLabel').value,
        note: $('newNote').value,
      });
      $('newLabel').value = '';
      $('newNote').value = '';
      await refreshAccounts(account.id);
      setStatus(`已新增 ${account.label}，請在右邊官方頁面登入。`);
    } catch (error) { setStatus(error.message, true); }
  });

  $('saveQuotaBtn').addEventListener('click', async () => {
    const account = activeAccount();
    if (!account) return setStatus('先選擇帳戶。', true);
    try {
      await window.harness.updateQuota(account.id, {
        plan: $('quotaPlan').value,
        usedPercent: $('quotaUsed').value,
        allowanceTokens: $('quotaAllowance').value,
        extraTokens: $('quotaExtra').value,
        resetAt: $('quotaReset').value ? new Date($('quotaReset').value).toISOString() : null,
        source: 'manual',
      });
      await refreshAccounts(account.id, { remount: false });
      renderBots();
      setStatus('額度快照已儲存。');
    } catch (error) { setStatus(error.message, true); }
  });

  $('removeAccountBtn').addEventListener('click', async () => {
    const account = activeAccount();
    if (!account) return setStatus('先選擇帳戶。', true);
    if (!window.confirm(`刪除「${account.label}」的清單與額度紀錄？登入 session 也會一併清除（等同登出），之後需重新登入。`)) return;
    state.accounts = await window.harness.removeAccount(account.id);
    state.activeAccountId = state.accounts[0]?.id || null;
    renderAccounts();
    mountWebview(activeAccount());
    setStatus(`已刪除 ${account.label} 的紀錄並清除登入 session（已登出）。`);
  });

  $('sortQuotaBtn').addEventListener('click', () => {
    state.accounts = window.MuseQuota.sortByRemaining(state.accounts);
    renderAccounts();
  });

  $('exportBtn').addEventListener('click', async () => {
    await navigator.clipboard.writeText(JSON.stringify(state.accounts, null, 2));
    setStatus('帳戶與額度 JSON 已複製。注意：不包含登入 cookies。');
  });

  $('importInput').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed) || !parsed.length) {
        throw new Error('匯入檔必須是非空的帳戶 JSON 陣列；目前帳戶未被更動。');
      }
      if (!window.confirm(`匯入 ${parsed.length} 個帳戶並取代目前 ${state.accounts.length} 個？舊清單會先備份。`)) return;
      const result = await window.harness.replaceAccounts(parsed);
      state.accounts = Array.isArray(result) ? result : result.accounts;
      state.activeAccountId = state.accounts[0]?.id || null;
      renderAccounts();
      mountWebview(activeAccount());
      const dropped = Array.isArray(result) ? 0 : result.dropped;
      setStatus(`已匯入 ${state.accounts.length} 個帳戶${dropped ? `，丟棄 ${dropped} 列格式錯誤或重複的資料` : ''}。登入狀態不會跟著 JSON 匯入。`);
    } catch (error) { setStatus(`匯入失敗：${error.message}`, true); }
    event.target.value = '';
  });

  $('openWorkspaceBtn').addEventListener('click', async () => {
    if (state.dirty && !window.confirm('目前檔案尚未儲存，換資料夾會丟掉修改。確定嗎？')) return;
    const workspace = await window.harness.openWorkspace();
    if (!workspace) return;
    state.workspace = workspace;
    state.currentFile = null;
    state.dirty = false;
    $('dirtyMark').textContent = '';
    $('editor').value = '';
    $('currentFile').textContent = '未開啟檔案';
    renderFiles();
  });

  $('editor').addEventListener('input', () => {
    state.dirty = true;
    $('dirtyMark').textContent = '● 未儲存';
  });
  $('saveFileBtn').addEventListener('click', saveFile);
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveFile();
    }
    // Alt+1..9 switches accounts, like browser tabs.
    if (event.altKey && /^[1-9]$/.test(event.key)) {
      const account = state.accounts[Number(event.key) - 1];
      if (account) selectAccount(account.id);
    }
  });

  $('runCommandBtn').addEventListener('click', () => {
    const command = $('commandInput').value.trim();
    if (!command) return;
    if (!state.workspace) return setStatus('先開啟 workspace 資料夾，終端指令只在裡面執行。', true);
    // Manual terminal: the user typed this and pressed run — that is the
    // approval, passed explicitly. Main still blocks non-safe commands in
    // read-only mode. Console /run proposals go through the queue instead.
    executeCommand(command, activeBot()?.id || null, true);
  });
  $('commandInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') $('runCommandBtn').click();
  });
  $('gitStatusBtn').addEventListener('click', async () => {
    state.lastGitStatus = await runAndShow('git status --short --branch', () => window.harness.gitStatus());
  });
  $('gitDiffBtn').addEventListener('click', () => {
    runAndShow('git diff --stat', () => window.harness.gitDiffStat());
  });

  $('addBotBtn').addEventListener('click', () => {
    try {
      const bot = window.MuseBots.createBot({
        name: $('newBotName').value,
        role: $('newBotRole').value,
        instructions: $('newBotInstructions').value,
        routineMinutes: $('newBotRoutine').value || null,
        accountId: $('newBotAccount').value || null,
      });
      state.bots.push(bot);
      $('newBotName').value = '';
      $('newBotInstructions').value = '';
      $('newBotRoutine').value = '';
      logEvent('note', `Bot @${bot.name} (${bot.role}) joined the roster.`, bot.id);
      selectBot(bot.id);
    } catch (error) { setStatus(error.message, true); }
  });
  $('composerSendBtn').addEventListener('click', handleComposer);
  $('composerInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') handleComposer();
  });
  $('modeSelect').addEventListener('change', async () => {
    state.mode = $('modeSelect').value;
    // Await the dedicated mode save so the main process judges the next
    // command by the new mode, not a stale persisted one.
    try { await persistMode(); } catch (error) { setStatus(`儲存模式失敗：${error.message}`, true); }
    logEvent('note', `Approval mode = ${state.mode}`);
  });

  $('reloadMuseBtn').addEventListener('click', () => mountWebview(activeAccount()));
  $('copyPromptBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(buildPrompt());
      setStatus('提示詞已複製，貼到右邊 Muse 對話即可。');
    } catch (error) { setStatus(error.message, true); }
  });
}

/* ---- v0.2 hybrid: Bots roster + session console ---- */

function activeBot() {
  return state.bots.find((bot) => bot.id === state.activeBotId) || state.bots[0] || null;
}

let persistChain = Promise.resolve();
function persistState() {
  const snapshot = {
    bots: state.bots, tasks: state.tasks, events: state.events, mode: state.mode,
  };
  persistChain = persistChain
    .then(() => window.harness.saveState(snapshot))
    .catch((error) => setStatus(`儲存狀態失敗：${error.message}`, true));
  return persistChain;
}

async function persistMode() {
  // Wait for queued state saves first so a stale snapshot cannot overwrite
  // the new mode after it lands.
  await persistChain;
  await window.harness.setMode(state.mode);
}

function logEvent(type, text, botId = null, taskId = null) {
  state.events.push(window.MuseBots.createEvent({ type, text, botId, taskId }));
  if (state.events.length > 500) state.events = state.events.slice(-500);
  renderTranscript();
  persistState();
}

function renderTranscript() {
  const el = $('transcript');
  el.innerHTML = state.events.slice(-120).map((event) => {
    const bot = state.bots.find((b) => b.id === event.botId);
    const tag = bot ? `@${bot.name}` : event.type;
    const time = new Intl.DateTimeFormat('zh-Hant', { hour: '2-digit', minute: '2-digit' }).format(new Date(event.ts));
    return `<div class="ev ${escapeHtml(event.type)}"><span class="tag">[${time} ${escapeHtml(tag)}]</span> ${escapeHtml(event.text)}</div>`;
  }).join('') || '<div class="ev">尚無紀錄。輸入 /help 看指令，或直接派一個任務。</div>';
  el.scrollTop = el.scrollHeight;
  const bot = activeBot();
  $('consoleMeta').textContent = bot ? `@${bot.name} · mode=${state.mode}` : `mode=${state.mode}`;
}

function renderBots() {
  $('botCount').textContent = `${state.bots.length} bots`;
  $('botList').innerHTML = state.bots.map((bot) => {
    const status = window.MuseBots.botStatusFromTasks(bot, state.tasks);
    const routed = window.MuseBots.routeBotToAccount(bot, state.accounts);
    const accountLabel = routed.account ? routed.account.label : '未綁帳戶';
    const routeNote = bot.accountId ? 'bound' : `auto · ${routed.reason}`;
    const accountOptions = ['<option value="">auto（依剩餘額度）</option>']
      .concat(state.accounts.map((a) => `<option value="${escapeHtml(a.id)}" ${a.id === bot.accountId ? 'selected' : ''}>${escapeHtml(a.label)}</option>`))
      .join('');
    return `
      <div class="bot-card ${bot.id === state.activeBotId ? 'active' : ''}" data-bot-id="${escapeHtml(bot.id)}" role="button" tabindex="0">
        <span class="bot-head"><span class="bot-name">@${escapeHtml(bot.name)}</span><span class="bot-role">${escapeHtml(bot.role)}</span></span>
        <span class="meta block">
          <span class="bot-status ${status}">● ${status}</span> · ${escapeHtml(accountLabel)} (${escapeHtml(routeNote)})
          ${bot.routine ? `· routine 每 ${bot.routine.everyMinutes} 分鐘${bot.routine.enabled ? '' : '（已停用）'}` : ''}
          ${bot.instructions ? `<br>${escapeHtml(bot.instructions)}` : ''}
        </span>
        <span class="bot-controls">
          <select data-bind="${escapeHtml(bot.id)}" aria-label="綁定帳戶">${accountOptions}</select>
          ${bot.routine ? `<button type="button" data-routine="${escapeHtml(bot.id)}">${bot.routine.enabled ? '停用 routine' : '啟用 routine'}</button>` : ''}
          <button type="button" data-delete-bot="${escapeHtml(bot.id)}">刪除 Bot</button>
        </span>
      </div>`;
  }).join('');
  $('botList').querySelectorAll('[data-bot-id]').forEach((card) => {
    card.addEventListener('click', (event) => {
      if (event.target.closest('select,button')) return;
      selectBot(card.dataset.botId);
    });
  });
  $('botList').querySelectorAll('[data-bind]').forEach((select) => {
    select.addEventListener('change', () => {
      const bot = state.bots.find((b) => b.id === select.dataset.bind);
      if (!bot) return;
      bot.accountId = select.value || null;
      logEvent('note', `@${bot.name} account binding: ${bot.accountId ? state.accounts.find((a) => a.id === bot.accountId)?.label : 'auto'}`, bot.id);
      selectBot(bot.id);
    });
  });
  $('botList').querySelectorAll('[data-routine]').forEach((button) => {
    button.addEventListener('click', () => {
      const bot = state.bots.find((b) => b.id === button.dataset.routine);
      if (!bot?.routine) return;
      bot.routine.enabled = !bot.routine.enabled;
      logEvent('note', `@${bot.name} routine ${bot.routine.enabled ? 'enabled' : 'disabled'}.`, bot.id);
      renderBots();
    });
  });
  $('botList').querySelectorAll('[data-delete-bot]').forEach((button) => {
    button.addEventListener('click', () => {
      const bot = state.bots.find((b) => b.id === button.dataset.deleteBot);
      if (!bot || !window.confirm(`刪除 Bot @${bot.name}？它的未完成任務會保留但失去負責人。`)) return;
      state.bots = state.bots.filter((b) => b.id !== bot.id);
      if (state.activeBotId === bot.id) state.activeBotId = state.bots[0]?.id || null;
      logEvent('note', `Bot @${bot.name} deleted.`);
      renderBots();
    });
  });
  renderTasks();
  renderTranscript();
}

function renderTasks() {
  const open = state.tasks.filter((t) => t.status !== 'done').slice(-12).reverse();
  $('taskList').innerHTML = open.map((task) => {
    const bot = state.bots.find((b) => b.id === task.botId);
    return `
      <div class="task-card">
        <div>${escapeHtml(task.title)}</div>
        <div class="meta">@${escapeHtml(bot?.name || '-')} · ${escapeHtml(task.status)}${task.handoffFrom ? ' · handoff' : ''}</div>
        <div class="task-actions">
          <button type="button" data-task="${escapeHtml(task.id)}" data-next="working">開始</button>
          <button type="button" data-task="${escapeHtml(task.id)}" data-next="blocked">卡住</button>
          <button type="button" data-task="${escapeHtml(task.id)}" data-next="done">完成</button>
          <button type="button" data-dispatch="${escapeHtml(task.id)}">組提示詞</button>
        </div>
      </div>`;
  }).join('') || '<p class="hint">收件匣是空的。</p>';

  $('taskList').querySelectorAll('[data-task]').forEach((button) => {
    button.addEventListener('click', () => {
      const index = state.tasks.findIndex((t) => t.id === button.dataset.task);
      if (index < 0) return;
      try {
        state.tasks[index] = window.MuseBots.transitionTask(state.tasks[index], button.dataset.next);
        logEvent('task', `Task ${state.tasks[index].status}: ${state.tasks[index].title}`, state.tasks[index].botId, state.tasks[index].id);
        renderBots();
      } catch (error) { setStatus(error.message, true); }
    });
  });
  $('taskList').querySelectorAll('[data-dispatch]').forEach((button) => {
    button.addEventListener('click', () => {
      const task = state.tasks.find((t) => t.id === button.dataset.dispatch);
      if (!task) return;
      if (task.botId) selectBot(task.botId);
      $('taskInput').value = task.detail ? `${task.title}\n\n${task.detail}` : task.title;
      setStatus('已把任務放進提示詞組裝區，按「組裝並複製」貼到 Muse。');
    });
  });
}

function selectBot(id) {
  state.activeBotId = id;
  const bot = activeBot();
  if (bot) {
    const routed = window.MuseBots.routeBotToAccount(bot, state.accounts);
    if (routed.account && routed.account.id !== state.activeAccountId) {
      selectAccount(routed.account.id);
    }
  }
  renderBots();
}

function createTaskForBot(bot, title, detail = '', { quiet = false } = {}) {
  const routed = window.MuseBots.routeBotToAccount(bot, state.accounts);
  const task = window.MuseBots.createTask({
    title, detail, botId: bot.id, accountId: routed.account?.id || null, status: 'inbox',
  });
  state.tasks.push(task);
  logEvent('task', `New task for @${bot.name} (${routed.account?.label || 'no account'}): ${title}`, bot.id, task.id);
  if (!quiet) $('taskInput').value = detail ? `${title}\n\n${detail}` : title;
  renderBots();
  return task;
}

function findBotByName(name) {
  return state.bots.find((b) => b.name.toLowerCase() === String(name || '').toLowerCase()) || null;
}

function renderApprovals() {
  $('approvalQueue').innerHTML = state.approvals.map((approval) => `
    <div class="approval-card">
      <strong>等待批准</strong> <span class="muted">${escapeHtml(approval.reason)}</span>
      <code>${escapeHtml(approval.command)}</code>
      <div class="row compact">
        <button type="button" class="primary" data-approve="${escapeHtml(approval.id)}">批准並執行</button>
        <button type="button" data-reject="${escapeHtml(approval.id)}">拒絕</button>
      </div>
    </div>`).join('');
  $('approvalQueue').querySelectorAll('[data-approve]').forEach((button) => {
    button.addEventListener('click', () => resolveApproval(button.dataset.approve, true));
  });
  $('approvalQueue').querySelectorAll('[data-reject]').forEach((button) => {
    button.addEventListener('click', () => resolveApproval(button.dataset.reject, false));
  });
}

async function executeCommand(command, botId = null, approved = false) {
  logEvent('tool', `$ ${command}`, botId);
  const output = await runAndShow(command, () => window.harness.runCommand(command, { approved }));
  logEvent('tool', output.slice(0, 3000), botId);
  return output;
}

async function resolveApproval(id, approved) {
  const index = state.approvals.findIndex((a) => a.id === id);
  if (index < 0) return;
  const [approval] = state.approvals.splice(index, 1);
  renderApprovals();
  if (!approved) {
    logEvent('approval', `Rejected: ${approval.command}`, approval.botId);
    return;
  }
  logEvent('approval', `Approved: ${approval.command}`, approval.botId);
  await executeCommand(approval.command, approval.botId, true);
}

async function proposeCommand(command, botId = null) {
  const decision = window.MuseCommands.decideApproval(state.mode, command);
  if (decision.action === 'block') {
    logEvent('error', `${decision.reason} Command: ${command}`, botId);
    $('terminalOutput').textContent = `$ ${command}\n${decision.reason}`;
    return;
  }
  if (decision.action === 'allow') return executeCommand(command, botId);
  state.approvals.push({
    id: `approval-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    command, reason: decision.reason, botId,
  });
  renderApprovals();
  logEvent('approval', `Queued for approval (${decision.kind}): ${command}`, botId);
}

async function handleComposer() {
  const raw = $('composerInput').value.trim();
  if (!raw) return;
  $('composerInput').value = '';
  const parsed = window.MuseCommands.parseSlash(raw);
  const bot = activeBot();
  logEvent('user', raw, bot?.id || null);

  try {
    if (parsed.type === 'help') return logEvent('note', window.MuseCommands.helpText());
    if (parsed.type === 'unknown') return logEvent('error', `Unknown command /${parsed.name}. Try /help.`);
    if (parsed.type === 'mode') {
      if (!window.MuseCommands.MODES.includes(parsed.mode)) {
        return logEvent('error', `Mode must be one of: ${window.MuseCommands.MODES.join(', ')}`);
      }
      state.mode = parsed.mode;
      $('modeSelect').value = state.mode;
      await persistMode();
      return logEvent('note', `Approval mode = ${state.mode}`);
    }
    if (parsed.type === 'bot') {
      const target = findBotByName(parsed.text);
      if (!target) return logEvent('error', `No bot named ${parsed.text}.`);
      selectBot(target.id);
      return logEvent('note', `Selected @${target.name}.`, target.id);
    }
    if (parsed.type === 'quota') {
      const lines = state.accounts.map((account) => {
        const q = window.MuseQuota.computeQuota(account.quota);
        return `${account.label}: ${q.remainingPercent === null ? 'unknown' : `${q.remainingPercent.toFixed(1)}% left`} (${q.plan})${q.stale ? ' [stale]' : ''}`;
      });
      return logEvent('note', lines.join('\n') || 'No accounts yet.');
    }
    if (parsed.type === 'status' || parsed.type === 'diff') {
      const label = parsed.type === 'status' ? 'git status --short --branch' : 'git diff --stat';
      const runner = parsed.type === 'status' ? () => window.harness.gitStatus() : () => window.harness.gitDiffStat();
      const output = await runAndShow(label, runner);
      if (parsed.type === 'status') state.lastGitStatus = output;
      return logEvent('tool', output.slice(0, 3000), bot?.id || null);
    }
    if (parsed.type === 'run') {
      if (!parsed.text) return logEvent('error', 'Usage: /run <command>');
      return proposeCommand(parsed.text, bot?.id || null);
    }
    if (parsed.type === 'handoff') {
      const target = findBotByName(parsed.botName);
      if (!target) return logEvent('error', `No bot named ${parsed.botName}.`);
      const latest = [...state.tasks].reverse().find((t) => t.status !== 'done');
      if (!latest) return logEvent('error', 'No open task to hand off.');
      const handed = window.MuseBots.handoffTask(latest, target, parsed.text);
      state.tasks.push(handed);
      logEvent('task', `Handoff → @${target.name}: ${handed.title}${parsed.text ? ` (${parsed.text})` : ''}`, target.id, handed.id);
      selectBot(target.id);
      return;
    }
    if (parsed.type === 'all') {
      if (!parsed.text) return logEvent('error', 'Usage: /all <task>');
      for (const each of state.bots) createTaskForBot(each, parsed.text);
      return logEvent('note', `Fanned out to ${state.bots.length} bots.`);
    }
    if (parsed.type === 'done') {
      const latest = [...state.tasks].reverse().find((t) => t.status === 'working' || t.status === 'inbox' || t.status === 'queued');
      if (!latest) return logEvent('error', 'No open task to finish.');
      const index = state.tasks.findIndex((t) => t.id === latest.id);
      state.tasks[index] = window.MuseBots.transitionTask(latest, 'done');
      logEvent('task', `Done: ${latest.title}`, latest.botId, latest.id);
      return renderBots();
    }
    // /plan /code /review /test /task and plain text all create a task.
    const role = window.MuseCommands.ROLE_FOR_COMMAND[parsed.type];
    const target = role
      ? state.bots.find((b) => b.role === role) || bot
      : bot;
    if (!target) return logEvent('error', 'Create a bot first.');
    if (!parsed.text) return logEvent('error', `Usage: /${parsed.type} <task>`);
    selectBot(target.id);
    createTaskForBot(target, parsed.text);
  } catch (error) {
    logEvent('error', error.message, bot?.id || null);
  }
}

function checkRoutines() {
  const due = window.MuseBots.dueRoutines(state.bots);
  for (const bot of due) {
    bot.routine.lastRunAt = new Date().toISOString();
    const alreadyOpen = state.tasks.some((t) => t.botId === bot.id && t.title === bot.routine.label && t.status !== 'done');
    if (!alreadyOpen) {
      createTaskForBot(bot, bot.routine.label, 'Routine task created by the harness while the app is open.', { quiet: true });
    }
  }
  if (due.length) persistState();
}

async function initHybrid() {
  try {
    const saved = await window.harness.loadState();
    state.bots = saved.bots;
    state.tasks = saved.tasks;
    state.events = saved.events;
    state.mode = saved.mode;
    if (saved.recoveryNotices?.length) {
      setStatus(saved.recoveryNotices.join(' '), true);
    }
  } catch (error) {
    state.bots = window.MuseBots.defaultBots();
    setStatus(`狀態載入失敗，已用預設值：${error.message}`, true);
  }
  state.activeBotId = state.bots[0]?.id || null;
  $('modeSelect').value = state.mode;
  await refreshAccounts();
  if (state.activeBotId) selectBot(state.activeBotId);
  renderBots();
  checkRoutines();
  setInterval(checkRoutines, 60_000);
}

bindEvents();
renderFiles();
initHybrid().catch((error) => setStatus(error.message, true));
