/**
 * Guard rails for the developer agent's shell and file tools. This is not a sandbox: it stops the
 * agent from doing, by habit or by mistake, things that are outside its job (reaching the network,
 * pushing, editing outside its worktree). The developer container holds no secrets, and the
 * instant rules decide afterwards what may go live.
 */
import path from 'node:path';

export type GuardResult = { allowed: true } | { allowed: false; reason: string };

/** Directories outside the worktree the shell may name (scratch space and the null device). */
const ALLOWED_OUTSIDE = ['/tmp', '/dev/null', '/dev/stdout', '/dev/stderr', '/dev/stdin'];

/** Start of a command: line start, or after a separator / wrapper such as `env`, `xargs`, `time`. */
const CMD = '(?:^|[;&|(\\n`]|\\b(?:sudo|env|nohup|timeout\\s+\\S+|nice|xargs|time|exec|command)\\s+)\\s*(?:[A-Za-z_][A-Za-z0-9_]*=\\S*\\s+)*';

const NETWORK_TOOL_RE = new RegExp(
  `${CMD}(?:\\/(?:usr\\/)?(?:local\\/)?s?bin\\/)?(?:curl|wget|ssh|scp|sftp|rsync|nc|ncat|netcat|telnet|ftp)\\b`,
  'i',
);
const PRIVILEGE_RE = new RegExp(`${CMD}(?:sudo|su|doas)\\b`, 'i');
const GIT_RE = /\bgit\b((?:\s+(?:-[cC]\s+\S+|--[a-z-]+(?:=\S+)?|-[a-zA-Z]))*)\s+([a-z][a-z-]*)/gi;
const GIT_NETWORK_VERBS = new Set(['fetch', 'pull', 'clone', 'remote', 'submodule', 'ls-remote', 'send-pack', 'request-pull']);
const SYSTEM_INSTALL_RE = new RegExp(
  `${CMD}(?:apt|apt-get|apk|dnf|yum|brew|snap|pip3?\\s+install|pipx|corepack\\s+(?:prepare|install|use|up)|gem\\s+install|cargo\\s+install|go\\s+install)\\b`,
  'i',
);
const NPX_RE = new RegExp(`${CMD}(?:npx|bunx|bun\\s+(?:add|install|x))\\b`, 'i');
const NPM_INSTALL_RE = new RegExp(
  `${CMD}npm\\s+(?:install|i|add|ci|update|up|upgrade|uninstall|un|rm|remove|link|exec|x|create|init|publish|login|dedupe|audit)\\b`,
  'i',
);
const YARN_RE = new RegExp(`${CMD}yarn\\s*(?:$|[;&|)\\n]|(?:add|install|remove|upgrade|up|dlx|create)\\b)`, 'i');
const PNPM_SEGMENT_RE = new RegExp(`${CMD}pnpm\\b([^;&|\\n]*)`, 'gi');
const PNPM_NETWORK_VERBS = new Set([
  'add', 'install', 'i', 'update', 'up', 'upgrade', 'remove', 'rm', 'uninstall', 'un', 'dlx', 'create', 'link',
  'import', 'fetch', 'publish', 'store', 'self-update', 'setup', 'outdated', 'audit', 'dedupe', 'rebuild', 'prune',
]);
/** pnpm options that take a separate value (`--filter x`). */
const PNPM_VALUE_FLAGS = new Set(['--filter', '-F', '-C', '--dir', '--workspace-concurrency', '--reporter', '--loglevel']);

/** The pnpm subcommand of an argument string: the first word that is not an option or an option's value. */
function pnpmVerb(args: string): string {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (PNPM_VALUE_FLAGS.has(t)) {
      i++;
      continue;
    }
    if (t.startsWith('-')) continue;
    return t.toLowerCase();
  }
  return '';
}
const PLAYWRIGHT_INSTALL_RE = /\bplaywright\s+install\b/i;

// Unquoted tokens containing `..`, tested one by one through path.resolve.
const UNQUOTED_DOTDOT_TOKEN_RE = /(?:^|[\s=:(;|&<>])([^\s"'`|;&)<>]*\.\.[^\s"'`|;&)<>]*)/g;
// Unquoted absolute paths: a `/` right after a shell delimiter (so `src/a/b`, `s/x/y/` and URLs do not match).
const UNQUOTED_ABS_PATH_RE = /(?:^|[\s=(;|&<>])(\/[^\s"'`|;&)<>]*)/g;
// Commands whose quoted path arguments are checked too.
const FS_CMD_SEGMENT_RE =
  /(?:^|[;&|(\n`])\s*(cd|ls|cat|head|tail|rm|mv|cp|mkdir|rmdir|touch|ln|chmod|chown|tee|truncate|dd|install|find)\b([^\n;|&`]*)/gi;

/**
 * Expands `sh -c "..."` inner command strings so wrappers are still inspected, then blanks quoted
 * string literals so text inside `rg "curl x"` never looks like a command.
 */
export function stripQuotedLiterals(command: string): string {
  const expanded = command.replace(
    /(?:\/(?:usr\/)?bin\/)?\b(?:ba|z|da)?sh\s+-[a-zA-Z]*c\s+(?:"((?:\\.|[^"\\])*)"|'([^']*)')/g,
    (_m, dq: string | undefined, sq: string | undefined) => {
      const body = dq !== undefined ? dq.replace(/\\(["\\$`])/g, '$1') : (sq ?? '');
      return `; ${body} ;`;
    },
  );
  return expanded.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'[^']*'/g, "''");
}

function isWithin(target: string, dir: string): boolean {
  return target === dir || target.startsWith(dir + path.sep);
}

/** True when `target` (absolute, or relative to `root`) lies outside `root`. */
export function isOutside(root: string, target: string): boolean {
  const resolvedRoot = path.resolve(root);
  const abs = path.isAbsolute(target) ? path.resolve(target) : path.resolve(resolvedRoot, target);
  return !isWithin(abs, resolvedRoot);
}

function allowedAbsolute(abs: string, root: string): boolean {
  if (isWithin(abs, root)) return true;
  return ALLOWED_OUTSIDE.some((dir) => isWithin(abs, dir));
}

function hasParentSegment(token: string): boolean {
  return /(?:^|\/)\.\.(?:\/|$)/.test(token);
}

const OUTSIDE_REASON =
  'Paths outside your working copy are off limits. Work only inside the current directory (scratch files may go in /tmp).';

export function checkShellCommand(command: string, worktree: string): GuardResult {
  const trimmed = command.trim();
  if (!trimmed) return { allowed: true };
  const bare = stripQuotedLiterals(trimmed);
  const root = path.resolve(worktree);

  for (const m of bare.matchAll(GIT_RE)) {
    const verb = (m[2] ?? '').toLowerCase();
    if (verb === 'push') {
      return { allowed: false, reason: '`git push` is not available. Your work is collected and pushed for you when you finish.' };
    }
    if (GIT_NETWORK_VERBS.has(verb)) {
      return { allowed: false, reason: `\`git ${verb}\` is not available: the developer does not reach the network. The working copy is already up to date.` };
    }
    if (/(?:^|\s)-C\s/.test(m[1] ?? '') || /--(?:git-dir|work-tree)\b/.test(m[1] ?? '')) {
      return { allowed: false, reason: 'Run git in the current directory only (no -C, --git-dir or --work-tree).' };
    }
  }
  if (PRIVILEGE_RE.test(bare)) return { allowed: false, reason: 'Commands that change user (`sudo`, `su`) are not available.' };
  if (NETWORK_TOOL_RE.test(bare)) {
    return { allowed: false, reason: 'Network tools (curl, wget, ssh, ...) are not available: the developer does not reach the network.' };
  }
  if (SYSTEM_INSTALL_RE.test(bare) || PLAYWRIGHT_INSTALL_RE.test(bare)) {
    return { allowed: false, reason: 'Installing system or language packages is not available. Use what the repository already has.' };
  }
  if (NPX_RE.test(bare) || NPM_INSTALL_RE.test(bare) || YARN_RE.test(bare)) {
    return {
      allowed: false,
      reason: 'This repository uses pnpm, offline. The only install command available is `pnpm install --offline`; run tools with `pnpm exec <tool>`.',
    };
  }
  for (const m of bare.matchAll(PNPM_SEGMENT_RE)) {
    const args = m[1] ?? '';
    const verb = pnpmVerb(args);
    if (!PNPM_NETWORK_VERBS.has(verb)) continue;
    const offlineInstall = (verb === 'install' || verb === 'i') && /(?:^|\s)--offline(?:\s|$)/.test(args);
    if (!offlineInstall) {
      return {
        allowed: false,
        reason: `\`pnpm ${verb}\` would reach the network or change the installed packages. The only install command available is \`pnpm install --offline\`. Adding or upgrading a package is not something you can do here; say so in your final message instead.`,
      };
    }
  }

  for (const m of bare.matchAll(UNQUOTED_DOTDOT_TOKEN_RE)) {
    const token = m[1]!;
    if (!hasParentSegment(token)) continue;
    if (!allowedAbsolute(path.resolve(root, token), root)) return { allowed: false, reason: OUTSIDE_REASON };
  }
  for (const m of bare.matchAll(UNQUOTED_ABS_PATH_RE)) {
    const token = m[1]!;
    if (token === '/' || /^\/{2,}/.test(token)) {
      if (token === '/') return { allowed: false, reason: OUTSIDE_REASON };
      continue;
    }
    if (!allowedAbsolute(path.resolve(token), root)) return { allowed: false, reason: OUTSIDE_REASON };
  }
  for (const seg of trimmed.matchAll(FS_CMD_SEGMENT_RE)) {
    const verb = (seg[1] ?? '').toLowerCase();
    const args = seg[2] ?? '';
    for (const q of args.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'/g)) {
      const lit = (q[1] ?? q[2] ?? '').trim();
      if (!lit) continue;
      // `find -name '*.ts'`, `-path '*/x/*'`: patterns, not locations
      if (verb === 'find' && /[*?]/.test(lit)) continue;
      if (path.isAbsolute(lit) || hasParentSegment(lit)) {
        if (!allowedAbsolute(path.resolve(root, lit), root)) return { allowed: false, reason: OUTSIDE_REASON };
      }
    }
  }
  return { allowed: true };
}

/** Guard for the file tools: `targetPath` must stay inside the worktree and outside its `.git`. */
export function checkFilePath(targetPath: string, worktree: string, mode: 'read' | 'write'): GuardResult {
  if (!targetPath) return { allowed: true };
  const root = path.resolve(worktree);
  const abs = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(root, targetPath);
  if (!isWithin(abs, root)) return { allowed: false, reason: OUTSIDE_REASON };
  const rel = path.relative(root, abs).split(path.sep).join('/');
  if (mode === 'write' && (rel === '.git' || rel.startsWith('.git/'))) {
    return { allowed: false, reason: 'The .git entry of the working copy is managed for you and cannot be written.' };
  }
  return { allowed: true };
}
