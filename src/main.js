'use strict';

const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createAccount, normalizeAccounts, cleanQuota } = require('./lib/accounts');
const botsLib = require('./lib/bots');
const { MODES } = require('./lib/commands');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TREE_FILES = 800;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'out', '.next', 'target']);

let mainWindow = null;
let workspaceRoot = null;

function accountsPath() {
  return path.join(app.getPath('userData'), 'accounts.json');
}

async function loadAccounts() {
  try {
    const raw = await fs.readFile(accountsPath(), 'utf8');
    return normalizeAccounts(JSON.parse(raw));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function saveAccounts(accounts) {
  const normalized = normalizeAccounts(accounts);
  const target = accountsPath();
  const temp = `${target}.tmp`;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(temp, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  await fs.rename(temp, target);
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
    throw error;
  }
}

async function saveState(state) {
  const normalized = normalizeState(state);
  const target = statePath();
  const temp = `${target}.tmp`;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(temp, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  await fs.rename(temp, target);
  return normalized;
}

function assertInsideWorkspace(candidate) {
  if (!workspaceRoot) throw new Error('Open a workspace folder first.');
  const resolved = path.resolve(candidate);
  const root = path.resolve(workspaceRoot);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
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
      output.push({
        path: full,
        relativePath: path.relative(root, full),
      });
    }
  }
  return output;
}

function runExecFile(command, args, cwd) {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, timeout: 30_000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: error && typeof error.code === 'number' ? error.code : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || (error ? error.message : '')),
      });
    });
  });
}

function runShellCommand(command) {
  return new Promise((resolve) => {
    const isWindows = process.platform === 'win32';
    const child = isWindows
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
          cwd: workspaceRoot || app.getPath('home'),
          windowsHide: true,
        })
      : spawn('/bin/sh', ['-c', command], { cwd: workspaceRoot || app.getPath('home') });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const cap = (text) => (text.length > 512_000 ? `${text.slice(0, 512_000)}\n…output truncated…` : text);
    const timer = setTimeout(() => child.kill(), 120_000);

    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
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
      resolve({ ok: code === 0, code, stdout: cap(stdout), stderr: cap(stderr) });
    });
  });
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
    return saveAccounts(accounts);
  });

  ipcMain.handle('accounts:update-quota', async (_event, id, quota) => {
    const accounts = await loadAccounts();
    const account = accounts.find((item) => item.id === id);
    if (!account) throw new Error('Account not found.');
    account.quota = cleanQuota({ ...(quota || {}), updatedAt: new Date().toISOString() });
    await saveAccounts(accounts);
    return account;
  });

  ipcMain.handle('accounts:replace-all', async (_event, accounts) => saveAccounts(accounts));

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
    if (stat.size > MAX_FILE_BYTES) throw new Error('File is larger than 2 MB; v0.1 will not open it.');
    const buffer = await fs.readFile(resolved);
    if (buffer.includes(0)) throw new Error('Binary files are not supported in v0.1.');
    return {
      path: resolved,
      relativePath: path.relative(workspaceRoot, resolved),
      content: buffer.toString('utf8'),
    };
  });

  ipcMain.handle('file:write', async (_event, filePath, content) => {
    const resolved = assertInsideWorkspace(filePath);
    if (typeof content !== 'string') throw new Error('File content must be text.');
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw new Error('File is larger than 2 MB.');
    await fs.writeFile(resolved, content, 'utf8');
    return { ok: true, path: resolved };
  });

  ipcMain.handle('terminal:run', async (_event, command) => {
    const value = String(command || '').trim();
    if (!value) throw new Error('Enter a command first.');
    if (value.length > 4000) throw new Error('Command is too long for v0.1.');
    return runShellCommand(value);
  });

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
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
