import fs from 'node:fs/promises';
import path from 'node:path';
import { ignore, logger } from './log.js';
import { pathExists, run, tail, type RunResult } from './proc.js';

export const GIT_AUTHOR_NAME = 'Halley Developer';
export const GIT_AUTHOR_EMAIL = 'halley-developer@users.noreply.github.com';

export class GitError extends Error {
  constructor(
    message: string,
    readonly result: RunResult,
  ) {
    super(message);
    this.name = 'GitError';
  }
}

export interface CodeRepoOptions {
  /** Directory of the developer's clone (non-bare). */
  cloneDir: string;
  /** Remote URL or local path of the code repository. */
  remoteUrl: string;
  baseBranch: string;
  /** Bearer token for an http(s) remote; read at each call, never logged or put on a command line. */
  getToken?: () => string;
}

/**
 * The developer's clone of the code repository and its worktrees. All git runs go through `git()`,
 * which passes the bearer token through the environment (GIT_CONFIG_*), not argv, so it never shows
 * up in `ps` or in an error message.
 */
export class CodeRepo {
  readonly cloneDir: string;
  readonly baseBranch: string;
  private readonly remoteUrl: string;
  private readonly getToken: () => string;

  constructor(opts: CodeRepoOptions) {
    this.cloneDir = path.resolve(opts.cloneDir);
    this.baseBranch = opts.baseBranch;
    this.remoteUrl = opts.remoteUrl;
    this.getToken = opts.getToken ?? (() => '');
  }

  get baseRef(): string {
    return `refs/remotes/origin/${this.baseBranch}`;
  }

  private env(network: boolean): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LANG: process.env.LANG,
      TMPDIR: process.env.TMPDIR,
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME,
      GIT_AUTHOR_EMAIL,
      GIT_COMMITTER_NAME: GIT_AUTHOR_NAME,
      GIT_COMMITTER_EMAIL: GIT_AUTHOR_EMAIL,
      GIT_CONFIG_NOSYSTEM: '1',
    };
    const config: Array<[string, string]> = [
      ['safe.directory', '*'],
      ['core.hooksPath', '/dev/null'],
      ['commit.gpgsign', 'false'],
      ['gc.auto', '0'],
    ];
    const token = network && /^https?:\/\//i.test(this.remoteUrl) ? this.getToken() : '';
    if (token) config.push(['http.extraHeader', `Authorization: Bearer ${token}`]);
    env.GIT_CONFIG_COUNT = String(config.length);
    config.forEach(([k, v], i) => {
      env[`GIT_CONFIG_KEY_${i}`] = k;
      env[`GIT_CONFIG_VALUE_${i}`] = v;
    });
    return env;
  }

  /** Runs git and returns the raw result (never throws). */
  raw(
    cwd: string,
    args: string[],
    opts: { network?: boolean; timeoutMs?: number; signal?: AbortSignal; input?: string } = {},
  ): Promise<RunResult> {
    return run('git', args, {
      cwd,
      env: this.env(Boolean(opts.network)),
      timeoutMs: opts.timeoutMs ?? (opts.network ? 5 * 60_000 : 60_000),
      signal: opts.signal,
      input: opts.input,
      maxOutputBytes: 8 * 1024 * 1024,
    });
  }

  /** Runs git; resolves trimmed stdout, rejects with GitError (message carries the output tail). */
  async git(
    cwd: string,
    args: string[],
    opts: { network?: boolean; timeoutMs?: number; signal?: AbortSignal; input?: string } = {},
  ): Promise<string> {
    const r = await this.raw(cwd, args, opts);
    if (r.code !== 0) {
      const what = r.cancelled ? 'cancelled' : r.timedOut ? 'timed out' : `exited with ${r.code}`;
      throw new GitError(`git ${args[0]} ${what}: ${tail(r.output, 1500)}`, r);
    }
    return r.stdout.replace(/\s+$/, '');
  }

  /** Clones when missing, repairs leftovers of an interrupted run, and fetches. */
  async ensureClone(signal?: AbortSignal): Promise<void> {
    if (!(await pathExists(path.join(this.cloneDir, '.git')))) {
      await fs.rm(this.cloneDir, { recursive: true, force: true });
      await fs.mkdir(this.cloneDir, { recursive: true });
      await this.git(this.cloneDir, ['init', '--quiet', '--initial-branch', 'halley-developer-idle'], { signal });
      await this.git(this.cloneDir, ['remote', 'add', 'origin', this.remoteUrl], { signal });
    } else {
      await this.git(this.cloneDir, ['remote', 'set-url', 'origin', this.remoteUrl], { signal });
    }
    await this.fetch(signal);
  }

  async fetch(signal?: AbortSignal): Promise<void> {
    await this.clearStaleLocks();
    await this.git(
      this.cloneDir,
      ['fetch', '--prune', '--no-tags', 'origin', '+refs/heads/*:refs/remotes/origin/*'],
      { network: true, signal },
    );
  }

  /**
   * Makes the clone usable after a crash or a cancelled job: removes lock files no process holds
   * any more (one job runs at a time, and it is not running now) and prunes worktree records whose
   * directory is gone.
   */
  async recover(): Promise<void> {
    if (!(await pathExists(path.join(this.cloneDir, '.git')))) return;
    await this.clearStaleLocks();
    await this.git(this.cloneDir, ['worktree', 'prune']).catch((e) => ignore(e, 'git: worktree prune'));
  }

  private async clearStaleLocks(): Promise<void> {
    const gitDir = path.join(this.cloneDir, '.git');
    const candidates = [path.join(gitDir, 'index.lock'), path.join(gitDir, 'shallow.lock'), path.join(gitDir, 'packed-refs.lock')];
    const worktreesDir = path.join(gitDir, 'worktrees');
    if (await pathExists(worktreesDir)) {
      for (const name of await fs.readdir(worktreesDir)) candidates.push(path.join(worktreesDir, name, 'index.lock'));
    }
    for (const lock of candidates) {
      if (await pathExists(lock)) {
        logger.warn('git: removing stale lock file', { lock });
        await fs.rm(lock, { force: true }).catch((e) => ignore(e, 'git: remove stale lock'));
      }
    }
  }

  async revParse(ref: string, cwd = this.cloneDir): Promise<string | null> {
    const r = await this.raw(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return r.code === 0 ? r.stdout.trim() : null;
  }

  async baseHead(): Promise<string> {
    const sha = await this.revParse(this.baseRef);
    if (!sha) throw new Error(`The code repository has no branch "${this.baseBranch}".`);
    return sha;
  }

  /** Commit a branch name stands for: the developer's own branch if it has one, else the remote's. */
  async resolveBranch(branch: string): Promise<string | null> {
    return (await this.revParse(`refs/heads/${branch}`)) ?? (await this.revParse(`refs/remotes/origin/${branch}`));
  }

  /** Removes a worktree directory and its record, whatever state either is in. */
  async removeWorktree(dir: string): Promise<void> {
    const r = await this.raw(this.cloneDir, ['worktree', 'remove', '--force', dir]);
    if (r.code !== 0) {
      await fs.rm(dir, { recursive: true, force: true }).catch((e) => ignore(e, 'git: remove worktree dir', { dir }));
      await this.git(this.cloneDir, ['worktree', 'prune']).catch((e) => ignore(e, 'git: worktree prune'));
    }
  }

  /** Creates (or resets) `branch` at `startPoint` in a fresh worktree at `dir`. */
  async addWorktree(dir: string, branch: string, startPoint: string, signal?: AbortSignal): Promise<void> {
    await this.removeWorktree(dir);
    await fs.mkdir(path.dirname(dir), { recursive: true });
    await this.git(this.cloneDir, ['worktree', 'add', '--force', '-B', branch, dir, startPoint], { signal });
  }

  /**
   * A worktree of an existing branch at `dir`. Reuses a healthy one (resetting uncommitted
   * leftovers, keeping ignored files such as node_modules); otherwise recreates it.
   */
  async ensureBranchWorktree(dir: string, branch: string, signal?: AbortSignal): Promise<void> {
    if (await pathExists(path.join(dir, '.git'))) {
      const head = await this.raw(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
      if (head.code === 0 && head.stdout.trim() === branch) {
        await this.git(dir, ['reset', '--hard', '--quiet'], { signal });
        await this.git(dir, ['clean', '-fd', '--quiet'], { signal });
        return;
      }
    }
    const local = await this.revParse(`refs/heads/${branch}`);
    const start = local ?? (await this.revParse(`refs/remotes/origin/${branch}`));
    if (!start) throw new Error(`Branch ${branch} does not exist.`);
    await this.removeWorktree(dir);
    await fs.mkdir(path.dirname(dir), { recursive: true });
    if (local) await this.git(this.cloneDir, ['worktree', 'add', '--force', dir, branch], { signal });
    else await this.git(this.cloneDir, ['worktree', 'add', '--force', '-B', branch, dir, start], { signal });
  }

  /** Content of `file` at `ref`, or `null` when it does not exist there. */
  async show(ref: string, file: string, cwd = this.cloneDir): Promise<string | null> {
    const r = await this.raw(cwd, ['show', `${ref}:${file}`]);
    return r.code === 0 ? r.stdout : null;
  }

  async push(branch: string, signal?: AbortSignal): Promise<void> {
    await this.git(this.cloneDir, ['push', '--force', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], {
      network: true,
      signal,
    });
  }

  async deleteLocalBranch(branch: string): Promise<void> {
    await this.raw(this.cloneDir, ['branch', '-D', branch]);
  }

  async listLocalBranches(prefix: string): Promise<string[]> {
    const out = await this.git(this.cloneDir, ['for-each-ref', '--format=%(refname:short)', `refs/heads/${prefix}`]);
    return out.split('\n').map((s) => s.trim()).filter(Boolean);
  }
}
