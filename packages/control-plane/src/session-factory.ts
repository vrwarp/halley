/**
 * Session creation shared by the web routes and email intake.
 */
import type { UserDto, WorkspaceSide } from '@halley/shared';
import { deriveWorkspaceToken } from '@halley/shared/auth';
import { slugify, type ControlPlaneContext } from './control-plane-context.js';
import { normalizeSide, type SessionRecord } from './db.js';
import { buildContinuationHandoffSummary } from './handoff.js';
import { ignore, logger, orDefault } from './log.js';
import { hashWorkspaceToken } from './proxy/llm-proxy.js';

/**
 * Where a new draft of `userId` starts: on the improved version only when self-improvement is
 * fully on, the person has switched to it, and its workspaces host answers. Otherwise normal.
 */
export async function resolveNewDraftSide(
  ctx: Pick<ControlPlaneContext, 'config' | 'db' | 'routingDriver'>,
  userId: string,
): Promise<WorkspaceSide> {
  if (ctx.config.improvementsLevel !== 'full' || !ctx.routingDriver) return 'normal';
  if (ctx.db.getUserSide(userId) !== 'improved') return 'normal';
  return (await ctx.routingDriver.getCanaryReachability()) === 'ok' ? 'improved' : 'normal';
}

/** Creates a new draft owned by `user` (claims a warm workspace when one is ready) and starts booting it. */
export async function createSessionForUser(
  ctx: ControlPlaneContext,
  user: Pick<UserDto, 'id'>,
  titleInput: string,
  opts: { kind?: 'edit' | 'browse' } = {},
): Promise<SessionRecord> {
  const { config, db, driver, randomUUID, screenshotService } = ctx;
  const kind = opts.kind ?? 'edit';
  const title = titleInput.trim() || (kind === 'browse' ? 'Browse & Ask' : 'Website update');
  const side = await resolveNewDraftSide(ctx, user.id);
  const warm = (await driver.reserveWarmWorkspace?.({ side })) ?? null;
  const id = warm ? warm.id : randomUUID();
  const short = id.slice(0, 6);
  const slug = kind === 'browse' ? 'browse' : slugify(title);
  const workingBranch = `halley/${slug}-${short}`;
  const rawToken = deriveWorkspaceToken(config.sessionSecret, id, 0);
  const volumeName = warm ? warm.volumeName : `halley-ws-${id}`;

  let session: SessionRecord;
  try {
    session = db.createSession({
      id,
      title,
      slug,
      kind,
      ownerUserId: user.id,
      repo: config.repo,
      baseBranch: config.baseBranch,
      workingBranch,
      volumeName,
      workspaceTokenHash: hashWorkspaceToken(rawToken),
      side,
      previewKey: warm?.previewKey,
    });
  } catch (err) {
    if (warm) {
      await driver
        .releaseWarmWorkspace?.(warm.id)
        .catch((releaseErr) => ignore(releaseErr, 'releasing warm workspace after failed create failed', { warmId: warm.id }));
    }
    throw err;
  }

  driver.setRawWorkspaceToken?.(id, rawToken);

  // Start booting (or claiming warm standby) workspace asynchronously so the UI opens immediately
  void driver.ensureRunning(session).catch((err) => {
    db.transitionSession(id, {
      expectedEpoch: session.lease_epoch,
      patch: { status: 'error', publish_error: String(err) },
    });
  });
  screenshotService.prewarm();
  return session;
}

/**
 * Duplicates `src` for `user`: a branch-off copy of an open draft, or a fresh-from-main
 * `continuation` of a published one (carrying the transcript handoff note).
 */
export async function duplicateSessionForUser(
  ctx: ControlPlaneContext,
  src: SessionRecord,
  user: Pick<UserDto, 'id'>,
  /**
   * waitForHandoff: resolve only once the new workspace is running and has the earlier session's
   * summary. Callers that send a prompt straight away (email follow-ups) need this, or the prompt
   * can reach the agent before the summary does.
   */
  opts: { title?: string; waitForHandoff?: boolean } = {},
): Promise<SessionRecord> {
  const { config, db, driver, randomUUID, publishService, runnerFetch, clock } = ctx;
  // Ensure source transcript is captured in session_archives for unified Hybrid carry-over (Q18, Q19)
  let srcArchive = db.getSessionArchive(src.id);
  if (!srcArchive && !src.volume_expired_at && (src.runner_url || src.status === 'sleeping')) {
    const srcEp = await orDefault(
      driver.ensureRunning(src),
      null,
      'duplicate: source workspace could not be started; continuing without archiving its transcript',
      { sessionId: src.id },
    );
    if (srcEp?.runnerUrl) {
      await publishService
        .archiveSessionDeterministically(src.id, srcEp.runnerUrl, src.base_branch, src.merged_sha, src.pr_url)
        .catch((err) => ignore(err, 'duplicate: archiving source session failed', { sessionId: src.id }));
      srcArchive = db.getSessionArchive(src.id);
    }
  }

  const parentArchive = src.parent_session_id ? db.getSessionArchive(src.parent_session_id) : null;
  let handoffSummary = srcArchive?.handoffSummary ?? null;
  if (!handoffSummary) {
    handoffSummary = buildContinuationHandoffSummary(src, srcArchive, parentArchive?.handoffSummary);
    if (srcArchive) {
      db.setArchiveHandoffSummary(src.id, handoffSummary);
    }
  }

  const isFinished = src.status === 'published' || src.status === 'merged';
  const mode = isFinished ? 'fresh-from-main' : 'branch-off';
  const kind = isFinished ? 'continuation' : 'edit';
  const id = randomUUID();
  const short = id.slice(0, 6);
  const title = opts.title ?? (isFinished ? `Continued: ${src.title}` : `${src.title} (Copy)`);
  const slug = slugify(title);
  const rawToken = deriveWorkspaceToken(config.sessionSecret, id, 0);
  // A copy shares its source's working files, so it lives on the same host. A continuation starts
  // from the live site and follows the person's own setting, like any new draft.
  const side = mode === 'branch-off' ? normalizeSide(src.side) : await resolveNewDraftSide(ctx, user.id);

  const copy = db.transaction(() => {
    const created = db.createSession({
      id,
      title,
      slug,
      kind,
      parentSessionId: src.id,
      ownerUserId: user.id,
      repo: src.repo,
      baseBranch: src.base_branch,
      workingBranch: `halley/${slug}-${short}`,
      baseSha: mode === 'branch-off' ? src.base_sha : '',
      volumeName: `halley-ws-${id}`,
      workspaceTokenHash: hashWorkspaceToken(rawToken),
      side,
    });
    if (mode === 'branch-off' && src.changed_files_count > 0) {
      db.updateSession(created.id, {
        changed_files_count: src.changed_files_count,
        changed_files_json: src.changed_files_json,
      });
      return db.getSession(created.id) ?? created;
    }
    return created;
  });

  driver.setRawWorkspaceToken?.(id, rawToken);

  await driver.duplicateWorkspace(src, copy, mode);
  const started = driver
    .ensureRunning(copy)
    .then(async (ep) => {
      if (handoffSummary) {
        await runnerFetch(`${ep.runnerUrl}/internal/context-note`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ note: handoffSummary, persist: true }),
          signal: clock.timeoutSignal(15_000),
        }).catch((err) => ignore(err, 'duplicate: sending handoff note failed', { sessionId: copy.id }));
      }
    })
    .catch((err) => {
      logger.warn('duplicate: starting the copied workspace failed', { sessionId: copy.id, err });
      db.transitionSession(copy.id, {
        expectedEpoch: copy.lease_epoch,
        patch: { status: 'error', publish_error: String(err) },
      });
    });
  if (opts.waitForHandoff) await started;
  return copy;
}
