'use strict';

const { app, BrowserWindow, dialog, ipcMain, session, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createAccount, normalizeAccounts, validateAccountsImport, cleanQuota, partitionFor } = require('./lib/accounts');
const botsLib = require('./lib/bots');
const commandsLib = require('./lib/commands');
const { MODES } = commandsLib;

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TREE_FILES = 800;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'out', '.next', 'target']);

let mainWindow = null;
let workspaceRoot = null;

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

async function backupFile(target, suffix) {
  try {
    await fs.copyFile(target, `${target}.${suffix}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  } catch { /* nothing to back up */ }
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
      await backupFile(accountsPath(), 'corrupt');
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
      await backupFile(statePath(), 'corrupt');
      return normalizeState(null);
    }
    throw error;
  }
}

async function saveState(state) {
  // Merge with what is on disk so CLI-added bots/tasks/events survive a
  // desktop save instead of being overwritten by stale in-memory state.
  const disk = await loadState();
  const merged = normalizeState(botsLib.mergeState(disk, state));
  await atomicWriteJson(statePath(), merged);
  return merged;
}

function assertInsideWorkspace(candidate) {
  if (!workspaceRoot) throw new Error('Open a workspace folder first.');
  const resolved = path.resolve(candidate);
  const root = path.resolve(workspaceRoot);
  // Drive roots (D:\) and filesystem root already end with a separator.
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (resolved !== root && !resolved.startsWith(prefix)) {
    throw new Error('Path is outside the opened workspace.');
  }
  return resolved;
}

async function listFiles(root, current = root, output = []) {
  if (output.length >= MAX_TREE_FILES) return output;
  const entries = await fs.readdir(current, { withFileTypes: true });
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (output.length >= MAX_TREE_FILES) break;
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(current, entry.name);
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
    const cwd = workspaceRoot || app.getPath('home');
    // Force UTF-8 output on Windows so non-ASCII text is not mangled by the
    // legacy console code page.
    const psCommand = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${command}`;
    const child = isWindows
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCommand], { cwd, windowsHide: true })
      : spawn('/bin/sh', ['-c', command], { cwd, detached: true });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const cap = (text) => (text.length > 512_000 ? `${text.slice(0, 512_000)}\n…output truncated…` : text);
    const timer = setTimeout(() => killProcessTree(child), 120_000);

    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, code: -1, stdout: cap(stdout), stderr: error.message });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, code: code === null ? -1 : code, stdout: cap(stdout), stderr: cap(stderr) });
    });
  });
}

/**
 * Main-process enforcement for terminal execution. The renderer cannot be
 * trusted to apply the approval mode, so every command is re-checked here
 * against the persisted mode:
 * - safe argv commands always run via execFile, never through a shell;
 * - in read-only mode anything else is blocked, including the manual
 *   terminal panel;
 * - otherwise the command is an explicit user action (typed + run, or an
 *   approved queue item) and runs through the shell.
 */
async function runTerminalCommand(command, { approved = false } = {}) {
  const value = String(command || '').trim();
  if (!value) throw new Error('Enter a command first.');
  if (value.length > 4000) throw new Error('Command is too long.');
  const { mode } = await loadState();
  const decision = commandsLib.decideApproval(mode, value);

  if (decision.kind === 'safe') {
    const argv = commandsLib.parseArgv(value);
    const [program, ...args] = argv;
    const exe = process.platform === 'win32' && program.toLowerCase() === 'npm' ? 'npm.cmd' : program;
    return runExecFile(exe, args, workspaceRoot || app.getPath('home'));
  }
  if (mode === 'read-only') {
    return { ok: false, code: -1, stdout: '', stderr: `Blocked in read-only mode (${decision.kind}). Switch mode to run this.` };
  }
  if (mode === 'ask' && !approved) {
    // The manual terminal is the user typing and pressing run themselves;
    // that is the approval. /run proposals arrive with approved=true only
    // after the queue decision in the renderer, and auto-safe non-safe
    // commands are queued there too.
    return runShellCommand(value);
  }
  return runShellCommand(value);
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
    const accounts = validateAccountsImport(value);
    await backupFile(accountsPath(), 'backup');
    return saveAccounts(accounts);
  });

  ipcMain.handle('workspace:open', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Open code workspace',
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    workspaceRoot = result.filePaths[0];
    return { root: workspaceRoot, files: await listFiles(workspaceRoot) };
  });

  ipcMain.handle('workspace:list', async () => {
    if (!workspaceRoot) return null;
    return { root: workspaceRoot, files: await listFiles(workspaceRoot) };
  });

  ipcMain.handle('file:read', async (_event, filePath) => {
    const resolved = assertInsideWorkspace(filePath);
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
    const resolved = assertInsideWorkspace(filePath);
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

  ipcMain.handle('state:load', loadState);
  ipcMain.handle('state:save', async (_event, state) => saveState(state));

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
  // Harden every guest: no preload, no Node, https only.
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    try {
      const url = new URL(params.src);
      if (url.protocol !== 'https:') event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });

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
