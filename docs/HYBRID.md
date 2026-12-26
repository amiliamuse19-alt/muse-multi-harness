# Hybrid form: Codex CLI × Grok Bots

v0.2 reshapes the harness into a hybrid of two interaction models. This is an
original implementation inspired by their public interaction patterns; it does
not copy either product's code, branding, or private APIs.

## What comes from the Codex CLI side

- A **session console** as the centre of gravity: a transcript timeline of
  tasks, plans, tool output, approvals, and handoffs.
- **Slash commands** in the composer: `/plan`, `/code`, `/review`, `/test`,
  `/run`, `/diff`, `/status`, `/quota`, `/bot`, `/handoff`, `/all`, `/mode`,
  `/done`, `/help`.
- **Approval modes** before local execution:
  - `ask` — every `/run` command waits in an approval queue.
  - `auto-safe` — allowlisted read-only commands (e.g. `git status`) run
    immediately; anything else queues. Test/run scripts (`npm test`,
    `npm run …`, `node --test`) execute arbitrary code from the workspace,
    so they are never allowlisted and always need approval.
  - `read-only` — only allowlisted read-only commands may run; the rest
    (including test scripts) are blocked, not queued.
- Workspace-confined file access and git diff/status as first-class actions.
- A **CLI companion** (`bin/muse-harness.js`) for listing bots/tasks and
  adding work from a terminal, Codex-style.

## What comes from the Grok Bots side

- A **roster of named Bots**, each with a role (Planner, Coder, Reviewer,
  Tester, Researcher, custom), standing instructions, and a status.
- Bots are **teammates, not tabs**: work is assigned to a Bot, Bots hand work
  to each other (`/handoff Reviewer check the diff`), and `/all` fans one
  request out to the whole roster like a group chat.
- **Routines**: a Bot can own a simple recurring routine (every N minutes
  while the app is open) that drops a task into the inbox.
- Only judgment calls pull the human in: approvals, blocked tasks, and the
  final prompt paste into Muse.

## Where Muse accounts fit

Each Bot is bound to a Muse account, or left on **auto**: auto-routing picks
the account with the most remaining quota from the latest snapshots. The
selected Bot's account is the one shown in the embedded official Muse page.
Quota remains a manual/JSON snapshot until an official API exists
(see `docs/QUOTA.md`).

## Honest limits

- Bots do not execute Muse turns by themselves. A Bot task produces a
  ready-to-paste prompt for its account; local commands run only through the
  approval queue. No unofficial automation, scraping, or session reuse.
- Routines only fire while the desktop app is open. There is no cloud VM
  keeping Bots awake 24/7 in this prototype.
- The terminal is still a one-shot runner, not a PTY.
