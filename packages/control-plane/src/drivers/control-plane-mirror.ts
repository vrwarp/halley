import path from 'node:path';
import { realClock, type Clock } from '../clock.js';
import type { HalleyConfig } from '../config.js';
import { configureBareMirrorForHttp } from '../git-http.js';
import type { GitHubService } from '../github/client.js';
import { ignore, logger } from '../log.js';
import { ensureBareMirror, pathExists, runGit, unsetGitConfig, withGitAskPass } from './workspace-driver.js';

/**
 * Lets git housekeeping run on the mirror only while nothing else touches it. Pushes, fetches and
 * the smart-HTTP handler hold a use; `exclusive` runs when there is none and makes new uses wait.
 */
export class MirrorGate {
  private active = 0;
  private exclusiveRun: Promise<unknown> | null = null;

  /** Takes a use (waits for housekeeping in progress). The returned release is idempotent. */
  async enter(): Promise<() => void> {
    while (this.exclusiveRun) {
      await this.exclusiveRun.catch((err) => ignore(err, 'mirror gate: housekeeping failed', {}, 'debug'));
    }
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
    };
  }

  async use<T>(fn: () => Promise<T>): Promise<T> {
    const release = await this.enter();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /** Runs `fn` alone, or returns `'busy'` without running it when the mirror is in use. */
  async exclusive<T>(fn: () => Promise<T>): Promise<T | 'busy'> {
    if (this.active > 0 || this.exclusiveRun) return 'busy';
    const run = fn();
    this.exclusiveRun = run;
    try {
      return await run;
    } finally {
      if (this.exclusiveRun === run) this.exclusiveRun = null;
    }
  }

  get activeUses(): number {
    return this.active;
  }
}

export interface ControlPlaneMirrorDeps {
  clock?: Clock;
}

export interface EnsureMirrorOptions {
  force?: boolean;
  allowStaleOnError?: boolean;
  ttlMs?: number;
  token?: string;
}

const HALLEY_BRANCH_PREFIX = 'halley/';

/**
 * The control plane's bare mirror of the site repository (`<dataDir>/git-mirror/repo.git`): the
 * only place GitHub credentials are used, and where every draft's `halley/*` branch is backed up.
 * One instance is shared by every workspaces host driver (normal and canary), so syncs are
 * single-flight and housekeeping never overlaps a push or fetch.
 */
export class ControlPlaneMirror {
  readonly dir: string;
  readonly gate = new MirrorGate();
  private readonly clock: Clock;
  private syncInflight: Promise<string> | null = null;
  private lastSyncAt = 0;
  private readonly updatedListeners: Array<(baseBranch: string) => void> = [];

  constructor(
    private readonly config: HalleyConfig,
    private readonly github: Pick<GitHubService, 'getAccessToken'>,
    deps: ControlPlaneMirrorDeps = {},
  ) {
    this.clock = deps.clock ?? realClock;
    this.dir = path.join(config.dataDir, 'git-mirror', 'repo.git');
  }

  /** Called after each successful sync from GitHub (hosts refresh their own mirrors). */
  onUpdated(listener: (baseBranch: string) => void): void {
    this.updatedListeners.push(listener);
  }

  private exists(): Promise<boolean> {
    return pathExists(path.join(this.dir, 'HEAD'));
  }

  /**
   * Makes sure the mirror exists, creating it from GitHub only when it is missing. For work that
   * stays on this machine (branch backups): no fetch from GitHub and no notice to the workspaces
   * hosts when the mirror is already there.
   */
  async ensureExists(baseBranch = this.config.baseBranch): Promise<string> {
    if (await this.exists()) return this.dir;
    return this.ensure(baseBranch, { allowStaleOnError: true });
  }

  /**
   * Makes sure the mirror exists and holds a recent `baseBranch` from GitHub (or the local dev
   * repository). Syncs are single-flight and skipped inside `ttlMs` of the previous one.
   */
  async ensure(baseBranch = this.config.baseBranch, opts?: EnsureMirrorOptions): Promise<string> {
    const mirrorDir = this.dir;
    const ttlMs = opts?.ttlMs ?? 15_000;
    const mirrorExists = await this.exists();

    if (!opts?.force && mirrorExists && this.clock.now() - this.lastSyncAt < ttlMs) {
      return mirrorDir;
    }

    if (this.syncInflight) {
      try {
        return await this.syncInflight;
      } catch (err) {
        if (opts?.allowStaleOnError && mirrorExists) {
          return mirrorDir;
        }
        throw err;
      }
    }

    const syncPromise = this.gate
      .use(async () => {
        const token = this.config.devLocalRepo
          ? undefined
          : opts?.token ||
            (await this.github.getAccessToken().catch((err) => {
              ignore(err, 'mirror sync: no GitHub token; fetching anonymously', { baseBranch }, 'debug');
              return undefined;
            }));
        await ensureBareMirror(mirrorDir, this.config.repo, token, this.config.devLocalRepo || undefined, baseBranch);
        await configureBareMirrorForHttp(mirrorDir);
        this.lastSyncAt = this.clock.now();
        for (const listener of this.updatedListeners) listener(baseBranch);
        return mirrorDir;
      })
      .finally(() => {
        if (this.syncInflight === syncPromise) {
          this.syncInflight = null;
        }
      });

    this.syncInflight = syncPromise;
    try {
      return await syncPromise;
    } catch (err) {
      if (opts?.allowStaleOnError && mirrorExists) {
        console.warn(
          `[halley-host-driver] GitHub mirror sync failed (${err instanceof Error ? err.message : String(err)}); continuing with existing local mirror.`,
        );
        return mirrorDir;
      }
      throw err;
    }
  }

  /** Commit `refs/heads/<branch>` points at in the mirror, or null when the branch is not there. */
  async branchHead(branch: string): Promise<string | null> {
    if (!(await this.exists())) return null;
    return this.gate.use(async () => {
      try {
        return await runGit(this.dir, ['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`]);
      } catch (err) {
        // exit 1 with -q is "no such ref": the ordinary answer for a draft that was never backed up
        ignore(err, 'mirror: branch not present', { branch }, 'debug');
        return null;
      }
    });
  }

  /**
   * Pushes a draft branch from the mirror to GitHub (or the local dev repository). With `sha`,
   * exactly that commit is pushed, whatever the mirror's branch points at by then.
   */
  async pushBranchToOrigin(branch: string, token: string, opts?: { sha?: string }): Promise<void> {
    if (!branch.startsWith(HALLEY_BRANCH_PREFIX)) {
      throw new Error(`Refusing to push non-halley branch: ${branch}`);
    }
    const source = opts?.sha ?? `refs/heads/${branch}`;
    const refspec = `${source}:refs/heads/${branch}`;
    await this.gate.use(async () => {
      await unsetGitConfig(this.dir, 'remote.origin.mirror');
      if (this.config.devLocalRepo) {
        await runGit(this.dir, ['-c', 'remote.origin.mirror=false', 'push', '--force', 'origin', refspec]);
        return;
      }
      await withGitAskPass(token, async (env) => {
        // Bare mirrors don't maintain standard refs/remotes/origin/* tracking refs (and legacy --mirror
        // configs map +refs/*:refs/*), which causes bare --force-with-lease to fail with "(stale info)".
        // Each halley/* branch is owned exclusively by this single session.
        await runGit(
          this.dir,
          [
            '-c',
            'remote.origin.mirror=false',
            '-c',
            'http.lowSpeedLimit=1',
            '-c',
            'http.lowSpeedTime=20',
            'push',
            '--force',
            'origin',
            refspec,
          ],
          env,
          45_000,
        );
      });
    });
  }

  /**
   * Files that differ between `baseBranch` and `sha` (three-dot diff, as a pull request shows it),
   * as `<status>\t<path>` lines, optionally limited to `pathspec`. Both must be in the mirror.
   */
  async changedPaths(baseBranch: string, sha: string, pathspec?: string): Promise<string[]> {
    return this.gate.use(async () => {
      const out = await runGit(this.dir, [
        'diff',
        '--name-status',
        '--no-renames',
        `refs/heads/${baseBranch}...${sha}`,
        ...(pathspec ? ['--', pathspec] : []),
      ]);
      return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    });
  }

  /** Commit subjects on `sha` that are not on `baseBranch`, newest first (at most `limit`). */
  async commitSubjects(baseBranch: string, sha: string, limit = 40): Promise<string[]> {
    return this.gate.use(async () => {
      const out = await runGit(this.dir, [
        'log',
        '--first-parent',
        `--max-count=${Math.max(1, Math.floor(limit))}`,
        '--format=%s',
        `refs/heads/${baseBranch}..${sha}`,
      ]);
      return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    });
  }

  /**
   * Removes a draft's `halley/*` branch from the mirror (its draft was deleted or its retention
   * ended). Returns whether a branch was removed. Never touches the base branch or GitHub.
   */
  async deleteBranch(branch: string): Promise<boolean> {
    if (!branch.startsWith(HALLEY_BRANCH_PREFIX) || branch.includes('..')) {
      throw new Error(`Refusing to delete non-halley branch from the mirror: ${branch}`);
    }
    if (!(await this.exists())) return false;
    return this.gate.use(async () => {
      const ref = `refs/heads/${branch}`;
      try {
        await runGit(this.dir, ['rev-parse', '--verify', '-q', ref]);
      } catch (err) {
        ignore(err, 'mirror: branch to delete is not present', { branch }, 'debug');
        return false;
      }
      await runGit(this.dir, ['update-ref', '-d', ref]);
      return true;
    });
  }

  /**
   * `git maintenance run --auto` (falling back to `git gc --auto`) on the mirror. Skipped while a
   * push, fetch or smart-HTTP request is using the mirror; those wait while it runs.
   */
  async runMaintenance(): Promise<'ran' | 'skipped'> {
    if (!(await this.exists())) return 'skipped';
    const outcome = await this.gate.exclusive(async () => {
      const t0 = this.clock.now();
      try {
        await runGit(this.dir, ['maintenance', 'run', '--auto'], undefined, 10 * 60_000);
      } catch (err) {
        ignore(err, 'mirror: git maintenance unavailable; falling back to gc --auto');
        await runGit(this.dir, ['gc', '--auto', '--quiet'], undefined, 10 * 60_000);
      }
      logger.info('mirror: housekeeping done', { ms: this.clock.now() - t0 });
      return 'ran' as const;
    });
    if (outcome === 'busy') {
      logger.debug('mirror: housekeeping deferred; mirror in use', { activeUses: this.gate.activeUses });
      return 'skipped';
    }
    return outcome;
  }
}
