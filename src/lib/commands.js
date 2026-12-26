(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MuseCommands = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const SLASH = ['plan', 'code', 'review', 'test', 'task', 'run', 'diff', 'status', 'quota', 'bot', 'handoff', 'all', 'mode', 'done', 'help'];
  const MODES = ['ask', 'auto-safe', 'read-only'];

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

  /**
   * Split a command into argv without a shell. Returns null when the text
   * contains anything a shell would interpret (substitution, pipes,
   * redirection, chaining, newlines) — such text is never "safe", no matter
   * what it starts with. This is the fix for prefix-only allowlist bypasses
   * like `git status $(Set-Content pwned.txt hi)`.
   */
  function parseArgv(command) {
    const text = String(command || '').trim();
    if (!text) return null;
    if (/[$`;&|<>\n\r]/.test(text)) return null;
    const argv = [];
    let current = '';
    let quote = null;
    let hasCurrent = false;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote) {
        if (ch === quote) quote = null;
        else current += ch;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        hasCurrent = true;
      } else if (/\s/.test(ch)) {
        if (hasCurrent || current) { argv.push(current); current = ''; hasCurrent = false; }
      } else {
        current += ch;
        hasCurrent = true;
      }
    }
    if (quote) return null;
    if (hasCurrent || current) argv.push(current);
    return argv.length ? argv : null;
  }

  const GIT_SAFE = {
    status: new Set(['--short', '--branch', '--porcelain', '--porcelain=v1', '--porcelain=v2', '-s', '-b', '--ignored=no']),
    diff: new Set(['--stat', '--name-only', '--name-status', '--shortstat', '--cached', '--staged', '--check']),
    log: new Set(['--oneline', '--stat', '--name-only', '--graph', '--decorate', '--all']),
    branch: new Set(['-a', '-r', '-v', '-vv', '--all', '--remotes', '--list', '--show-current']),
    'rev-parse': new Set(['--abbrev-ref', 'HEAD', '--show-toplevel', '--is-inside-work-tree']),
  };

  function isSafeArgv(argv) {
    if (!argv || !argv.length) return false;
    const [program, ...args] = argv;
    const prog = program.toLowerCase().replace(/\.(exe|cmd|bat)$/, '');

    if (prog === 'git') {
      const sub = (args[0] || '').toLowerCase();
      const allowed = GIT_SAFE[sub];
      if (!allowed) return false;
      const rest = args.slice(1);
      return rest.every((arg, index) => {
        if (allowed.has(arg)) return true;
        if (sub === 'log' && arg === '-n') return /^\d{1,3}$/.test(rest[index + 1] || '');
        // Bounded numeric options for log, e.g. -n 5 / --max-count=5.
        if (sub === 'log' && (/^-n\d{1,3}$/.test(arg) || /^--max-count=\d{1,3}$/.test(arg))) return true;
        // A bare path/ref argument is fine for diff/log/status; flags are not.
        return !arg.startsWith('-') && !arg.includes('..') && sub !== 'branch';
      });
    }
    if (prog === 'npm') {
      if (args.length === 1 && args[0] === 'test') return true;
      if (args.length === 2 && args[0] === 'run' && ['test', 'check', 'lint'].includes(args[1])) return true;
      if (args.length === 1 && ['--version', '-v'].includes(args[0])) return true;
      return false;
    }
    if (prog === 'node') {
      if (args.length === 1 && ['--version', '-v'].includes(args[0])) return true;
      if (args[0] === '--test') return args.slice(1).every((a) => !a.startsWith('-'));
      return false;
    }
    if (['pwd', 'whoami'].includes(prog)) return args.length === 0;
    if (['ls', 'dir'].includes(prog)) return args.every((a) => !a.startsWith('-') || /^-[a-zA-Z]+$/.test(a));
    return false;
  }

  const RISKY_PATTERNS = [
    /\b(rm|del|erase|rmdir|format|shutdown|restart-computer)\b/i,
    /git\s+(push|reset\s+--hard|clean\s+-[a-z]*f|branch\s+-[dDmM])/i,
    /(curl|wget|invoke-webrequest|iwr)\b.*\|\s*(sh|bash|powershell|iex)/i,
    />\s*[^|&]/, // output redirection writes files
  ];

  function classifyCommand(command) {
    const text = String(command || '').trim();
    if (!text) return 'empty';
    const argv = parseArgv(text);
    if (argv && isSafeArgv(argv)) return 'safe';
    if (RISKY_PATTERNS.some((p) => p.test(text))) return 'risky';
    if (!argv) return 'compound';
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
      return { action: 'allow', kind, reason: 'Allowlisted read/test command (argv-checked, no shell).' };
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

  return { SLASH, MODES, ROLE_FOR_COMMAND, parseSlash, parseArgv, isSafeArgv, classifyCommand, decideApproval, helpText };
});
