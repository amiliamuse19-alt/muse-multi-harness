# Security notes

## Credentials

- The app never asks for, reads, or stores Muse passwords. Sign-in happens
  inside the embedded official Muse page.
- Each account's session lives in its own Electron persistent partition.
  Deleting an account clears that partition's storage data.
- Embedded pages are denied device permissions (camera, microphone,
  location, …) by default.
- Exported JSON contains labels, notes, and quota snapshots only.

## Local execution

The terminal panel runs commands **on your machine with your permissions**,
in the opened workspace folder. That is the point of a code harness, and it
means:

- Only run commands you understand, especially ones pasted from a chat.
- Review AI-suggested commands before pressing run.
- The 120 s timeout (with process-tree kill) and output cap are guardrails,
  not a sandbox.
- Approval modes are enforced in the main process against the persisted
  mode, not just in the UI. Safe read-only commands are argv-parsed,
  argument-allowlisted, and executed without a shell; shell metacharacters
  are never treated as safe. Read-only mode blocks non-safe commands in the
  manual terminal too.
- **Test/run scripts are code execution.** `npm test`, `npm run <script>`,
  `node --test` (and yarn/pnpm/bun/npx equivalents) run arbitrary code from
  the workspace's `package.json`/test files, so they are not on the
  allowlist: they always need explicit approval, and read-only mode blocks
  them. The main process only lets a non-safe command reach a shell when
  `approved === true` (queue approval, or typed in the manual terminal);
  unapproved commands are blocked, never fall through to the shell.
- Terminal commands only run inside an opened workspace; there is no
  home-directory fallback. Command output is capped as it arrives, so a
  runaway process cannot grow memory without bound.

## Renderer hardening

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- A strict CSP for the harness UI; the Muse guest is a separate webview with
  its own hardening (see `docs/ARCHITECTURE.md`).
- File access is confined to the opened workspace, checked against
  real paths so symlinks cannot escape it; external links must be https
  and open in the system browser.
- The embedded Muse guest may only navigate (including redirects and
  popups) to `muse.ai` and known sign-in providers
  (`src/lib/navigation.js`); other https links open in the system browser.

## Account risk

Using multiple accounts is your decision and subject to Muse's terms. This
tool does not automate sign-in, bypass limits, rotate proxies, or share
sessions between accounts; it only keeps separate browser sessions side by
side, like separate browser profiles.

## Reporting

Open a GitHub issue for security concerns. Please do not include real
credentials, cookies, or private account data in reports.
