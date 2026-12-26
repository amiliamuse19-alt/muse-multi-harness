'use strict';

const $ = (id) => document.getElementById(id);
const state = {
  accounts: [],
  activeAccountId: null,
  workspace: null,
  currentFile: null,
  dirty: false,
  lastGitStatus: '',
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
          <span class="bar ${q.status}" style="display:block"><span style="display:block;height:100%;width:${width}%;background:inherit"></span></span>
          <span class="meta" style="display:block">
            重置：${formatDate(q.resetAt)} · 更新：${formatDate(q.updatedAt)}（${escapeHtml(q.source)}）
            ${q.stale ? '<span class="stale">· 快照可能過期</span>' : ''}
            ${account.note ? `<br>${escapeHtml(account.note)}` : ''}
          </span>
        </button>`;
    }).join('');

    // The bar fill needs the status colour; set it after insertion to keep markup simple.
    list.querySelectorAll('.account-card').forEach((card, index) => {
      const q = window.MuseQuota.computeQuota(state.accounts[index].quota);
      const fill = card.querySelector('.bar > span');
      const colours = { ok: 'var(--ok)', warn: 'var(--warn)', critical: 'var(--critical)', unknown: '#565d6d' };
      if (fill) fill.style.background = colours[q.status];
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

async function refreshAccounts(preferredId = state.activeAccountId) {
  state.accounts = await window.harness.listAccounts();
  state.activeAccountId = state.accounts.some((a) => a.id === preferredId)
    ? preferredId
    : state.accounts[0]?.id || null;
  renderAccounts();
  mountWebview(activeAccount());
}

function renderFiles() {
  $('workspaceRoot').textContent = state.workspace?.root || '尚未開啟資料夾';
  const tree = $('fileTree');
  if (!state.workspace) {
    tree.innerHTML = '<p class="hint" style="padding:8px">開啟資料夾後顯示檔案。</p>';
    return;
  }
  tree.innerHTML = state.workspace.files.map((file) => `
    <button type="button" data-path="${escapeHtml(file.path)}" class="${state.currentFile?.path === file.path ? 'active' : ''}">
      ${escapeHtml(file.relativePath)}
    </button>`).join('') || '<p class="hint" style="padding:8px">沒有可顯示的檔案。</p>';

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

async function saveFile() {
  if (!state.currentFile) return setStatus('尚未開啟檔案。', true);
  try {
    await window.harness.writeFile(state.currentFile.path, $('editor').value);
    state.currentFile.content = $('editor').value;
    state.dirty = false;
    $('dirtyMark').textContent = '';
    setStatus(`已儲存 ${state.currentFile.relativePath}`);
  } catch (error) {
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
      await refreshAccounts(account.id);
      setStatus('額度快照已儲存。');
    } catch (error) { setStatus(error.message, true); }
  });

  $('removeAccountBtn').addEventListener('click', async () => {
    const account = activeAccount();
    if (!account) return setStatus('先選擇帳戶。', true);
    if (!window.confirm(`刪除「${account.label}」的清單與額度紀錄？登入 session 不會被登出。`)) return;
    state.accounts = await window.harness.removeAccount(account.id);
    state.activeAccountId = state.accounts[0]?.id || null;
    renderAccounts();
    mountWebview(activeAccount());
    setStatus(`已刪除 ${account.label} 的紀錄。`);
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
      state.accounts = await window.harness.replaceAccounts(parsed);
      state.activeAccountId = state.accounts[0]?.id || null;
      renderAccounts();
      mountWebview(activeAccount());
      setStatus('已匯入帳戶清單。登入狀態不會跟著 JSON 匯入。');
    } catch (error) { setStatus(`匯入失敗：${error.message}`, true); }
    event.target.value = '';
  });

  $('openWorkspaceBtn').addEventListener('click', async () => {
    const workspace = await window.harness.openWorkspace();
    if (!workspace) return;
    state.workspace = workspace;
    state.currentFile = null;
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
    if (command) runAndShow(command, () => window.harness.runCommand(command));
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

  $('reloadMuseBtn').addEventListener('click', () => mountWebview(activeAccount()));
  $('copyPromptBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(buildPrompt());
      setStatus('提示詞已複製，貼到右邊 Muse 對話即可。');
    } catch (error) { setStatus(error.message, true); }
  });
}

bindEvents();
renderFiles();
refreshAccounts().catch((error) => setStatus(error.message, true));
