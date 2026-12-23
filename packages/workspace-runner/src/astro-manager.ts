import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { realClock, type Clock, type TimerHandle } from './clock.js';
import { writeFileAtomic } from './fs-util.js';
import { errCode, ignore, ignoreCodes, ignoreExpected, orDefault } from './log.js';
import { envInt, getProcessRunner, killProcessGroup, withMaxOldSpace } from './proc.js';

export const ASTRO_CONFIG_CANDIDATES = [
  'astro.config.mjs',
  'astro.config.mts',
  'astro.config.ts',
  'astro.config.js',
  'astro.config.cjs',
  'astro.config.cts',
] as const;

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

export async function findExistingAstroConfigFile(repoRoot: string): Promise<string | null> {
  for (const name of ASTRO_CONFIG_CANDIDATES) {
    const full = path.join(repoRoot, name);
    try {
      await fs.access(full);
      return full;
    } catch (err) {
      if (errCode(err) !== 'ENOENT') ignore(err, 'astro: access config file', { full });
    }
  }
  return null;
}

export async function detectAstroBase(repoRoot: string): Promise<string> {
  for (const name of ASTRO_CONFIG_CANDIDATES) {
    try {
      const content = stripJsComments(await fs.readFile(path.join(repoRoot, name), 'utf8'));
      const m = content.match(/\bbase\s*:\s*(['"`])([^'"`]+)\1/);
      if (m?.[2]) {
        const b = m[2].startsWith('/') ? m[2] : `/${m[2]}`;
        return b === '/' ? '/' : b.replace(/\/$/, '');
      }
    } catch (err) {
      // config variant absent: try next
      ignoreCodes(err, ['ENOENT'], 'astro: read config for base', { name });
    }
  }
  return '/';
}

export async function detectAstroSiteUrl(repoRoot: string): Promise<string | null> {
  for (const name of ASTRO_CONFIG_CANDIDATES) {
    try {
      const content = stripJsComments(await fs.readFile(path.join(repoRoot, name), 'utf8'));
      const siteMatch = content.match(/\bsite\s*:\s*(['"`])(https?:\/\/[^'"`]+)\1/);
      if (!siteMatch?.[2]) continue;
      const site = siteMatch[2].replace(/\/+$/, '');
      const baseMatch = content.match(/\bbase\s*:\s*(['"`])([^'"`]+)\1/);
      let base = '';
      if (baseMatch?.[2]) {
        const b = baseMatch[2].startsWith('/') ? baseMatch[2] : `/${baseMatch[2]}`;
        base = b === '/' ? '' : b.replace(/\/+$/, '');
      }
      return `${site}${base}`;
    } catch (err) {
      ignoreCodes(err, ['ENOENT'], 'astro: read config for site url', { name });
    }
  }
  return null;
}

export function computePreviewBase(sessionId: string, originalBase: string): string {
  const suffix = originalBase === '/' ? '' : originalBase;
  return `/p/${sessionId}${suffix}`;
}

export async function findAstroConfigFile(repoRoot: string): Promise<string> {
  const found = await findExistingAstroConfigFile(repoRoot);
  if (found) return found;
  throw new Error('No astro.config.{mjs,mts,ts,js,cjs,cts} found in repository');
}

function ignoreExpectedProbe(err: unknown): void {
  // fetch() rejects with TypeError('fetch failed') / TimeoutError while the port is not serving yet
  ignoreExpected(err, 'astro: readiness probe (still booting)');
}

export type AstroDevState = 'starting' | 'ready' | 'paused' | 'crashed';

export interface AstroDevManagerOptions {
  repoRoot: string;
  stateDir?: string;
  sessionId: string;
  astroPort: number;
  runnerPort: number;
  isReadOnly: () => boolean;
  onPatched: (evt: { file: string; loc: string }) => void;
  /** Fired when `astro dev` unexpectedly exits into auto-restart backoff, recovers, or exhausts retries. */
  onUnexpectedStateChange?: (state: 'restarting' | 'ready' | 'crashed') => void;
  /** Backoff delays (ms) for unexpected-exit auto-restarts. Default: [2000, 5000, 15000]. */
  restartDelaysMs?: number[];
  /** Window (ms) in which unexpected exits count toward the restart limit. Default: 5 min. */
  crashWindowMs?: number;
  /** Optional custom spawner for unit testing. */
  spawnAstro?: () => ChildProcess;
  /** Optional readiness probe override for unit testing. */
  probeReady?: () => Promise<boolean>;
  /** Clock for restart backoff / crash window (tests). */
  clock?: Clock;
}

const DEFAULT_RESTART_DELAYS_MS = [2_000, 5_000, 15_000];
const DEFAULT_CRASH_WINDOW_MS = 5 * 60_000;

function signalProcessGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
  killProcessGroup(proc, signal);
}

export class AstroDevManager {
  private proc: ChildProcess | null = null;
  private ready = false;
  private state: AstroDevState = 'starting';
  private originalBase = '/';
  private previewBase = '/';
  private wrapperConfigPath = '';
  private recentLogs: string[] = [];
  private intentionalStop = false;
  private paused = false;
  private inCrashRecovery = false;
  private crashTimestamps: number[] = [];
  private crashCount = 0;
  private lastExitCode: number | null = null;
  private restartTimer: TimerHandle | null = null;
  private readonly clock: Clock;
  private readonly restartDelaysMs: number[];
  private readonly crashWindowMs: number;

  constructor(private opts: AstroDevManagerOptions) {
    this.restartDelaysMs = opts.restartDelaysMs ?? DEFAULT_RESTART_DELAYS_MS;
    this.crashWindowMs = opts.crashWindowMs ?? DEFAULT_CRASH_WINDOW_MS;
    this.clock = opts.clock ?? realClock;
  }

  getStatus() {
    return {
      ready: this.ready,
      state: this.state,
      originalBase: this.originalBase,
      previewBase: this.previewBase,
      port: this.opts.astroPort,
      crashCount: this.crashCount,
      lastExitCode: this.lastExitCode,
      logs: this.recentLogs.slice(-40),
    };
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      this.clock.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private async ensureWrapperConfig(): Promise<void> {
    if (this.opts.spawnAstro) return;
    this.originalBase = await detectAstroBase(this.opts.repoRoot);
    this.previewBase = computePreviewBase(this.opts.sessionId, this.originalBase);
    const userConfigPath = await findAstroConfigFile(this.opts.repoRoot);
    const devEditEntry = import.meta.resolve('@halley/astro-dev-edit');

    const configDir = this.opts.stateDir
      ? path.join(this.opts.stateDir, 'astro-wrapper')
      : os.tmpdir();
    await fs.mkdir(configDir, { recursive: true });
    this.wrapperConfigPath = path.join(configDir, `halley-astro-${this.opts.sessionId}.config.mjs`);

    const astroCacheDir = this.opts.stateDir
      ? path.join(this.opts.stateDir, 'astro-cache')
      : path.join(os.tmpdir(), `halley-astro-cache-${this.opts.sessionId}`);
    const viteCacheDir = this.opts.stateDir
      ? path.join(this.opts.stateDir, 'vite-cache')
      : path.join(os.tmpdir(), `halley-vite-cache-${this.opts.sessionId}`);
    await fs.mkdir(astroCacheDir, { recursive: true });
    await fs.mkdir(viteCacheDir, { recursive: true });

    const realRepoRoot = await orDefault(
      fs.realpath(this.opts.repoRoot),
      path.resolve(this.opts.repoRoot),
      'astro: resolve repo root for wrapper config',
    );

    const configContent = `
import userConfig from ${JSON.stringify(userConfigPath)};
import { halleyDevEdit } from ${JSON.stringify(devEditEntry)};

const baseConfig = typeof userConfig === 'function' ? await userConfig({ mode: 'development', command: 'dev' }) : userConfig;
const existingIntegrations = Array.isArray(baseConfig.integrations) ? baseConfig.integrations : [];

export default {
  ...baseConfig,
  base: ${JSON.stringify(this.previewBase)},
  cacheDir: ${JSON.stringify(astroCacheDir)},
  integrations: [
    ...existingIntegrations,
    halleyDevEdit({
      repoRoot: ${JSON.stringify(realRepoRoot)},
      previewBase: ${JSON.stringify(this.previewBase)},
      originalBase: ${JSON.stringify(this.originalBase)},
      enableLocalEndpoints: false,
    }),
  ],
  server: {
    ...(baseConfig.server || {}),
    host: '0.0.0.0',
    port: ${this.opts.astroPort},
    allowedHosts: true,
  },
  vite: {
    ...(baseConfig.vite || {}),
    cacheDir: ${JSON.stringify(viteCacheDir)},
    server: {
      ...((baseConfig.vite && baseConfig.vite.server) || {}),
      strictPort: true,
      allowedHosts: true,
      // Astro leaves Vite's own base at '/', so by default the page would open wss://<host>/ with
      // nothing in it that says which session it belongs to, and the preview proxy had to refuse it.
      hmr: { path: ${JSON.stringify(`${this.previewBase}/__halley_hmr`)} },
      fs: {
        ...((baseConfig.vite && baseConfig.vite.server && baseConfig.vite.server.fs) || {}),
        strict: false,
      },
    },
  },
};
`;
    // astro dev may (re)start and read it at any moment: never expose a half-written config
    await writeFileAtomic(this.wrapperConfigPath, configContent);
  }

  private async spawnAndWait(): Promise<void> {
    this.clearRestartTimer();
    this.intentionalStop = false;
    this.paused = false;
    this.ready = false;
    this.state = 'starting';

    let child: ChildProcess;
    if (this.opts.spawnAstro) {
      child = this.opts.spawnAstro();
    } else {
      const rawAstroBin = path.join(this.opts.repoRoot, 'node_modules', '.bin', 'astro');
      // unresolvable paths fall back to the unresolved ones (spawn then reports a missing binary)
      const astroBin = await orDefault(fs.realpath(rawAstroBin), rawAstroBin, 'astro: resolve astro binary');
      const realRepoRoot = await orDefault(
        fs.realpath(this.opts.repoRoot),
        path.resolve(this.opts.repoRoot),
        'astro: resolve repo root',
      );
      const realWrapperDir = await orDefault(
        fs.realpath(path.dirname(this.wrapperConfigPath)),
        path.resolve(path.dirname(this.wrapperConfigPath)),
        'astro: resolve wrapper config dir',
      );
      const realWrapperPath = path.join(realWrapperDir, path.basename(this.wrapperConfigPath));
      // Astro 5 `resolveConfigPath` uses `path.join(root, configFile)` rather than `path.resolve`,
      // so `--config` MUST be relative to `repoRoot` when stored outside `repoRoot` in `stateDir`.
      const configArg = path.relative(realRepoRoot, realWrapperPath);
      child = getProcessRunner().spawn(
        astroBin,
        [
          'dev',
          '--config',
          configArg,
          '--host',
          '0.0.0.0',
          '--port',
          String(this.opts.astroPort),
          '--allowed-hosts',
        ],
        {
          cwd: realRepoRoot,
          detached: true,
          env: {
            ...process.env,
            // Astro's own default. A host's NODE_ENV=production (or test) would reach it otherwise, and
            // then astro dev never tells the preview that a page changed.
            NODE_ENV: 'development',
            FORCE_COLOR: '0',
            // W6: astro dev gets its own heap cap (merged into, not clobbering, NODE_OPTIONS)
            NODE_OPTIONS: withMaxOldSpace(
              process.env.NODE_OPTIONS,
              envInt('HALLEY_ASTRO_MAX_OLD_SPACE_MB', 2048, 128),
            ),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
    }

    this.proc = child;

    const listenUrlRe = new RegExp(
      `https?:\\/\\/(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1?\\]):${this.opts.astroPort}\\b`,
      'i',
    );

    const markReady = () => {
      const wasReady = this.ready;
      this.ready = true;
      this.state = 'ready';
      if (!wasReady && this.inCrashRecovery) {
        this.inCrashRecovery = false;
        this.opts.onUnexpectedStateChange?.('ready');
      }
    };

    let wakePoll: (() => void) | null = null;
    const pushLog = (chunk: Buffer, isErr: boolean) => {
      const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean);
      for (const l of lines) {
        this.recentLogs.push(l);
        if (this.recentLogs.length > 200) this.recentLogs.shift();
        if (isErr) {
          console.error(`[halley-astro] ${l}`);
          continue;
        }
        if (listenUrlRe.test(l) || l.includes('watching for file changes')) {
          markReady();
          wakePoll?.(); // end the probe loop's backoff now instead of on its next tick
        }
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => pushLog(chunk, false));
    child.stderr?.on('data', (chunk: Buffer) => pushLog(chunk, true));
    child.on('exit', (code, signal) => {
      if (this.proc !== child) return;
      this.ready = false;
      this.lastExitCode = code;
      const exitMsg = `[astro dev exited with code ${code}${signal ? ` (${signal})` : ''}]`;
      this.recentLogs.push(exitMsg);

      if (this.paused) {
        this.state = 'paused';
        return;
      }
      if (this.intentionalStop) {
        return;
      }

      console.error(`[halley-astro] ${exitMsg}`);
      this.crashCount += 1;
      const now = this.clock.now();
      this.crashTimestamps = this.crashTimestamps.filter((ts) => now - ts < this.crashWindowMs);
      this.crashTimestamps.push(now);

      if (this.crashTimestamps.length <= this.restartDelaysMs.length) {
        const delay = this.restartDelaysMs[this.crashTimestamps.length - 1] ?? 15_000;
        this.state = 'starting';
        this.inCrashRecovery = true;
        this.recentLogs.push(
          `[astro dev crashed (${this.crashTimestamps.length}/${this.restartDelaysMs.length}); restarting in ${delay}ms]`,
        );
        this.opts.onUnexpectedStateChange?.('restarting');
        this.clearRestartTimer();
        this.restartTimer = this.clock.setTimeout(() => {
          this.restartTimer = null;
          if (!this.intentionalStop && !this.paused) {
            void this.enqueueOp(() => this.spawnAndWait()).catch((err) => {
              this.recentLogs.push(
                `[astro dev auto-restart failed: ${err instanceof Error ? err.message : String(err)}]`,
              );
              this.inCrashRecovery = false;
              this.state = 'crashed';
              this.opts.onUnexpectedStateChange?.('crashed');
            });
          }
        }, delay);
        this.restartTimer.unref?.();
      } else {
        this.inCrashRecovery = false;
        this.state = 'crashed';
        this.recentLogs.push('[astro dev exceeded restart limit; marked crashed]');
        this.opts.onUnexpectedStateChange?.('crashed');
      }
    });

    // Poll deterministic HTTP /__editor/health endpoint (up to 45s on Ryzen V1500B)
    const deadline = this.clock.now() + 45_000;
    while (this.clock.now() < deadline) {
      if (this.ready || this.proc !== child || child.exitCode !== null || this.paused || this.intentionalStop) {
        break;
      }
      try {
        const ok = this.opts.probeReady
          ? await this.opts.probeReady()
          : await fetch(`http://127.0.0.1:${this.opts.astroPort}${this.previewBase}/__editor/health`, {
              signal: this.clock.timeoutSignal(3_000),
            }).then((res) => res.ok);
        if (ok) {
          markReady();
          break;
        }
      } catch (err) {
        // still booting (ECONNREFUSED / timeout): expected while astro dev starts
        ignoreExpectedProbe(err);
      }
      if (this.ready) break;
      await new Promise<void>((resolve) => {
        const t = this.clock.setTimeout(() => {
          wakePoll = null;
          resolve();
        }, 350);
        t.unref?.();
        wakePoll = () => {
          this.clock.clearTimeout(t);
          wakePoll = null;
          resolve();
        };
      });
    }
  }

  private opQueue: Promise<unknown> = Promise.resolve();

  private enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opQueue.then(fn, fn);
    this.opQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async killCurrentProc(): Promise<void> {
    const p = this.proc;
    if (p && p.exitCode === null) {
      const waitExit = (timeoutMs: number) =>
        new Promise<boolean>((resolve) => {
          if (p.exitCode !== null) {
            resolve(true);
            return;
          }
          const onExit = () => {
            this.clock.clearTimeout(t);
            resolve(true);
          };
          const t = this.clock.setTimeout(() => {
            p.off?.('exit', onExit);
            resolve(p.exitCode !== null);
          }, timeoutMs);
          t.unref?.();
          p.once('exit', onExit);
        });

      // The server alone first: when its compiler (an esbuild child) dies before it does, the page being
      // rendered at that moment fails with "The service is no longer running", as if the site were broken.
      try {
        p.kill('SIGTERM');
      } catch (err) {
        ignoreCodes(err, ['ESRCH'], 'astro: stop dev server (already exited)');
      }
      const exitedGracefully = await waitExit(1_500);
      if (exitedGracefully) signalProcessGroup(p, 'SIGTERM'); // whatever it left behind
      if (!exitedGracefully && p.exitCode === null) {
        signalProcessGroup(p, 'SIGKILL');
        await waitExit(1_000);
      }
      p.stdout?.destroy?.();
      p.stderr?.destroy?.();
    }
    if (this.proc === p) {
      this.proc = null;
    }
  }

  async start(): Promise<{ originalBase: string; previewBase: string }> {
    return this.enqueueOp(async () => {
      this.inCrashRecovery = false;
      await this.ensureWrapperConfig();
      await this.spawnAndWait();
      return { originalBase: this.originalBase, previewBase: this.previewBase };
    });
  }

  async pause(): Promise<void> {
    return this.enqueueOp(async () => {
      this.clearRestartTimer();
      this.inCrashRecovery = false;
      this.paused = true;
      this.intentionalStop = true;
      this.ready = false;
      this.state = 'paused';
      await this.killCurrentProc();
    });
  }

  async resume(): Promise<void> {
    return this.enqueueOp(async () => {
      if (!this.paused && this.ready && this.proc && this.proc.exitCode === null) {
        return;
      }
      await this.ensureWrapperConfig();
      await this.spawnAndWait();
    });
  }

  async restart(): Promise<void> {
    return this.enqueueOp(async () => {
      this.clearRestartTimer();
      this.inCrashRecovery = false;
      this.intentionalStop = true;
      this.paused = false;
      this.ready = false;
      this.crashCount = 0;
      this.crashTimestamps = [];
      await this.killCurrentProc();
      // Astro 5's glob-loader skips re-parsing entries whose file digest matches `.astro/data-store.json`
      // when `content-config-digest` also matches. Clearing `data-store.json` on explicit restart
      // guarantees a fresh ContentLayer sync from disk after schema races, undos, or syncs.
      await fs
        .rm(path.join(this.opts.repoRoot, '.astro', 'data-store.json'), { force: true })
        .catch((e) => ignore(e, 'astro: clear content data-store on restart'));
      await this.ensureWrapperConfig();
      await this.spawnAndWait();
    });
  }

  async stop(): Promise<void> {
    return this.enqueueOp(async () => {
      this.clearRestartTimer();
      this.inCrashRecovery = false;
      this.intentionalStop = true;
      this.paused = false;
      this.ready = false;
      await this.killCurrentProc();
      if (this.wrapperConfigPath) {
        await fs
          .unlink(this.wrapperConfigPath)
          .catch((e) => ignoreCodes(e, ['ENOENT'], 'astro: remove wrapper config on stop'));
      }
    });
  }
}
