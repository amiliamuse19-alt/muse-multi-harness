# Architecture

Muse Multi Harness is an Electron app. Electron was chosen for v0.1 because
its session partitions give each Muse account an isolated cookie/local-storage
jar with one line of configuration, and the same codebase runs on Windows
today and other platforms for development.

## Processes

- **Main process** (`src/main.js`): owns the window, the account store
  (`accounts.json` in Electron `userData`), workspace file access, shell/git
  execution, and IPC handlers. It is the only process with Node access.
- **Preload** (`src/preload.js`): exposes a narrow `window.harness` API via
  `contextBridge`. The renderer has `contextIsolation: true`,
  `nodeIntegration: false`, and `sandbox: true`.
- **Renderer** (`src/renderer/`): account/quota sidebar, file tree + editor,
  terminal panel, prompt builder, and the Muse `<webview>`.
- **Pure logic** (`src/lib/`): quota computation and account validation with
  no Electron dependency, so `node --test` covers them anywhere.
  `quota.js` is UMD so the renderer and tests share one implementation.

## Multi-account isolation

Each account gets a UUID. The renderer mounts the Muse webview with
`partition="persist:muse-<uuid>"`, so Electron keeps a separate persistent
session per account. Switching accounts destroys and recreates the webview
element because a webview's partition cannot change after attachment.

The main process hardens every guest in `will-attach-webview`: preload is
stripped, Node integration is off, context isolation and sandbox are on, and
non-https sources are refused. Sign-in redirects to identity providers still
work because navigation inside the guest is not restricted to one host, but
the guest never gains access to the harness itself.

## Workspace safety

- File reads/writes resolve the path and require it to stay inside the opened
  workspace root.
- Files over 2 MB and binary files (NUL byte) are refused in v0.1.
- The tree skips `.git`, `node_modules`, `dist`, `out`, `.next`, `target`
  and caps at 800 files.
- Terminal commands run through PowerShell on Windows (`/bin/sh` elsewhere)
  with the workspace as cwd, a 120 s timeout, and capped output. This is a
  one-shot runner, not a PTY; interactive programs will not work yet.
- Git shortcuts use `execFile` with fixed argument arrays, never a shell
  string built from user input.

## Data model

```jsonc
{
  "id": "uuid",
  "label": "主帳戶",
  "note": "",
  "createdAt": "2026-12-26T11:44:00.000Z",
  "quota": {
    "plan": "Free",
    "usedPercent": 37,          // null = unknown
    "allowanceTokens": 100000000,
    "extraTokens": 0,
    "resetAt": "2026-12-29T06:48:00.000Z",
    "updatedAt": "2026-12-26T11:44:00.000Z",
    "source": "manual"          // manual | import | official-api
  }
}
```

Import normalizes rows defensively: malformed or duplicate rows are skipped
instead of discarding the whole list. Export contains only this model — never
cookies or credentials.
