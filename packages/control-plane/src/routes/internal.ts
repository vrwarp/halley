import { AgentRenameSessionRequestSchema, type SessionTitleSource } from '@halley/shared';
import { deriveDeveloperToken, deriveInternalHostToken, extractBearerToken, safeEqualToken } from '@halley/shared/auth';
import { createInternalGitHttpHandler } from '../git-http.js';
import { z } from 'zod';
import { changedFilesPatch } from '../db.js';
import { readJsonObject } from '../http-body.js';
import { ignore, logger } from '../log.js';
import { createLlmProxyHandler, type DeveloperProxyAccess } from '../proxy/llm-proxy.js';
import { ScreenshotBusyError, type ScreenshotViewport } from '../screenshot-service.js';
import { type App, type ControlPlaneContext } from '../control-plane-context.js';
import { sessionPreviewBase } from '../proxy/preview-proxy.js';

/**
 * Whether the agent may replace the current title. A title the user typed is theirs: the agent
 * only replaces it when the user asked for the rename in the conversation.
 */
export function agentMayRenameSession(current: SessionTitleSource | null | undefined, userRequested: boolean): boolean {
  return (current ?? 'auto') !== 'user' || userRequested;
}

/** Registers the internal workspace-facing routes (git smart-HTTP, LLM proxy, screenshots, runner hooks). */
export function register(app: App, ctx: ControlPlaneContext) {
  const {
    config,
    deps,
    clock,
    db,
    hostDriver,
    driver,
    broadcastToSession,
    convertAndBroadcastIfRevert,
    screenshotService,
  } = ctx;
  // Internal Git Smart-HTTP mirror (keeps GitHub credentials strictly inside control-plane)
  const internalGitHandler = createInternalGitHttpHandler(
    config,
    db,
    async (receiving) => {
      if (!hostDriver) return;
      // A push into the mirror (publish, or the branch backup after every checkpoint) must not
      // cost a fetch from GitHub; whoever needs fresh history syncs the mirror itself.
      if (receiving) await hostDriver.mirror.ensureExists(config.baseBranch);
      else await hostDriver.ensureControlPlaneMirror(config.baseBranch, { allowStaleOnError: true });
    },
    clock,
    hostDriver?.mirror.gate,
  );
  app.all('/internal/git/repo.git/*', internalGitHandler);
  app.all('/internal/git/repo.git', internalGitHandler);

  // LLM Proxies (authenticated via WORKSPACE_TOKEN, no user cookie)
  const onSpendUpdated = (userId: string, sessionId: string) => {
    const spend = db.getSpendStatus(userId);
    broadcastToSession(sessionId, { type: 'spend_status', ...spend });
  };
  // With HALLEY_IMPROVEMENTS=full the AI developer calls the same proxies with its own token and cap
  const improvements = ctx.improvements?.level === 'full' ? ctx.improvements : null;
  const developerToken = improvements ? deriveDeveloperToken(config.sessionSecret) : '';
  const developer: DeveloperProxyAccess | undefined = improvements
    ? {
        token: developerToken,
        allowedModels: () => improvements.allowedDeveloperModels(),
        allowance: (provider) => improvements.orchestrator.allowanceFor(provider),
        onCapReached: () => improvements.orchestrator.noteCapReached(),
        recordSpend: (input) => improvements.store.recordSpend({ ...input, purpose: 'developer' }),
      }
    : undefined;
  const anthropicProxy = createLlmProxyHandler(config, db, onSpendUpdated, {
    developer,
    clock,
    fetch: deps.fetch,
    target: 'anthropic',
    modelConfigStore: ctx.modelConfigStore,
    modelCatalog: ctx.modelCatalog,
  });
  const opencodeGoProxy = createLlmProxyHandler(config, db, onSpendUpdated, {
    developer,
    clock,
    fetch: deps.fetch,
    target: 'opencode-go',
    modelConfigStore: ctx.modelConfigStore,
    modelCatalog: ctx.modelCatalog,
  });
  app.all('/internal/llm/anthropic/*', anthropicProxy);
  app.all('/internal/llm/opencode-go/*', opencodeGoProxy);

  // Vision-filtered model catalog for workspace-runner (accepts WORKSPACE_TOKEN, HKDF host token, or WORKSPACE_HOST_SECRET)
  const catalogHostToken = deriveInternalHostToken(config.sessionSecret);
  app.get('/internal/llm/catalog', async (c) => {
    const rawToken = extractBearerToken(c.req.header('authorization')) || c.req.header('x-api-key') || '';
    if (!rawToken) return c.json({ error: 'Missing token' }, 401);
    const isHostToken =
      safeEqualToken(rawToken, catalogHostToken) ||
      (Boolean(config.workspaceHostSecret) && safeEqualToken(rawToken, config.workspaceHostSecret));
    const isDeveloper = Boolean(developerToken) && safeEqualToken(rawToken, developerToken);
    if (!isHostToken && !isDeveloper && !db.resolveSessionByWorkspaceToken(rawToken)) {
      return c.json({ error: 'Invalid token' }, 401);
    }
    const force = c.req.query('refresh') === 'true';
    const goState = await ctx.modelCatalog.ensureGoCatalogFresh({ force });
    return c.json({
      anthropic: ctx.modelCatalog.getAnthropicModels(),
      'opencode-go': goState.models,
      // Text-only models: for the developer, which reads code (chat runners use the list above)
      'opencode-go-text': goState.textModels,
      goCatalogSource: goState.catalogSource,
      goFetchedAt: goState.fetchedAt,
    });
  });

  const llmProxy = {
    inFlightStreams: () => anthropicProxy.inFlightStreams() + opencodeGoProxy.inFlightStreams(),
    drain: () => {
      anthropicProxy.drain();
      opencodeGoProxy.drain();
    },
  };

  // Shared Headless Chromium Screenshot Service (authenticated via WORKSPACE_TOKEN)
  app.post('/internal/screenshot', async (c) => {
    const authHeader = c.req.header('authorization') || '';
    const rawToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!rawToken) {
      return c.json({ error: 'Missing workspace token' }, 401);
    }

    const session = db.resolveSessionByWorkspaceToken(rawToken);
    if (!session) {
      return c.json({ error: 'Invalid workspace token' }, 401);
    }

    db.touchSessionActivity(session.id);

    let astroUrl: string;
    let originalBase: string;
    try {
      const ep = await driver.ensureRunning(session);
      astroUrl = ep.astroUrl;
      originalBase = ep.astroBase || '/';
    } catch (err) {
      ignore(err, 'screenshot: workspace not running', { sessionId: session.id }, 'debug');
      return c.json({ error: 'Workspace preview server is not running' }, 503);
    }

    const body = (await readJsonObject(c)) as {
      route?: unknown;
      viewport?: unknown;
      fullPage?: unknown;
      reducedMotion?: unknown;
    };
    const rawRoute = typeof body.route === 'string' ? body.route.trim() : '/';
    const viewport: ScreenshotViewport = body.viewport === 'mobile' ? 'mobile' : 'desktop';
    const fullPage = body.fullPage === true;
    const reducedMotion = body.reducedMotion === 'no-preference' ? 'no-preference' : 'reduce';
    let cleanRoute = rawRoute.startsWith('/') ? rawRoute : `/${rawRoute}`;

    const astroOrigin = new URL(astroUrl);
    const baseSuffix = originalBase === '/' ? '' : originalBase.replace(/\/$/, '');
    if (baseSuffix && (cleanRoute === baseSuffix || cleanRoute.startsWith(`${baseSuffix}/`))) {
      cleanRoute = cleanRoute.slice(baseSuffix.length) || '/';
    }

    // Straight to Astro, whose base carries the draft's preview key
    const sessionPrefix = sessionPreviewBase(session);
    const previewPath = `${sessionPrefix}${baseSuffix}${cleanRoute}`;
    const targetUrl = new URL(previewPath, astroOrigin);
    if (
      targetUrl.origin !== astroOrigin.origin ||
      (targetUrl.pathname !== sessionPrefix && !targetUrl.pathname.startsWith(`${sessionPrefix}/`))
    ) {
      return c.json({ error: 'Invalid route' }, 400);
    }

    try {
      const result = await screenshotService.capture({
        url: targetUrl.toString(),
        viewport,
        fullPage,
        reducedMotion,
      });
      const resHeaders: Record<string, string> = {
        'Content-Type': result.mimeType,
        'X-Screenshot-Width': String(result.width),
        'X-Screenshot-Height': String(result.height),
        'X-Screenshot-Reduced-Motion': result.reducedMotion,
      };
      if (result.pageErrors && result.pageErrors.length > 0) {
        resHeaders['X-Screenshot-Page-Errors'] = encodeURIComponent(JSON.stringify(result.pageErrors));
      }
      return new Response(new Uint8Array(result.data), {
        status: 200,
        headers: resHeaders,
      });
    } catch (err) {
      if (err instanceof ScreenshotBusyError) {
        return c.json({ error: err.message, retryable: true }, 503, { 'Retry-After': '2' });
      }
      ignore(err, 'screenshot capture failed', { sessionId: session.id });
      return c.json(
        { error: err instanceof Error ? err.message : 'Screenshot capture failed' },
        500,
      );
    }
  });

  // Internal hook called by workspace-runner when an edit checkpoint is created
  // Supervisor -> control plane: a session's runner exited without being asked to (crash / OOM).
  // Reconcile immediately instead of waiting for the next health poll, and tell open editors.
  const SessionExitedSchema = z.object({
    sessionId: z.string().min(1),
    code: z.number().nullable().optional(),
    signal: z.string().nullable().optional(),
    oom: z.boolean().optional(),
  });
  const derivedHostToken = deriveInternalHostToken(config.sessionSecret);
  app.post('/internal/workspaces/session-exited', async (c) => {
    const token = extractBearerToken(c.req.header('authorization'));
    const authorized =
      safeEqualToken(token, derivedHostToken) ||
      (config.workspaceHostSecret ? safeEqualToken(token, config.workspaceHostSecret) : false);
    if (!authorized) return c.json({ error: 'Unauthorized' }, 401);
    const parsed = SessionExitedSchema.safeParse(await readJsonObject(c));
    if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
    const { sessionId, code, signal, oom } = parsed.data;
    logger.warn('workspace runner exited unexpectedly', { sessionId, code, signal, oom });
    await driver.reconcileSessions?.().catch((err) =>
      ignore(err, 'session-exited: reconcile failed', { sessionId }),
    );
    if (db.getSession(sessionId)) {
      broadcastToSession(sessionId, {
        type: 'error',
        message: oom
          ? 'Your workspace ran out of memory and stopped. It will restart when you continue editing.'
          : 'Your workspace stopped unexpectedly. It will restart when you continue editing.',
      });
      broadcastToSession(sessionId, { type: 'session_meta_updated' });
    }
    return c.json({ ok: true });
  });

  app.post('/internal/session/diverged', async (c) => {
    const authHeader = c.req.header('authorization') || '';
    const rawToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!rawToken) {
      return c.json({ error: 'Missing workspace token' }, 401);
    }
    const session = db.resolveSessionByWorkspaceToken(rawToken);
    if (!session) {
      return c.json({ error: 'Invalid workspace token' }, 401);
    }
    const body = (await readJsonObject(c)) as {
      changedFilesCount?: unknown;
      changedFiles?: unknown;
    };
    const patch = changedFilesPatch(body);
    if (Object.keys(patch).length > 0) {
      db.updateSession(session.id, patch);
    }
    // The runner sends this after every checkpoint (agent turn, inline edit, undo, sync): back the
    // branch up to the mirror in the background.
    ctx.sessionSafety.noteCheckpoint(session.id);
    const converted = convertAndBroadcastIfRevert(session.id);
    return c.json({ ok: true, converted: Boolean(converted), kind: converted?.kind ?? session.kind });
  });

  // Internal hook called when the initial Optimization Draft pass settles (clears escalation gate)
  app.post('/internal/session/optimization-settled', (c) => {
    const authHeader = c.req.header('authorization') || '';
    const rawToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!rawToken) {
      return c.json({ error: 'Missing workspace token' }, 401);
    }
    const session = db.resolveSessionByWorkspaceToken(rawToken);
    if (!session) {
      return c.json({ error: 'Invalid workspace token' }, 401);
    }
    db.updateSession(session.id, {
      optimize_escalation_allowed: 0,
      active_model_label: null,
    });
    broadcastToSession(session.id, { type: 'session_meta_updated' });
    return c.json({ ok: true });
  });

  const sessionFromWorkspaceToken = (authHeader: string | undefined) => {
    const header = authHeader || '';
    const rawToken = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    return rawToken ? db.resolveSessionByWorkspaceToken(rawToken) : null;
  };

  // Current thread title, read by the runner at the start of each turn so the agent knows it.
  app.get('/internal/session/title', (c) => {
    const session = sessionFromWorkspaceToken(c.req.header('authorization'));
    if (!session) return c.json({ error: 'Invalid workspace token' }, 401);
    return c.json({ title: session.title, titleSource: session.title_source ?? 'auto' });
  });

  // Agent rename (`rename_session` tool).
  app.post('/internal/session/title', async (c) => {
    const session = sessionFromWorkspaceToken(c.req.header('authorization'));
    if (!session) return c.json({ error: 'Invalid workspace token' }, 401);
    const parsed = AgentRenameSessionRequestSchema.safeParse(await readJsonObject(c));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid title' }, 400);
    }
    const { title, userRequested = false } = parsed.data;
    const previousTitle = session.title;
    if (!agentMayRenameSession(session.title_source, userRequested)) {
      return c.json(
        {
          error:
            'The user named this thread themselves. Only rename it if they ask you to, and then pass userRequested: true.',
          currentTitle: previousTitle,
        },
        409,
      );
    }
    if (title !== previousTitle || session.title_source !== 'agent') {
      db.updateSession(session.id, { title, title_source: 'agent' });
      broadcastToSession(session.id, { type: 'session_meta_updated' });
    }
    return c.json({ ok: true, title, previousTitle });
  });

  // Agent latest answer snippet (used to display a 1-line memory preview on saved Browse & Ask cards).
  app.post('/internal/session/summary', async (c) => {
    const session = sessionFromWorkspaceToken(c.req.header('authorization'));
    if (!session) return c.json({ error: 'Invalid workspace token' }, 401);
    const body = (await readJsonObject(c)) as { summary?: unknown };
    const raw = typeof body.summary === 'string' ? body.summary : '';
    const cleaned = raw
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_`#>~]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);
    if (!cleaned) return c.json({ ok: true, ignored: true });
    if (cleaned !== session.last_summary) {
      db.updateSession(session.id, { last_summary: cleaned });
    }
    return c.json({ ok: true });
  });
  // Internal hook called by workspace-runner when its agent finishes a turn: save the transcript
  // (the last few are kept per draft) in the background.
  app.post('/internal/session/turn-ended', (c) => {
    const session = sessionFromWorkspaceToken(c.req.header('authorization'));
    if (!session) return c.json({ error: 'Invalid workspace token' }, 401);
    ctx.sessionSafety.noteTurnEnded(session.id);
    return c.json({ ok: true });
  });

  return { llmProxy };
}
