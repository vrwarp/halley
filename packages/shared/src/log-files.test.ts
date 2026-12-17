import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  RollingLogFile,
  listLogFiles,
  logRetentionFromEnv,
  pruneLogDir,
  readCrashNotes,
  readRestartRecord,
  recordProcessStart,
  restartsBetween,
  writeCrashNote,
  type LogFs,
} from './log-files.js';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'halley-logs-'));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const readAll = (component: 'control-plane' | 'supervisor' | 'runner') =>
  listLogFiles(root, component).flatMap((f) => fs.readFileSync(f.path, 'utf8').split('\n').filter(Boolean));

describe('RollingLogFile', () => {
  it('writes JSONL lines and blanks credentials', () => {
    const w = new RollingLogFile({ dir: root, component: 'control-plane', flushMs: 0 });
    w.append(JSON.stringify({ msg: 'hello', token: 'abc' }));
    w.append(JSON.stringify({ msg: 'Bearer abcdefghijklmnop' }));
    w.close();
    const lines = readAll('control-plane');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('"token":"[redacted]"');
    expect(lines[1]).toContain('Bearer [redacted]');
  });

  it('buffers until flushSync (the last gasp)', () => {
    const w = new RollingLogFile({ dir: root, component: 'supervisor', flushMs: 60_000 });
    w.append('{"a":1}');
    expect(readAll('supervisor')).toHaveLength(0);
    w.flushSync();
    expect(readAll('supervisor')).toEqual(['{"a":1}']);
    w.close();
  });

  it('rolls files at the size cap and keeps only maxFiles', () => {
    let t = Date.UTC(2026, 0, 1);
    const w = new RollingLogFile({
      dir: root,
      component: 'runner',
      flushMs: 0,
      now: () => (t += 1000),
      retention: { maxFileBytes: 200, maxFiles: 3 },
    });
    for (let i = 0; i < 40; i++) w.append(JSON.stringify({ i, pad: 'x'.repeat(40) }));
    w.close();
    const files = listLogFiles(root, 'runner');
    expect(files).toHaveLength(3);
    for (const f of files) expect(f.size).toBeLessThanOrEqual(200);
    const lines = readAll('runner');
    expect(JSON.parse(lines[lines.length - 1]!).i).toBe(39);
  });

  it('falls back to memory on a write error, never throws, and writes a gap line when back', () => {
    let fail = true;
    let now = 1_000_000;
    const fakeFs: LogFs = {
      mkdirSync: fs.mkdirSync,
      openSync: fs.openSync,
      closeSync: fs.closeSync,
      readdirSync: (d) => fs.readdirSync(d),
      statSync: (p) => fs.statSync(p),
      unlinkSync: fs.unlinkSync,
      writeSync: (fd, data) => {
        if (fail) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
        return fs.writeSync(fd, data);
      },
    };
    const w = new RollingLogFile({ dir: root, component: 'control-plane', flushMs: 0, fs: fakeFs, now: () => now, retryMs: 1000 });
    expect(() => w.append('{"n":1}')).not.toThrow();
    w.append('{"n":2}');
    expect(w.status()).toMatchObject({ partial: true, droppedLines: 2 });
    expect(w.status().lastError).toContain('ENOSPC');
    expect(w.recentLines()).toEqual(['{"n":1}', '{"n":2}']);
    fail = false;
    now += 2000;
    w.append('{"n":3}');
    expect(w.status().partial).toBe(false);
    const lines = readAll('control-plane');
    expect(JSON.parse(lines[0]!)).toMatchObject({ code: 'LOG_GAP', dropped: 2 });
    expect(lines[1]).toBe('{"n":3}');
    w.close();
  });

  it('reads retention from the environment', () => {
    expect(logRetentionFromEnv({ HALLEY_LOG_FILE_MB: '1', HALLEY_LOG_FILES: '2', HALLEY_LOG_RETENTION_DAYS: '3', HALLEY_LOG_TOTAL_MB: '4' })).toEqual({
      maxFileBytes: 1024 * 1024,
      maxFiles: 2,
      maxAgeMs: 3 * 86_400_000,
      maxTotalBytes: 4 * 1024 * 1024,
    });
    expect(logRetentionFromEnv({ HALLEY_LOG_FILES: 'nope' }).maxFiles).toBe(5);
  });
});

describe('pruneLogDir', () => {
  it('deletes old files and the oldest beyond the total cap, never the file being written', () => {
    const dir = path.join(root, 'control-plane');
    fs.mkdirSync(dir, { recursive: true });
    const now = Date.now();
    const mk = (name: string, ageDays: number, size: number) => {
      const p = path.join(dir, name);
      fs.writeFileSync(p, 'x'.repeat(size));
      const t = (now - ageDays * 86_400_000) / 1000;
      fs.utimesSync(p, t, t);
      return p;
    };
    const old = mk('2026-01-01T00-00-00.000Z-1-0.jsonl', 20, 10);
    const a = mk('2026-01-10T00-00-00.000Z-1-0.jsonl', 3, 100);
    const b = mk('2026-01-11T00-00-00.000Z-1-0.jsonl', 2, 100);
    const c = mk('2026-01-12T00-00-00.000Z-1-0.jsonl', 1, 100);
    const r = pruneLogDir(root, { maxFileBytes: 1000, maxFiles: 5, maxAgeMs: 14 * 86_400_000, maxTotalBytes: 250 }, { now, keep: c });
    expect(r.deleted.sort()).toEqual([old, a].sort());
    expect(fs.existsSync(b) && fs.existsSync(c)).toBe(true);
  });
});

describe('crash notes and restart counters', () => {
  it('writes and reads crash notes with the last 50 lines', () => {
    const lines = Array.from({ length: 80 }, (_, i) => `line ${i} ghp_abcdefghijklmnopqrstuvwx`);
    const p = writeCrashNote(root, {
      at: '2026-12-15T09:10:00.000Z',
      component: 'runner',
      id: 'sess-1',
      exitCode: 137,
      signal: null,
      oom: true,
      uptimeMs: 5000,
      inFlightRequestIds: ['b-x-1'],
      lastLines: lines,
    });
    expect(p).toBeTruthy();
    const notes = readCrashNotes(root);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.lastLines).toHaveLength(50);
    expect(notes[0]!.lastLines[0]).toBe('line 30 [redacted]');
    expect(notes[0]!.inFlightRequestIds).toEqual(['b-x-1']);
  });

  it('counts process starts', () => {
    const t0 = Date.UTC(2026, 11, 15, 9, 0);
    recordProcessStart(root, 'control-plane', new Date(t0));
    for (let i = 1; i <= 6; i++) recordProcessStart(root, 'control-plane', new Date(t0 + i * 60_000 + 10 * 60_000));
    const rec = readRestartRecord(root, 'control-plane');
    expect(rec?.count).toBe(7);
    expect(restartsBetween(rec, t0 + 10 * 60_000)).toBe(6);
    expect(restartsBetween(rec, t0)).toBe(6);
    expect(readRestartRecord(root, 'runner')).toBeNull();
  });
});
