/**
 * Canary launcher: the process the canary workspaces container (and the local canary) runs
 * instead of `supervisor.js`. See docs/self-improvement.md ("Canary launcher").
 *
 * It starts a supervisor from the developer's latest build and keeps it honest:
 *
 * - Candidates, in order: the build `HALLEY_BUILDS_DIR/current.json` names, the last good build,
 *   then the image's own `supervisor.js` (this file's sibling). A build that does not become
 *   healthy in time, or keeps crashing, is added to `failed` and the next candidate is started.
 *   No person is needed.
 * - `current.json` is polled (fs.watch is unreliable on volumes). A new build that is not in
 *   `failed` replaces the running one: stop gracefully, snapshot, start, health-check, fall back.
 * - Before a build serves for the first time, every draft's conversation store is copied to
 *   `<WORKSPACES_DIR>/snapshots/<buildId>/<sessionId>/` (the newest five builds are kept).
 * - What is running is recorded in `HALLEY_BUILDS_DIR/canary-state.json` on every transition.
 * - `HALLEY_BUILDS_DIR/canary-control.json` (`{ action: "restart" | "rollback", nonce }`) or a
 *   SIGHUP (restart) lets the control plane ask for a restart or a return to the last good build.
 *
 * This file always runs from the image, never from a build, so a change the developer makes to
 * it has no effect until production is updated.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILD_SUPERVISOR_ENTRY,
  CANARY_CONTROL_FILE,
  CANARY_IMAGE_BUILD,
  CANARY_STATE_FILE,
  CanaryControlSchema,
  CanaryStateSchema,
  CURRENT_BUILD_FILE,
  CurrentBuildSchema,
  WORKSPACE_HOST_PROTOCOL_VERSION,
  type CanaryState,
  type CurrentBuild,
} from '@halley/shared';
import { writeFileAtomic } from './fs-util.js';
import { errCode, ignore, ignoreExpected, logger } from './log.js';
import { envInt, killProcessesWithEnv, onParentDeath } from './proc.js';
import { WARM_SLOT_MARKER } from './supervisor/shared.js';

/** Files of a session's Pi conversation store (`<session>/state/`), with SQLite's WAL companions. */
export const CONVERSATION_STORE_FILES = ['pi.sqlite', 'pi.sqlite-wal', 'pi.sqlite-shm'] as const;
export const SNAPSHOT_META_FILE = 'snapshot.json';
export const KEEP_SNAPSHOTS = 5;
const MAX_FAILED = 20;
const MAX_GOOD_HISTORY = 4;
/** Env var every process started under one supervisor launch carries; used to reap leftovers. */
export const LAUNCH_ID_ENV = 'HALLEY_CANARY_LAUNCH_ID';

export interface CanaryLauncherOptions {
  buildsDir: string;
  /** The image's own supervisor entry point. */
  imageEntry: string;
  /** Port the supervisor listens on (it reads SUPERVISOR_PORT from `env`). */
  port: number;
  /** Supervisor data dir: sessions live in `<workspacesDir>/sessions/<id>/state/`. */
  workspacesDir: string;
  /** Default `<workspacesDir>/snapshots`. */
  snapshotsDir?: string;
  /** Environment of the supervisor (default: this process's). */
  env?: NodeJS.ProcessEnv;
  /** Extra arguments passed to the supervisor. */
  args?: string[];
  /** Bearer token for the health check when the supervisor was given WORKSPACE_HOST_SECRET. */
  hostSecret?: string;
  /** Protocol version a healthy supervisor must report (default: this image's). */
  expectedProtocol?: number;
  pollMs?: number;
  healthIntervalMs?: number;
  /** How long a build has to become healthy. */
  healthTimeoutMs?: number;
  /** How long a build must stay healthy before it becomes the last good build. */
  settleMs?: number;
  /** SIGTERM -> SIGKILL grace when stopping a supervisor. */
  stopGraceMs?: number;
  /** A build that exits unexpectedly this many times within `crashWindowMs` is marked failed. */
  maxCrashes?: number;
  crashWindowMs?: number;
  /** Delay before restarting the image's own supervisor after it failed (nothing else is left to try). */
  imageRetryMs?: number;
  keepSnapshots?: number;
  /** Reap leftover processes of a stopped supervisor (default true; they would hold stores open). */
  reapLeftovers?: boolean;
}

interface Running {
  id: string;
  child: ChildProcess;
  launchId: string;
  since: string;
  healthyAt: number | null;
  settled: boolean;
  exited: Promise<void>;
  hasExited: boolean;
  stopRequested: boolean;
}

async function readJson(file: string): Promise<unknown | null> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (errCode(err) !== 'ENOENT') ignore(err, 'canary: read json file', { file });
    return null;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    // a half-written file is not expected (writers rename atomically); report and treat as absent
    ignore(err, 'canary: parse json file', { file });
    return null;
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch (err) {
    if (errCode(err) !== 'ENOENT' && errCode(err) !== 'ENOTDIR') ignore(err, 'canary: probe path', { p });
    return false;
  }
}

/** A build id is used as a directory name: refuse anything that could leave the builds dir. */
export function isSafeBuildId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) && id !== CANARY_IMAGE_BUILD;
}

/**
 * Copies every draft's conversation store into `<snapshotsDir>/<buildId>/<sessionId>/` and prunes
 * old snapshots. Must run while no runner has the stores open (between stopping one supervisor
 * and starting the next): the database file is then copied together with its WAL companions, which
 * is a consistent copy. Returns the session ids copied; an existing snapshot is left as it is.
 */
export async function snapshotConversations(opts: {
  workspacesDir: string;
  snapshotsDir: string;
  buildId: string;
  keep?: number;
  now?: Date;
}): Promise<{ created: boolean; sessions: string[] }> {
  const { workspacesDir, snapshotsDir, buildId } = opts;
  const target = path.join(snapshotsDir, buildId);
  if (await exists(path.join(target, SNAPSHOT_META_FILE))) return { created: false, sessions: [] };
  const sessionsRoot = path.join(workspacesDir, 'sessions');
  let names: string[] = [];
  if (await exists(sessionsRoot)) names = await fs.readdir(sessionsRoot);
  const staging = path.join(snapshotsDir, `.tmp-${buildId}-${process.pid}`);
  await fs.rm(staging, { recursive: true, force: true });
  await fs.mkdir(staging, { recursive: true });
  const sessions: string[] = [];
  for (const id of names.sort()) {
    const stateDir = path.join(sessionsRoot, id, 'state');
    if (await exists(path.join(sessionsRoot, id, WARM_SLOT_MARKER))) continue;
    if (!(await exists(path.join(stateDir, CONVERSATION_STORE_FILES[0])))) continue;
    const dest = path.join(staging, id);
    await fs.mkdir(dest, { recursive: true });
    for (const file of CONVERSATION_STORE_FILES) {
      const src = path.join(stateDir, file);
      if (!(await exists(src))) continue;
      await fs.copyFile(src, path.join(dest, file), fsSync.constants.COPYFILE_FICLONE);
    }
    sessions.push(id);
  }
  await writeFileAtomic(
    path.join(staging, SNAPSHOT_META_FILE),
    `${JSON.stringify({ buildId, createdAt: (opts.now ?? new Date()).toISOString(), sessions }, null, 2)}\n`,
  );
  await fs.rm(target, { recursive: true, force: true });
  await fs.rename(staging, target);
  await pruneSnapshots(snapshotsDir, opts.keep ?? KEEP_SNAPSHOTS);
  return { created: true, sessions };
}

/** Keeps the snapshots of the newest `keep` builds (by the time they were taken). */
export async function pruneSnapshots(snapshotsDir: string, keep = KEEP_SNAPSHOTS): Promise<string[]> {
  if (!(await exists(snapshotsDir))) return [];
  const found: Array<{ name: string; at: number }> = [];
  for (const entry of await fs.readdir(snapshotsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(snapshotsDir, entry.name);
    if (entry.name.startsWith('.tmp-')) {
      // staging of an interrupted snapshot (never of a running one: one launcher per volume)
      await fs.rm(dir, { recursive: true, force: true });
      continue;
    }
    const meta = (await readJson(path.join(dir, SNAPSHOT_META_FILE))) as { createdAt?: unknown } | null;
    if (!meta) continue; // not a snapshot of ours: leave it alone
    const at = typeof meta.createdAt === 'string' ? Date.parse(meta.createdAt) : NaN;
    found.push({ name: entry.name, at: Number.isFinite(at) ? at : 0 });
  }
  found.sort((a, b) => b.at - a.at || (a.name < b.name ? 1 : -1));
  const doomed = found.slice(keep).map((f) => f.name);
  for (const name of doomed) await fs.rm(path.join(snapshotsDir, name), { recursive: true, force: true });
  return doomed;
}

export class CanaryLauncher {
  private readonly o: Required<Omit<CanaryLauncherOptions, 'env' | 'args' | 'hostSecret' | 'snapshotsDir'>> & {
    env: NodeJS.ProcessEnv;
    args: string[];
    hostSecret: string;
    snapshotsDir: string;
  };
  private running: Running | null = null;
  private goodHistory: string[] = [];
  private failed: string[] = [];
  private controlNonce: string | null = null;
  private crashes = new Map<string, number[]>();
  private stopping = false;
  private loop: Promise<void> | null = null;
  private wakeUp: (() => void) | null = null;
  private pendingAction: 'restart' | 'rollback' | null = null;
  private imageFailures = 0;

  constructor(opts: CanaryLauncherOptions) {
    this.o = {
      buildsDir: path.resolve(opts.buildsDir),
      imageEntry: opts.imageEntry,
      port: opts.port,
      workspacesDir: path.resolve(opts.workspacesDir),
      snapshotsDir: path.resolve(opts.snapshotsDir ?? path.join(opts.workspacesDir, 'snapshots')),
      env: opts.env ?? process.env,
      args: opts.args ?? [],
      hostSecret: (opts.hostSecret ?? '').trim(),
      expectedProtocol: opts.expectedProtocol ?? WORKSPACE_HOST_PROTOCOL_VERSION,
      pollMs: opts.pollMs ?? 2_000,
      healthIntervalMs: opts.healthIntervalMs ?? 500,
      healthTimeoutMs: opts.healthTimeoutMs ?? 90_000,
      settleMs: opts.settleMs ?? 30_000,
      stopGraceMs: opts.stopGraceMs ?? 25_000,
      maxCrashes: opts.maxCrashes ?? 3,
      crashWindowMs: opts.crashWindowMs ?? 10 * 60_000,
      imageRetryMs: opts.imageRetryMs ?? 5_000,
      keepSnapshots: opts.keepSnapshots ?? KEEP_SNAPSHOTS,
      reapLeftovers: opts.reapLeftovers ?? true,
    };
  }

  /** What is running now (`"image"` for the image's own code), or `null` between supervisors. */
  get runningId(): string | null {
    return this.running?.id ?? null;
  }

  get lastGood(): string | null {
    return this.goodHistory.find((id) => !this.failed.includes(id)) ?? null;
  }

  get failedBuilds(): readonly string[] {
    return this.failed;
  }

  /** Loads what an earlier launcher recorded and starts the supervision loop. */
  async start(): Promise<void> {
    await fs.mkdir(this.o.buildsDir, { recursive: true });
    const parsed = CanaryStateSchema.safeParse(await readJson(path.join(this.o.buildsDir, CANARY_STATE_FILE)));
    if (parsed.success) {
      this.failed = parsed.data.failed.filter(isSafeBuildId).slice(-MAX_FAILED);
      const history = parsed.data.goodHistory ?? (parsed.data.lastGood ? [parsed.data.lastGood] : []);
      this.goodHistory = history.filter(isSafeBuildId).slice(0, MAX_GOOD_HISTORY);
      this.controlNonce = parsed.data.controlNonce ?? null;
    }
    this.loop = this.run().catch((err) => {
      logger.error('canary: supervision loop ended unexpectedly', { err });
    });
  }

  /** Forwards the stop to the supervisor, waits for it, and ends the loop. */
  async stop(): Promise<void> {
    this.stopping = true;
    this.wake();
    await this.loop;
    await this.stopRunning();
    await this.writeState('stopped');
  }

  /** Restart the supervisor (same choice of build as at startup). */
  requestRestart(): void {
    this.pendingAction = this.pendingAction ?? 'restart';
    this.wake();
  }

  /** Mark the running build failed and return to the last good one. */
  requestRollback(): void {
    this.pendingAction = 'rollback';
    this.wake();
  }

  private wake(): void {
    this.wakeUp?.();
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(done, ms);
      const self = this;
      function done() {
        clearTimeout(t);
        if (self.wakeUp === done) self.wakeUp = null;
        resolve();
      }
      this.wakeUp = done;
    });
  }

  private entryOf(id: string): string {
    return id === CANARY_IMAGE_BUILD ? this.o.imageEntry : path.join(this.o.buildsDir, id, BUILD_SUPERVISOR_ENTRY);
  }

  private async readCurrent(): Promise<CurrentBuild | null> {
    const parsed = CurrentBuildSchema.safeParse(await readJson(path.join(this.o.buildsDir, CURRENT_BUILD_FILE)));
    if (!parsed.success || !isSafeBuildId(parsed.data.buildId)) return null;
    return parsed.data;
  }

  private async usable(id: string): Promise<boolean> {
    return isSafeBuildId(id) && !this.failed.includes(id) && (await exists(this.entryOf(id)));
  }

  /** current build -> last good build -> the image's own code. */
  private async pickCandidate(): Promise<string> {
    const current = await this.readCurrent();
    if (current && (await this.usable(current.buildId))) return current.buildId;
    for (const id of this.goodHistory) if (await this.usable(id)) return id;
    return CANARY_IMAGE_BUILD;
  }

  private markFailed(id: string, why: string): void {
    if (id === CANARY_IMAGE_BUILD || this.failed.includes(id)) return;
    logger.error('canary: build marked failed; it will not be started again', { buildId: id, why });
    this.failed = [...this.failed, id].slice(-MAX_FAILED);
  }

  private async writeState(phase: NonNullable<CanaryState['phase']>): Promise<void> {
    const state: CanaryState = {
      running: this.running?.id ?? CANARY_IMAGE_BUILD,
      lastGood: this.lastGood,
      failed: this.failed,
      since: this.running?.since ?? new Date().toISOString(),
      phase,
      goodHistory: this.goodHistory,
      ...(this.controlNonce ? { controlNonce: this.controlNonce } : {}),
    };
    await writeFileAtomic(path.join(this.o.buildsDir, CANARY_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`, {
      durable: true,
    }).catch((err) => ignore(err, 'canary: write canary-state.json'));
  }

  private async healthOnce(): Promise<'healthy' | 'wrong_protocol' | 'down'> {
    try {
      const res = await fetch(`http://127.0.0.1:${this.o.port}/health`, {
        headers: this.o.hostSecret ? { Authorization: `Bearer ${this.o.hostSecret}` } : {},
        signal: AbortSignal.timeout(Math.max(1_000, this.o.healthIntervalMs * 4)),
      });
      // 401: the control plane has already handshaken with it, so it is up and speaking its protocol
      if (res.status === 401) return 'healthy';
      if (!res.ok) return 'down';
      const body = (await res.json()) as { ok?: boolean; protocolVersion?: number };
      if (!body.ok) return 'down';
      return body.protocolVersion === this.o.expectedProtocol ? 'healthy' : 'wrong_protocol';
    } catch (err) {
      ignoreExpected(err, 'canary: supervisor not answering yet');
      return 'down';
    }
  }

  /** Starts `id` and waits for it to be healthy. Resolves `false` when it is not (already stopped again). */
  private async startCandidate(id: string): Promise<boolean> {
    if (id !== CANARY_IMAGE_BUILD) {
      // First time this build serves: keep a copy of every conversation as the previous code left it.
      try {
        const snap = await snapshotConversations({
          workspacesDir: this.o.workspacesDir,
          snapshotsDir: this.o.snapshotsDir,
          buildId: id,
          keep: this.o.keepSnapshots,
        });
        if (snap.created) logger.info('canary: snapshot taken before first start of build', { buildId: id, sessions: snap.sessions.length });
      } catch (err) {
        // Without a snapshot the build must not open the stores: treat it as a failed start.
        logger.error('canary: snapshot failed; not starting this build', { buildId: id, err });
        this.markFailed(id, 'snapshot failed');
        await this.writeState('starting');
        return false;
      }
    }
    const current = await this.readCurrent();
    const launchId = crypto.randomUUID();
    const child = spawn(process.execPath, [this.entryOf(id), ...this.o.args], {
      env: {
        ...this.o.env,
        SUPERVISOR_PORT: String(this.o.port),
        HALLEY_CANARY_BUILD_ID: id,
        ...(current && current.buildId === id ? { HALLEY_CANARY_BUILD_COMMIT: current.commit } : {}),
        [LAUNCH_ID_ENV]: launchId,
      },
      stdio: 'inherit',
    });
    const run: Running = {
      id,
      child,
      launchId,
      since: new Date().toISOString(),
      healthyAt: null,
      settled: false,
      hasExited: false,
      stopRequested: false,
      exited: Promise.resolve(),
    };
    run.exited = new Promise<void>((resolve) => {
      const done = (why: string) => {
        if (run.hasExited) return;
        run.hasExited = true;
        if (!run.stopRequested) logger.warn('canary: supervisor exited', { buildId: id, why });
        resolve();
        this.wake();
      };
      child.once('exit', (code, signal) => done(`exit ${signal ?? code}`));
      child.once('error', (err) => done(`spawn error: ${err.message}`));
    });
    this.running = run;
    logger.info('canary: starting supervisor', { buildId: id, port: this.o.port });
    await this.writeState('starting');

    const deadline = Date.now() + this.o.healthTimeoutMs;
    let why = `not healthy within ${this.o.healthTimeoutMs} ms`;
    while (!this.stopping && Date.now() < deadline) {
      if (run.hasExited) {
        why = 'exited before becoming healthy';
        break;
      }
      const health = await this.healthOnce();
      if (run.hasExited) continue; // an answer from something else on the port does not count
      if (health === 'healthy') {
        run.healthyAt = Date.now();
        logger.info('canary: supervisor healthy', { buildId: id });
        await this.writeState('healthy');
        return true;
      }
      if (health === 'wrong_protocol') {
        why = `reports another protocol version than ${this.o.expectedProtocol}`;
        break;
      }
      await this.pause(this.o.healthIntervalMs);
    }
    if (this.stopping) return false;
    await this.stopRunning();
    this.markFailed(id, why);
    if (id === CANARY_IMAGE_BUILD) {
      this.imageFailures++;
      logger.error('canary: the image\'s own supervisor did not become healthy', { why, failures: this.imageFailures });
    }
    await this.writeState('starting');
    return false;
  }

  /** Stops the running supervisor: SIGTERM, wait, SIGKILL, then reap anything it left behind. */
  private async stopRunning(): Promise<void> {
    const run = this.running;
    if (!run) return;
    run.stopRequested = true;
    if (!run.hasExited) {
      run.child.kill('SIGTERM');
      let timer: NodeJS.Timeout | null = null;
      const timedOut = await Promise.race([
        run.exited.then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), this.o.stopGraceMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (timedOut) {
        logger.warn('canary: supervisor did not stop within grace; SIGKILL', { buildId: run.id, graceMs: this.o.stopGraceMs });
        run.child.kill('SIGKILL');
        await run.exited;
      }
    }
    if (this.o.reapLeftovers) {
      // Runners and previews are in their own process groups; none may keep a store open.
      const reaped = await killProcessesWithEnv(LAUNCH_ID_ENV, run.launchId).catch((e) => {
        ignore(e, 'canary: reap leftover processes');
        return 0;
      });
      if (reaped > 0) logger.warn('canary: reaped leftover processes of the stopped supervisor', { buildId: run.id, reaped });
    }
    if (this.running === run) this.running = null;
  }

  /** Reads the control file once per nonce. */
  private async readControl(): Promise<void> {
    const parsed = CanaryControlSchema.safeParse(await readJson(path.join(this.o.buildsDir, CANARY_CONTROL_FILE)));
    if (!parsed.success || parsed.data.nonce === this.controlNonce) return;
    this.controlNonce = parsed.data.nonce;
    logger.info('canary: control request', { action: parsed.data.action });
    if (parsed.data.action === 'rollback') this.pendingAction = 'rollback';
    else this.pendingAction = this.pendingAction ?? 'restart';
  }

  private async run(): Promise<void> {
    while (!this.stopping) {
      if (!this.running) {
        const id = await this.pickCandidate();
        if (id === CANARY_IMAGE_BUILD && this.imageFailures > 0) {
          // nothing else is left to try: retry the image's own code, unhurried
          await this.pause(Math.min(60_000, this.o.imageRetryMs * this.imageFailures));
          if (this.stopping) break;
          if ((await this.pickCandidate()) !== CANARY_IMAGE_BUILD) continue;
        }
        const ok = await this.startCandidate(id);
        if (ok && id === CANARY_IMAGE_BUILD) this.imageFailures = 0;
        continue;
      }
      const run = this.running;

      await this.readControl();
      if (this.pendingAction) {
        const action = this.pendingAction;
        this.pendingAction = null;
        await this.stopRunning();
        if (action === 'rollback') this.markFailed(run.id, 'rolled back on request');
        await this.writeState('starting');
        continue;
      }

      if (run.hasExited) {
        // crashed (or was killed) while serving
        this.running = null;
        if (this.o.reapLeftovers) {
          await killProcessesWithEnv(LAUNCH_ID_ENV, run.launchId).catch((e) => ignore(e, 'canary: reap after crash'));
        }
        const now = Date.now();
        const recent = [...(this.crashes.get(run.id) ?? []), now].filter((t) => now - t <= this.o.crashWindowMs);
        this.crashes.set(run.id, recent);
        if (recent.length >= this.o.maxCrashes) {
          this.markFailed(run.id, `exited ${recent.length} times within ${this.o.crashWindowMs} ms`);
          this.crashes.delete(run.id);
          if (run.id === CANARY_IMAGE_BUILD) this.imageFailures++;
        }
        await this.writeState('starting');
        continue;
      }

      if (!run.settled && run.healthyAt !== null && Date.now() - run.healthyAt >= this.o.settleMs) {
        // still answering after the settle period?
        if ((await this.healthOnce()) === 'healthy') {
          run.settled = true;
          if (run.id !== CANARY_IMAGE_BUILD) {
            this.goodHistory = [run.id, ...this.goodHistory.filter((id) => id !== run.id)].slice(0, MAX_GOOD_HISTORY);
            logger.info('canary: build is now the last good build', { buildId: run.id });
          }
          await this.writeState('healthy');
        } else if (!run.hasExited) {
          logger.warn('canary: supervisor stopped answering during the settle period', { buildId: run.id });
          await this.stopRunning();
          this.markFailed(run.id, 'stopped answering during the settle period');
          await this.writeState('starting');
          continue;
        }
      }

      const current = await this.readCurrent();
      if (current && current.buildId !== run.id && (await this.usable(current.buildId))) {
        logger.info('canary: a new build was handed over; switching', { from: run.id, to: current.buildId });
        await this.stopRunning();
        continue; // the next round picks it (and falls back by itself if it fails)
      }

      const untilSettle = !run.settled && run.healthyAt !== null ? Math.max(10, run.healthyAt + this.o.settleMs - Date.now()) : this.o.pollMs;
      await this.pause(Math.min(this.o.pollMs, untilSettle));
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const workspacesDir = process.env.WORKSPACES_DIR || '/workspaces';
  const buildsDir = (process.env.HALLEY_BUILDS_DIR || '').trim() || path.join(workspacesDir, 'builds');
  const launcher = new CanaryLauncher({
    buildsDir,
    imageEntry: path.join(here, 'supervisor.js'),
    port: Number(process.env.SUPERVISOR_PORT || 4000),
    workspacesDir,
    snapshotsDir: (process.env.HALLEY_CANARY_SNAPSHOTS_DIR || '').trim() || undefined,
    args: process.argv.slice(2),
    hostSecret: process.env.WORKSPACE_HOST_SECRET,
    pollMs: envInt('HALLEY_CANARY_POLL_MS', 2_000, 100),
    healthTimeoutMs: envInt('HALLEY_CANARY_HEALTH_TIMEOUT_MS', 90_000, 1_000),
    settleMs: envInt('HALLEY_CANARY_SETTLE_MS', 30_000, 0),
    stopGraceMs: envInt('HALLEY_CANARY_STOP_GRACE_MS', 25_000, 1_000),
    maxCrashes: envInt('HALLEY_CANARY_MAX_CRASHES', 3, 1),
  });
  console.log(`[halley-canary] launcher starting (builds=${buildsDir}, workspaces=${workspacesDir})`);
  let exiting = false;
  const shutdown = () => {
    if (exiting) return;
    exiting = true;
    void launcher.stop().finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGHUP', () => launcher.requestRestart());
  // Local (non-Docker) mode: started by the control plane; never outlive it (as the supervisor does).
  if (process.env.HALLEY_EXIT_WITH_PARENT === '1') {
    onParentDeath(() => {
      logger.warn('canary: parent process died; stopping the supervisor and exiting');
      shutdown();
    });
  }
  process.on('uncaughtException', (err) => {
    logger.error('canary: uncaughtException; stopping the supervisor and exiting', { err });
    exiting = true;
    void launcher.stop().finally(() => process.exit(1));
  });
  void launcher.start();
}
