# Changelog

## 0.2.2 — Museberry security review fixes (2026-12-26)

- **Test scripts are code execution (high)**: `npm test`, `npm run
  test/check/lint/…`, `node --test` (and yarn/pnpm/bun/npx equivalents)
  were on the auto-safe allowlist, but they execute arbitrary code from
  the workspace. They are removed from the allowlist, classified as
  `script`, always need approval, and are blocked in read-only mode.
  Docs now state this explicitly.
- **Approval gate in main (medium)**: `runTerminalCommand` no longer
  ignores `approved` or falls through to the shell. Non-safe commands
  reach a shell only with `approved === true`; the manual terminal panel
  passes `true` explicitly (typing + run is the approval), read-only
  still blocks, and allowlisted commands keep the no-shell `execFile`
  path even when approved.
- **Webview navigation allowlist**: the embedded guest may only navigate
  (redirects and popups included) to `muse.ai` and known sign-in
  providers; other https links open in the system browser.
- **Symlink-safe file access**: workspace confinement is checked with
  real paths, the file tree no longer follows symlinks, and the workspace
  root is stored as its real path.
- **Output cap in real time**: shell output is capped as it arrives
  (excess discarded and reported), not buffered then truncated.
- **Corrupt store notice**: a corrupt `accounts.json`/`harness-state.json`
  is backed up and the backup path is shown in the UI; the CLI backs up
  and reports instead of silently resetting.
- **Import report**: account import reports how many rows were dropped
  as malformed/duplicate.
- **Delete-account wording**: the confirm/status text now matches
  behaviour — deleting an account clears its session (logs it out).
- **Mode lag**: mode changes are persisted via a dedicated awaited IPC
  (`state:set-mode`) after queued state saves, so the next command is
  judged by the new mode.
- **Cross-process lock**: desktop and CLI state saves take the same
  lockfile across read-merge-write.
- **No-workspace terminal**: terminal commands no longer fall back to
  the home directory; without an opened workspace they are refused.

Regression tests cover script classification, the execution gate,
navigation allowlist, symlink escape, output cap, file lock, and import
dropped-row counting. 31 tests total.

## 0.2.1 — audit fixes (2026-12-26)

An independent read-only audit of commit `5619c1c` found no malicious code or
leaked secrets, but several safety and data-loss issues. Fixed:

- **Approval allowlist bypass**: safe commands are now argv-parsed and
  matched argument-by-argument; shell metacharacters (`$()`, pipes,
  redirection, chaining) are never safe, `git branch -D` / `git log
  --output=…` no longer pass, and safe commands run via `execFile` without a
  shell. The main process re-checks the persisted approval mode for every
  command, including the manual terminal panel; read-only mode blocks
  everything non-safe there too.
- **Editor data loss**: CRLF line endings and UTF-8 BOM are preserved on
  save, non-UTF-8 files (e.g. Big5) are refused instead of being decoded
  into mojibake, saving detects external changes and asks before
  overwriting, and switching workspace with unsaved edits prompts first.
- **Import wiping accounts**: malformed/non-array imports are rejected with
  the existing list untouched; a backup of the previous list is kept.
- **State robustness**: serialized atomic writes with unique temp files,
  corrupt state/accounts files are backed up and recovered from instead of
  aborting startup, and desktop/CLI state saves merge by id so neither side
  overwrites the other's new work.
- **Process handling**: command timeout kills the whole process tree
  (`taskkill /T` on Windows, process group elsewhere); PowerShell output is
  forced to UTF-8; missing git no longer reports `[exit 0]`.
- **Electron hardening**: upgraded Electron 33 → 45.8.2 with a committed
  `package-lock.json`; embedded pages are denied camera/mic/location
  permissions; deleting an account clears its session storage.
- **Feature gaps**: Bots can be bound to an account in the UI and CLI
  (`--account-id`), routines can be disabled and no longer pile up duplicate
  tasks or clobber the prompt box, Bots can be deleted, the quota bar
  renders under the app CSP, quota snapshots from before a passed reset are
  treated as expired instead of being routed by, saving quota no longer
  reloads the Muse page, and opening a drive root works.

Regression tests cover the bypass strings, malformed import, expired quota
snapshot, and state merge. 23 tests total.

## 0.2.0 — hybrid form

Codex-CLI-style session console (slash commands, approval modes, CLI
companion) × Grok-Bots-style roster (roles, routines, handoffs, quota-aware
account routing).

## 0.1.0 — first prototype

Multi-account isolated Muse sign-in, quota snapshot dashboard, local
workspace editor, PowerShell/git runner, prompt builder.
