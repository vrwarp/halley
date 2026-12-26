import { earlierEdit, earlierEditMarkdown } from '../session-search.js';
import { countChanges, SyncStartRequestSchema } from '@halley/shared';
import { canChatSession, changedFilesPatch, extractChangedFilePaths, isProposalLockedForUser } from '../db.js';
import { readJsonObject } from '../http-body.js';
import { ignore, logger, orDefault } from '../log.js';
import { type App, type ControlPlaneContext } from '../control-plane-context.js';

/** Registers the workspace routes (pages, changes, undo, verify, uploads, sync). */
export function register(app: App, ctx: ControlPlaneContext) {
  const {
    config,
    clock,
    nowIso,
    runnerFetch,
    db,
    auth,
    github,
    driver,
    googleResources,
    broadcastToSession,
    convertAndBroadcastIfRevert,
    requireSessionEdit,
    requireSessionPublishOrEdit,
    dismissedMergeReviews,
    recordDismissedMergeReview,
  } = ctx;

  const requireSessionChat = (c: Parameters<typeof requireSessionEdit>[0]) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return { error: 'Not found.', status: 404 as const };
    if (isProposalLockedForUser(s, user)) {
      return { error: 'Withdraw your proposal to make more edits.', status: 409 as const };
    }
    if (!canChatSession(s, user)) {
      return { error: 'This draft is read-only. You do not have permission to send messages.', status: 403 as const };
    }
    return { session: s, user };
  };

  // Workspace git, undo, verify, uploads, publish
  app.get('/api/sessions/:id/routes', auth.requireAuth, async (c) => {
    const s = db.getVisibleSession(c.req.param('id')!, c.get('user'));
    if (!s) return c.json({ error: 'Not found.' }, 404);
    if ((s.status === 'published' || s.status === 'merged') && !s.runner_url) {
      return c.json({ routes: [] });
    }
    const ep = await driver.ensureRunning(s);
    const res = await runnerFetch(`${ep.runnerUrl}/internal/routes`, {
      signal: clock.timeoutSignal(15_000),
    });
    return c.json(await res.json(), res.status as 200);
  });

  app.get('/api/sessions/:id/page-options', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found.' }, 404);
    const spend = db.getSpendStatus(user.id);
    const ep = await driver.ensureRunning(s);
    const res = await runnerFetch(
      `${ep.runnerUrl}/internal/page-options?capped=${spend.capped ? 'true' : 'false'}`,
      { signal: clock.timeoutSignal(15_000) },
    );
    return c.json(await res.json(), res.status as 200);
  });

  app.post('/api/sessions/:id/pages', auth.requireAuth, async (c) => {
    const check = await requireSessionEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const spend = db.getSpendStatus(check.user.id);
    const ep = await driver.ensureRunning(check.session);
    const body = (await c.req.json()) as Record<string, unknown>;
    const res = await runnerFetch(`${ep.runnerUrl}/internal/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, capped: spend.capped }),
      signal: clock.timeoutSignal(25_000),
    });
    const data = (await res.json()) as { changedFilesCount?: number; changedFiles?: unknown };
    if (res.ok) {
      const patch = changedFilesPatch(data);
      if (Object.keys(patch).length > 0) db.updateSession(check.session.id, patch);
      convertAndBroadcastIfRevert(check.session.id);
    }
    return c.json(data, res.status as 200);
  });

  app.post('/api/sessions/:id/pages/:pageRequestId/retry', auth.requireAuth, async (c) => {
    const check = await requireSessionEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const spend = db.getSpendStatus(check.user.id);
    const ep = await driver.ensureRunning(check.session);
    const pageRequestId = c.req.param('pageRequestId')!;
    const reqBody = (await readJsonObject(c)) as { viewport?: string };
    const res = await runnerFetch(
      `${ep.runnerUrl}/internal/pages/${encodeURIComponent(pageRequestId)}/retry`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ capped: spend.capped, viewport: reqBody.viewport }),
        signal: clock.timeoutSignal(25_000),
      },
    );
    return c.json(await res.json(), res.status as 200);
  });

  app.delete('/api/sessions/:id/pages', auth.requireAuth, async (c) => {
    const check = await requireSessionEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const ep = await driver.ensureRunning(check.session);
    const route = c.req.query('route') || '';
    const res = await runnerFetch(
      `${ep.runnerUrl}/internal/pages?route=${encodeURIComponent(route)}`,
      { method: 'DELETE', signal: clock.timeoutSignal(25_000) },
    );
    const data = (await res.json()) as { changedFilesCount?: number; changedFiles?: unknown };
    if (res.ok) {
      const patch = changedFilesPatch(data);
      if (Object.keys(patch).length > 0) db.updateSession(check.session.id, patch);
      convertAndBroadcastIfRevert(check.session.id);
    }
    return c.json(data, res.status as 200);
  });

  app.post('/api/sessions/:id/pages/visibility', auth.requireAuth, async (c) => {
    const check = await requireSessionEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const spend = db.getSpendStatus(check.user.id);
    const ep = await driver.ensureRunning(check.session);
    const body = (await c.req.json()) as Record<string, unknown>;
    const res = await runnerFetch(`${ep.runnerUrl}/internal/pages/visibility`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, capped: spend.capped }),
      signal: clock.timeoutSignal(25_000),
    });
    const data = (await res.json()) as { changedFilesCount?: number; changedFiles?: unknown };
    if (res.ok) {
      const patch = changedFilesPatch(data);
      if (Object.keys(patch).length > 0) db.updateSession(check.session.id, patch);
      convertAndBroadcastIfRevert(check.session.id);
    }
    return c.json(data, res.status as 200);
  });

  app.post('/api/sessions/:id/pages/rename', auth.requireAuth, async (c) => {
    const check = await requireSessionEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const ep = await driver.ensureRunning(check.session);
    const body = await c.req.json();
    const res = await runnerFetch(`${ep.runnerUrl}/internal/pages/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: clock.timeoutSignal(25_000),
    });
    const data = (await res.json()) as { changedFilesCount?: number; changedFiles?: unknown };
    if (res.ok) {
      const patch = changedFilesPatch(data);
      if (Object.keys(patch).length > 0) db.updateSession(check.session.id, patch);
      convertAndBroadcastIfRevert(check.session.id);
    }
    return c.json(data, res.status as 200);
  });

  app.get('/api/sessions/:id/changes', auth.requireAuth, async (c) => {
    const s = db.getVisibleSession(c.req.param('id')!, c.get('user'));
    if (!s) return c.json({ error: 'Not found.' }, 404);
    if ((s.status === 'published' || s.status === 'merged') && !s.runner_url) {
      return c.json({ changes: [], checkpoints: [] });
    }
    const ep = await driver.ensureRunning(s);
    const res = await runnerFetch(
      `${ep.runnerUrl}/internal/git/changes?baseRef=${encodeURIComponent(`origin/${s.base_branch}`)}`,
      { signal: clock.timeoutSignal(15_000) },
    );
    const data = (await res.json()) as { changes?: unknown[]; checkpoints?: unknown[] };
    if (res.ok && Array.isArray(data.changes)) {
      const paths = extractChangedFilePaths(data.changes);
      db.updateSession(s.id, {
        changed_files_count: countChanges(paths.map((path) => ({ path }))),
        changed_files_json: JSON.stringify(paths),
      });
    }
    return c.json(data, res.status as 200);
  });

  app.post('/api/sessions/:id/revert-file', auth.requireAuth, async (c) => {
    const check = await requireSessionEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const ep = await driver.ensureRunning(check.session);
    const body = await c.req.json();
    const res = await runnerFetch(`${ep.runnerUrl}/internal/git/revert-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, baseRef: `origin/${check.session.base_branch}` }),
      signal: clock.timeoutSignal(25_000),
    });
    const data = (await res.json()) as { changedFilesCount?: number; changedFiles?: unknown };
    if (res.ok) {
      const patch = changedFilesPatch(data);
      if (Object.keys(patch).length > 0) db.updateSession(check.session.id, patch);
      convertAndBroadcastIfRevert(check.session.id);
    }
    return c.json(data, res.status as 200);
  });

  app.post('/api/sessions/:id/undo', auth.requireAuth, async (c) => {
    const check = await requireSessionEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const ep = await driver.ensureRunning(check.session);
    const body = await c.req.json();
    const res = await runnerFetch(`${ep.runnerUrl}/internal/git/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: clock.timeoutSignal(25_000),
    });
    const data = (await res.json()) as { changedFilesCount?: number; changedFiles?: unknown };
    if (res.ok) {
      const patch = changedFilesPatch(data);
      if (Object.keys(patch).length > 0) db.updateSession(check.session.id, patch);
    }
    return c.json(data, res.status as 200);
  });

  app.post('/api/sessions/:id/verify', auth.requireAuth, async (c) => {
    const check = await requireSessionPublishOrEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const ep = await driver.ensureRunning(check.session);
    const res = await runnerFetch(`${ep.runnerUrl}/internal/verify`, {
      method: 'POST',
      signal: clock.timeoutSignal(180_000),
    });
    const data = (await res.json()) as { allPassed?: boolean; headSha?: string };
    if (res.ok && data?.allPassed === true && typeof data?.headSha === 'string' && data.headSha) {
      db.updateSession(check.session.id, { proposal_verified_sha: data.headSha });
    }
    return c.json(data, res.status as 200);
  });

  app.post('/api/sessions/:id/uploads', auth.requireAuth, async (c) => {
    const check = requireSessionChat(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const ep = await driver.ensureRunning(check.session);
    const formData = await c.req.formData();
    const res = await runnerFetch(`${ep.runnerUrl}/internal/uploads`, {
      method: 'POST',
      body: formData,
      signal: clock.timeoutSignal(30_000),
    });
    return c.json(await res.json(), res.status as 200);
  });

  // --- "Earlier edit": a published session attached to a message for context ---------------
  // Preview for the picker (any signed-in editor sees every session on the dashboard)
  app.get('/api/sessions/:id/earlier-edit', auth.requireAuth, (c) => {
    const e = earlierEdit(db, c.req.param('id')!, c.get('user'));
    if (!e) return c.json({ error: 'Only published edits can be attached.' }, 404);
    return c.json({ earlierEdit: e });
  });

  // Attach: the published session's request, summary and pages, staged in this session's workspace
  // as a small Markdown file, so it travels with the message like any other attachment
  app.post('/api/sessions/:id/earlier-edits', auth.requireAuth, async (c) => {
    const check = requireSessionChat(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const body = (await readJsonObject(c)) as { sourceSessionId?: unknown };
    const sourceId = typeof body.sourceSessionId === 'string' ? body.sourceSessionId : '';
    const e = earlierEdit(db, sourceId, check.user);
    if (!e) return c.json({ error: 'Only published edits can be attached.' }, 404);
    const ep = await driver.ensureRunning(check.session);
    const form = new FormData();
    const name = `Earlier edit - ${e.title.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'untitled'}.md`;
    form.append('file', new Blob([earlierEditMarkdown(e)], { type: 'text/markdown' }), name);
    const res = await runnerFetch(`${ep.runnerUrl}/internal/uploads/file`, {
      method: 'POST',
      body: form,
      signal: clock.timeoutSignal(30_000),
    });
    return c.json(await res.json(), res.status as 200);
  });

  app.get('/api/sessions/:id/uploads/:stagedId', auth.requireAuth, async (c) => {
    const s = db.getVisibleSession(c.req.param('id')!, c.get('user'));
    if (!s) return c.json({ error: 'Not found.' }, 404);
    if ((s.status === 'published' || s.status === 'merged') && !s.runner_url) {
      return c.json({ error: 'Attachment not available for this published edit.' }, 404);
    }
    const stagedId = c.req.param('stagedId')!;
    const qs = new URLSearchParams();
    if (c.req.query('download') === '1') qs.set('download', '1');
    const filename = c.req.query('filename');
    if (filename) qs.set('filename', filename);
    const suffix = qs.size > 0 ? `?${qs.toString()}` : '';
    const ep = await driver.ensureRunning(s);
    const res = await runnerFetch(`${ep.runnerUrl}/internal/uploads/${encodeURIComponent(stagedId)}${suffix}`, {
      signal: clock.timeoutSignal(20_000),
    });
    if (!res.ok) {
      return c.json({ error: 'Attachment not found.' }, res.status as 404);
    }
    const headers: Record<string, string> = {
      'Content-Type': res.headers.get('content-type') || 'application/octet-stream',
      'Cache-Control': res.headers.get('cache-control') || 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    };
    const disp = res.headers.get('content-disposition');
    if (disp) headers['Content-Disposition'] = disp;
    return new Response(res.body, { status: 200, headers });
  });

  app.post('/api/sessions/:id/google/inspect', auth.requireAuth, async (c) => {
    const check = requireSessionChat(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const body = (await readJsonObject(c)) as { url?: unknown };
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    if (!rawUrl) {
      return c.json({ error: 'Please enter a Google link.' }, 400);
    }

    const result = await googleResources.inspect(rawUrl);
    if (!result.ok) {
      return c.json({ error: result.error, reason: result.reason }, 400);
    }

    const resource = result.resource;
    if (result.downloadedFile) {
      try {
        const ep = await driver.ensureRunning(check.session);
        const form = new FormData();
        const blob = new Blob([new Uint8Array(result.downloadedFile.bytes)], {
          type: result.downloadedFile.mimeType,
        });
        form.append('file', blob, result.downloadedFile.filename);
        const stageRes = await runnerFetch(`${ep.runnerUrl}/internal/uploads/file`, {
          method: 'POST',
          body: form,
          signal: clock.timeoutSignal(30_000),
        });
        if (stageRes.ok) {
          const stagedData = (await stageRes.json()) as {
            attachment?: import('@halley/shared').StagedAttachment;
          };
          if (stagedData.attachment) {
            resource.stagedAttachment = stagedData.attachment;
          }
        } else {
          ignore(
            new Error(`HTTP ${stageRes.status}`),
            'google inspect: staging downloaded file failed',
            { sessionId: check.session.id, status: stageRes.status },
          );
          resource.downloadStatus = 'failed';
          resource.downloadLabel = undefined;
          resource.availableIntents = resource.availableIntents.filter((i) => i !== 'extract');
          if (resource.intent === 'extract') resource.intent = 'embed';
        }
      } catch (err) {
        ignore(err, 'google inspect: failed to stage downloaded file into runner', {
          sessionId: check.session.id,
        });
        resource.downloadStatus = 'failed';
        resource.downloadLabel = undefined;
        resource.availableIntents = resource.availableIntents.filter((i) => i !== 'extract');
        if (resource.intent === 'extract') resource.intent = 'embed';
      }
    }

    return c.json({ resource }, 200);
  });

  app.post('/api/sessions/:id/sync', auth.requireAuth, async (c) => {
    const rawBody = await readJsonObject(c);
    const parsed = SyncStartRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Could not start getting the latest updates.' }, 400);
    }
    const body = parsed.data;
    const check = body.kind === 'publish' ? await requireSessionPublishOrEdit(c) : await requireSessionEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const ep = await driver.ensureRunning(check.session);
    const ghToken = await github.getAccessToken().catch((err) => {
      ignore(err, 'sync: no GitHub access token', { sessionId: check.session.id }, 'debug');
      return '';
    });
    let fetchedByDriver = false;
    if (ghToken || config.devLocalRepo) {
      fetchedByDriver = await driver
        .fetchIntoSession(check.session, ghToken)
        .then(() => true)
        .catch((err) => {
          // The runner fetches by itself when skipFetch is false
          ignore(err, 'sync: driver fetch failed; runner will fetch', { sessionId: check.session.id });
          return false;
        });
    }
    const res = await runnerFetch(`${ep.runnerUrl}/internal/sync/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseBranch: check.session.base_branch,
        kind: body.kind ?? 'sync',
        autoSyncOnly: body.autoSyncOnly,
        autoApplyCleanOnly: body.autoApplyCleanOnly,
        skipFetch: fetchedByDriver,
      }),
      signal: clock.timeoutSignal(55_000),
    });
    const data = (await orDefault(res.json(), { error: 'Could not get the latest updates.' }, 'sync: runner response is not JSON', { sessionId: check.session.id, status: res.status }, 'debug')) as {
      review?: {
        kind?: 'sync' | 'publish' | 'revert';
        newBaseSha?: string;
        prevBaseSha?: string;
        status?: string;
        alreadyUpToDate?: boolean;
      };
      error?: string;
    };
    if (data.review) {
      const dismissedSha = dismissedMergeReviews.get(check.session.id);
      if (!data.review.alreadyUpToDate && data.review.newBaseSha) {
        if (dismissedSha && data.review.newBaseSha !== dismissedSha) {
          dismissedMergeReviews.delete(check.session.id);
        }
      } else if (
        dismissedSha &&
        data.review.alreadyUpToDate &&
        data.review.status === 'ready_for_review' &&
        (dismissedSha === '*' || !data.review.newBaseSha || data.review.newBaseSha === dismissedSha)
      ) {
        data.review = {
          ...data.review,
          status: 'clean',
          records: [],
          touchedUserFiles: [],
        } as typeof data.review;
      }
    }
    if (data.review?.newBaseSha && data.review.status !== 'needs_choices') {
      if (!data.review.alreadyUpToDate && data.review.kind !== 'revert') {
        db.updateSession(check.session.id, {
          prev_base_sha: data.review.prevBaseSha ?? (check.session.base_sha || null),
          base_sha: data.review.newBaseSha,
          last_active_at: nowIso(),
        });
      } else if (
        data.review.alreadyUpToDate &&
        data.review.kind !== 'revert' &&
        check.session.kind !== 'revert' &&
        check.session.base_sha !== data.review.newBaseSha
      ) {
        db.updateSession(check.session.id, {
          base_sha: data.review.newBaseSha,
          last_active_at: nowIso(),
        });
      }
    }
    if (
      res.ok &&
      body.kind === 'publish' &&
      !(data as { heldForUser?: boolean }).heldForUser &&
      data.review?.status !== 'needs_choices'
    ) {
      void runnerFetch(`${ep.runnerUrl}/internal/verify/speculative`, { method: 'POST' }).catch((err) =>
        ignore(err, 'triggering speculative verify failed', { sessionId: check.session.id }, 'debug'),
      );
    }
    return c.json(data, res.status as 200);
  });

  app.post('/api/sessions/:id/sync/choose', auth.requireAuth, async (c) => {
    const check = await requireSessionPublishOrEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const body = await c.req.json();
    const ep = await driver.ensureRunning(check.session);
    const res = await runnerFetch(`${ep.runnerUrl}/internal/sync/choose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: clock.timeoutSignal(55_000),
    });
    const data = (await orDefault(res.json(), { error: 'Could not save your choices.' }, 'sync choose: runner response is not JSON', { sessionId: check.session.id, status: res.status }, 'debug')) as {
      review?: { kind?: string; newBaseSha?: string; prevBaseSha?: string; status?: string };
    };
    if (
      data.review?.newBaseSha &&
      data.review.status === 'ready_for_review' &&
      data.review.kind !== 'revert' &&
      check.session.kind !== 'revert'
    ) {
      db.updateSession(check.session.id, {
        prev_base_sha: data.review.prevBaseSha ?? (check.session.base_sha || null),
        base_sha: data.review.newBaseSha,
      });
    }
    return c.json(data, res.status as 200);
  });

  app.post('/api/sessions/:id/sync/undo', auth.requireAuth, async (c) => {
    const check = await requireSessionEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const body = await readJsonObject(c);
    const ep = await driver.ensureRunning(check.session);
    const res = await runnerFetch(`${ep.runnerUrl}/internal/sync/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: clock.timeoutSignal(25_000),
    });
    const data = (await orDefault(
      res.json(),
      res.ok ? { ok: true } : { error: 'Could not undo the live update.' },
      'sync undo: runner response is not JSON',
      { sessionId: check.session.id, status: res.status },
      'debug',
    )) as {
      ok?: boolean;
      error?: string;
      changedFilesCount?: number;
      changedFiles?: unknown;
      baseSha?: string;
      prevBaseSha?: string | null;
    };
    if (res.ok) {
      dismissedMergeReviews.delete(check.session.id);
      const updates: Record<string, unknown> = {};
      if (data.baseSha) {
        updates.base_sha = data.baseSha;
        updates.prev_base_sha = data.prevBaseSha ?? null;
      } else if (check.session.prev_base_sha) {
        updates.base_sha = check.session.prev_base_sha;
        updates.prev_base_sha = null;
      }
      Object.assign(updates, changedFilesPatch(data));
      if (Object.keys(updates).length > 0) {
        db.updateSession(check.session.id, updates);
      }
    }
    return c.json(data, res.status as 200);
  });

  app.post('/api/sessions/:id/sync/dismiss', auth.requireAuth, async (c) => {
    const check = await requireSessionPublishOrEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const ep = await driver.ensureRunning(check.session);
    const res = await runnerFetch(`${ep.runnerUrl}/internal/sync/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: clock.timeoutSignal(15_000),
    });
    // Rolling-update compatibility: if `halley-workspace` has not been recreated to the matching
    // build yet and lacks `/internal/sync/dismiss` (HTTP 404), record the dismissal in control-plane
    // so "Looks good" succeeds cleanly instead of surfacing `Request failed (HTTP 404)`.
    if (res.status === 404) {
      const latestSession = db.getSession(check.session.id) ?? check.session;
      recordDismissedMergeReview(check.session.id, latestSession.base_sha || '*');
      logger.warn(
        'sync dismiss: workspace runner lacks /internal/sync/dismiss (older halley-workspace build); recorded dismissal in control-plane',
        { sessionId: check.session.id },
      );
      return c.json({ ok: true, legacyRunner: true }, 200);
    }
    const data = await orDefault(
      res.json(),
      res.ok ? { ok: true } : { error: 'Could not close the update review.' },
      'sync dismiss: runner response is not JSON',
      { sessionId: check.session.id, status: res.status },
      'debug',
    );
    if (res.ok) {
      const latestSession = db.getSession(check.session.id) ?? check.session;
      recordDismissedMergeReview(check.session.id, latestSession.base_sha || '*');
    }
    return c.json(data, res.status as 200);
  });

  app.post('/api/sessions/:id/sync/estimate-escalation', auth.requireAuth, async (c) => {
    const check = await requireSessionPublishOrEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const body = (await readJsonObject(c)) as {
      recordIds?: string[];
      userNote?: string;
    };
    const spend = db.getSpendStatus(check.user.id);
    const remainingBudgetUsd = Math.max(
      0,
      spend.dailyCapUsd + spend.extraGrantedUsd - spend.spentTodayUsd,
    );
    const activeModels = ctx.modelConfigStore.getActive();
    const { parseModelRef } = await import('@halley/shared');
    const escRef = parseModelRef(activeModels.escalationModelId, activeModels.modelProvider);
    const ep = await driver.ensureRunning(check.session);
    const res = await runnerFetch(`${ep.runnerUrl}/internal/sync/estimate-escalation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recordIds: body.recordIds,
        userNote: body.userNote,
        remainingBudgetUsd,
        escalationProvider: escRef.provider,
        escalationModelId: escRef.modelId,
        hardCeilingUsd: config.escalationMaxUsd,
      }),
      signal: clock.timeoutSignal(25_000),
    });
    return c.json(
      await orDefault(res.json(), { error: 'Could not estimate the cost right now.' }, 'sync estimate-escalation: runner response is not JSON', {
        sessionId: check.session.id,
        status: res.status,
      }, 'debug'),
      res.status as 200,
    );
  });

  app.post('/api/sessions/:id/sync/escalate', auth.requireAuth, async (c) => {
    const check = await requireSessionPublishOrEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const body = (await readJsonObject(c)) as {
      recordIds?: string[];
      userNote?: string;
      ceilingUsd?: number;
    };
    const activeModels = ctx.modelConfigStore.getActive();
    const { parseModelRef } = await import('@halley/shared');
    const escRef = parseModelRef(activeModels.escalationModelId, activeModels.modelProvider);
    const ep = await driver.ensureRunning(check.session);
    const res = await runnerFetch(`${ep.runnerUrl}/internal/sync/escalate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recordIds: body.recordIds,
        userNote: body.userNote,
        escalationProvider: escRef.provider,
        escalationModelId: escRef.modelId,
        escalationThinking: activeModels.escalationThinkingLevel,
        ceilingUsd: Math.min(body.ceilingUsd ?? config.escalationMaxUsd, config.escalationMaxUsd),
      }),
      signal: clock.timeoutSignal(55_000),
    });
    return c.json(
      await orDefault(res.json(), { error: 'Could not run the second pass right now.' }, 'sync escalate: runner response is not JSON', {
        sessionId: check.session.id,
        status: res.status,
      }, 'debug'),
      res.status as 200,
    );
  });

  app.post('/api/sessions/:id/sync/apply-advanced', auth.requireAuth, async (c) => {
    const check = await requireSessionPublishOrEdit(c);
    if ('error' in check) return c.json({ error: check.error }, check.status);
    const body = await c.req.json();
    const ep = await driver.ensureRunning(check.session);
    const res = await runnerFetch(`${ep.runnerUrl}/internal/sync/apply-advanced`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: clock.timeoutSignal(25_000),
    });
    return c.json(
      await orDefault(res.json(), { error: 'Could not apply the second pass.' }, 'sync apply-advanced: runner response is not JSON', {
        sessionId: check.session.id,
        status: res.status,
      }, 'debug'),
      res.status as 200,
    );
  });

  app.post('/api/sessions/:id/sync/refresh-browse', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found.' }, 404);
    if (s.kind !== 'browse' || s.owner_user_id !== user.id) {
      return c.json({ error: 'Only the owner of a Browse & Ask chat can refresh it.' }, 403);
    }
    const ep = await driver.ensureRunning(s);
    const ghToken = await github.getAccessToken().catch((err) => {
      ignore(err, 'refresh-browse: no GitHub access token', { sessionId: s.id }, 'debug');
      return '';
    });
    if (ghToken || config.devLocalRepo) {
      await driver
        .fetchIntoSession(s, ghToken)
        .catch((err) => ignore(err, 'refresh-browse: driver fetch failed; runner will fetch', { sessionId: s.id }));
    }
    const res = await runnerFetch(`${ep.runnerUrl}/internal/sync/refresh-browse`, {
      method: 'POST',
      signal: clock.timeoutSignal(45_000),
    });
    const data = (await orDefault(res.json(), { error: 'Could not refresh the preview.' }, 'refresh-browse: runner response not JSON')) as {
      ok?: boolean;
      alreadyUpToDate?: boolean;
      baseSha?: string;
      prevBaseSha?: string;
      error?: string;
    };
    if (res.ok && data.baseSha) {
      db.updateSession(s.id, {
        ...(data.prevBaseSha ? { prev_base_sha: data.prevBaseSha } : {}),
        base_sha: data.baseSha,
        last_active_at: nowIso(),
      });
      broadcastToSession(s.id, { type: 'session_meta_updated' });
    }
    return c.json(data, res.status as 200);
  });
}
