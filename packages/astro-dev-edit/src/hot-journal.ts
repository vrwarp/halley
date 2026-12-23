import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isMissingPathError, warnUnexpected } from './diagnostics.js';

/**
 * What the dev server knows about changes to the site's files, numbered, so a preview page can tell
 * whether it is up to date and whether live refresh (Vite HMR) is really working.
 *
 * Vite's HMR messages alone cannot answer that: they carry no sequence number, so a page cannot see
 * that it missed one, and when the file watcher itself misses a write (inotify limits, network or
 * container mounts, a write before the watcher was ready) nothing is sent at all.
 */

export type HotChangeKind = 'add' | 'change' | 'unlink';

export interface HotChange {
  rev: number;
  /** Path relative to the repository root, with forward slashes. */
  file: string;
  kind: HotChangeKind;
  /** sha256 of the file when the change was seen; '' when deleted, unreadable or too large. */
  hash: string;
  /** The file watcher missed it; found by a scan. Vite may not ask for a reload for such a change. */
  recovered?: true;
}

export interface HotSnapshot {
  /** Changes whenever `astro dev` (re)starts: revisions of different boots cannot be compared. */
  bootId: string;
  revision: number;
  changes: HotChange[];
  /** The caller asked for changes older than the journal still holds. */
  truncated: boolean;
  /** Changes to the site's files the watcher missed and a scan had to recover, since this boot. */
  missedByWatcher: number;
}

const MAX_CHANGES = 300;
const MAX_HASH_BYTES = 1024 * 1024;
const MAX_SCAN_FILES = 20_000;
const SCAN_DIRS = ['src', 'public'] as const;
/** How long a scan lets the watcher report a fresh write before it counts as missed. */
const WATCHER_GRACE_MS = 1_000;

/** Vite event the dev server sends for every journaled change. */
export const HOT_CHANGE_EVENT = 'halley:change';
export const HOT_PING_EVENT = 'halley:ping';
export const HOT_PONG_EVENT = 'halley:pong';

/**
 * What Astro renders content collections from. It is written about half a second after a content file
 * changed: a page rendered in between has the content file's revision but still the old content, so
 * this file needs a revision of its own.
 */
export const DATA_STORE = '.astro/data-store.json';

export function isIgnoredForRefresh(rel: string): boolean {
  return (
    !rel ||
    rel.startsWith('..') ||
    rel.startsWith('node_modules/') ||
    rel.startsWith('.node_modules.') ||
    rel.startsWith('.git/') ||
    (rel.startsWith('.astro/') && rel !== DATA_STORE) ||
    // the watcher ignores these at any depth: see watch.ignored in integration.ts, and Vite's own list
    /(^|\/)(dist|test-results)\//.test(rel) ||
    rel.includes('.halley-tmp-') ||
    rel.includes('.tmp-')
  );
}

interface Unseen {
  kind: HotChangeKind;
  file: string;
  mtime: number;
}

export class HotJournal {
  readonly bootId = crypto.randomBytes(6).toString('hex');
  private revision = 0;
  private replaying = false;
  private missed = 0;
  private changes: HotChange[] = [];
  /** mtime of every file under SCAN_DIRS as last reported by the watcher (or the baseline scan). */
  private known = new Map<string, number>();
  private readonly root: string;
  private baseline: Promise<void> | null = null;
  private reconciling: Promise<number> | null = null;

  constructor(
    repoRoot: string,
    private readonly opts: {
      onChange?: (change: HotChange) => void;
      /** Feeds a change the watcher missed back through the watcher's own listeners. */
      replay: (kind: HotChangeKind, absFile: string) => void;
      watcherGraceMs?: number;
    },
  ) {
    this.root = path.resolve(repoRoot);
  }

  /** Records what is on disk now; later scans compare against it. */
  start(): Promise<void> {
    this.baseline ??= this.walk().then((files) => {
      // an event reported while the walk ran is newer than what the walk saw
      for (const [file, mtime] of files) if (!this.known.has(file)) this.known.set(file, mtime);
    });
    return this.baseline;
  }

  /**
   * Call when the server starts to accept requests. Astro has written its data store by then, often
   * before the watcher could report it, and every page is rendered from it: nothing to refresh for.
   */
  serving(): void {
    try {
      this.known.set(DATA_STORE, fsSync.statSync(path.join(this.root, DATA_STORE)).mtimeMs);
    } catch (err) {
      if (!isMissingPathError(err)) warnUnexpected(`hot-journal: failed to stat ${DATA_STORE}`, err);
    }
  }

  private rel(absFile: string): string {
    return path.relative(this.root, path.resolve(absFile)).split(path.sep).join('/');
  }

  /** Called for every watcher event. */
  record(kind: HotChangeKind, absFile: string): HotChange | null {
    const file = this.rel(absFile);
    if (isIgnoredForRefresh(file)) return null;
    let hash = '';
    if (kind === 'unlink') {
      this.known.delete(file);
    } else {
      try {
        const st = fsSync.statSync(absFile);
        this.known.set(file, st.mtimeMs);
        if (st.isFile() && st.size <= MAX_HASH_BYTES) {
          hash = crypto.createHash('sha256').update(fsSync.readFileSync(absFile)).digest('hex');
        }
      } catch (err) {
        if (!isMissingPathError(err)) warnUnexpected(`hot-journal: failed to read ${file}`, err);
      }
    }
    const change: HotChange = { rev: ++this.revision, file, kind, hash, ...(this.replaying ? { recovered: true } : {}) };
    this.changes.push(change);
    if (this.changes.length > MAX_CHANGES) this.changes.shift();
    this.opts.onChange?.(change);
    return change;
  }

  get current(): { bootId: string; revision: number } {
    return { bootId: this.bootId, revision: this.revision };
  }

  snapshot(since?: number): HotSnapshot {
    const from = typeof since === 'number' && Number.isFinite(since) && since >= 0 ? since : this.revision;
    const oldest = this.changes[0]?.rev ?? this.revision + 1;
    return {
      ...this.current,
      changes: this.changes.filter((c) => c.rev > from),
      truncated: from < oldest - 1,
      missedByWatcher: this.missed,
    };
  }

  /**
   * Compares the disk with what the watcher reported and replays what it missed. Returns how many
   * changes had to be recovered: anything above 0 means the watcher is not reliable.
   */
  reconcile(): Promise<number> {
    this.reconciling ??= this.reconcileOnce().finally(() => {
      this.reconciling = null;
    });
    return this.reconciling;
  }

  private async reconcileOnce(): Promise<number> {
    await this.start();
    const grace = this.opts.watcherGraceMs ?? WATCHER_GRACE_MS;
    const deadline = Date.now() + 2 * grace;
    // A write from a moment ago is normally still on its way from the watcher. Each gets the full grace
    // period; what is still too fresh at the end is left to the next scan.
    let firstSeen = new Map<string, number>();
    let unseen: Unseen[] = [];
    let missed: Unseen[] = [];
    for (;;) {
      unseen = await this.findUnseen();
      const now = Date.now();
      const stillUnseen = new Map<string, number>();
      for (const u of unseen) {
        const key = `${u.kind}:${u.file}:${u.mtime}`;
        stillUnseen.set(key, firstSeen.get(key) ?? now);
      }
      firstSeen = stillUnseen;
      missed = unseen.filter((u) => now - firstSeen.get(`${u.kind}:${u.file}:${u.mtime}`)! >= grace);
      if (missed.length === unseen.length || now >= deadline) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    for (const { kind, file } of missed) {
      // Astro writes its data store while the server starts, often before the watcher is ready to report
      // it: worth replaying, but no sign of a watcher that does not work
      if (file !== DATA_STORE) this.missed += 1;
      this.replaying = true;
      try {
        this.opts.replay(kind, path.join(this.root, file));
      } finally {
        this.replaying = false;
      }
    }
    if (missed.some((m) => m.file.startsWith('src/'))) {
      // Astro now rewrites its data store, which a watcher that is not working will not report either
      setTimeout(() => {
        this.reconcile().catch((err) => warnUnexpected('hot-journal: scan failed', err));
      }, 1_000).unref();
    }
    return missed.length;
  }

  private async findUnseen(): Promise<Unseen[]> {
    const onDisk = await this.walk();
    const out: Unseen[] = [];
    for (const [file, mtime] of onDisk) {
      const prev = this.known.get(file);
      if (prev === undefined) out.push({ kind: 'add', file, mtime });
      else if (prev !== mtime) out.push({ kind: 'change', file, mtime });
    }
    if (onDisk.size < MAX_SCAN_FILES) {
      for (const file of [...this.known.keys()]) {
        if (!SCAN_DIRS.some((d) => file.startsWith(`${d}/`)) || onDisk.has(file)) continue;
        // the walk leaves out dotfiles and symlinks, which the watcher does report
        const exists = await fs.lstat(path.join(this.root, file)).then(
          () => true,
          (err: unknown) => !isMissingPathError(err),
        );
        if (!exists) out.push({ kind: 'unlink', file, mtime: 0 });
      }
    }
    return out;
  }

  private async walk(): Promise<Map<string, number>> {
    const files = new Map<string, number>();
    const visit = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (!isMissingPathError(err)) warnUnexpected(`hot-journal: failed to list ${dir}`, err);
        return;
      }
      await Promise.all(
        entries.map(async (ent) => {
          if (files.size >= MAX_SCAN_FILES || ent.name.startsWith('.') || ent.name === 'node_modules') return;
          const abs = path.join(dir, ent.name);
          if (ent.isDirectory()) return visit(abs);
          const file = this.rel(abs);
          if (!ent.isFile() || isIgnoredForRefresh(file)) return;
          try {
            files.set(file, (await fs.stat(abs)).mtimeMs);
          } catch (err) {
            // deleted between the listing and the stat: the next scan sees it gone
            if (!isMissingPathError(err)) warnUnexpected(`hot-journal: failed to stat ${file}`, err);
          }
        }),
      );
    };
    await Promise.all(SCAN_DIRS.map((d) => visit(path.join(this.root, d))));
    try {
      files.set(DATA_STORE, (await fs.stat(path.join(this.root, DATA_STORE))).mtimeMs);
    } catch (err) {
      if (!isMissingPathError(err)) warnUnexpected(`hot-journal: failed to stat ${DATA_STORE}`, err);
    }
    return files;
  }
}
