import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { errCode, ignore, ignoreExpected } from './log.js';

/** Raised when a job's AbortSignal fired (cancel or shutdown). */
export class CancelledError extends Error {
  constructor(message = 'cancelled') {
    super(message);
    this.name = 'CancelledError';
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CancelledError();
}

/** Signals the whole process group of a child spawned with `detached: true`, then the child itself. */
export function killProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (err) {
      // group already gone (or child not a group leader): fall through to the direct kill
      if (errCode(err) !== 'ESRCH' && errCode(err) !== 'EPERM') ignore(err, 'proc: signal process group', { signal });
    }
  }
  try {
    child.kill(signal);
  } catch (err) {
    ignoreExpected(err, 'proc: signal child (already exited)', { signal });
  }
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Bytes of combined stdout+stderr kept (the tail). Default 256 KiB. */
  maxOutputBytes?: number;
  /** Aborting kills the whole process group. */
  signal?: AbortSignal;
  /** Text written to stdin. */
  input?: string;
}

export interface RunResult {
  code: number;
  /** stdout only (capped to the tail). */
  stdout: string;
  /** stdout and stderr interleaved as they arrived (capped to the tail). */
  output: string;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: Error;
}

class TailBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  constructor(private readonly max: number) {}
  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size > this.max * 2 && this.chunks.length > 1) {
      this.size -= this.chunks.shift()!.length;
    }
  }
  toString(): string {
    const all = Buffer.concat(this.chunks);
    return (all.length > this.max ? all.subarray(all.length - this.max) : all).toString('utf8');
  }
}

/**
 * Runs a command in its own process group and never rejects: callers branch on `code`. A timeout
 * or an abort kills the entire group (SIGTERM, then SIGKILL after 3 s) so pnpm/vite/esbuild
 * grandchildren do not outlive the job.
 */
export function run(file: string, args: readonly string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const max = opts.maxOutputBytes ?? 256 * 1024;
    const out = new TailBuffer(max);
    const combined = new TailBuffer(max);
    let timedOut = false;
    let cancelled = false;
    if (opts.signal?.aborted) {
      resolve({ code: 1, stdout: '', output: '', timedOut: false, cancelled: true });
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn(file, [...args], {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        detached: true,
        stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({ code: 1, stdout: '', output: '', timedOut: false, cancelled: false, spawnError: err as Error });
      return;
    }
    let killTimer: NodeJS.Timeout | null = null;
    const terminate = () => {
      killProcessGroup(child, 'SIGTERM');
      killTimer = setTimeout(() => killProcessGroup(child, 'SIGKILL'), 3_000);
      killTimer.unref();
    };
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          terminate();
        }, opts.timeoutMs)
      : null;
    const onAbort = () => {
      cancelled = true;
      terminate();
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (c: Buffer) => {
      out.push(c);
      combined.push(c);
    });
    child.stderr?.on('data', (c: Buffer) => combined.push(c));
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on('error', (err) => ignoreExpected(err, 'proc: stdin closed early'));
      child.stdin.end(opts.input);
    }
    let settled = false;
    const finish = (code: number, spawnError?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout: out.toString(), output: combined.toString(), timedOut, cancelled, spawnError });
    };
    child.on('error', (err) => finish(1, err));
    child.on('close', (code, sig) => finish(sig || timedOut || cancelled ? code || 1 : (code ?? 1)));
  });
}

/** Last `maxChars` of `text`, cut at a line start, with a marker when something was dropped. */
export function tail(text: string, maxChars = 4000): string {
  const trimmed = text.replace(/\s+$/, '');
  if (trimmed.length <= maxChars) return trimmed;
  const cut = trimmed.slice(trimmed.length - maxChars);
  const nl = cut.indexOf('\n');
  return `[...]\n${nl >= 0 && nl < 200 ? cut.slice(nl + 1) : cut}`;
}

/** Asks the OS for a free TCP port on `host`. */
export function freePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('Failed to allocate a port'))));
    });
  });
}

let atomicSeq = 0;

/** Writes a file atomically: temp file in the same directory, fsync, rename. */
export async function writeFileAtomic(filePath: string, data: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${++atomicSeq}`);
  try {
    const fh = await fs.open(tmp, 'w');
    try {
      await fh.writeFile(data, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch((e) => ignore(e, 'fs: remove temp file after failed write'));
    throw err;
  }
}

/** Reads and parses a JSON file; `null` when it does not exist. Other errors (and bad JSON) are logged. */
export async function readJsonFile(filePath: string): Promise<unknown | null> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (errCode(err) !== 'ENOENT') ignore(err, 'fs: read json file', { filePath });
    return null;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    ignore(err, 'fs: parse json file', { filePath });
    return null;
  }
}

export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch (err) {
    if (errCode(err) !== 'ENOENT' && errCode(err) !== 'ENOTDIR') ignore(err, 'fs: probe path', { p });
    return false;
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}
