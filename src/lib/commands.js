(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MuseCommands = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const SLASH = ['plan', 'code', 'review', 'test', 'task', 'run', 'diff', 'status', 'quota', 'bot', 'handoff', 'all', 'mode', 'done', 'help'];
  const MODES = ['ask', 'auto-safe', 'read-only'];

  // Commands that only read state or run the project's own tests.
  const SAFE_PATTERNS = [
    /^git\s+(status|diff|log|show|branch)(\s|$)/i,
    /^npm\s+(test|run\s+(test|check|lint))(\s|$)/i,
    /^node\s+--test(\s|$)/i,
    /^(ls|dir|pwd|whoami|node\s+--version|npm\s+--version|git\s+--version)(\s|$)/i,
  ];
  // Never auto-run these, whatever the mode.
  const RISKY_PATTERNS = [
    /\b(rm|del|erase|rmdir|format|shutdown|restart-computer)\b/i,
    /git\s+(push|reset\s+--hard|clean\s+-[a-z]*f)/i,
    /(curl|wget|invoke-webrequest|iwr)\b.*\|\s*(sh|bash|powershell|iex)/i,
    />\s*[^|&]/, // output redirection writes files
  ];

  function parseSlash(input) {
    const text = String(input || '').trim();
    if (!text.startsWith('/')) return { type: 'message', text };
    const match = text.match(/^\/([a-z-]+)\s*([\s\S]*)$/i);
    if (!match) return { type: 'message', text };
    const name = match[1].toLowerCase();
    const rest = match[2].trim();
    if (!SLASH.includes(name)) return { type: 'unknown', name, text: rest };
    if (name === 'handoff') {
      const parts = rest.match(/^(\S+)\s*([\s\S]*)$/);
      return { type: 'handoff', botName: parts ? parts[1] : '', text: parts ? parts[2].trim() : '' };
    }
    if (name === 'mode') return { type: 'mode', mode: rest.toLowerCase(), text: rest };
    return { type: name, text: rest };
  }

  function classifyCommand(command) {
    const cmd = String(command || '').trim();
    if (!cmd) return 'empty';
    if (RISKY_PATTERNS.some((p) => p.test(cmd))) return 'risky';
    // Compound commands are not auto-safe even if the first stage is.
    if (/[;&|]/.test(cmd)) return 'compound';
    if (SAFE_PATTERNS.some((p) => p.test(cmd))) return 'safe';
    return 'unknown';
  }

  /** Decide what happens to a /run command under an approval mode. */
  function decideApproval(mode, command) {
    const effective = MODES.includes(mode) ? mode : 'ask';
    const kind = classifyCommand(command);
    if (kind === 'empty') return { action: 'block', kind, reason: 'Empty command.' };
    if (effective === 'read-only') {
      return kind === 'safe'
        ? { action: 'allow', kind, reason: 'Read/test command allowed in read-only mode.' }
        : { action: 'block', kind, reason: `Blocked in read-only mode (${kind}).` };
    }
    if (effective === 'auto-safe' && kind === 'safe') {
      return { action: 'allow', kind, reason: 'Allowlisted read/test command.' };
    }
    return { action: 'queue', kind, reason: `Needs approval (${kind}).` };
  }

  const ROLE_FOR_COMMAND = { plan: 'planner', code: 'coder', review: 'reviewer', test: 'tester' };

  function helpText() {
    return [
      '/plan <task>      assign to Planner bot',
      '/code <task>      assign to Coder bot',
      '/review <task>    assign to Reviewer bot',
      '/test <task>      assign to Tester bot',
      '/task <task>      assign to the selected bot',
      '/all <task>       fan out to every bot (group chat)',
      '/bot <name>       select a bot',
      '/handoff <bot> <note>  hand the latest task to another bot',
      '/run <command>    propose a local command (approval mode applies)',
      '/diff, /status    git diff --stat / git status into the transcript',
      '/quota            quota summary for every account',
      '/mode ask|auto-safe|read-only',
      '/done             mark the latest working task done',
      'Plain text creates a task for the selected bot.',
    ].join('\n');
  }

  return { SLASH, MODES, ROLE_FOR_COMMAND, parseSlash, classifyCommand, decideApproval, helpText };
});
