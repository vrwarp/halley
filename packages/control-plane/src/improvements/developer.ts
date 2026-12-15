/**
 * The control plane's side of the developer service: an HTTP client for its job API
 * (docs/self-improvement.md, "Contracts") and, in local mode (no `HALLEY_DEVELOPER_URL`), the
 * child process that runs it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeveloperHealthSchema, type DeveloperHealth, type DeveloperJobRequestInput } from '@halley/shared';
import { deriveDeveloperToken } from '@halley/shared/auth';
import { realClock, type Clock, type FetchFn } from '../clock.js';
import type { HalleyConfig } from '../config.js';
import { getFreeLoopbackPort } from '../drivers/workspace-host-driver.js';
import { ignore, logger, orDefault } from '../log.js';

export type SubmitResult =
  | { status: 'accepted' }
  /** The developer is on another job (`jobId`), or still on this one. */
  | { status: 'busy'; jobId: string | null }
  /** The developer refused the job as malformed; sending it again will not help. */
  | { status: 'invalid'; error: string }
  | { status: 'unreachable'; error: string };

/** What the orchestrator needs from the developer (faked in unit tests). */
export interface DeveloperClient {
  /** Null when the developer does not answer. */
  health(): Promise<DeveloperHealth | null>;
  submit(job: DeveloperJobRequestInput): Promise<SubmitResult>;
  cancel(jobId: string): Promise<boolean>;
  /** The developer's recent log lines (credentials blanked); null when it does not answer. */
  logs?(): Promise<string[] | null>;
}

export class HttpDeveloperClient implements DeveloperClient {
  private readonly fetchImpl: FetchFn;
  private readonly clock: Clock;
  private readonly token: string;
  private handshakeDoneFor: string | null = null;

  constructor(
    config: Pick<HalleyConfig, 'sessionSecret'>,
    /** Base URL of the developer; null while a local one is not up yet. */
    private readonly baseUrl: () => Promise<string | null>,
    deps: { fetch?: FetchFn; clock?: Clock } = {},
  ) {
    this.fetchImpl = deps.fetch ?? ((...args) => fetch(...args));
    this.clock = deps.clock ?? realClock;
    this.token = deriveDeveloperToken(config.sessionSecret);
  }

  private headers(): Record<string, string> {
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` };
  }

  async health(): Promise<DeveloperHealth | null> {
    try {
      const base = await this.baseUrl();
      if (!base) return null;
      const res = await this.fetchImpl(`${base}/health`, { signal: this.clock.timeoutSignal(5_000) });
      if (!res.ok) return null;
      const parsed = DeveloperHealthSchema.safeParse(await res.json());
      return parsed.success ? parsed.data : null;
    } catch (err) {
      ignore(err, 'developer: health check failed', {}, 'debug');
      return null;
    }
  }

  /** Hands the developer its token (it adopts the first one it is given). Once per base URL. */
  private async handshake(base: string): Promise<void> {
    if (this.handshakeDoneFor === base) return;
    const res = await this.fetchImpl(`${base}/handshake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ developerToken: this.token }),
      signal: this.clock.timeoutSignal(5_000),
    });
    if (!res.ok) throw new Error(`The developer refused the handshake (HTTP ${res.status})`);
    this.handshakeDoneFor = base;
  }

  async submit(job: DeveloperJobRequestInput): Promise<SubmitResult> {
    try {
      const base = await this.baseUrl();
      if (!base) return { status: 'unreachable', error: 'the developer is not running' };
      await this.handshake(base);
      const res = await this.fetchImpl(`${base}/jobs`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(job),
        signal: this.clock.timeoutSignal(15_000),
      });
      const body = (await orDefault(res.json(), null, 'developer: job answer is not JSON', { status: res.status }, 'debug')) as {
        error?: unknown;
        jobId?: unknown;
        issues?: unknown;
      } | null;
      if (res.status === 202 || res.ok) return { status: 'accepted' };
      if (res.status === 409) return { status: 'busy', jobId: typeof body?.jobId === 'string' ? body.jobId : null };
      if (res.status === 400) {
        const issues = Array.isArray(body?.issues) ? ` (${body.issues.join('; ')})` : '';
        return { status: 'invalid', error: `${typeof body?.error === 'string' ? body.error : 'Invalid job'}${issues}` };
      }
      if (res.status === 401) this.handshakeDoneFor = null;
      return { status: 'unreachable', error: `HTTP ${res.status}` };
    } catch (err) {
      return { status: 'unreachable', error: err instanceof Error ? err.message : String(err) };
    }
  }

  async logs(): Promise<string[] | null> {
    try {
      const base = await this.baseUrl();
      if (!base) return null;
      await this.handshake(base);
      const res = await this.fetchImpl(`${base}/logs`, { headers: this.headers(), signal: this.clock.timeoutSignal(10_000) });
      if (!res.ok) return null;
      const body = (await res.json()) as { lines?: unknown };
      return Array.isArray(body.lines) ? body.lines.filter((l): l is string => typeof l === 'string') : null;
    } catch (err) {
      ignore(err, 'developer: reading its log failed', {}, 'debug');
      return null;
    }
  }

  async cancel(jobId: string): Promise<boolean> {
    try {
      const base = await this.baseUrl();
      if (!base) return false;
      const res = await this.fetchImpl(`${base}/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'POST',
        headers: this.headers(),
        signal: this.clock.timeoutSignal(10_000),
      });
      return res.ok;
    } catch (err) {
      ignore(err, 'developer: cancelling a job failed', { jobId });
      return false;
    }
  }
}

export function resolveDeveloperEntry(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../developer/dist/index.js');
}

/**
 * The developer service as a child of the control plane (local mode), the way the local
 * workspaces supervisor is run. Restarted when it exits by itself; stopped on shutdown.
 */
export class LocalDeveloperProcess {
  private child: ChildProcess | null = null;
  private url: string | null = null;
  private starting: Promise<string | null> | null = null;
  private stopped = false;
  private lastStartAt = 0;
  private readonly clock: Clock;

  constructor(
    private readonly config: HalleyConfig,
    private readonly opts: { entry?: string; env?: Record<string, string>; clock?: Clock } = {},
  ) {
    this.clock = opts.clock ?? realClock;
  }

  /** Base URL of the running developer, starting it when needed. Null when it cannot be started. */
  async getUrl(): Promise<string | null> {
    if (this.stopped) return null;
    if (this.child && this.child.exitCode === null && this.url) return this.url;
    if (!this.starting) {
      this.starting = this.launch().finally(() => {
        this.starting = null;
      });
    }
    return this.starting;
  }

  private async launch(): Promise<string | null> {
    const entry = this.opts.entry ?? resolveDeveloperEntry();
    if (!fs.existsSync(entry)) {
      logger.warn('developer: the developer service is not built; improvements stay queued', { entry });
      return null;
    }
    // A developer that keeps dying is not restarted in a tight loop
    if (this.clock.now() - this.lastStartAt < 10_000) return null;
    this.lastStartAt = this.clock.now();
    const port = await getFreeLoopbackPort();
    const { config } = this;
    const child = spawn(process.execPath, [entry], {
      env: {
        ...process.env,
        PORT: String(port),
        HALLEY_DEVELOPER_BIND_HOST: '127.0.0.1',
        DATA_DIR: path.join(config.dataDir, 'developer'),
        HALLEY_BUILDS_DIR: config.buildsDir,
        HALLEY_CONTROL_PLANE_URL: config.controlPlaneInternalUrl || `http://127.0.0.1:${config.port}`,
        HALLEY_DEVELOPER_TOKEN: deriveDeveloperToken(config.sessionSecret),
        HALLEY_CODE_BASE_BRANCH: config.codeBaseBranch,
        HALLEY_DEPLOYED_COMMIT: config.deployedCommit,
        HALLEY_DEVELOPER_RUN_E2E: config.developerRunE2e ? '1' : '0',
        // We are its parent: if this control plane dies, the developer stops its job and exits
        HALLEY_EXIT_WITH_PARENT: '1',
        ...this.opts.env,
      },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    this.child = child;
    this.url = `http://127.0.0.1:${port}`;
    child.once('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null;
        this.url = null;
      }
      if (!this.stopped) logger.warn('developer: the local developer service exited', { code, signal });
    });
    child.once('error', (err) => ignore(err, 'developer: starting the local developer service failed', { entry }));
    // Wait until it answers; a slow start only delays the first job
    for (let i = 0; i < 100 && !this.stopped && child.exitCode === null; i++) {
      try {
        const res = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(1_000) });
        if (res.ok) {
          logger.info('developer: local developer service is up', { port });
          return this.url;
        }
      } catch (err) {
        ignore(err, 'developer: waiting for the local developer service', { port }, 'debug');
      }
      await this.clock.sleep(200);
    }
    return child.exitCode === null ? this.url : null;
  }

  /** Stops the child (SIGTERM, then SIGKILL after a grace period). */
  async stop(graceMs = 8_000): Promise<void> {
    this.stopped = true;
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.kill('SIGTERM');
    await Promise.race([exited, this.clock.sleep(graceMs)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    this.child = null;
  }
}
