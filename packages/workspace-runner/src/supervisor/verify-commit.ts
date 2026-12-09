import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { VerifyCommitRequestSchema, type VerificationCheckResult } from '@halley/shared';
import type { Hono } from 'hono';
import { BuildQueueTimeoutError } from '../build-queue.js';
import { ignore, ignoreExpected, logger, readJsonBodyOrEmpty } from '../log.js';
import { forgetVerificationState, runAllVerificationChecks } from '../verify.js';
import { DiskPressureError } from './shared.js';
import type { SupervisorContext } from './context.js';

/** Throwaway workspaces of `/api/verify-commit` live here (swept at supervisor startup). */
export const VERIFY_COMMIT_DIR = 'verify-commit';

/** The request cannot be served as asked (unknown commit, checks interrupted): HTTP `status`. */
export class VerifyCommitError extends Error {
  constructor(
    message: string,
    readonly status: 409 | 503,
  ) {
    super(message);
    this.name = 'VerifyCommitError';
  }
}

export interface VerifyCommitResult {
  allPassed: boolean;
  results: VerificationCheckResult[];
  /** The commit the checks ran against (always the one asked for). */
  headSha: string;
}

/**
 * Checks one exact commit of a draft branch without the draft's own workspace (which may live on
 * another workspaces host): a throwaway clone at that commit gets its packages the way every draft
 * does (nm-cache), the same checks as the runner's `/internal/verify` run in it under the
 * container-wide build lock, and it is removed whatever happens.
 */
export async function verifyCommitInThrowawayWorkspace(
  ctx: SupervisorContext,
  req: { branch: string; sha: string },
): Promise<VerifyCommitResult> {
  const { opts, mirrorDir, nmCache, buildQueue, internalGitUrl, runGit } = ctx;
  const id = `verify-${crypto.randomUUID()}`;
  const baseDir = path.join(path.dirname(ctx.sessionsRoot), VERIFY_COMMIT_DIR, id);
  const workspaceDir = path.join(baseDir, 'workspace');
  const stateDir = path.join(baseDir, 'state');
  const t0 = Date.now();
  try {
    await fs.mkdir(stateDir, { recursive: true });
    // The local mirror supplies everything the live site already has; only the draft's own
    // commits come over the network, straight into the throwaway clone.
    await ctx.syncLocalMirror(opts.baseBranch);
    await ctx.withMirrorRead(() => runGit(baseDir, ['clone', '--no-checkout', mirrorDir, 'workspace']));
    await runGit(workspaceDir, ['remote', 'set-url', 'origin', internalGitUrl]);
    const remoteRef = `refs/remotes/origin/${req.branch}`;
    try {
      await runGit(workspaceDir, ['fetch', 'origin', `+refs/heads/${req.branch}:${remoteRef}`], true, 120_000);
    } catch (err) {
      ignore(err, 'verify-commit: fetching the draft branch failed', { branch: req.branch });
      throw new VerifyCommitError(`Branch ${req.branch} is not in the control plane's mirror`, 409);
    }
    try {
      await runGit(workspaceDir, ['merge-base', '--is-ancestor', `${req.sha}^{commit}`, remoteRef]);
    } catch (err) {
      ignoreExpected(err, 'verify-commit: commit is not on the branch', { branch: req.branch, sha: req.sha });
      throw new VerifyCommitError(`Commit ${req.sha.slice(0, 7)} is not on branch ${req.branch}`, 409);
    }
    await runGit(workspaceDir, ['checkout', '--detach', req.sha]);

    await nmCache.ensureSessionNodeModules({ workspaceDir, stateDir, devLocalRepo: opts.devLocalRepo });

    // One build at a time in the container: wait in line like a draft's own publish checks
    const abort = new AbortController();
    let running: Promise<unknown> = Promise.resolve();
    const lease = await buildQueue.acquire(id, {
      priority: 'foreground',
      onTerminate: async () => {
        abort.abort();
        await running.catch((e) => ignoreExpected(e, 'verify-commit: checks stopped after lease revocation'));
      },
    });
    try {
      const run = runAllVerificationChecks(workspaceDir, {
        signal: abort.signal,
        bypassCache: true,
        clock: ctx.clock,
      });
      running = run;
      const result = await run;
      if (result.aborted) {
        throw new VerifyCommitError('Site checks were interrupted before they finished. Please try again.', 503);
      }
      logger.info('supervisor: verified commit in throwaway workspace', {
        branch: req.branch,
        sha: req.sha,
        workspaceDir,
        allPassed: result.allPassed,
        ms: Date.now() - t0,
      });
      return { allPassed: result.allPassed, results: result.results, headSha: req.sha };
    } finally {
      lease.release();
    }
  } finally {
    forgetVerificationState(workspaceDir);
    await fs
      .rm(baseDir, { recursive: true, force: true })
      .catch((e) => logger.warn('verify-commit: removing throwaway workspace failed', { baseDir, err: e }));
  }
}

/** `POST /api/verify-commit { branch, sha }`. Registered by createWorkspaceSupervisor. */
export function registerVerifyCommitRoute(app: Hono, ctx: SupervisorContext): void {
  app.post('/api/verify-commit', async (c) => {
    const parsed = VerifyCommitRequestSchema.safeParse(await readJsonBodyOrEmpty(c));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid request' }, 400);
    }
    try {
      await ctx.assertDiskAdmission('check a commit', { branch: parsed.data.branch });
      return c.json(await verifyCommitInThrowawayWorkspace(ctx, parsed.data));
    } catch (err) {
      if (err instanceof DiskPressureError) return c.json({ error: err.message, diskPressure: true }, 507);
      if (err instanceof VerifyCommitError) return c.json({ error: err.message }, err.status);
      if (err instanceof BuildQueueTimeoutError) return c.json({ error: err.message }, 503);
      logger.error('supervisor: verify-commit failed', { branch: parsed.data.branch, sha: parsed.data.sha, err });
      return c.json({ error: err instanceof Error ? err.message : 'Checking the commit failed' }, 500);
    }
  });
}
