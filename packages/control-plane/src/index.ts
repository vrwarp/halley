import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseModelRef, type ChatServerMessage, type PublishProgressPayload, type UserDto } from '@halley/shared';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { WebSocket, WebSocketServer } from 'ws';
import { AuthService } from './auth/google.js';
import { ConfigError, loadConfig, resolveLiveSiteUrl, type HalleyConfig } from './config.js';
import { realClock, type Clock, type ControlPlaneDeps } from './clock.js';
import { ModelCatalogService, RuntimeModelConfigStore } from './proxy/model-catalog.js';
import {
  canPublishSession,
  canSteerSession,
  canViewSession,
  ControlPlaneDb,
  isContributorUser,
  isProposalLockedForUser,
} from './db.js';
import { type WorkspaceDriver } from './drivers/workspace-driver.js';
import { ControlPlaneMirror } from './drivers/control-plane-mirror.js';
import { RoutingWorkspaceDriver } from './drivers/routing-driver.js';
import { WorkspaceHostDriver } from './drivers/workspace-host-driver.js';
import { GitHubService } from './github/client.js';
import { GoogleResourceService } from './google-resources.js';
import { ignore, isLogLevelEnabled, log, logger } from './log.js';
import { REQUEST_ID_HEADER, resolveRequestId, runWithContext } from './request-context.js';
import { createRunnerClient } from './runner-client.js';
import { startSessionReaper } from './reaper.js';
import { OptimizeService } from './routes/optimize.js';
import { PublishService } from './routes/publish.js';
import { ScreenshotBusyError, ScreenshotService } from './screenshot-service.js';
import { apiOriginGuard } from './origin-guard.js';
import { register as registerHealth } from './routes/health.js';
import { register as registerInternal } from './routes/internal.js';
import { register as registerAuth } from './routes/auth.js';
import { register as registerSessions } from './routes/sessions.js';
import { register as registerWorkspace } from './routes/workspace.js';
import { register as registerReview } from './routes/review.js';
import { register as registerActions } from './routes/session-actions.js';
import { register as registerAdmin } from './routes/admin.js';
import { register as registerEmail } from './routes/email.js';
import { register as registerImprovements } from './routes/improvements.js';
import { ImprovementsService } from './improvements/service.js';
import { EmailService } from './email/service.js';
import { register as registerStatic } from './static.js';
import { register as registerMoves, runMoveDrill } from './routes/moves.js';
import { register as registerNextStatic } from './next-static.js';
import { register as registerWs } from './ws-bridge.js';
import { type ControlPlaneContext, type Env } from './control-plane-context.js';
import { PublishSnapshotService } from './publish-snapshots.js';
import { SessionSafetyService } from './session-safety.js';

export function createControlPlane(
  config: HalleyConfig,
  customDriver?: WorkspaceDriver,
  customScreenshotService?: ScreenshotService,
  deps: ControlPlaneDeps = {},
) {
  const clock = deps.clock ?? realClock;
  const randomUUID = deps.randomUUID ?? (() => crypto.randomUUID());
  const nowIso = () => new Date(clock.now()).toISOString();
  // Every workspace-runner call in this module goes through the injected transport
  const { runnerFetch } = createRunnerClient(deps.fetch, clock);
  const db =
    deps.db ??
    new ControlPlaneDb(path.join(config.dataDir, 'control-plane.sqlite'), config, { clock, randomUUID });
  const modelCatalog = new ModelCatalogService(config, { clock, fetch: deps.fetch });
  const modelConfigStore = new RuntimeModelConfigStore(config, db, clock);
  // Fail loudly at startup if any configured model is known to be text-only (vision required everywhere)
  const initialActiveModels = modelConfigStore.getActive();
  for (const [label, rawId] of [
    ['HALLEY_MODEL_ID', initialActiveModels.modelId],
    ['HALLEY_CONFLICT_MODEL', initialActiveModels.conflictModelId],
    ['HALLEY_ESCALATION_MODEL', initialActiveModels.escalationModelId],
  ] as const) {
    const ref = parseModelRef(rawId, initialActiveModels.modelProvider);
    if (modelCatalog.isKnownTextOnly(ref)) {
      throw new ConfigError(
        `Invalid ${label}=${JSON.stringify(rawId)}: text-only models are not supported in Halley (vision input is required).`,
      );
    }
  }
  const auth = deps.auth ?? new AuthService(config, db, { clock, fetch: deps.fetch });
  const github = deps.github ?? new GitHubService(config, undefined, { clock, fetch: deps.fetch });

  // With HALLEY_IMPROVEMENTS=full there are two workspaces hosts (normal and canary) behind one
  // routing driver; they share the control plane's mirror. Otherwise: the single driver, as always.
  const twoHosts = !customDriver && config.improvementsLevel === 'full';
  const mirror = customDriver ? null : new ControlPlaneMirror(config, github, { clock });
  const hostDriverDeps = { clock, fetch: deps.fetch, modelCatalog, modelConfigStore };
  const hostDriver = customDriver
    ? null
    : new WorkspaceHostDriver(config, db, github, {
        ...hostDriverDeps,
        mirror: mirror!,
        ...(twoHosts ? { side: 'normal' as const } : {}),
      });
  const routingDriver =
    twoHosts && hostDriver
      ? new RoutingWorkspaceDriver(
          hostDriver,
          new WorkspaceHostDriver(config, db, github, {
            ...hostDriverDeps,
            mirror: mirror!,
            side: 'improved',
            // Remote canary host, or (empty) a second local supervisor with its own data directory
            hostUrl: config.canaryWorkspaceHostUrl,
            localWorkspacesDir: path.join(config.dataDir, 'canary'),
            // The local canary runs the launcher, which starts the developer's latest build and
            // falls back to this image's own supervisor
            supervisorEntry:
              deps.canarySupervisorEntry ??
              path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../workspace-runner/dist/canary-launcher.js'),
            localSupervisorEnv: { HALLEY_BUILDS_DIR: config.buildsDir },
          }),
          db,
          { clock },
        )
      : null;
  const driver: WorkspaceDriver = customDriver ?? routingDriver ?? hostDriver!;

  const browserWsBySession = new Map<string, Set<WebSocket>>();

  const broadcastToSession = (sessionId: string, msg: ChatServerMessage) => {
    const clients = browserWsBySession.get(sessionId);
    if (!clients) return;
    const json = JSON.stringify(msg);
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(json);
    }
  };

  driver.setBootProgressListener?.((sessionId, progress) => {
    broadcastToSession(sessionId, { type: 'boot_progress', progress });
  });

  const enrichSessionDto = (
    s: import('./db.js').SessionRecord,
    user: UserDto,
    commentSummary?: { count: number; lastComment: import('@halley/shared').ProposalLastCommentDto | null },
  ) => {
    const summary = commentSummary ?? db.getProposalCommentSummary(s.id);
    return {
      ...db.toSessionDto(s, user, {
        browseRetentionDays: config.browseRetentionDays,
        browseExpiringWarningDays: config.browseExpiringWarningDays,
      }),
      proposalCommentCount: summary.count,
      proposalLastComment: summary.lastComment,
      liveSiteUrl: resolveLiveSiteUrl(config),
      deployRerunAvailable: Boolean(config.actionsGithubToken),
      astroReady: driver.isSessionAstroReady
        ? driver.isSessionAstroReady(s.id)
        : Boolean(s.astro_url && s.status === 'running'),
      bootProgress: driver.getBootProgress?.(s.id) ?? null,
      // An improved draft whose workspace did not start because the improved version is down
      ...(routingDriver?.canContinueOnNormal(s.id) ? { canContinueOnNormal: true } : {}),
    };
  };

  const convertAndBroadcastIfRevert = (sessionId: string) => {
    const converted = db.convertRevertSession(sessionId);
    if (converted) {
      broadcastToSession(sessionId, { type: 'session_meta_updated' });
    }
    return converted;
  };

  const publishService = new PublishService(
    config,
    db,
    driver,
    github,
    (sessionId, payload: PublishProgressPayload) => {
      broadcastToSession(sessionId, { type: 'publish_state', payload });
    },
    (sessionId) => {
      broadcastToSession(sessionId, { type: 'session_meta_updated' });
    },
    undefined,
    { clock, randomUUID, fetch: deps.fetch },
  );
  publishService.resumeIncompletePublishes();
  // Re-armed only after a pass settles, so a slow GitHub never stacks overlapping passes.
  let reconcileTimer: ReturnType<typeof clock.setTimeout> | null = null;
  let disposed = false;
  const scheduleArmedRunReconcile = () => {
    if (disposed) return;
    reconcileTimer = clock.setTimeout(() => {
      void publishService
        .reconcileArmedRuns()
        .catch((err) => ignore(err, 'publish: armed-run reconcile pass failed'))
        .finally(scheduleArmedRunReconcile);
    }, 5 * 60_000);
  };
  scheduleArmedRunReconcile();

  const optimizeService = new OptimizeService(
    config,
    db,
    driver,
    enrichSessionDto,
    (sessionId) => {
      broadcastToSession(sessionId, { type: 'session_meta_updated' });
    },
    (userId) => {
      // Indexed per-owner lookup, and only sessions with an open browser socket get a frame
      const spend = db.getSpendStatus(userId);
      for (const sessionId of db.listSessionIdsByOwner(userId)) {
        if (browserWsBySession.get(sessionId)?.size) {
          broadcastToSession(sessionId, { type: 'spend_status', ...spend });
        }
      }
    },
    { fetch: deps.fetch, randomUUID, clock, github, modelCatalog, modelConfigStore },
  );

  const screenshotService =
    customScreenshotService ??
    new ScreenshotService({
      idleTimeoutMs: config.browserIdleTimeoutMs,
      clock,
    });

  const publishSnapshots = new PublishSnapshotService({
    config,
    db,
    driver,
    screenshotService,
    runnerFetch,
    clock,
  });
  publishService.setPublishSnapshots(publishSnapshots);

  const sessionSafety = new SessionSafetyService({ db, driver, runnerFetch, clock });

  const app = new Hono<Env>();

  // Correlation id + access log. The id lives in AsyncLocalStorage, so every log line written while
  // handling the request (and every supervisor/runner call it makes) carries it automatically.
  app.use('*', async (c, next) => {
    const requestId = resolveRequestId(c.req.header('x-request-id'));
    const startedAt = performance.now();
    c.header(REQUEST_ID_HEADER, requestId);
    await runWithContext({ requestId }, () => next());
    if (!c.res.headers.has(REQUEST_ID_HEADER)) {
      try {
        c.res.headers.set(REQUEST_ID_HEADER, requestId);
      } catch (err) {
        // Immutable headers (a Response passed through from fetch): copy instead
        ignore(err, 'access log: response headers immutable; cloning response', {}, 'debug');
        c.res = new Response(c.res.body, c.res);
        c.res.headers.set(REQUEST_ID_HEADER, requestId);
      }
    }
    const p = c.req.path;
    // Preview assets, static files and health probes are high-volume: debug only
    const level =
      (p.startsWith('/api/') && !p.startsWith('/api/health')) || p.startsWith('/internal/') ? 'info' : 'debug';
    if (isLogLevelEnabled(level)) {
      log(level, 'http request', {
        requestId,
        method: c.req.method,
        path: p,
        status: c.res.status,
        durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
      });
    }
  });

  // Request body caps: JSON APIs 1 MB by default; uploads get their own cap (matches the runner).
  const payloadTooLarge = (c: import('hono').Context) => c.json({ error: 'Request body is too large' }, 413);
  const apiBodyLimit = bodyLimit({ maxSize: config.apiBodyLimitBytes, onError: payloadTooLarge });
  const uploadBodyLimit = bodyLimit({ maxSize: config.uploadBodyLimitBytes, onError: payloadTooLarge });
  const llmBodyLimit = bodyLimit({
    maxSize: Math.max(config.uploadBodyLimitBytes, 32 * 1024 * 1024),
    onError: payloadTooLarge,
  });
  // The preview's inline-edit writes (photos included) share the upload cap; the runner applies its own.
  const isUploadPath = (p: string) => p.endsWith('/uploads') || /^\/api\/sessions\/[^/]+\/editor\//.test(p);
  // The API refuses sandboxed pages (`Origin: null`, the preview) and other sites' writes
  app.use('/api/*', apiOriginGuard(config.publicUrl));
  app.use('/api/*', (c, next) => (isUploadPath(c.req.path) ? uploadBodyLimit(c, next) : apiBodyLimit(c, next)));
  app.use('/internal/session/*', apiBodyLimit);
  app.use('/internal/workspaces/*', apiBodyLimit);
  app.use('/internal/screenshot', apiBodyLimit);
  app.use('/internal/developer/*', apiBodyLimit);
  app.use('/internal/llm/*', llmBodyLimit);

  app.onError((err, c) => {
    logger.error('unhandled error in request handler', { method: c.req.method, path: c.req.path, err });
    if (err instanceof ScreenshotBusyError) {
      return c.json({ error: err.message, retryable: true }, 503);
    }
    return c.json(
      { error: err instanceof Error ? err.message : 'Internal server error' },
      500,
    );
  });

  const browserWsUserBySocket = new WeakMap<WebSocket, string>();
  const evictUserInaccessibleSockets = (userId: string) => {
    const freshUser = db.getUserById(userId);
    for (const [sessionId, sockets] of browserWsBySession.entries()) {
      const s = db.getSession(sessionId);
      const canStillView = Boolean(freshUser && s && canViewSession(s, freshUser));
      for (const ws of Array.from(sockets)) {
        if (browserWsUserBySocket.get(ws) !== userId) continue;
        if (!canStillView) {
          try {
            ws.close(4403, 'Access changed');
          } catch (err) {
            ignore(err, 'evictUserInaccessibleSockets: closing ws failed', { sessionId, userId }, 'debug');
          }
          sockets.delete(ws);
        } else if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'session_meta_updated' }));
        }
      }
      if (sockets.size === 0) browserWsBySession.delete(sessionId);
    }
  };

  const requireSessionEdit = async (c: import('hono').Context<Env>) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return { error: 'Not found', status: 404 as const };
    if (s.kind === 'browse') {
      return { error: 'Browse & Ask session is read-only. Start an edit first.', status: 403 as const };
    }
    if (s.status === 'published' || s.status === 'merged') {
      return { error: 'This edit has already been merged or published', status: 409 as const };
    }
    if (isProposalLockedForUser(s, user)) {
      return { error: 'Withdraw your proposal to make more edits.', status: 409 as const };
    }
    if (!canSteerSession(s, user)) {
      return { error: 'Read-only: only the owner or a staff editor can edit this session', status: 403 as const };
    }
    return { session: s, user };
  };

  const requireSessionPublish = async (c: import('hono').Context<Env>) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return { error: 'Not found', status: 404 as const };
    if (s.kind === 'browse') {
      return { error: 'Browse & Ask session is read-only. Start an edit first.', status: 403 as const };
    }
    if (s.status === 'published' || s.status === 'merged') {
      return { error: 'This edit has already been merged or published', status: 409 as const };
    }
    if (isContributorUser(user)) {
      return { error: 'Contributors cannot publish directly. Submit your proposal for review.', status: 403 as const };
    }
    if (!canPublishSession(s, user)) {
      // Regular editor racing against a contributor who just withdrew their submitted proposal
      if (
        s.owner_user_id !== user.id &&
        s.owner_role === 'contributor' &&
        Boolean(s.proposal_submitted_at) &&
        (s.proposal_status ?? 'none') !== 'submitted'
      ) {
        return { error: 'This proposal is not currently submitted for review.', status: 409 as const };
      }
      return { error: 'Only an editor or staff editor can publish this session', status: 403 as const };
    }
    return { session: s, user };
  };

  const requireSessionPublishOrEdit = async (c: import('hono').Context<Env>) => {
    const editCheck = await requireSessionEdit(c);
    if (editCheck.error === undefined) return editCheck;
    if (editCheck.status === 404 || editCheck.status === 409) return editCheck;
    return requireSessionPublish(c);
  };

  const dismissedMergeReviews = new Map<string, string>();
  const recordDismissedMergeReview = (sessionId: string, newBaseSha: string) => {
    dismissedMergeReviews.delete(sessionId);
    dismissedMergeReviews.set(sessionId, newBaseSha || '*');
    if (dismissedMergeReviews.size > 500) {
      const oldest = dismissedMergeReviews.keys().next().value;
      if (oldest) dismissedMergeReviews.delete(oldest);
    }
  };

  const googleResources = new GoogleResourceService({
    clock,
    fetch: deps.fetch,
    maxDownloadBytes: config.uploadBodyLimitBytes,
  });

  const ctx: ControlPlaneContext = {
    config,
    deps,
    clock,
    randomUUID,
    nowIso,
    runnerFetch,
    db,
    auth,
    github,
    hostDriver,
    routingDriver,
    driver,
    sessionSafety,
    browserWsBySession,
    browserWsUserBySocket,
    evictUserInaccessibleSockets,
    broadcastToSession,
    enrichSessionDto,
    convertAndBroadcastIfRevert,
    publishService,
    optimizeService,
    screenshotService,
    publishSnapshots,
    googleResources,
    modelCatalog,
    modelConfigStore,
    requireSessionEdit,
    requireSessionPublish,
    requireSessionPublishOrEdit,
    dismissedMergeReviews,
    recordDismissedMergeReview,
  };

  const email = new EmailService(ctx, { driver: deps.mailDriver ?? null, turnPollMs: deps.emailTurnPollMs });
  ctx.email = email;
  // Self-improvement: nothing is built at `off` (its routes then answer 404)
  const improvements = config.improvementsLevel === 'off' ? null : new ImprovementsService(ctx, deps.improvements);
  if (improvements) ctx.improvements = improvements;

  // Route modules, registered in the original order (Hono matches in registration order)
  registerHealth(app, ctx);
  const { llmProxy } = registerInternal(app, ctx);
  registerAuth(app, ctx);
  const { resumePendingRevert } = registerSessions(app, ctx);
  registerWorkspace(app, ctx);
  registerReview(app, ctx);
  registerActions(app, ctx);
  registerAdmin(app, ctx);
  registerEmail(app, ctx, email);
  registerImprovements(app, ctx, improvements);
  const { moves } = registerMoves(app, ctx);
  // Before the root static files: /next/ and the landing redirects answer first
  registerNextStatic(app, ctx);
  registerStatic(app, ctx);
  const { handleWsUpgrade } = registerWs(app, ctx, { resumePendingRevert });

  /** Stops control-plane-owned background timers (the armed-run reconcile loop). Idempotent. */
  let improvementsStopped: Promise<void> = Promise.resolve();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    email.stop();
    // The local developer service is a child process: `whenDisposed` lets the shutdown wait for it
    if (improvements) improvementsStopped = improvements.stop().catch((err) => ignore(err, 'improvements: stopping failed'));
    sessionSafety.dispose();
    clock.clearTimeout(reconcileTimer);
    reconcileTimer = null;
    // Publish CI/deploy poll loops stop at their next step; their runs resume after restart
    publishService.shutdown();
  };

  /**
   * Last step before the database closes on shutdown: records spend for LLM streams still in
   * flight (and aborts their upstream calls) so no usage is lost to a closed SQLite handle.
   */
  const drainInFlight = () => {
    llmProxy.drain();
  };

  return {
    app,
    db,
    driver,
    auth,
    github,
    publishService,
    screenshotService,
    sessionSafety,
    routingDriver,
    email,
    improvements,
    moves,
    /** The move drill for the improvements orchestrator: `{ ok, steps: [{ name, ok, detail }] }`. */
    runMoveDrill: () => runMoveDrill(ctx),
    handleWsUpgrade,
    hasActiveConnections: (sessionId: string) => (browserWsBySession.get(sessionId)?.size ?? 0) > 0,
    dispose,
    /** Resolves once what `dispose` stops asynchronously (the local developer service) has stopped. */
    whenDisposed: () => improvementsStopped,
    drainInFlight,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const preExistingEnv = { ...process.env };
  for (const envFile of ['.env.local', '.env', '../../.env.local', '../../.env']) {
    try {
      process.loadEnvFile(envFile);
    } catch (err) {
      // A missing env file is normal; anything else (unreadable, malformed) deserves a warning
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        ignore(err, 'loading env file failed', { envFile });
      }
    }
  }
  Object.assign(process.env, preExistingEnv);

  // Last-resort handlers. A stray rejection is logged and survived; an uncaught exception leaves
  // the process in an unknown state, so log it, close SQLite cleanly and exit(1) so the container
  // restart policy brings up a fresh process.
  let fatalDb: ControlPlaneDb | null = null;
  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled promise rejection', { err: reason });
  });
  process.on('uncaughtException', (err, origin) => {
    logger.error('uncaught exception; exiting', { origin, err });
    try {
      fatalDb?.close();
    } catch (closeErr) {
      logger.error('closing database after uncaught exception failed', { err: closeErr });
    }
    process.exit(1);
  });

  const config = loadConfig();
  // The process-level timers below (shutdown grace, startup reconcile retry) share the clock
  // the control plane runs on.
  const clock: Clock = realClock;
  const cp = createControlPlane(config, undefined, undefined, { clock });
  fatalDb = cp.db;
  const stopReaper = startSessionReaper(config, cp.db, cp.driver, {
    clock,
    hasActiveConnections: cp.hasActiveConnections,
    extraPasses: [
      { name: 'manual-merge reconcile', run: () => cp.publishService.reconcileManualMerges() },
      ...(cp.improvements ? [{ name: 'improvements maintenance', run: () => cp.improvements!.maintenancePass() }] : []),
    ],
  });
  cp.improvements?.start();
  void fs
    .mkdir(path.join(config.dataDir, 'backups'), { recursive: true })
    .catch((err) => ignore(err, 'creating backups directory failed', { dataDir: config.dataDir }));

  const server = serve({
    fetch: cp.app.fetch,
    port: config.port,
    hostname: '0.0.0.0',
    createServer,
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    cp.handleWsUpgrade(req, socket, head, wss);
  });

  let shuttingDown = false;
  const SHUTDOWN_GRACE_MS = 10_000;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutting down: draining in-flight requests', { signal, graceMs: SHUTDOWN_GRACE_MS });
    stopReaper();
    cp.dispose();
    // Stop accepting new connections/upgrades; let in-flight HTTP requests finish within the grace.
    for (const client of wss.clients) client.close(1012, 'Server restarting');
    wss.close();
    const drained = new Promise<void>((resolve) => server.close(() => resolve()));
    const httpServer = server as unknown as { closeIdleConnections?: () => void; closeAllConnections?: () => void };
    httpServer.closeIdleConnections?.();
    const grace = new Promise<'timeout'>((resolve) => clock.setTimeout(() => resolve('timeout'), SHUTDOWN_GRACE_MS));
    void Promise.race([drained.then(() => 'drained' as const), grace])
      .then((outcome) => {
        if (outcome === 'timeout') {
          logger.warn('shutdown grace elapsed; closing remaining connections');
          httpServer.closeAllConnections?.();
        }
        cp.drainInFlight();
        return Promise.allSettled([
          Promise.resolve(cp.driver.stopWarmPool?.()),
          Promise.resolve(cp.driver.close?.()),
          cp.screenshotService.close(),
          // Not before its child has gone: a developer left behind would keep building
          cp.whenDisposed(),
        ]);
      })
      .finally(() => {
        cp.db.close();
        process.exit(0);
      });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  // Opt-in orphan containment for local / test launches (Docker's tini never goes away): if whatever
  // started us dies, shut down cleanly, which also stops the local supervisor and its sessions.
  if (process.env.HALLEY_EXIT_WITH_PARENT === '1') {
    const originalPpid = process.ppid;
    const checkParent = () => {
      if (process.ppid !== originalPpid) {
        logger.warn('control plane: parent process died; shutting down');
        shutdown('parent-exit');
        return;
      }
      realClock.setTimeout(checkParent, 2_000); // realClock timers are unref'd
    };
    realClock.setTimeout(checkParent, 2_000);
  }

  console.log(`[halley-control-plane] listening on http://0.0.0.0:${config.port} (repo=${config.repo})`);
  if (cp.driver.runDoctorChecks) {
    void (async () => {
      try {
        const report = await cp.driver.runDoctorChecks!();
        for (const w of report.warnings) console.warn(`[halley-doctor] WARN: ${w}`);
        for (const e of report.errors) console.error(`[halley-doctor] ERROR: ${e}`);
        if (!report.ok && cp.driver.reconcileSessions) {
          // Workspaces container may still be finishing entrypoint/startup; retry reconciliation briefly
          for (let attempt = 0; attempt < 15 && !shuttingDown; attempt++) {
            await clock.sleep(2_000);
            try {
              await cp.driver.reconcileSessions();
              break;
            } catch (err) {
              ignore(err, 'startup reconcile: workspaces still starting', { attempt }, 'debug');
            }
          }
        }
      } catch (err) {
        ignore(err, 'startup doctor checks failed');
      }
    })();
  }
  cp.driver.startWarmPool?.();
  cp.email.start();
}
