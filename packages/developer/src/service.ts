/**
 * The developer service: HTTP API for the control plane, wired to the job runner.
 *
 *   GET  /health            -> { ok, protocol, busy, jobId }           (open: carries nothing sensitive)
 *   POST /handshake         -> adopts the developer token when none is set (as the workspaces host does)
 *   POST /jobs              -> 202; 409 while another job runs
 *   POST /jobs/:id/cancel   -> 200 { cancelled }
 *
 * The service holds no secrets. Its one credential is the developer token, a value the control
 * plane derives from its session secret (`deriveDeveloperToken`) and hands over through
 * `HALLEY_DEVELOPER_TOKEN` or the handshake.
 */
import path from 'node:path';
import { Hono } from 'hono';
import {
  DEVELOPER_ATTACHMENT_MAX_BYTES,
  DEVELOPER_ATTACHMENTS_PATH,
  DEVELOPER_CODE_GIT_PATH,
  DEVELOPER_PROTOCOL_VERSION,
  DeveloperHandshakeRequestSchema,
  DeveloperJobRequestSchema,
  WORKSPACE_HOST_PROTOCOL_VERSION,
  type DeveloperEvent,
  type DeveloperHealth,
} from '@halley/shared';
import { extractBearerToken, safeEqualToken } from '@halley/shared/auth';
import { DeveloperAgent } from './agent.js';
import { DEFAULT_COMMANDS, type ProjectCommands } from './commands.js';
import { EventClient } from './events.js';
import { CodeRepo } from './git.js';
import { JobRunner, type AgentLike } from './jobs.js';
import { ignore, logger, recentLogLines } from './log.js';

export interface DeveloperConfig {
  port: number;
  bindHost: string;
  dataDir: string;
  controlPlaneUrl: string;
  /** Empty: adopted from the first `POST /handshake`. */
  token: string;
  buildsDir: string;
  codeGitUrl: string;
  codeBaseBranch: string;
  deployedCommit: string;
  runE2e: boolean;
  commandsFile?: string;
}

function truthy(raw: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test((raw || '').trim());
}

/** Reads the service configuration from the environment (see docs/self-improvement.md). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): DeveloperConfig {
  const dataDir = path.resolve(env.DATA_DIR || '/data/developer');
  const controlPlaneUrl = (env.HALLEY_CONTROL_PLANE_URL || 'http://control-plane:3000').replace(/\/+$/, '');
  return {
    port: Number(env.PORT || 4100) || 4100,
    bindHost: env.HALLEY_DEVELOPER_BIND_HOST || '0.0.0.0',
    dataDir,
    controlPlaneUrl,
    token: (env.HALLEY_DEVELOPER_TOKEN || '').trim(),
    buildsDir: path.resolve(env.HALLEY_BUILDS_DIR || path.join(dataDir, 'builds')),
    codeGitUrl: (env.HALLEY_CODE_GIT_URL || '').trim() || `${controlPlaneUrl}${DEVELOPER_CODE_GIT_PATH}`,
    codeBaseBranch: (env.HALLEY_CODE_BASE_BRANCH || 'main').trim() || 'main',
    deployedCommit: (env.HALLEY_DEPLOYED_COMMIT || env.HALLEY_BUILD_SHA || '').trim(),
    runE2e: truthy(env.HALLEY_DEVELOPER_RUN_E2E),
    commandsFile: (env.HALLEY_DEVELOPER_COMMANDS_FILE || '').trim() || undefined,
  };
}

export interface DeveloperServiceOptions {
  config: DeveloperConfig;
  /** Replaces the project commands (tests use a fixture repository with trivial scripts). */
  commands?: ProjectCommands;
  /** Replaces the model runtime (unit tests). */
  agent?: AgentLike;
  /** Replaces event delivery (unit tests). */
  emit?: (event: DeveloperEvent) => unknown;
  /** Options passed to the event client (retry timing). */
  events?: { maxAttempts?: number; baseDelayMs?: number; maxDelayMs?: number };
  /** Protocol version a built supervisor must report; defaults to this build's own. */
  expectedProtocol?: number;
  turnTimeoutMs?: number;
}

/** A report's screen capture from the control plane, or null (logged) when it cannot be fetched. */
export async function fetchAttachment(controlPlaneUrl: string, token: string, id: string, signal?: AbortSignal): Promise<Buffer | null> {
  try {
    const res = await fetch(`${controlPlaneUrl}${DEVELOPER_ATTACHMENTS_PATH}/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      logger.warn('service: a screen capture could not be fetched; working without it', { id, status: res.status });
      return null;
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > DEVELOPER_ATTACHMENT_MAX_BYTES) {
      logger.warn('service: a screen capture is empty or too large; working without it', { id, bytes: bytes.length });
      return null;
    }
    return bytes;
  } catch (err) {
    ignore(err, 'service: fetching a screen capture failed; working without it', { id });
    return null;
  }
}

export function createDeveloperService(opts: DeveloperServiceOptions) {
  const { config } = opts;
  let token = config.token;
  const getToken = () => token;

  const events = new EventClient({ controlPlaneUrl: config.controlPlaneUrl, getToken, ...(opts.events ?? {}) });
  const repo = new CodeRepo({
    cloneDir: path.join(config.dataDir, 'clone'),
    remoteUrl: config.codeGitUrl,
    baseBranch: config.codeBaseBranch,
    getToken,
  });
  const agent =
    opts.agent ??
    new DeveloperAgent({
      dataDir: config.dataDir,
      controlPlaneUrl: config.controlPlaneUrl,
      getToken,
      turnTimeoutMs: opts.turnTimeoutMs,
    });
  const jobs = new JobRunner({
    dataDir: config.dataDir,
    buildsDir: config.buildsDir,
    repo,
    agent,
    emit: opts.emit ?? ((event) => events.emit(event)),
    fetchAttachment: (id, signal) => fetchAttachment(config.controlPlaneUrl, getToken(), id, signal),
    commands: opts.commands ?? DEFAULT_COMMANDS,
    runE2e: config.runE2e,
    deployedCommit: config.deployedCommit,
    expectedProtocol: opts.expectedProtocol ?? WORKSPACE_HOST_PROTOCOL_VERSION,
  });

  const app = new Hono();

  app.get('/health', (c) => {
    const body: DeveloperHealth = { ok: true, protocol: DEVELOPER_PROTOCOL_VERSION, busy: jobs.busy, jobId: jobs.jobId };
    return c.json(body);
  });

  app.post('/handshake', async (c) => {
    const parsed = DeveloperHandshakeRequestSchema.safeParse(await c.req.json().catch((e) => ignore(e, 'service: handshake body')));
    if (!parsed.success) return c.json({ error: 'Missing developerToken' }, 400);
    const candidate = parsed.data.developerToken.trim();
    if (!token) {
      token = candidate;
      logger.info('service: adopted the developer token from the control plane');
    } else if (!safeEqualToken(candidate, token)) {
      return c.json({ error: 'Unauthorized: developer token mismatch' }, 401);
    }
    return c.json({ ok: true, protocol: DEVELOPER_PROTOCOL_VERSION, busy: jobs.busy, jobId: jobs.jobId });
  });

  app.use('*', async (c, next) => {
    if (c.req.path === '/health' || c.req.path === '/handshake') return next();
    if (!token) return c.json({ error: 'Unauthorized: no developer token yet (handshake first)' }, 401);
    if (!safeEqualToken(extractBearerToken(c.req.header('authorization')), token)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    return next();
  });

  app.post('/jobs', async (c) => {
    const parsed = DeveloperJobRequestSchema.safeParse(await c.req.json().catch((e) => ignore(e, 'service: job body')));
    if (!parsed.success) {
      return c.json({ error: 'Invalid job', issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) }, 400);
    }
    const job = parsed.data;
    if (job.type !== 'rebuild' && !job.report) return c.json({ error: `A ${job.type} job needs a report` }, 400);
    if ((job.type === 'triage' || job.type === 'work' || job.type === 'repair') && !job.models) {
      return c.json({ error: `A ${job.type} job needs models` }, 400);
    }
    if ((job.type === 'repair' || job.type === 'checks') && !job.change?.branch) {
      return c.json({ error: `A ${job.type} job needs change.branch` }, 400);
    }
    const result = jobs.submit(job);
    if (result === 'busy') return c.json({ error: 'Busy with another job', jobId: jobs.jobId }, 409);
    return c.json({ ok: true, jobId: job.id, duplicate: result === 'duplicate' }, 202);
  });

  // Recent log lines (credentials blanked), for the admin's log download in Halley
  app.get('/logs', (c) => c.json({ lines: recentLogLines() }));

  app.post('/jobs/:id/cancel', (c) => {
    const id = c.req.param('id');
    const cancelled = jobs.cancel(id);
    return c.json({ ok: true, cancelled }, cancelled ? 200 : 404);
  });

  return {
    app,
    jobs,
    repo,
    events,
    /** Startup housekeeping: report a job cut off by a restart, clean the clone and builds dir. */
    recover: () => jobs.recover(),
    /** Stops the running job, then delivery of pending events (one last attempt each). */
    async stop(): Promise<void> {
      await jobs.stop();
      events.stop();
      await events.flush();
    },
    setToken(next: string) {
      token = next;
    },
  };
}
