import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HALLEY_MARK_HEADER, parseModelRef, type ChatServerMessage, type PublishProgressPayload, type UserDto } from '@halley/shared';
import { practiceMiddleware, setPracticeClock } from './help/practice.js';
import { REAL_STOP_EXIT_CODE, rememberRealStop, setRealStopHandler, waitOutRealStop } from './help/real-stop.js';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { WebSocket, WebSocketServer } from 'ws';
import { AuthService } from './auth/google.js';
import { ConfigError, loadConfig, resolveLiveSiteUrl, resolveLogDir, retiredSettingsWarnings, type HalleyConfig } from './config.js';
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
import { WorkspaceHostDriver } from './drivers/workspace-host-driver.js';
import { GitHubService } from './github/client.js';
import { GoogleResourceService } from './google-resources.js';
import { flushLogsSync, ignore, isLogLevelEnabled, log, logger, startLogFiles, writeOwnCrashNote } from './log.js';
import {
  REQUEST_ID_HEADER,
  SERVER_TIME_HEADER,
  inFlightRequestIds,
  markRequestFinished,
  markRequestStarted,
  resolveRequestId,
  runWithContext,
} from './request-context.js';
import { createRunnerClient } from './runner-client.js';
import { startSessionReaper } from './reaper.js';
import { OptimizeService } from './routes/optimize.js';
import { PublishService } from './routes/publish.js';
import { ScreenshotBusyError, ScreenshotService } from './screenshot-service.js';
import { register as registerHealth } from './routes/health.js';
import { register as registerInternal } from './routes/internal.js';
import { register as registerAuth } from './routes/auth.js';
import { register as registerSessions } from './routes/sessions.js';
import { register as registerWorkspace } from './routes/workspace.js';
import { register as registerReview } from './routes/review.js';
import { register as registerActions } from './routes/session-actions.js';
import { register as registerAdmin } from './routes/admin.js';
import { register as registerEmail } from './routes/email.js';
import { register as registerHelp } from './routes/help.js';
import { HelpService } from './help/service.js';
import { activeListens, debugFor, watchFor } from './help/watch.js';
import { EmailService } from './email/service.js';
import { register as registerStatic } from './static.js';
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
  setPracticeClock(() => clock.now());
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

  const mirror = customDriver ? null : new ControlPlaneMirror(config, github, { clock });
  const hostDriver = customDriver
    ? null
    : new WorkspaceHostDriver(config, db, github, {
        clock,
        fetch: deps.fetch,
        modelCatalog,
        modelConfigStore,
        mirror: mirror!,
      });
  const driver: WorkspaceDriver = customDriver ?? hostDriver!;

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

  const sessionSafety = new SessionSafetyService({ db, driver, clock });

  const app = new Hono<Env>();

  // Halley Help's practice switch: while an admin rehearses "the server answers 502" or "the server
  // hangs", this answers like a broken box in front of Halley (without Halley's mark)
  app.use('*', practiceMiddleware());

  // Correlation id + access log. The id lives in AsyncLocalStorage, so every log line written while
  // handling the request (and every supervisor/runner call it makes) carries it automatically.
  app.use('*', async (c, next) => {
    const requestId = resolveRequestId(c.req.header('x-request-id'));
    const startedAt = performance.now();
    c.header(REQUEST_ID_HEADER, requestId);
    // Halley's mark: a page without it (a router's or NAS's error page) counts as Halley being down
    c.header(HALLEY_MARK_HEADER, '1');
    // Server clock in ms: the device's flight recorder lines its clock up with ours (Halley Help)
    c.header(SERVER_TIME_HEADER, String(Date.now()));
    markRequestStarted(requestId);
    // Halley Help listening closer: a watched device's request ids, or a person or draft an admin
    // asked to listen to, are logged at debug level (the person is only looked up while one is on)
    const now = clock.now();
    const listening = activeListens(now).length > 0;
    const debug =
      Boolean(watchFor(requestId, now)) ||
      (listening &&
        debugFor({ email: auth.getUserFromContext(c)?.email ?? null, sessionId: /^\/api\/sessions\/([^/]+)/.exec(c.req.path)?.[1] ?? c.req.query('session') ?? null }, now));
    try {
      await runWithContext({ requestId, ...(debug ? { debug: true } : {}) }, () => next());
    } finally {
      markRequestFinished(requestId);
    }
    if (!c.res.headers.has(REQUEST_ID_HEADER) || !c.res.headers.has(HALLEY_MARK_HEADER)) {
      try {
        c.res.headers.set(REQUEST_ID_HEADER, requestId);
        c.res.headers.set(HALLEY_MARK_HEADER, '1');
      } catch (err) {
        // Immutable headers (a Response passed through from fetch): copy instead
        ignore(err, 'access log: response headers immutable; cloning response', {}, 'debug');
        c.res = new Response(c.res.body, c.res);
        c.res.headers.set(REQUEST_ID_HEADER, requestId);
        c.res.headers.set(HALLEY_MARK_HEADER, '1');
      }
    }
    const p = c.req.path;
    // Preview assets, static files and health probes are high-volume: debug only
    const level =
      (p.startsWith('/api/') && !p.startsWith('/api/health')) || p.startsWith('/internal/') ? 'info' : 'debug';
    if (isLogLevelEnabled(level) || debug) {
      // The user id (never a name) lets Halley Help show a helper the failures a person ran into
      const userId = (c.get('user') as { id?: string } | undefined)?.id;
      // A stable code on access lines too (fix round 1: the issue's evidence table had an empty code column)
      const fields = { code: 'HTTP_REQUEST', requestId, method: c.req.method, path: p, status: c.res.status, durationMs: Math.round((performance.now() - startedAt) * 10) / 10, ...(userId ? { userId } : {}) };
      runWithContext({ requestId, ...(debug ? { debug: true } : {}) }, () => log(level, 'http request', fields));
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
  // Halley Help's intake carries the device's evidence (a frozen case and recent events): 8 MB
  const helpBodyLimit = bodyLimit({ maxSize: Math.max(config.apiBodyLimitBytes, 8 * 1024 * 1024), onError: payloadTooLarge });
  app.use('/api/*', (c, next) =>
    c.req.path.endsWith('/uploads')
      ? uploadBodyLimit(c, next)
      : c.req.path.startsWith('/api/help/cases')
        ? helpBodyLimit(c, next)
        : apiBodyLimit(c, next),
  );
  app.use('/internal/session/*', apiBodyLimit);
  app.use('/internal/workspaces/*', apiBodyLimit);
  app.use('/internal/screenshot', apiBodyLimit);
  app.use('/internal/llm/*', llmBodyLimit);

  app.onError((err, c) => {
    logger.error('unhandled error in request handler', { code: 'CP_REQUEST_HANDLER_FAILED', method: c.req.method, path: c.req.path, err });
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
  // Halley Help: case intake (file first, then the database), lenses and allowances
  const help = new HelpService(ctx);
  ctx.help = help;
  void help.recover().catch((err) => logger.error('help: recovering case files failed', { code: 'HELP_RECOVER_FAILED', err }));
  // GitHub: the outbox, the tracker, auto-send, still happening, retention (a poll: no webhooks)
  if (deps.helpLoop !== false) help.issues.start();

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
  registerHelp(app, ctx, help);
  const { previewProxy } = registerStatic(app, ctx);
  const { handleWsUpgrade } = registerWs(app, ctx, { previewProxy, resumePendingRevert });

  /** Stops control-plane-owned background timers (the armed-run reconcile loop). Idempotent. */
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    email.stop();
    help.close();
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
    email,
    help,
    handleWsUpgrade,
    hasActiveConnections: (sessionId: string) => (browserWsBySession.get(sessionId)?.size ?? 0) > 0,
    dispose,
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
  const startedAt = Date.now();
  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled promise rejection', { code: 'CP_UNHANDLED_REJECTION', err: reason });
  });
  process.on('uncaughtException', (err, origin) => {
    logger.error('uncaught exception; exiting', { code: 'CP_UNCAUGHT_EXCEPTION', origin, err });
    // Last gasp: the log files and a crash note are written synchronously before anything else
    writeOwnCrashNote({ exitCode: 1, inFlightRequestIds: inFlightRequestIds(), uptimeMs: Date.now() - startedAt });
    try {
      fatalDb?.close();
    } catch (closeErr) {
      logger.error('closing database after uncaught exception failed', { code: 'CP_DB_CLOSE_FAILED', err: closeErr });
      flushLogsSync();
    }
    process.exit(1);
  });

  // Whatever ends the process, queued log lines reach the files first
  process.on('exit', () => flushLogsSync());

  const config = loadConfig();
  const restarts = startLogFiles(resolveLogDir(config), config.logRetention);
  for (const warning of retiredSettingsWarnings(process.env)) logger.warn(warning);
  logger.info('control plane starting', {
    code: 'CP_START',
    logDir: resolveLogDir(config),
    starts: restarts?.count ?? null,
    startsSince: restarts?.since ?? null,
  });
  // Halley Help's real stop (decision 29): when one is on, wait it out before anything listens
  await waitOutRealStop(config.dataDir);
  // The process-level timers below (shutdown grace, startup reconcile retry) share the clock
  // the control plane runs on.
  const clock: Clock = realClock;
  const cp = createControlPlane(config, undefined, undefined, { clock });
  fatalDb = cp.db;
  // Back after a real stop: its window is practice (cases left on phones meanwhile are rehearsals)
  rememberRealStop(config.dataDir);
  const stopReaper = startSessionReaper(config, cp.db, cp.driver, {
    clock,
    hasActiveConnections: cp.hasActiveConnections,
    extraPasses: [
      { name: 'manual-merge reconcile', run: () => cp.publishService.reconcileManualMerges() },
    ],
  });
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
  const shutdown = (signal: string, exitCode = 0) => {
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
        ]);
      })
      .finally(() => {
        cp.db.close();
        flushLogsSync();
        process.exit(exitCode);
      });
  };
  // The real stop: Help's evidence is written, then a clean shutdown with the code that says "start me
  // again" (whatever runs Halley does; the new process waits out the stop before it listens)
  setRealStopHandler(() => {
    void cp.help
      .flushEvidence()
      .catch((err) => ignore(err, 'help: evidence could not be flushed before the real stop'))
      .finally(() => shutdown('practice-real-stop', REAL_STOP_EXIT_CODE));
  });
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
