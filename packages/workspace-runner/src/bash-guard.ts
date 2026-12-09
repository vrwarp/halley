import path from 'node:path';

export type BashGuardResult =
  | { allowed: true }
  | { allowed: false; reason: string };

export interface BashGuardOptions {
  /**
   * Additional session-owned directories outside `repoRoot` that the agent is allowed to read
   * (for example `<stateDir>/uploads`, where Halley stages truncated Google Docs, converted `.docx`
   * HTML, and attached CSV/text files and instructs the agent to read the full file).
   */
  allowedReadDirs?: string[];
}

const PROCESS_KILL_RE =
  /(?:^|[;&|(\n`]|\b(?:sudo|env|nohup|timeout|nice|xargs)\s+)\s*(?:\/(?:usr\/)?(?:s?bin)\/)?(?:kill|pkill|killall|fuser)\b/i;

const DEV_SERVER_RE =
  /(?:^|[;&|(\n`])\s*(?:(?:npx|pnpm(?:\s+exec)?|npm\s+(?:run|exec)|yarn)\s+)?(?:astro\s+(?:dev|preview)\b|vite(?:\s|$))/i;

const DIRECT_BUILD_OR_CHECK_RE =
  /(?:^|[;&|(\n`])\s*(?:(?:npx|pnpm(?:\s+(?:exec|run))?|npm\s+run|yarn)\s+)?(?:astro\s+(?:build|check)\b|(?:npm|pnpm|yarn)\s+run\s+(?:build|check)\b)/i;

const ASTRO_SYNC_RE =
  /(?:^|[;&|(\n`])\s*(?:(?:npx|pnpm(?:\s+(?:exec|run))?|npm\s+(?:run|exec)|yarn)\s+)?astro\s+sync\b/i;

// Unquoted tokens containing `..` (tested individually via path.resolve so `./../state` and
// `src/../../state` are caught while `src/../package.json` and `git diff main..HEAD` pass).
const UNQUOTED_DOTDOT_TOKEN_RE = /(?:^|[\s=:(;|&])([^\s"'`|;&)<>]*\.\.[^\s"'`|;&)<>]*)/g;

// Filesystem commands whose quoted path arguments must also be checked for `..` escapes
// (`rg`/`grep`/`jq`/`node -e` remain free to use quoted `../lib/url` or `..` search/filter literals).
const FS_CMD_SEGMENT_RE =
  /(?:^|[;&|(\n`])\s*(cd|ls|cat|head|tail|rm|mv|cp|mkdir|rmdir|touch|ln|chmod|chown|sed|find)\b([^\n;|&`]*)/gi;

// Absolute references into `/workspaces`, `/halley-volume`, or `/data`, anchored at a shell/token
// delimiter so relative paths like `src/data/site.ts` or `./data/foo.json` and URLs like
// `https://example.com/data/feed` or `https://data/feed` are never misclassified as `/data/...`.
const OUTSIDE_ABS_PATH_RE =
  /(?:^|[\s"'`=([{,;|&<>]|(?<!https?|ftp):)(\/+(?:workspaces|halley-volume|data)(?:\/[^\s"'`|;&)<>\]}]*)?)(?=$|[\s"'`|;&)<>\]}])/gi;

// Only commands that genuinely rewrite the workspace's `node_modules` (or its manifest) count as
// dependency mutations. `npx`, `npm exec`, `npm pkg get`, `pnpm dlx`, `yarn dlx` and `corepack`
// run tools from a separate cache and must NOT trigger a node_modules detach under live `astro dev`.
const DEP_MUTATION_RE = new RegExp(
  [
    '(?:^|[;&|(\\n`])\\s*(?:',
    // npm install/i/add/ci/uninstall/un/rm/r/remove/update/up/upgrade/dedupe/ddp/prune/link
    'npm\\s+(?:install|i|add|ci|uninstall|un|rm|r|remove|update|up|upgrade|dedupe|ddp|prune|link)\\b',
    // npm pkg set|delete (rewrites package.json); `npm pkg get` is read-only
    '|npm\\s+pkg\\s+(?:set|delete)\\b',
    '|pnpm\\s+(?:add|install|i|remove|rm|uninstall|un|update|up|upgrade|prune|link)\\b',
    '|yarn\\s+(?:add|install|remove|upgrade|up)\\b',
    // bare `yarn` installs
    '|yarn\\s*(?:$|[;&|)\\n])',
    ')',
  ].join(''),
  'i',
);

/**
 * Expands `sh -c "..."` / `bash -c '...'` inner command strings so shell `-c` wrappers are still
 * inspected, then strips quoted string literals so text inside `rg "a; kill b"` or multiline
 * `python3 -c "..."` strings never triggers false command-verb blocks or `node_modules` detaches.
 */
function stripQuotedLiteralsUnwrappingShellC(command: string): string {
  const expanded = command.replace(
    /(?:\/(?:usr\/)?bin\/)?\b(?:ba|z|da)?sh\s+-[a-zA-Z]*c\s+(?:"((?:\\.|[^"\\])*)"|'([^']*)')/g,
    (_m, dq: string | undefined, sq: string | undefined) => {
      const body = dq !== undefined ? dq.replace(/\\(["\\$`])/g, '$1') : (sq ?? '');
      return `; ${body} ;`;
    },
  );
  return expanded
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'[^']*'/g, "''");
}

function isWithinDir(targetAbs: string, dirAbs: string): boolean {
  return targetAbs === dirAbs || targetAbs.startsWith(dirAbs + path.sep);
}

function isAllowedPath(targetAbs: string, resolvedRoot: string, allowedDirs: readonly string[]): boolean {
  if (isWithinDir(targetAbs, resolvedRoot)) return true;
  return allowedDirs.some((dir) => isWithinDir(targetAbs, dir));
}

function hasParentPathSegment(token: string): boolean {
  return /(?:^|\/)\.\.(?:\/|$)/.test(token);
}

/**
 * High-trust safety rails preventing accidental agent footguns on the shared workspace server:
 * - Process-killing commands (`kill`, `pkill`, `killall`, `fuser`)
 * - Starting duplicate dev/preview servers (`astro dev` is managed by Halley)
 * - Running unqueued `astro build` / `astro check` directly (use `run_checks` instead)
 * - Running `astro sync` directly (use `restart_preview` if live preview needs refreshing)
 * - Escaping the session working directory (`../state`, `./../state`, `/workspaces/sessions/other`),
 *   while allowing quoted search/filter patterns (`rg "../lib/url" src/`, `jq '..'`), repository-
 *   relative paths (`src/data/site.ts`), and this session's own staged uploads directory.
 */
export function checkSharedContainerBashCommand(
  command: string,
  repoRoot: string,
  opts?: BashGuardOptions,
): BashGuardResult {
  const trimmed = command.trim();
  if (!trimmed) return { allowed: true };

  const withoutQuotedLiterals = stripQuotedLiteralsUnwrappingShellC(trimmed);

  if (PROCESS_KILL_RE.test(withoutQuotedLiterals)) {
    return {
      allowed: false,
      reason:
        'Process management commands (`kill`, `pkill`, `killall`, `fuser`) are disabled on the shared workspace server. Halley manages `astro dev` automatically.',
    };
  }

  if (DEV_SERVER_RE.test(withoutQuotedLiterals)) {
    return {
      allowed: false,
      reason:
        'Starting dev/preview servers via `bash` is disabled because Halley already runs and manages `astro dev` for this session.',
    };
  }

  if (DIRECT_BUILD_OR_CHECK_RE.test(withoutQuotedLiterals)) {
    return {
      allowed: false,
      reason:
        'Use the `run_checks` tool instead of running `astro build` / `astro check` / `npm run build` / `npm run check` via `bash` so verification is coordinated through the shared workspace build queue.',
    };
  }

  if (ASTRO_SYNC_RE.test(withoutQuotedLiterals)) {
    return {
      allowed: false,
      reason:
        'Running `astro sync` via `bash` is disabled because it writes to `node_modules/.astro/` rather than the live dev store and disrupts `astro dev`. If the live preview fails to reflect saved schema or content edits, call the `restart_preview` tool instead.',
    };
  }

  const resolvedRoot = path.resolve(repoRoot);
  const allowedDirs = (opts?.allowedReadDirs ?? []).map((d) => path.resolve(d));

  for (const match of withoutQuotedLiterals.matchAll(UNQUOTED_DOTDOT_TOKEN_RE)) {
    const token = match[1]!;
    if (!hasParentPathSegment(token)) continue;
    const candidateAbs = path.resolve(resolvedRoot, token);
    if (!isAllowedPath(candidateAbs, resolvedRoot, allowedDirs)) {
      return {
        allowed: false,
        reason:
          'Parent-directory traversal (`..`) outside the repository is blocked on the shared workspace server. Stay within your current working directory.',
      };
    }
  }

  for (const segMatch of trimmed.matchAll(FS_CMD_SEGMENT_RE)) {
    const verb = (segMatch[1] ?? '').toLowerCase();
    const argSlice = segMatch[2] ?? '';
    for (const qMatch of argSlice.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'/g)) {
      const lit = (qMatch[1] ?? qMatch[2] ?? '').trim();
      if (!lit || !hasParentPathSegment(lit)) continue;
      // Skip `sed` substitution expressions like `'s|../lib/url|../../lib/url|g'`
      if (verb === 'sed' && /^s[^a-zA-Z0-9\s]/.test(lit)) continue;
      const candidateAbs = path.resolve(resolvedRoot, lit);
      if (!isAllowedPath(candidateAbs, resolvedRoot, allowedDirs)) {
        return {
          allowed: false,
          reason:
            'Parent-directory traversal (`..`) outside the repository is blocked on the shared workspace server. Stay within your current working directory.',
        };
      }
    }
  }

  // Block absolute references into /workspaces/, /halley-volume/, or /data/ outside repoRoot (and allowedReadDirs)
  for (const match of trimmed.matchAll(OUTSIDE_ABS_PATH_RE)) {
    const rawAbs = match[1]!;
    const resolved = path.resolve(rawAbs);
    if (!isAllowedPath(resolved, resolvedRoot, allowedDirs)) {
      return {
        allowed: false,
        reason: `Accessing paths outside your session workspace (${rawAbs}) is blocked on the shared workspace server.`,
      };
    }
  }

  return { allowed: true };
}

/**
 * Returns true if the bash command may install, remove, or mutate packages in `node_modules`.
 * Used to trigger copy-on-change detachment before executing against a hardlinked/symlinked cache.
 */
export function isDependencyMutationCommand(command: string): boolean {
  return DEP_MUTATION_RE.test(stripQuotedLiteralsUnwrappingShellC(command.trim()));
}
