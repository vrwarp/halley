/**
 * Durable server evidence for Halley Help (Node only: import `@halley/shared/log-files`).
 *
 * Layout under the log directory (`HALLEY_LOG_DIR`; in Docker a volume both containers mount):
 *
 *   <dir>/<component>/<startIso>-<pid>-<n>.jsonl   rolling JSONL log files, newest last
 *   <dir>/crash-notes/<atIso>-<component>-<id>.json one note per unexpected exit
 *   <dir>/restarts/<component>.json                 restart counter
 *
 * Components: `control-plane`, `supervisor`, `runner` (every runner's lines, written by the
 * supervisor, each line carrying its `sessionId`).
 *
 * Writing never throws and never crashes the process: on a write error (disk full, permissions)
 * lines are kept in a memory ring only, the writer reports itself `partial`, retries later, and
 * when it can write again it first writes a `LOG_GAP` line saying how many lines were lost.
 */
import fs from 'node:fs';
import path from 'node:path';

export type LogComponent = 'control-plane' | 'supervisor' | 'runner';
export const LOG_COMPONENTS: readonly LogComponent[] = ['control-plane', 'supervisor', 'runner'];

export interface LogRetention {
  /** One file's size before a new one starts. */
  maxFileBytes: number;
  /** Files kept per component (the newest). */
  maxFiles: number;
  /** Anything older than this is deleted. */
  maxAgeMs: number;
  /** All files under the log directory together (logs and crash notes). */
  maxTotalBytes: number;
}

const MB = 1024 * 1024;
const DAY_MS = 86_400_000;

/** Defaults from owner decision 10: 5 × 10 MB per component, 14 days, about 200 MB overall. */
export const DEFAULT_LOG_RETENTION: LogRetention = {
  maxFileBytes: 10 * MB,
  maxFiles: 5,
  maxAgeMs: 14 * DAY_MS,
  maxTotalBytes: 200 * MB,
};

function envNumber(env: Record<string, string | undefined>, name: string, fallback: number, min: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

/**
 * Retention from the environment: `HALLEY_LOG_FILE_MB`, `HALLEY_LOG_FILES`,
 * `HALLEY_LOG_RETENTION_DAYS`, `HALLEY_LOG_TOTAL_MB`.
 */
export function logRetentionFromEnv(env: Record<string, string | undefined> = process.env): LogRetention {
  return {
    maxFileBytes: Math.round(envNumber(env, 'HALLEY_LOG_FILE_MB', 10, 0.01) * MB),
    maxFiles: Math.round(envNumber(env, 'HALLEY_LOG_FILES', 5, 1)),
    maxAgeMs: Math.round(envNumber(env, 'HALLEY_LOG_RETENTION_DAYS', 14, 0.001) * DAY_MS),
    maxTotalBytes: Math.round(envNumber(env, 'HALLEY_LOG_TOTAL_MB', 200, 0.01) * MB),
  };
}

/**
 * Blanks what looks like a credential: GitHub and API tokens, `Bearer …` values, and JSON fields
 * named like a key, token, secret or password. Applied to every line before it is kept.
 */
export function redactSecrets(line: string): string {
  return line
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{20,})/g, '[redacted]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]')
    .replace(
      /("[A-Za-z_]*(?:token|Token|apiKey|api_key|ApiKey|secret|Secret|password|Password|authorization|Authorization)"\s*:\s*")(?:[^"\\]|\\.)*"/g,
      '$1[redacted]"',
    );
}

/** The parts of `node:fs` the writer uses, so tests can make the disk "full". */
export interface LogFs {
  mkdirSync: typeof fs.mkdirSync;
  openSync: typeof fs.openSync;
  writeSync: (fd: number, data: string) => number;
  closeSync: typeof fs.closeSync;
  readdirSync: (dir: string) => string[];
  statSync: (p: string) => { size: number; mtimeMs: number; isFile(): boolean };
  unlinkSync: typeof fs.unlinkSync;
}

const realFs: LogFs = {
  mkdirSync: fs.mkdirSync,
  openSync: fs.openSync,
  writeSync: (fd, data) => fs.writeSync(fd, data),
  closeSync: fs.closeSync,
  readdirSync: (dir) => fs.readdirSync(dir),
  statSync: (p) => fs.statSync(p),
  unlinkSync: fs.unlinkSync,
};

export interface RollingLogStatus {
  component: LogComponent;
  dir: string;
  /** True while lines cannot be written (they are kept in memory only). */
  partial: boolean;
  /** Lines that never reached disk since the process started. */
  droppedLines: number;
  lastError: string | null;
  currentFile: string | null;
}

export interface RollingLogFileOptions {
  dir: string;
  component: LogComponent;
  retention?: Partial<LogRetention>;
  /** Buffered lines are written at least this often (ms). 0 writes every line at once. */
  flushMs?: number;
  /** Lines kept in memory as well (the fallback when the disk fails). */
  ringLines?: number;
  now?: () => number;
  fs?: LogFs;
  /** After a write error, wait this long before trying the disk again. */
  retryMs?: number;
}

const MAX_LINE_CHARS = 16_000;

/**
 * One component's rolling JSONL log. `append` is cheap (buffered); `flushSync` writes
 * synchronously and is what fatal handlers call (the last gasp).
 */
export class RollingLogFile {
  readonly component: LogComponent;
  readonly dir: string;
  private readonly root: string;
  private retention: LogRetention;
  private readonly flushMs: number;
  private readonly ringMax: number;
  private readonly now: () => number;
  private readonly fs: LogFs;
  private readonly retryMs: number;
  private pending: string[] = [];
  private ring: string[] = [];
  private fd: number | null = null;
  private currentFile: string | null = null;
  private currentBytes = 0;
  private fileSeq = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failedSince: number | null = null;
  private retryAt = 0;
  private dropped = 0;
  private droppedSinceGap = 0;
  private lastError: string | null = null;
  private closed = false;

  constructor(opts: RollingLogFileOptions) {
    this.root = opts.dir;
    this.component = opts.component;
    this.dir = path.join(opts.dir, opts.component);
    this.retention = { ...DEFAULT_LOG_RETENTION, ...opts.retention };
    this.flushMs = opts.flushMs ?? 250;
    this.ringMax = opts.ringLines ?? 1500;
    this.now = opts.now ?? Date.now;
    this.fs = opts.fs ?? realFs;
    this.retryMs = opts.retryMs ?? 30_000;
  }

  /** Changes retention at runtime (an admin setting later). Applied at the next roll or prune. */
  setRetention(r: Partial<LogRetention>): void {
    this.retention = { ...this.retention, ...r };
  }

  getRetention(): LogRetention {
    return { ...this.retention };
  }

  /** Queues one line (a JSON object without a trailing newline). Never throws. */
  append(line: string): void {
    if (this.closed) return;
    const safe = redactSecrets(line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line);
    this.ring.push(safe);
    if (this.ring.length > this.ringMax) this.ring.splice(0, this.ring.length - this.ringMax);
    this.pending.push(safe);
    if (this.pending.length > 10_000) {
      // The disk cannot keep up (or is gone): keep the newest, count the rest as lost
      const over = this.pending.length - 10_000;
      this.pending.splice(0, over);
      this.noteDropped(over);
    }
    if (this.flushMs === 0) this.flushSync();
    else if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flushSync();
      }, this.flushMs);
      this.timer.unref?.();
    }
  }

  /** The newest lines kept in memory, oldest first. */
  recentLines(): string[] {
    return [...this.ring];
  }

  status(): RollingLogStatus {
    return {
      component: this.component,
      dir: this.dir,
      partial: this.failedSince !== null,
      droppedLines: this.dropped,
      lastError: this.lastError,
      currentFile: this.currentFile,
    };
  }

  /** Writes everything queued, synchronously. Safe to call from fatal handlers. Never throws. */
  flushSync(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending.length === 0) return;
    if (this.failedSince !== null && this.now() < this.retryAt) {
      this.noteDropped(this.pending.length);
      this.pending = [];
      return;
    }
    const lines = this.pending;
    this.pending = [];
    try {
      if (this.failedSince !== null) {
        // Back after a failure: say what is missing before anything else
        const gap = JSON.stringify({
          ts: new Date(this.now()).toISOString(),
          level: 'warn',
          code: 'LOG_GAP',
          msg: 'log lines were lost while the disk could not be written',
          dropped: this.droppedSinceGap,
          gapFrom: new Date(this.failedSince).toISOString(),
        });
        lines.unshift(gap);
      }
      let batch = '';
      for (const l of lines) {
        const chunk = `${l}\n`;
        if (this.fd === null || this.currentBytes + batch.length + chunk.length > this.retention.maxFileBytes) {
          if (batch) this.writeBatch(batch);
          batch = '';
          this.roll();
        }
        batch += chunk;
      }
      if (batch) this.writeBatch(batch);
      if (this.failedSince !== null) {
        this.failedSince = null;
        this.droppedSinceGap = 0;
      }
    } catch (err) {
      this.failedSince ??= this.now();
      this.retryAt = this.now() + this.retryMs;
      this.lastError = err instanceof Error ? `${(err as NodeJS.ErrnoException).code ?? err.name}: ${err.message}` : String(err);
      // The gap line (if any) is not a lost log line
      this.noteDropped(lines.filter((l) => !l.includes('"code":"LOG_GAP"')).length);
      this.closeFd();
    }
  }

  close(): void {
    this.flushSync();
    this.closed = true;
    this.closeFd();
  }

  private noteDropped(n: number): void {
    this.dropped += n;
    this.droppedSinceGap += n;
  }

  private writeBatch(batch: string): void {
    if (this.fd === null) throw new Error('log file not open');
    this.fs.writeSync(this.fd, batch);
    this.currentBytes += Buffer.byteLength(batch);
  }

  private closeFd(): void {
    if (this.fd === null) return;
    const fd = this.fd;
    this.fd = null;
    try {
      this.fs.closeSync(fd);
    } catch (err) {
      // Nothing more can be done with a descriptor that will not close; remember why
      this.lastError = `close: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private roll(): void {
    this.closeFd();
    this.fs.mkdirSync(this.dir, { recursive: true });
    const stamp = new Date(this.now()).toISOString().replace(/:/g, '-');
    const name = `${stamp}-${process.pid}-${this.fileSeq++}.jsonl`;
    this.currentFile = path.join(this.dir, name);
    this.fd = this.fs.openSync(this.currentFile, 'a');
    this.currentBytes = 0;
    this.prune();
  }

  /** Applies retention to this component and to the whole log directory. Never throws. */
  prune(): void {
    try {
      pruneLogDir(this.root, this.retention, { now: this.now(), fs: this.fs, keep: this.currentFile });
    } catch (err) {
      this.lastError = `prune: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}

interface FileEntry {
  path: string;
  size: number;
  mtimeMs: number;
  /** Only rolling log files count against `maxFiles`. */
  component: string | null;
}

function listFilesSafe(dir: string, lfs: LogFs): string[] {
  try {
    return lfs.readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

/**
 * Deletes what retention does not keep: per component only the newest `maxFiles` log files;
 * anything older than `maxAgeMs`; then the oldest files until everything fits `maxTotalBytes`.
 * The file being written (`keep`) and restart counters are never deleted.
 */
export function pruneLogDir(
  root: string,
  retention: LogRetention,
  opts: { now?: number; fs?: LogFs; keep?: string | null } = {},
): { deleted: string[] } {
  const lfs = opts.fs ?? realFs;
  const now = opts.now ?? Date.now();
  const files: FileEntry[] = [];
  for (const sub of [...LOG_COMPONENTS, 'crash-notes']) {
    const dir = path.join(root, sub);
    for (const name of listFilesSafe(dir, lfs)) {
      const p = path.join(dir, name);
      try {
        const st = lfs.statSync(p);
        if (!st.isFile()) continue;
        files.push({ path: p, size: st.size, mtimeMs: st.mtimeMs, component: sub === 'crash-notes' ? null : sub });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
  }
  const doomed = new Set<string>();
  // Names start with an ISO time, so name order is age order
  const byComponent = new Map<string, FileEntry[]>();
  for (const f of files) {
    if (!f.component) continue;
    const list = byComponent.get(f.component) ?? [];
    list.push(f);
    byComponent.set(f.component, list);
  }
  for (const list of byComponent.values()) {
    list.sort((a, b) => path.basename(a.path).localeCompare(path.basename(b.path)));
    for (const f of list.slice(0, Math.max(0, list.length - retention.maxFiles))) doomed.add(f.path);
  }
  for (const f of files) if (now - f.mtimeMs > retention.maxAgeMs) doomed.add(f.path);
  const kept = files.filter((f) => !doomed.has(f.path)).sort((a, b) => a.mtimeMs - b.mtimeMs);
  let total = kept.reduce((s, f) => s + f.size, 0);
  for (const f of kept) {
    if (total <= retention.maxTotalBytes) break;
    if (f.path === opts.keep) continue;
    doomed.add(f.path);
    total -= f.size;
  }
  doomed.delete(opts.keep ?? '');
  const deleted: string[] = [];
  for (const p of doomed) {
    try {
      lfs.unlinkSync(p);
      deleted.push(p);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
  return { deleted };
}

// ---------------------------------------------------------------------------------------------
// Crash notes and restart counters
// ---------------------------------------------------------------------------------------------

export interface CrashNote {
  v: 1;
  at: string;
  component: LogComponent;
  /** The runner's session id, or the process name. */
  id: string;
  exitCode: number | null;
  signal: string | null;
  /** Exit 137 or SIGKILL: most likely out of memory. */
  oom: boolean;
  uptimeMs: number | null;
  /** Request ids the process was serving when it exited. */
  inFlightRequestIds: string[];
  /** The last lines it wrote (up to 50), credentials blanked. */
  lastLines: string[];
}

/** Writes a crash note synchronously. Returns its path, or null when it could not be written. */
export function writeCrashNote(root: string, note: Omit<CrashNote, 'v'>, lfs: Pick<LogFs, 'mkdirSync'> = realFs): string | null {
  const dir = path.join(root, 'crash-notes');
  const safeId = note.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'process';
  const file = path.join(dir, `${note.at.replace(/:/g, '-')}-${note.component}-${safeId}.json`);
  const body: CrashNote = { v: 1, ...note, lastLines: note.lastLines.slice(-50).map(redactSecrets) };
  try {
    lfs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(body)}\n`);
    return file;
  } catch (err) {
    process.stderr.write(
      `${JSON.stringify({ ts: new Date().toISOString(), level: 'warn', code: 'CRASH_NOTE_WRITE_FAILED', msg: 'could not write crash note', err: String(err) })}\n`,
    );
    return null;
  }
}

/** Reads every crash note (newest last). Unreadable notes are skipped. */
export function readCrashNotes(root: string): CrashNote[] {
  const dir = path.join(root, 'crash-notes');
  const out: CrashNote[] = [];
  for (const name of listFilesSafe(dir, realFs).sort()) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as CrashNote;
      if (parsed && parsed.v === 1) out.push(parsed);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
    }
  }
  return out;
}

export interface RestartRecord {
  component: LogComponent;
  /** Starts counted since `since`. The first start counts as 1, so restarts = count - 1. */
  count: number;
  since: string;
  /** The most recent start times (up to 100), oldest first. */
  starts: string[];
}

const RESTART_KEEP = 100;

/**
 * Counts this process start in `<root>/restarts/<component>.json` (a tiny file). Synchronous and
 * never throws: returns null when the file cannot be written.
 */
export function recordProcessStart(root: string, component: LogComponent, at: Date = new Date()): RestartRecord | null {
  const dir = path.join(root, 'restarts');
  const file = path.join(dir, `${component}.json`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const prev = readRestartRecord(root, component);
    const iso = at.toISOString();
    const rec: RestartRecord = prev
      ? { component, count: prev.count + 1, since: prev.since, starts: [...prev.starts, iso].slice(-RESTART_KEEP) }
      : { component, count: 1, since: iso, starts: [iso] };
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec));
    fs.renameSync(tmp, file);
    return rec;
  } catch (err) {
    process.stderr.write(
      `${JSON.stringify({ ts: new Date().toISOString(), level: 'warn', code: 'RESTART_COUNT_WRITE_FAILED', msg: 'could not record process start', err: String(err) })}\n`,
    );
    return null;
  }
}

export function readRestartRecord(root: string, component: LogComponent): RestartRecord | null {
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(root, 'restarts', `${component}.json`), 'utf8')) as RestartRecord;
    return rec && typeof rec.count === 'number' && Array.isArray(rec.starts) ? rec : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' || err instanceof SyntaxError) return null;
    throw err;
  }
}

/** Restarts (starts after the first) within `[fromMs, toMs]`, e.g. "restarted 6 times since 09:10". */
export function restartsBetween(rec: RestartRecord | null, fromMs: number, toMs: number = Date.now()): number {
  if (!rec) return 0;
  const first = Date.parse(rec.since);
  return rec.starts.filter((s) => {
    const t = Date.parse(s);
    return t >= fromMs && t <= toMs && t !== first;
  }).length;
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

export interface LogFileInfo {
  path: string;
  component: LogComponent;
  /** When the file was started (from its name), epoch ms. */
  startedMs: number;
  mtimeMs: number;
  size: number;
}

/** The log files of `component` (or all), oldest first. */
export function listLogFiles(root: string, component?: LogComponent): LogFileInfo[] {
  const out: LogFileInfo[] = [];
  for (const c of component ? [component] : LOG_COMPONENTS) {
    const dir = path.join(root, c);
    for (const name of listFilesSafe(dir, realFs)) {
      if (!name.endsWith('.jsonl')) continue;
      const m = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z)-/.exec(name);
      const startedMs = m ? Date.parse(m[1]!.replace(/T(\d{2})-(\d{2})-(\d{2})/, 'T$1:$2:$3')) : 0;
      try {
        const st = fs.statSync(path.join(dir, name));
        out.push({ path: path.join(dir, name), component: c, startedMs, mtimeMs: st.mtimeMs, size: st.size });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
  }
  return out.sort((a, b) => a.startedMs - b.startedMs || a.path.localeCompare(b.path));
}
