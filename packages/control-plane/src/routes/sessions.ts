import { searchSessions } from '../session-search.js';
import {
  CreateSessionRequestSchema,
  PromoteSessionRequestSchema,
  ProposalCommentCreateSchema,
  ProposalRequestChangesSchema,
  ProposalSubmitRequestSchema,
  RevertSessionCreateSchema,
  UpdateSessionRequestSchema,
  type LiveHistoryEntryDto,
  type RevertedCommitSummaryDto,
} from '@halley/shared';
import { deriveWorkspaceToken } from '@halley/shared/auth';
import {
  canDeleteSession,
  canPublishSession,
  canSteerSession,
  canViewSession,
  changedFilesPatch,
  type SessionRecord,
  isContributorUser,
  isProposalLockedForUser,
} from '../db.js';
import { isPublishInFlight } from '../session-state.js';
import { runGit } from '../drivers/workspace-driver.js';
import { readJsonObject } from '../http-body.js';
import { ignore, logger, orDefault } from '../log.js';
import { buildUndoHandoffSummary } from '../handoff.js';
import { hashWorkspaceToken } from '../proxy/llm-proxy.js';
import { slugify, type App, type ControlPlaneContext, type PendingRevert } from '../control-plane-context.js';
import { createSessionForUser, duplicateSessionForUser } from '../session-factory.js';

/** Registers the session lifecycle routes (CRUD, wake/restart/duplicate, Undo drafts, history, delete). */
export function register(app: App, ctx: ControlPlaneContext) {
  const {
    config,
    clock,
    randomUUID,
    runnerFetch,
    db,
    auth,
    github,
    driver,
    browserWsBySession,
    broadcastToSession,
    enrichSessionDto,
    publishService,
    screenshotService,
    publishSnapshots,
  } = ctx;
  const promotingSessions = new Set<string>();

  // Sessions
  app.get('/api/sessions', auth.requireAuth, async (c) => {
    await driver.ensureReconciledOnce?.();
    const user = c.get('user');
    const visible = db.listSessions().filter((s) => canViewSession(s, user));
    const summaries = db.listProposalCommentSummaries(visible.map((s) => s.id));
    const sessions = visible.map((s) =>
      enrichSessionDto(s, user, summaries.get(s.id) ?? { count: 0, lastComment: null }),
    );
    return c.json({ sessions, spend: db.getSpendStatus(user.id) });
  });

  // Search edits by title, who asked, publish date, pages changed, Halley's summary and the original
  // request (session-search.ts). Same visibility as the dashboard list above.
  app.get('/api/sessions/search', auth.requireAuth, (c) => {
    const user = c.get('user');
    const q = (c.req.query('q') ?? '').slice(0, 200);
    const publishedOnly = c.req.query('published') === '1';
    const results = searchSessions(db, q, { publishedOnly }).filter((r) => {
      const s = db.getSession(r.sessionId);
      return Boolean(s && canViewSession(s, user));
    });
    return c.json({ results });
  });

  app.post('/api/sessions', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const rawBody = await readJsonObject(c);
    const parsed = CreateSessionRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid session request' }, 400);
    }
    const kind = parsed.data.kind ?? 'edit';
    const title = (parsed.data.title || (kind === 'browse' ? 'Browse & Ask' : 'Website update')).trim();
    const session = await createSessionForUser(ctx, user, title, { kind });
    return c.json({ session: enrichSessionDto(session, user) }, 201);
  });

  app.post('/api/sessions/:id/promote', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const id = c.req.param('id')!;
    const s = db.getVisibleSession(id, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (s.owner_user_id !== user.id) {
      return c.json({ error: 'Only the owner can promote a Browse & Ask chat.' }, 403);
    }
    if (s.kind !== 'browse') {
      return c.json({ session: enrichSessionDto(s, user) });
    }
    if (promotingSessions.has(id)) {
      return c.json({ error: 'Promotion is already in progress' }, 409);
    }
    const rawBody = await readJsonObject(c);
    const parsed = PromoteSessionRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid title' }, 400);
    }
    promotingSessions.add(id);
    try {
      const ep = await driver.ensureRunning(s);
      const title = parsed.data.title.trim();
      const slug = slugify(title);
      const workingBranch = `halley/${slug}-${s.id.slice(0, 6)}`;

      const promoteRes = await runnerFetch(`${ep.runnerUrl}/internal/promote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workingBranch }),
        signal: clock.timeoutSignal(20_000),
      });
      if (!promoteRes.ok) {
        const errBody = (await orDefault(promoteRes.json(), {}, 'promote: runner error not JSON')) as {
          error?: string;
        };
        return c.json(
          { error: errBody.error || 'Could not start editing right now. Try again once the agent finishes.' },
          promoteRes.status === 409 ? 409 : 502,
        );
      }

      db.updateSession(s.id, {
        kind: 'edit',
        title,
        title_source: 'user',
        slug,
        working_branch: workingBranch,
        has_messages: 1,
        last_active_at: new Date(clock.now()).toISOString(),
      });
      const updated = db.getSession(s.id)!;
      broadcastToSession(s.id, { type: 'session_meta_updated' });

      if (parsed.data.applyPrompt) {
        void runnerFetch(`${ep.runnerUrl}/internal/promote/apply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ applyPrompt: parsed.data.applyPrompt }),
          signal: clock.timeoutSignal(15_000),
        }).catch((err) => ignore(err, 'promote: dispatching applyPrompt failed', { sessionId: s.id }));
      }

      return c.json({ session: enrichSessionDto(updated, user) });
    } finally {
      promotingSessions.delete(id);
    }
  });

  app.patch('/api/sessions/:id', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (isProposalLockedForUser(s, user)) {
      return c.json({ error: 'Withdraw your proposal to make more edits.' }, 409);
    }
    if (s.kind === 'browse' ? s.owner_user_id !== user.id : !canSteerSession(s, user)) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const rawBody = await readJsonObject(c);
    const parsed = UpdateSessionRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid title' }, 400);
    }
    db.updateSession(s.id, { title: parsed.data.title, title_source: 'user' });
    broadcastToSession(s.id, { type: 'session_meta_updated' });
    return c.json({ session: enrichSessionDto(db.getSession(s.id)!, user) });
  });

  app.get('/api/sessions/:id', auth.requireAuth, async (c) => {
    await driver.ensureReconciledOnce?.();
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (s.kind === 'browse' && s.owner_user_id === user.id) {
      db.touchSessionActivity(s.id, clock.now(), 0);
    }
    if (s.status === 'running' || s.status === 'starting') {
      screenshotService.prewarm();
    }
    const latest = db.getSession(s.id) ?? s;
    return c.json({ session: enrichSessionDto(latest, user), spend: db.getSpendStatus(user.id) });
  });

  app.post('/api/sessions/:id/wake', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);

    if (s.status === 'sleeping' || s.status === 'error') {
      db.transitionSession(s.id, {
        fromStatuses: ['sleeping', 'error'],
        patch: { status: 'starting', publish_error: null },
      });
    }
    const updated = db.getSession(s.id)!;
    void driver.ensureRunning(updated).catch((err) => {
      db.transitionSession(s.id, {
        expectedEpoch: updated.lease_epoch,
        patch: { status: 'error', publish_error: String(err) },
      });
    });
    screenshotService.prewarm();
    return c.json({ session: enrichSessionDto(updated, user) });
  });

  /** Stops the draft's workspace and starts it again in the background; returns the updated row. */
  const restartWorkspace = (s: SessionRecord): SessionRecord => {
    const isFrozen = s.status === 'published' || s.status === 'merged';
    db.transitionSession(s.id, {
      allowUnfreeze: isFrozen,
      patch: {
        status: isFrozen ? s.status : 'starting',
        publish_error: null,
        runner_url: null,
        astro_url: null,
      },
    });
    const updated = db.getSession(s.id)!;
    const starter = driver.restart
      ? driver.restart(updated)
      : driver.stop(updated).then(() => driver.ensureRunning(db.getSession(s.id) ?? updated));
    void starter.catch((err) => {
      logger.warn('workspace restart failed', { sessionId: s.id, err });
      try {
        // setSessionStatus refuses to move a merged/published session to 'error'
        db.setSessionStatus(s.id, 'error', { publish_error: String(err) });
      } catch (dbErr) {
        logger.error('recording workspace restart failure failed', { sessionId: s.id, err: dbErr });
      }
    });
    return updated;
  };

  app.post('/api/sessions/:id/restart', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (s.kind === 'browse' ? s.owner_user_id !== user.id : !canSteerSession(s, user)) {
      return c.json({ error: 'Only the session owner or a staff editor can restart this workspace.' }, 403);
    }
    return c.json({ session: enrichSessionDto(restartWorkspace(s), user) });
  });

  // New preview link: the draft gets a new preview key (its old preview address stops working)
  // and its workspace restarts, since Astro's base carries the key. Editors and admins only.
  app.post('/api/sessions/:id/preview-link', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (isContributorUser(user) || s.kind === 'browse') {
      return c.json({ error: 'Only editors and admins can make a new preview link.' }, 403);
    }
    db.rotatePreviewKey(s.id);
    logger.info('preview link renewed', { sessionId: s.id, userId: user.id });
    return c.json({ session: enrichSessionDto(restartWorkspace(db.getSession(s.id) ?? s), user) });
  });

  app.post('/api/sessions/:id/duplicate', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const src = db.getVisibleSession(c.req.param('id')!, user);
    if (!src) return c.json({ error: 'Not found' }, 404);
    if (src.kind === 'browse') {
      return c.json({ error: 'Use Start editing to promote a Browse & Ask chat.' }, 400);
    }

    const body = await c.req.json<{ title?: unknown }>().catch(() => ({} as { title?: unknown }));
    const customTitle =
      typeof body?.title === 'string' && body.title.trim().length > 0
        ? body.title.trim().slice(0, 120)
        : undefined;

    const copy = await duplicateSessionForUser(ctx, src, user, customTitle ? { title: customTitle } : {});
    return c.json({ session: enrichSessionDto(copy, user) }, 201);
  });

  // Journey A: Any editor can undo a Halley publication or non-.github/** main commit (Q1, Q5, Q17)
  const revertStartsInFlight = new Set<string>();
  type RevertStartResult = {
    status?: 'clean' | 'conflict' | 'nothing_to_undo';
    revertCheckpointSha?: string;
    revertedCommits?: RevertedCommitSummaryDto[];
    conflictedFiles?: string[];
    changedFilesCount?: number;
    changedFiles?: string[];
    [key: string]: unknown;
  };

  /**
   * Starts the revert in an Undo draft's workspace and sends the undo context note. On success the
   * session's revert_pending_json marker is cleared; on failure revert_start_error records why, with
   * a `retryable:` prefix when the request never reached the runner (safe to send again).
   */
  const runRevertStart = async (
    revertSession: import('../db.js').SessionRecord,
    pending: PendingRevert,
    ctx?: {
      srcSession: import('../db.js').SessionRecord | null;
      srcArchive: ReturnType<typeof db.getSessionArchive>;
      parentArchive: ReturnType<typeof db.getSessionArchive>;
    },
  ): Promise<RevertStartResult | null> => {
    const srcSession = ctx ? ctx.srcSession : pending.srcSessionId ? db.getSession(pending.srcSessionId) : null;
    const srcArchive = ctx ? ctx.srcArchive : srcSession ? db.getSessionArchive(srcSession.id) : null;
    const parentArchive = ctx
      ? ctx.parentArchive
      : srcSession?.parent_session_id
        ? db.getSessionArchive(srcSession.parent_session_id)
        : null;
    let sent = false;
    revertStartsInFlight.add(revertSession.id);
    try {
      const ep = await driver.ensureRunning(revertSession);
      sent = true;
      let res: Response;
      try {
        res = await runnerFetch(`${ep.runnerUrl}/internal/git/revert-start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shas: pending.shas }),
          signal: clock.timeoutSignal(55_000),
        });
      } catch (err) {
        // Connection refused/reset before any response: the runner did not start the revert
        if (!(err instanceof Error && err.name === 'TimeoutError')) sent = false;
        throw err;
      }
      const revertResult = (await orDefault(res.json(), null, 'revert-start: runner response is not JSON', {
        sessionId: revertSession.id,
        status: res.status,
      })) as RevertStartResult | null;
      if (!res.ok) {
        throw new Error(
          `revert-start failed (${res.status}): ${typeof revertResult?.error === 'string' ? revertResult.error : 'no detail'}`,
        );
      }
      const revUpdates: Partial<import('../db.js').SessionRecord> = { revert_pending_json: null, revert_start_error: null };
      if (revertResult?.revertCheckpointSha) {
        revUpdates.initial_revert_sha = revertResult.revertCheckpointSha;
      }
      Object.assign(revUpdates, changedFilesPatch(revertResult ?? {}));
      db.updateSession(revertSession.id, revUpdates);

      const undoSummary = buildUndoHandoffSummary({
        baseBranch: config.baseBranch,
        targetTitle: pending.targetTitle,
        targetShas: pending.shas,
        revertReason: revertSession.revert_reason ?? '',
        revertStatus: revertResult?.status ?? null,
        revertCheckpointSha: revertResult?.revertCheckpointSha ?? null,
        revertedCommits: Array.isArray(revertResult?.revertedCommits) ? revertResult.revertedCommits : [],
        conflictedFiles: Array.isArray(revertResult?.conflictedFiles) ? revertResult.conflictedFiles : [],
        srcSession,
        srcArchive,
        priorHandoff: parentArchive?.handoffSummary ?? null,
      });

      await runnerFetch(`${ep.runnerUrl}/internal/context-note`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: undoSummary, persist: true }),
        signal: clock.timeoutSignal(15_000),
      }).catch((err) => ignore(err, 'revert: sending undo context note failed', { sessionId: revertSession.id }));
      return revertResult;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Durable marker: the Undo draft may not contain the revert yet. Retried by the chat bridge
      // when it never reached the runner, otherwise surfaced to the editor.
      db.updateSession(revertSession.id, { revert_start_error: `${sent ? '' : 'retryable:'}${msg}`.slice(0, 1000) });
      logger.warn('revert: starting revert in workspace failed', { sessionId: revertSession.id, retryable: !sent, err });
      return null;
    } finally {
      revertStartsInFlight.delete(revertSession.id);
    }
  };

  /**
   * Called once a chat bridge has a running workspace: finishes an Undo draft whose revert-start
   * failed earlier. Returns a message to surface when the revert could not be applied.
   */
  const resumePendingRevert = async (sessionId: string): Promise<string | null> => {
    if (revertStartsInFlight.has(sessionId)) return null;
    const s = db.getSession(sessionId);
    if (!s?.revert_pending_json) return null;
    let pending: PendingRevert;
    try {
      pending = JSON.parse(s.revert_pending_json) as PendingRevert;
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      logger.error('revert: corrupt pending revert marker; dropping it', { sessionId, err });
      db.updateSession(sessionId, { revert_pending_json: null });
      return null;
    }
    // No error yet means the call may still be in flight (or the process died mid-call): only a
    // failure that never reached the runner is safe to send again.
    const lastError = s.revert_start_error;
    if (lastError?.startsWith('retryable:')) {
      const result = await runRevertStart(s, pending);
      if (result) return null;
    }
    const cur = db.getSession(sessionId);
    if (!cur?.revert_pending_json) return null;
    const detail = (cur.revert_start_error ?? 'the workspace did not confirm it').replace(/^retryable:/, '');
    return `Undo could not be applied to this draft automatically (${detail}). Ask the assistant to revert ${pending.shas
      .map((x) => x.slice(0, 7))
      .join(', ')}, or discard this draft and try Undo again.`;
  };

  app.post('/api/sessions/revert', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const rawBody = await readJsonObject(c);
    const parsed = RevertSessionCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid revert request' }, 400);
    }
    const body = parsed.data;
    const reason = (body.reason || '').trim();
    if (!reason) {
      return c.json({ error: 'Please enter a short reason for undoing this publication.' }, 400);
    }

    const srcSession = body.sessionId ? db.getVisibleSession(body.sessionId, user) : null;
    if (body.sessionId && !srcSession) {
      return c.json({ error: 'Not found' }, 404);
    }
    const targetShas =
      body.shas && body.shas.length > 0
        ? body.shas
        : body.sha
          ? [body.sha]
          : srcSession?.merged_sha
            ? [srcSession.merged_sha]
            : [];

    if (targetShas.length === 0) {
      return c.json({ error: 'No published commit SHA found to undo.' }, 400);
    }

    const primarySha = targetShas[0]!;
    // In-flight publish lock checked across ALL target SHAs
    for (const sha of targetShas) {
      const inFlight = db.hasInFlightRevertForSha(sha);
      if (inFlight) {
        if (canViewSession(inFlight, user)) {
          return c.json(
            {
              error: `${inFlight.owner_name || 'A teammate'} is already publishing an undo for this change.`,
              inFlightSessionId: inFlight.id,
            },
            409,
          );
        }
        return c.json(
          {
            error: 'An undo for this change is already in progress.',
          },
          409,
        );
      }
    }

    // Block undoing developer commits that touch protected .github/** files (fail closed when GitHub or devLocalRepo is configured!)
    if (!srcSession && (config.githubToken || config.githubAppId || config.devLocalRepo)) {
      for (const sha of targetShas) {
        let files: string[];
        try {
          if (config.devLocalRepo && !config.githubToken && !config.githubAppId) {
            const out = await runGit(config.devLocalRepo, [
              'diff-tree',
              '--no-commit-id',
              '--name-only',
              '-r',
              '-m',
              sha,
            ]);
            files = out
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean);
          } else {
            files = await github.getCommitFilesOrThrow(sha);
          }
        } catch (err) {
          return c.json(
            {
              error: `Could not verify commit files before undoing (${err instanceof Error ? err.message : 'GitHub unavailable'}). Please try again.`,
            },
            502,
          );
        }
        if (files.some((f) => f === '.github' || f.startsWith('.github/'))) {
          return c.json(
            { error: 'Developer infrastructure update (.github/**) — revert directly on GitHub.' },
            403,
          );
        }
      }
    }

    // Ensure source transcript is captured if undoing a Halley session whose archive wasn't saved yet
    let srcArchive = srcSession ? db.getSessionArchive(srcSession.id) : null;
    if (srcSession && !srcArchive && srcSession.runner_url) {
      const srcEp = await orDefault(
        driver.ensureRunning(srcSession),
        null,
        'revert: source workspace could not be started; continuing without archiving its transcript',
        { sessionId: srcSession.id },
      );
      if (srcEp?.runnerUrl) {
        await publishService
          .archiveSessionDeterministically(
            srcSession.id,
            srcEp.runnerUrl,
            srcSession.base_branch,
            srcSession.merged_sha,
            srcSession.pr_url,
          )
          .catch((err) => ignore(err, 'revert: archiving source session failed', { sessionId: srcSession.id }));
        srcArchive = db.getSessionArchive(srcSession.id);
      }
    }
    const parentArchive = srcSession?.parent_session_id
      ? db.getSessionArchive(srcSession.parent_session_id)
      : null;

    const id = randomUUID();
    const short = id.slice(0, 6);
    const baseTitle = body.title || srcSession?.title || `commit ${primarySha.slice(0, 7)}`;
    const title = `Undo: ${baseTitle}`;
    const slug = slugify(title);
    const rawToken = deriveWorkspaceToken(config.sessionSecret, id, 0);

    const revertSession = db.createSession({
      id,
      title,
      slug,
      kind: 'revert',
      parentSessionId: srcSession?.id ?? null,
      revertsSha: primarySha,
      revertReason: reason,
      ownerUserId: user.id,
      repo: config.repo,
      baseBranch: config.baseBranch,
      workingBranch: `halley/${slug}-${short}`,
      volumeName: `halley-ws-${id}`,
      workspaceTokenHash: hashWorkspaceToken(rawToken),
    });

    driver.setRawWorkspaceToken?.(id, rawToken);

    const pending: PendingRevert = { shas: targetShas, targetTitle: baseTitle, srcSessionId: srcSession?.id ?? null };
    // Durable marker first: if revert-start fails (or we die mid-call) the Undo draft is known to
    // be missing its revert, and the chat bridge retries or surfaces it.
    db.updateSession(revertSession.id, { revert_pending_json: JSON.stringify(pending), revert_start_error: null });
    // Booting a fresh workspace and applying the revert can take minutes: never hold the request
    // open for it (a reverse-proxy timeout would fail the request and invite a duplicate Undo).
    // The editor opens on the draft right away, shows the revert as pending (`revertPending`),
    // and refreshes on `session_meta_updated` once it lands.
    void runRevertStart(db.getSession(revertSession.id) ?? revertSession, pending, {
      srcSession,
      srcArchive,
      parentArchive,
    })
      .then(async (result) => {
        // The editor's chat bridge may already be connected (it only retries on connect), so
        // retry a failure that never reached the runner here, and surface a final failure.
        const message = result ? null : await resumePendingRevert(revertSession.id);
        broadcastToSession(revertSession.id, { type: 'session_meta_updated' });
        if (message) broadcastToSession(revertSession.id, { type: 'error', message });
      })
      .catch((err) => logger.error('revert: background revert start failed', { sessionId: revertSession.id, err }));

    return c.json(
      {
        session: enrichSessionDto(db.getSession(revertSession.id)!, user),
        revertResult: null,
      },
      201,
    );
  });

  // Published History timeline: Halley publications + direct developer commits + PR reconciliation (Q20, P6)
  app.get('/api/history', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const allSessions = db.listSessions();
    // Start the (30s-cached) commit list now so it overlaps the local work below
    const ghCommitsPromise = github.listMainCommits(config.baseBranch, 25);

    // PRs merged manually on GitHub are reconciled by the maintenance pass (PublishService.reconcileManualMerges)
    const publishedSessions = allSessions.filter(
      (s) => (s.status === 'published' || s.status === 'merged') && canViewSession(s, user),
    );
    const revertedBySha = new Map<
      string,
      { sessionId: string; authorName: string; timestamp: string; reason: string | null }
    >();

    for (const s of publishedSessions) {
      if (s.kind === 'revert' && s.reverts_sha) {
        revertedBySha.set(s.reverts_sha, {
          sessionId: s.id,
          authorName: s.owner_name ?? 'Editor',
          timestamp: s.merged_at ?? s.archived_at ?? s.last_active_at,
          reason: s.revert_reason,
        });
      }
    }

    const entries: LiveHistoryEntryDto[] = [];
    const seenShas = new Set<string>();

    for (const s of publishedSessions) {
      const sha = s.merged_sha || s.id;
      if (s.merged_sha) seenShas.add(s.merged_sha);
      entries.push({
        id: `session-${s.id}`,
        source: 'halley',
        sha,
        shortSha: sha.slice(0, 7),
        title: s.title,
        authorName: s.owner_name ?? 'Editor',
        publishedByName: s.published_by_name ?? null,
        timestamp: s.merged_at ?? s.archived_at ?? s.last_active_at,
        prNumber: s.pr_number,
        prUrl: s.pr_url,
        sessionId: s.id,
        sessionKind: s.kind,
        parentSessionId: s.parent_session_id,
        revertsSha: s.reverts_sha,
        revertReason: s.revert_reason,
        revertedBy: s.merged_sha ? (revertedBySha.get(s.merged_sha) ?? null) : null,
        canUndo: Boolean(s.merged_sha),
        undoDisabledReason: s.merged_sha ? undefined : 'No merged commit SHA recorded',
        volumeExpired: Boolean(s.volume_expired_at),
      });
    }

    const ghCommits = await ghCommitsPromise;
    for (const cm of ghCommits) {
      if (seenShas.has(cm.sha)) continue;
      const isInfra = /^\s*(?:ci|build|chore|workflow)\b/i.test(cm.subject) && cm.subject.includes('.github');
      entries.push({
        id: `commit-${cm.sha}`,
        source: 'github',
        sha: cm.sha,
        shortSha: cm.shortSha,
        title: cm.subject,
        authorName: cm.author,
        timestamp: cm.date,
        revertedBy: revertedBySha.get(cm.sha) ?? null,
        canUndo: !isInfra,
        undoDisabledReason: isInfra ? 'Developer infrastructure update — revert on GitHub' : undefined,
      });
    }

    entries.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    return c.json({ entries });
  });

  app.get('/api/sessions/:id/archive', auth.requireAuth, (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    const archive = db.getSessionArchive(s.id);
    return c.json({ archive });
  });

  app.post('/api/sessions/:id/retry-deploy', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (!canPublishSession(s, user)) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    if (s.status !== 'merged' || !s.merged_sha) {
      return c.json({ error: 'Session is not awaiting deploy verification' }, 409);
    }
    void publishService
      .retryDeployCheck(s)
      .catch((err) => logger.error('retry deploy check failed', { sessionId: s.id, err }));
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/proposal/submit', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (s.kind === 'browse') {
      return c.json({ error: 'Browse & Ask chats cannot be submitted. Start a proposal first.' }, 400);
    }
    if (s.owner_user_id !== user.id) {
      return c.json({ error: 'Only the proposal author can submit it for review.' }, 403);
    }
    if (s.status === 'published' || s.status === 'merged') {
      return c.json({ error: 'This proposal has already been published.' }, 409);
    }
    if (isPublishInFlight(s.publish_state)) {
      return c.json({ error: 'Publishing is already in progress.' }, 409);
    }
    if (s.changed_files_count <= 0) {
      return c.json({ error: 'Make at least one change before submitting for review.' }, 400);
    }
    // Server-side verification gate: when a live workspace runner is attached and reports a git
    // headSha, require that /api/sessions/:id/verify passed on that exact HEAD before accepting.
    if (s.status === 'running' && s.runner_url) {
      try {
        const changesRes = await runnerFetch(`${s.runner_url}/internal/changes`, {
          signal: clock.timeoutSignal(8_000),
        });
        if (changesRes.ok) {
          const changesData = (await changesRes.json()) as { headSha?: string };
          if (
            typeof changesData?.headSha === 'string' &&
            changesData.headSha &&
            s.proposal_verified_sha !== changesData.headSha
          ) {
            return c.json(
              { error: 'Please run verification checks before sending for review.' },
              409,
            );
          }
        }
      } catch (err) {
        logger.debug('proposal/submit: runner unreachable for live HEAD verify check', {
          sessionId: s.id,
          err,
        });
      }
    }
    const rawBody = await readJsonObject(c);
    const parsed = ProposalSubmitRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid submission' }, 400);
    }
    const now = new Date(clock.now()).toISOString();
    const noteText = parsed.data.note?.trim() || null;
    const patch: Partial<import('../db.js').SessionRecord> = {
      proposal_status: 'submitted',
      proposal_note: noteText,
      proposal_submitted_at: now,
      proposal_feedback: null,
      proposal_reviewed_by_user_id: null,
      proposal_reviewed_at: null,
      last_active_at: now,
    };
    if (parsed.data.title && parsed.data.title.trim()) {
      patch.title = parsed.data.title.trim();
      patch.title_source = 'user';
    }
    db.updateSession(s.id, patch);
    if (noteText) {
      db.addProposalComment({
        sessionId: s.id,
        authorUserId: user.id,
        kind: 'submitted',
        body: noteText,
        createdAt: now,
      });
    }
    const updated = db.getSession(s.id)!;
    broadcastToSession(s.id, { type: 'session_meta_updated' });
    return c.json({ session: enrichSessionDto(updated, user) });
  });

  app.post('/api/sessions/:id/proposal/withdraw', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (s.owner_user_id !== user.id && !user.isAdmin && !user.isStaffEditor) {
      return c.json({ error: 'Only the proposal author or a staff editor can withdraw this proposal.' }, 403);
    }
    if (s.status === 'published' || s.status === 'merged' || isPublishInFlight(s.publish_state)) {
      return c.json({ error: 'Cannot withdraw while publishing is in progress.' }, 409);
    }
    // Protect against withdrawing while a Reviewer's AI turn is actively mutating the workspace.
    if (s.status === 'running' && s.runner_url) {
      try {
        const statusRes = await runnerFetch(`${s.runner_url}/internal/status`, {
          signal: clock.timeoutSignal(4_000),
        });
        if (statusRes.ok) {
          const statusData = (await statusRes.json()) as { busy?: boolean; agentBusy?: boolean };
          if (statusData?.busy || statusData?.agentBusy) {
            return c.json(
              { error: 'A reviewer is currently making an update — try withdrawing again in a moment.' },
              409,
            );
          }
        }
      } catch (err) {
        logger.debug('proposal/withdraw: runner status unreachable; allowing withdraw', {
          sessionId: s.id,
          err,
        });
      }
    }
    db.updateSession(s.id, {
      proposal_status: 'none',
      proposal_verified_sha: null,
      last_active_at: new Date(clock.now()).toISOString(),
    });
    const updated = db.getSession(s.id)!;
    broadcastToSession(s.id, { type: 'session_meta_updated' });
    return c.json({ session: enrichSessionDto(updated, user) });
  });

  app.post('/api/sessions/:id/proposal/request-changes', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (isContributorUser(user)) {
      return c.json({ error: 'Only editors can review proposals and request changes.' }, 403);
    }
    if (s.status === 'published' || s.status === 'merged' || isPublishInFlight(s.publish_state)) {
      return c.json({ error: 'Cannot request changes while publishing is in progress or already published.' }, 409);
    }
    if ((s.proposal_status ?? 'none') !== 'submitted') {
      return c.json({ error: 'This proposal is not currently submitted for review.' }, 409);
    }
    const rawBody = await readJsonObject(c);
    const parsed = ProposalRequestChangesSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Please include feedback for the contributor.' }, 400);
    }
    const now = new Date(clock.now()).toISOString();
    const feedbackText = parsed.data.feedback.trim();
    db.updateSession(s.id, {
      proposal_status: 'changes_requested',
      proposal_feedback: feedbackText,
      proposal_reviewed_by_user_id: user.id,
      proposal_reviewed_at: now,
      proposal_verified_sha: null,
      last_active_at: now,
    });
    db.addProposalComment({
      sessionId: s.id,
      authorUserId: user.id,
      kind: 'changes_requested',
      body: feedbackText,
      createdAt: now,
    });
    const updated = db.getSession(s.id)!;
    broadcastToSession(s.id, { type: 'session_meta_updated' });
    return c.json({ session: enrichSessionDto(updated, user) });
  });

  app.get('/api/sessions/:id/proposal/comments', auth.requireAuth, (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    return c.json({ comments: db.listProposalComments(s.id) });
  });

  app.post('/api/sessions/:id/proposal/comments', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (s.kind === 'browse') {
      return c.json({ error: 'Browse & Ask chats do not support review comments.' }, 400);
    }
    if (s.status === 'published' || s.status === 'merged') {
      return c.json({ error: 'This proposal has already been published.' }, 409);
    }
    if (
      isContributorUser(user) &&
      s.owner_user_id !== user.id &&
      s.original_owner_user_id !== user.id
    ) {
      return c.json({ error: 'Not found' }, 404);
    }
    if (
      (s.proposal_status ?? 'none') === 'none' &&
      db.getProposalCommentSummary(s.id).count === 0
    ) {
      return c.json(
        { error: 'Submit this draft for review before starting a review thread.' },
        409,
      );
    }
    const rawBody = await readJsonObject(c);
    const parsed = ProposalCommentCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Please enter a message.' }, 400);
    }
    const now = new Date(clock.now()).toISOString();
    const comment = db.addProposalComment({
      sessionId: s.id,
      authorUserId: user.id,
      kind: 'comment',
      body: parsed.data.body.trim(),
      createdAt: now,
    });
    db.updateSession(s.id, { last_active_at: now });
    broadcastToSession(s.id, { type: 'session_meta_updated' });
    return c.json({ comment }, 201);
  });

  app.post('/api/sessions/:id/takeover', auth.requireStaffEditor, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (s.kind === 'browse') return c.json({ error: 'Browse & Ask chats are private.' }, 403);
    if (s.owner_user_id === user.id) return c.json({ session: enrichSessionDto(s, user) });
    // The first owner keeps editing rights after a takeover (spend, persona and credit move)
    db.updateSession(s.id, {
      owner_user_id: user.id,
      original_owner_user_id: s.original_owner_user_id ?? s.owner_user_id,
    });
    const updated = db.getSession(s.id)!;
    if (updated.runner_url && updated.status === 'running') {
      void runnerFetch(`${updated.runner_url}/internal/owner`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          editorName: user.name,
          editorEmail: user.email,
          persona: user.persona,
        }),
        signal: clock.timeoutSignal(5000),
      }).catch((err) => ignore(err, 'takeover: notifying runner of new owner failed', { sessionId: s.id }));
    }
    broadcastToSession(s.id, { type: 'session_meta_updated' });
    return c.json({ session: enrichSessionDto(updated, user) });
  });

  app.delete('/api/sessions/:id', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found' }, 404);
    if (!canDeleteSession(s, user)) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    if (isPublishInFlight(s.publish_state)) {
      return c.json({ error: 'Cannot delete a draft while publishing is in progress.' }, 409);
    }
    try {
      await driver.destroy(s);
    } catch (err) {
      // Keep the row: deleting it would orphan a workspace volume nobody can find again.
      logger.error('deleting session: workspace destroy failed', { sessionId: s.id, err });
      return c.json(
        {
          error: `Could not delete the workspace: ${err instanceof Error ? err.message : String(err)}. Please try again.`,
        },
        502,
      );
    }
    db.deleteSession(s.id);
    ctx.sessionSafety.forget(s.id);
    // The draft is gone: its backed-up branch has no further use in the control plane's mirror
    void driver
      .removeSessionBranchBackup?.(s)
      .catch((err) => ignore(err, 'deleting session: removing its branch from the mirror failed', { sessionId: s.id }));
    void publishSnapshots
      .remove(s.id)
      .catch((err) => ignore(err, 'deleting session: removing publish snapshot failed', { sessionId: s.id }));
    for (const ws of browserWsBySession.get(s.id) ?? []) ws.close(1000, 'Session deleted');
    browserWsBySession.delete(s.id);
    return c.json({ ok: true });
  });
  return { resumePendingRevert };
}
