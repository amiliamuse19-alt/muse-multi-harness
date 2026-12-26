# Security notes

## Credentials

- The app never asks for, reads, or stores Muse passwords. Sign-in happens
  inside the embedded official Muse page.
- Each account's session lives in its own Electron persistent partition.
  Deleting an account from the list removes its label/quota record; clearing
  the session data itself is on the roadmap.
- Exported JSON contains labels, notes, and quota snapshots only.

## Local execution

The terminal panel runs commands **on your machine with your permissions**,
in the opened workspace folder. That is the point of a code harness, and it
means:

- Only run commands you understand, especially ones pasted from a chat.
- Review AI-suggested commands before pressing run.
- The 120 s timeout and output cap are guardrails, not a sandbox.

## Renderer hardening

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- A strict CSP for the harness UI; the Muse guest is a separate webview with
  its own hardening (see `docs/ARCHITECTURE.md`).
- File access is confined to the opened workspace; external links must be
  https and open in the system browser.

## Account risk

Using multiple accounts is your decision and subject to Muse's terms. This
tool does not automate sign-in, bypass limits, rotate proxies, or share
sessions between accounts; it only keeps separate browser sessions side by
side, like separate browser profiles.

## Reporting

Open a GitHub issue for security concerns. Please do not include real
credentials, cookies, or private account data in reports.
