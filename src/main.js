'use strict';

const { app, BrowserWindow, dialog, ipcMain, session, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createAccount, normalizeAccounts, validateAccountsImportWithReport, cleanQuota, partitionFor } = require('./lib/accounts');
const botsLib = require('./lib/bots');
const commandsLib = require('./lib/commands');
const { isAllowedWebviewUrl } = require('./lib/navigation');
const { isInside } = require('./lib/paths');
const { createCappedOutput } = require('./lib/output');
const { withFileLock } = require('./lib/filelock');
const { MODES } = commandsLib;

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TREE_FILES = 800;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'out', '.next', 'target']);

let mainWindow = null;
let workspaceRoot = null;
let webviewGuardRegistered = false;

// Serialize JSON store writes and use unique temp names, so concurrent saves
// cannot collide on one shared .tmp file.
let writeQueue = Promise.resolve();
function atomicWriteJson(target, value) {
  const job = writeQueue.then(async () => {
    const temp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await fs.rename(temp, target);
  });
  writeQueue = job.catch(() => {});
  return job;
}

// Corrupt-store recoveries are surfaced to the renderer (with the backup
// path) instead of silently resetting to defaults/empty.
const recoveryNotices = [];

async function backupFile(target, suffix) {
  const destination = `${target}.${suffix}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    await fs.copyFile(target, destination);
    return destination;
  } catch {
    return null; /* nothing to back up */
  }
}

function accountsPath() {
  return path.join(app.getPath('userData'), 'accounts.json');
}

async function loadAccounts() {
  try {
    const raw = await fs.readFile(accountsPath(), 'utf8');
    return normalizeAccounts(JSON.parse(raw));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    if (error instanceof SyntaxError) {
      const backup = await backupFile(accountsPath(), 'corrupt');
      recoveryNotices.push(`accounts.json 已損壞，已備份到 ${backup || '(備份失敗)'} 並以空清單啟動；登入 session 未受影響。`);
      return [];
    }
    throw error;
  }
}

async function saveAccounts(accounts) {
  const normalized = normalizeAccounts(accounts);
  await atomicWriteJson(accountsPath(), normalized);
  return normalized;
}

function statePath() {
  return path.join(app.getPath('userData'), 'harness-state.json');
}

function normalizeState(raw) {
  const bots = botsLib.normalizeBots(raw?.bots);
  return {
    bots: bots.length ? bots : botsLib.defaultBots(),
    tasks: botsLib.normalizeTasks(raw?.tasks),
    events: botsLib.normalizeEvents(raw?.events),
    mode: MODES.includes(raw?.mode) ? raw.mode : 'ask',
  };
}

async function loadState() {
  try {
    return normalizeState(JSON.parse(await fs.readFile(statePath(), 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return normalizeState(null);
    if (error instanceof SyntaxError) {
      // Keep the corrupt file for inspection; start from defaults instead of
      // aborting initialization (accounts must still load).
      const backup = await backupFile(statePath(), 'corrupt');
      recoveryNotices.push(`harness-state.json 已損壞，已備份到 ${backup || '(備份失敗)'} 並以預設值啟動。`);
      return normalizeState(null);
    }
    throw error;
  }
}

async function saveState(state) {
  // Lock across read-merge-write so a concurrent CLI save cannot interleave
  // and lose work; merge with disk so CLI-added bots/tasks/events survive.
  return withFileLock(statePath(), async () => {
    const disk = await loadState();
    const merged = normalizeState(botsLib.mergeState(disk, state));
    await atomicWriteJson(statePath(), merged);
    return merged;
  });
}

/**
 * Persist an approval-mode change on its own and await it, so a command
 * proposed right after switching mode is judged by the new mode in the
 * main process (no fire-and-forget save lag).
 */
async function setMode(mode) {
  if (!MODES.includes(mode)) throw new Error(`Mode must be one of: ${MODES.join(', ')}`);
  return withFileLock(statePath(), async () => {
    const disk = await loadState();
    const merged = normalizeState({ ...disk, mode });
    await atomicWriteJson(statePath(), merged);
    return merged;
  });
}

function assertInsideWorkspace(candidate) {
  if (!workspaceRoot) throw new Error('Open a workspace folder first.');
  const resolved = path.resolve(candidate);
  if (!isInside(workspaceRoot, resolved)) {
    throw new Error('Path is outside the opened workspace.');
  }
  return resolved;
}

/**
 * Symlink-safe variant: resolve real paths for both the workspace root
 * and the candidate (or its parent, for a file being recreated) so a
 * symlink inside the workspace cannot escape it.
 */
async function assertInsideWorkspaceReal(candidate) {
  const resolved = assertInsideWorkspace(candidate);
  const rootReal = await fs.realpath(workspaceRoot);
  let candidateReal;
  try {
    candidateReal = await fs.realpath(resolved);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    candidateReal = path.join(await fs.realpath(path.dirname(resolved)), path.basename(resolved));
  }
  if (!isInside(rootReal, candidateReal)) {
    throw new Error('Path resolves outside the opened workspace (symlink).');
  }
  return candidateReal;
}

async function listFiles(root, current = root, output = []) {
  if (output.length >= MAX_TREE_FILES) return output;
  const entries = await fs.readdir(current, { withFileTypes: true });
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (output.length >= MAX_TREE_FILES) break;
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(current, entry.name);
    // Never follow symlinks: they can point outside the workspace.
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await listFiles(root, full, output);
    } else if (entry.isFile()) {
      output.push({ path: full, relativePath: path.relative(root, full) });
    }
  }
  return output;
}

function runExecFile(command, args, cwd) {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, timeout: 30_000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        // Spawn failures (e.g. git not installed) have a string code; never
        // report them as exit 0.
        code: error ? (typeof error.code === 'number' ? error.code : -1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || (error ? error.message : '')),
      });
    });
  });
}

function killProcessTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], () => {});
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

function runShellCommand(command) {
  return new Promise((resolve) => {
    const isWindows = process.platform === 'win32';
    const cwd = workspaceRoot;
    // Force UTF-8 output on Windows so non-ASCII text is not mangled by the
    // legacy console code page.
    const psCommand = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${command}`;
    const child = isWindows
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCommand], { cwd, windowsHide: true })
      : spawn('/bin/sh', ['-c', command], { cwd, detached: true });

    // Cap output as it arrives; excess is discarded, not buffered.
    const stdout = createCappedOutput();
    const stderr = createCappedOutput();
    let settled = false;
    const timer = setTimeout(() => killProcessTree(child), 120_000);

    child.stdout.on('data', (chunk) => stdout.push(chunk.toString('utf8')));
    child.stderr.on('data', (chunk) => stderr.push(chunk.toString('utf8')));
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, code: -1, stdout: stdout.toString(), stderr: error.message });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, code: code === null ? -1 : code, stdout: stdout.toString(), stderr: stderr.toString() });
    });
  });
}

/**
 * Main-process enforcement for terminal execution. The renderer cannot be
 * trusted to apply the approval mode, so every command is re-checked here
 * against the persisted mode via decideExecution:
 * - allowlisted read-only argv commands run via execFile, never a shell;
 * - test/run scripts execute arbitrary code, so they are never allowlisted;
 * - anything else reaches the shell only with approved === true (a human
 *   approved the queue item, or typed it in the manual terminal panel);
 * - unapproved non-safe commands are blocked, never fall through to shell;
 * - read-only mode blocks non-safe commands even when approved;
 * - without an opened workspace nothing runs (no home-directory fallback).
 */
async function runTerminalCommand(command, { approved = false } = {}) {
  const value = String(command || '').trim();
  if (!value) throw new Error('Enter a command first.');
  if (value.length > 4000) throw new Error('Command is too long.');
  if (!workspaceRoot) {
    return { ok: false, code: -1, stdout: '', stderr: 'Open a workspace folder first; terminal commands only run inside it.' };
  }
  const { mode } = await loadState();
  const decision = commandsLib.decideExecution(mode, value, approved);

  if (decision.action === 'exec-safe') {
    const argv = commandsLib.parseArgv(value);
    const [program, ...args] = argv;
    const exe = process.platform === 'win32' && program.toLowerCase() === 'npm' ? 'npm.cmd' : program;
    return runExecFile(exe, args, workspaceRoot);
  }
  if (decision.action === 'shell') return runShellCommand(value);
  return { ok: false, code: -1, stdout: '', stderr: decision.reason };
}

function registerIpc() {
  ipcMain.handle('accounts:list', loadAccounts);

  ipcMain.handle('accounts:add', async (_event, input) => {
    const accounts = await loadAccounts();
    const account = createAccount(input || {});
    accounts.push(account);
    await saveAccounts(accounts);
    return account;
  });

  ipcMain.handle('accounts:remove', async (_event, id) => {
    const accounts = (await loadAccounts()).filter((account) => account.id !== id);
    const saved = await saveAccounts(accounts);
    // Clear the account's isolated session so cookies do not linger on disk.
    try {
      await session.fromPartition(partitionFor(id)).clearStorageData();
    } catch { /* session may never have been created */ }
    return saved;
  });

  ipcMain.handle('accounts:update-quota', async (_event, id, quota) => {
    const accounts = await loadAccounts();
    const account = accounts.find((item) => item.id === id);
    if (!account) throw new Error('Account not found.');
    account.quota = cleanQuota({ ...(quota || {}), updatedAt: new Date().toISOString() });
    await saveAccounts(accounts);
    return account;
  });

  ipcMain.handle('accounts:replace-all', async (_event, value) => {
    // Reject malformed imports instead of silently wiping the list, and keep
    // a backup of the previous list before replacing it.
    const report = validateAccountsImportWithReport(value);
    await backupFile(accountsPath(), 'backup');
    const accounts = await saveAccounts(report.accounts);
    return { accounts, total: report.total, dropped: report.dropped };
  });

  ipcMain.handle('workspace:open', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Open code workspace',
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    // Store the real path so later symlink checks compare like with like.
    workspaceRoot = await fs.realpath(result.filePaths[0]);
    return { root: workspaceRoot, files: await listFiles(workspaceRoot) };
  });

  ipcMain.handle('workspace:list', async () => {
    if (!workspaceRoot) return null;
    return { root: workspaceRoot, files: await listFiles(workspaceRoot) };
  });

  ipcMain.handle('file:read', async (_event, filePath) => {
    const resolved = await assertInsideWorkspaceReal(filePath);
    const stat = await fs.stat(resolved);
    if (!stat.isFile()) throw new Error('Not a file.');
    if (stat.size > MAX_FILE_BYTES) throw new Error('File is larger than 2 MB; the editor will not open it.');
    const buffer = await fs.readFile(resolved);
    if (buffer.includes(0)) throw new Error('Binary files are not supported.');
    const hasBom = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(hasBom ? buffer.subarray(3) : buffer);
    } catch {
      throw new Error('File is not valid UTF-8 (e.g. Big5/GBK). Refusing to open it so saving cannot corrupt the original encoding.');
    }
    return {
      path: resolved,
      relativePath: path.relative(workspaceRoot, resolved),
      // The editor works in LF; the original line ending is restored on save.
      content: text.replace(/\r\n/g, '\n'),
      eol: text.includes('\r\n') ? 'CRLF' : 'LF',
      bom: hasBom,
      mtimeMs: stat.mtimeMs,
    };
  });

  ipcMain.handle('file:write', async (_event, filePath, content, options = {}) => {
    const resolved = await assertInsideWorkspaceReal(filePath);
    if (typeof content !== 'string') throw new Error('File content must be text.');
    if (!options.force && options.expectedMtimeMs) {
      const stat = await fs.stat(resolved).catch(() => null);
      if (stat && Math.abs(stat.mtimeMs - options.expectedMtimeMs) > 1) {
        const error = new Error('File changed on disk since it was opened (IDE/AI/another editor).');
        error.code = 'FILE_CHANGED';
        throw error;
      }
    }
    const eol = options.eol === 'CRLF' ? '\r\n' : '\n';
    const text = content.replace(/\r\n/g, '\n').replace(/\n/g, eol);
    const body = Buffer.from(text, 'utf8');
    if (body.length > MAX_FILE_BYTES) throw new Error('File is larger than 2 MB.');
    const out = options.bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body;
    await fs.writeFile(resolved, out);
    const stat = await fs.stat(resolved);
    return { ok: true, path: resolved, mtimeMs: stat.mtimeMs };
  });

  ipcMain.handle('terminal:run', async (_event, command, options) => runTerminalCommand(command, options || {}));

  ipcMain.handle('git:status', async () => {
    if (!workspaceRoot) throw new Error('Open a workspace folder first.');
    return runExecFile('git', ['status', '--short', '--branch'], workspaceRoot);
  });

  ipcMain.handle('git:diff', async () => {
    if (!workspaceRoot) throw new Error('Open a workspace folder first.');
    return runExecFile('git', ['diff', '--stat'], workspaceRoot);
  });

  ipcMain.handle('state:load', async () => ({ ...(await loadState()), recoveryNotices: [...recoveryNotices] }));
  ipcMain.handle('state:save', async (_event, state) => saveState(state));
  ipcMain.handle('state:set-mode', async (_event, mode) => setMode(mode));

  ipcMain.handle('shell:open-external', async (_event, url) => {
    const parsed = new URL(String(url || ''));
    if (parsed.protocol !== 'https:') throw new Error('Only https links can be opened.');
    await shell.openExternal(parsed.toString());
    return { ok: true };
  });
}

function denyPermissions(ses) {
  // Embedded pages get no camera/mic/location/etc. by default.
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 980,
    minWidth: 1100,
    minHeight: 720,
    title: 'Muse Multi Harness',
    backgroundColor: '#111318',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Each account webview gets an isolated persistent partition in the renderer.
  // Harden every guest: no preload, no Node, and navigation (including
  // redirects and popups) only to muse.ai / known sign-in providers.
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    if (!isAllowedWebviewUrl(params.src)) event.preventDefault();
  });

  if (!webviewGuardRegistered) {
    webviewGuardRegistered = true;
    app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;
    const guard = (event, url) => {
      if (!isAllowedWebviewUrl(url)) event.preventDefault();
    };
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.setWindowOpenHandler(({ url }) => {
      if (isAllowedWebviewUrl(url)) {
        // Keep sign-in flows in the same guest instead of a popup window.
        contents.loadURL(url);
      } else if (url.startsWith('https://')) {
        shell.openExternal(url);
      }
      return { action: 'deny' };
    });
    });
  }

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  denyPermissions(session.defaultSession);
  app.on('session-created', denyPermissions);
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
