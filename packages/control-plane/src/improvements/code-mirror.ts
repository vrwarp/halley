/**
 * The control plane's bare mirror of the code repository (`<dataDir>/code-mirror/repo.git`),
 * served to the developer at `/git/code.git`. Its base branch comes from GitHub
 * (`config.codeRepo`) or, with `HALLEY_DEV_LOCAL_CODE_REPO`, from a local repository; the
 * developer pushes `halley-fix/*` and `halley-build/*` branches into it. GitHub credentials are
 * used here only.
 */
import path from 'node:path';
import { BUILD_BRANCH_PREFIX, FIX_BRANCH_PREFIX } from '@halley/shared';
import { realClock, type Clock } from '../clock.js';
import type { HalleyConfig } from '../config.js';
import { MirrorGate } from '../drivers/control-plane-mirror.js';
import { ensureBareMirror, pathExists, runGit, unsetGitConfig, withGitAskPass } from '../drivers/workspace-driver.js';
import { CODE_MIRROR_PRE_RECEIVE_HOOK, configureBareMirrorForHttp } from '../git-http.js';
import type { GitHubService } from '../github/client.js';
import { ignore } from '../log.js';
import type { ChangeStats } from './store.js';

export const CODE_MIRROR_REFRESH_MS = 5 * 60_000;

export class CodeMirror {
  /** Directory git-http-backend serves from (it holds `repo.git`). */
  readonly projectRoot: string;
  readonly dir: string;
  readonly gate = new MirrorGate();
  private readonly clock: Clock;
  private syncInflight: Promise<void> | null = null;
  private lastSyncAt = 0;

  constructor(
    private readonly config: HalleyConfig,
    private readonly github: Pick<GitHubService, 'getAccessToken'>,
    deps: { clock?: Clock } = {},
  ) {
    this.clock = deps.clock ?? realClock;
    this.projectRoot = path.join(config.dataDir, 'code-mirror');
    this.dir = path.join(this.projectRoot, 'repo.git');
  }

  /** True when branches are pushed to GitHub (false with `HALLEY_DEV_LOCAL_CODE_REPO`). */
  get pushesToGitHub(): boolean {
    return !this.config.devLocalCodeRepo;
  }

  private exists(): Promise<boolean> {
    return pathExists(path.join(this.dir, 'HEAD'));
  }

  private async token(): Promise<string | undefined> {
    if (this.config.devLocalCodeRepo) return undefined;
    return this.github.getAccessToken().catch((err) => {
      ignore(err, 'code mirror: no GitHub token; fetching anonymously', {}, 'debug');
      return undefined;
    });
  }

  /**
   * Makes sure the mirror exists and holds a recent base branch. Single-flight; skipped inside
   * `ttlMs` of the previous refresh. With `allowStale`, a failed refresh of an existing mirror is
   * logged and the mirror is used as it is.
   */
  async ensure(opts: { force?: boolean; ttlMs?: number; allowStale?: boolean } = {}): Promise<string> {
    const had = await this.exists();
    if (!opts.force && had && this.clock.now() - this.lastSyncAt < (opts.ttlMs ?? 15_000)) return this.dir;
    if (!this.syncInflight) {
      const run = this.gate
        .use(async () => {
          await ensureBareMirror(
            this.dir,
            this.config.codeRepo,
            await this.token(),
            this.config.devLocalCodeRepo || undefined,
            this.config.codeBaseBranch,
          );
          await configureBareMirrorForHttp(this.dir, CODE_MIRROR_PRE_RECEIVE_HOOK);
          this.lastSyncAt = this.clock.now();
        })
        .finally(() => {
          if (this.syncInflight === run) this.syncInflight = null;
        });
      this.syncInflight = run;
    }
    try {
      await this.syncInflight;
    } catch (err) {
      if (!(opts.allowStale && had)) throw err;
      ignore(err, 'code mirror: refresh failed; continuing with the existing mirror');
    }
    return this.dir;
  }

  /** For a push into the mirror: it must exist, it need not be fresh. */
  async ensureExists(): Promise<string> {
    if (await this.exists()) return this.dir;
    return this.ensure({ allowStale: true });
  }

  private git(args: string[], timeoutMs = 30_000): Promise<string> {
    return this.gate.use(() => runGit(this.dir, args, undefined, timeoutMs));
  }

  /** Commit a branch points at in the mirror, or null. */
  async branchHead(branch: string): Promise<string | null> {
    if (!(await this.exists())) return null;
    try {
      return await this.git(['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`]);
    } catch (err) {
      ignore(err, 'code mirror: branch not present', { branch }, 'debug');
      return null;
    }
  }

  private async mergeBase(sha: string): Promise<string> {
    return this.git(['merge-base', `refs/heads/${this.config.codeBaseBranch}`, sha]);
  }

  /** The change's diff against the base branch (unified, renames detected). */
  async diff(sha: string): Promise<string> {
    const base = await this.mergeBase(sha);
    return this.git(['diff', '-M', '--no-color', base, sha], 60_000);
  }

  async stats(sha: string): Promise<ChangeStats> {
    const base = await this.mergeBase(sha);
    const out = await this.git(['diff', '-M', '--numstat', base, sha], 60_000);
    let files = 0;
    let additions = 0;
    let deletions = 0;
    for (const line of out.split('\n')) {
      const m = line.match(/^(\d+|-)\t(\d+|-)\t/);
      if (!m) continue;
      files += 1;
      additions += m[1] === '-' ? 0 : Number(m[1]);
      deletions += m[2] === '-' ? 0 : Number(m[2]);
    }
    return { files, additions, deletions };
  }

  /** Whether `ancestor` is contained in `descendant`. Null when either commit is not in the mirror. */
  async contains(descendant: string, ancestor: string): Promise<boolean | null> {
    if (!descendant || !ancestor || !(await this.exists())) return null;
    try {
      await this.git(['cat-file', '-e', `${descendant}^{commit}`]);
      await this.git(['cat-file', '-e', `${ancestor}^{commit}`]);
    } catch (err) {
      ignore(err, 'code mirror: commit not present', { descendant, ancestor }, 'debug');
      return null;
    }
    try {
      await this.git(['merge-base', '--is-ancestor', ancestor, descendant]);
      return true;
    } catch (err) {
      if ((err as { code?: unknown }).code === 1) return false;
      throw err;
    }
  }

  /**
   * Pushes exactly `sha` to GitHub as `branch` (a developer branch only). Does nothing in local
   * mode: the branch then only lives in the mirror.
   */
  async pushBranchToGitHub(branch: string, sha: string): Promise<'pushed' | 'local'> {
    if (!(branch.startsWith(FIX_BRANCH_PREFIX) || branch.startsWith(BUILD_BRANCH_PREFIX)) || branch.includes('..')) {
      throw new Error(`Refusing to push a branch that is not the developer's: ${branch}`);
    }
    if (!this.pushesToGitHub) return 'local';
    const token = await this.github.getAccessToken();
    await this.gate.use(async () => {
      await unsetGitConfig(this.dir, 'remote.origin.mirror');
      await withGitAskPass(token, (env) =>
        runGit(
          this.dir,
          ['-c', 'remote.origin.mirror=false', '-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=20', 'push', '--force', 'origin', `${sha}:refs/heads/${branch}`],
          env,
          60_000,
        ),
      );
    });
    return 'pushed';
  }

  /** Housekeeping, skipped while the mirror is in use. */
  async runMaintenance(): Promise<'ran' | 'skipped'> {
    if (!(await this.exists())) return 'skipped';
    const outcome = await this.gate.exclusive(async () => {
      await runGit(this.dir, ['gc', '--auto', '--quiet'], undefined, 10 * 60_000);
      return 'ran' as const;
    });
    return outcome === 'busy' ? 'skipped' : outcome;
  }
}
