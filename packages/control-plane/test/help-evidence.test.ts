import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RollingLogFile, recordProcessStart, writeCrashNote } from '@halley/shared/log-files';
import { collectEvidence, toExportableCrashNote, toExportableLogLine } from '../src/help/evidence.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halley-evidence-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const T0 = Date.UTC(2026, 11, 15, 9, 10, 0);
const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

/** Writes lines through the real writers, then closes them (as if the processes had restarted). */
function seed() {
  let now = T0 - 60_000;
  const cp = new RollingLogFile({ dir, component: 'control-plane', flushMs: 0, now: () => now });
  const sup = new RollingLogFile({ dir, component: 'supervisor', flushMs: 0, now: () => now });
  const runner = new RollingLogFile({ dir, component: 'runner', flushMs: 0, now: () => now });
  cp.append(JSON.stringify({ ts: iso(-50_000), level: 'info', msg: 'unrelated', requestId: 'b-zz-1' }));
  cp.append(JSON.stringify({ ts: iso(0), level: 'info', msg: 'http request', requestId: 'b-k7-12', method: 'POST', path: '/api/sessions/abc/publish', status: 202, durationMs: 12.4 }));
  cp.append(JSON.stringify({ ts: iso(5), level: 'info', code: 'PUBLISH_START', msg: 'publish started for Ruth Smith', requestId: 'b-k7-12', runId: 'run-77' }));
  cp.append(JSON.stringify({ ts: iso(60_000), level: 'error', code: 'PUBLISH_FAILED', msg: 'publish failed: ruth@example.org', runId: 'run-77', err: { name: 'RunnerError', message: 'build of "Ruth’s page" timed out', code: 'ETIMEDOUT', stack: 'RunnerError: x\n    at PublishService.run (/app/packages/control-plane/dist/routes/publish.js:10:5)\n    at /home/ruth/x.js:1:1' } }));
  sup.append(JSON.stringify({ ts: iso(1000), level: 'info', msg: 'session git op', requestId: 'b-k7-12', waitedMs: 300 }));
  runner.append(JSON.stringify({ ts: iso(2000), level: 'info', msg: 'build started', sessionId: 's1', requestId: 'b-k7-12' }));
  runner.append(JSON.stringify({ ts: iso(30_000), level: 'warn', msg: 'build is slow', sessionId: 's1' }));
  runner.append('{"ts": torn line');
  now = T0 + 120_000;
  for (const w of [cp, sup, runner]) w.close();
  writeCrashNote(dir, {
    at: iso(61_000),
    component: 'runner',
    id: 's1',
    exitCode: 137,
    signal: 'SIGKILL',
    oom: true,
    uptimeMs: 90_000,
    inFlightRequestIds: ['b-k7-12'],
    lastLines: [JSON.stringify({ ts: iso(30_000), level: 'warn', msg: 'build is slow for Ruth', sessionId: 's1', totalMs: 30_000 }), 'plain astro line'],
  });
  recordProcessStart(dir, 'runner', new Date(T0 - 3600_000));
  recordProcessStart(dir, 'runner', new Date(T0 + 62_000));
}

describe('collectEvidence', () => {
  it('gathers lines by request id from every component, follows run ids, and finds crash notes and restarts', async () => {
    seed();
    const ev = await collectEvidence(dir, { requestIds: ['b-k7-12'] });
    expect(ev.matchedBy).toBe('ids');
    expect(ev.lines.map((l) => [l.component, l.raw.msg])).toEqual([
      ['control-plane', 'http request'],
      ['control-plane', 'publish started for Ruth Smith'],
      ['supervisor', 'session git op'],
      ['runner', 'build started'],
      ['control-plane', 'publish failed: ruth@example.org'], // found through run-77
    ]);
    expect(ev.lines.some((l) => l.raw.msg === 'unrelated')).toBe(false);
    expect(ev.crashNotes).toHaveLength(1);
    expect(ev.crashNotes[0]).toMatchObject({ component: 'runner', exitCode: 137 });
    expect(ev.restarts.runner).toMatchObject({ starts: 2, restartsInWindow: 1 });
    expect(ev.restarts['control-plane'].starts).toBe(0);
    expect(ev.partial).toEqual([]);
  });

  it("an outage's own story (a stop, a restart) is added even when the ids matched (fix round 3)", async () => {
    seed();
    const w = new RollingLogFile({ dir, component: 'control-plane', flushMs: 0, now: () => T0 + 200_000 });
    w.append(JSON.stringify({ ts: iso(150_000), level: 'error', code: 'PRACTICE_REAL_STOP', msg: 'stopping', requestId: 'b-adm-1' }));
    w.append(JSON.stringify({ ts: iso(170_000), level: 'info', code: 'CP_START', msg: 'started' }));
    w.append(JSON.stringify({ ts: iso(171_000), level: 'info', code: 'SOMETHING_ELSE', msg: 'not a lifecycle line' }));
    w.close();
    const ev = await collectEvidence(dir, { requestIds: ['b-k7-12'], lifecycle: { fromMs: T0, toMs: T0 + 300_000 } });
    expect(ev.matchedBy).toBe('ids');
    const story = ev.lines.filter((l) => l.lifecycle).map((l) => l.code);
    expect(story).toEqual(['PRACTICE_REAL_STOP', 'CP_START']);
    // Without the outage window, only the ids
    const plain = await collectEvidence(dir, { requestIds: ['b-k7-12'] });
    expect(plain.lines.some((l) => l.code === 'CP_START')).toBe(false);
  });

  it('falls back to the time window only when the ids match nothing', async () => {
    seed();
    const ev = await collectEvidence(dir, { requestIds: ['b-none-1'], window: { fromMs: T0 + 20_000, toMs: T0 + 40_000 } });
    expect(ev.matchedBy).toBe('time_window');
    expect(ev.lines.map((l) => l.raw.msg)).toEqual(['build is slow']);
    const none = await collectEvidence(dir, { requestIds: ['b-none-1'] });
    expect(none).toMatchObject({ matchedBy: 'none', lines: [] });
  });

  it('reports lost lines (LOG_GAP) and a failing writer as partial', async () => {
    seed();
    const cp = new RollingLogFile({ dir, component: 'control-plane', flushMs: 0, now: () => T0 + 200_000 });
    cp.append(JSON.stringify({ ts: iso(200_000), level: 'warn', code: 'LOG_GAP', dropped: 12, gapFrom: iso(-10_000) }));
    cp.close();
    const ev = await collectEvidence(dir, { requestIds: ['b-k7-12'] }, {
      writerStatus: [{ component: 'supervisor', dir, partial: true, droppedLines: 3, lastError: 'ENOSPC: no space', currentFile: null }],
    });
    expect(ev.partial).toEqual([
      { component: 'control-plane', reason: 'log_gap', dropped: 12 },
      { component: 'supervisor', reason: 'writer_failing', dropped: 3, detail: 'ENOSPC: no space' },
    ]);
  });

  it('works on an empty or missing log directory', async () => {
    const ev = await collectEvidence(path.join(dir, 'nope'), { requestIds: ['b-1'], window: { fromMs: 0, toMs: 1 } });
    expect(ev).toMatchObject({ matchedBy: 'none', lines: [], crashNotes: [], filesRead: 0 });
  });

  it('caps the number of lines, keeping the newest', async () => {
    const w = new RollingLogFile({ dir, component: 'control-plane', flushMs: 0 });
    for (let i = 0; i < 50; i++) w.append(JSON.stringify({ ts: iso(i), level: 'info', msg: `n${i}`, requestId: 'b-a-1' }));
    w.close();
    const ev = await collectEvidence(dir, { requestIds: ['b-a-1'], maxLines: 10 });
    expect(ev.truncated).toBe(true);
    expect(ev.lines.map((l) => l.raw.msg)).toEqual(Array.from({ length: 10 }, (_, i) => `n${40 + i}`));
  });
});

describe('exportable view', () => {
  it('keeps codes, ids, durations, status and Halley frames, and drops every free-text field', async () => {
    seed();
    const ev = await collectEvidence(dir, { requestIds: ['b-k7-12'] });
    const out = ev.lines.map(toExportableLogLine);
    // Changed by design (fix round 1): access lines carry their method and route template (never the raw path)
    expect(out[0]).toEqual({ ts: iso(0), component: 'control-plane', level: 'info', requestId: 'b-k7-12', durations: { durationMs: 12 }, status: 202, method: 'POST', route: '/api/sessions/:x/publish' });
    expect(out[4]).toEqual({
      ts: iso(60_000),
      component: 'control-plane',
      level: 'error',
      code: 'PUBLISH_FAILED',
      runId: 'run-77',
      errName: 'RunnerError',
      errCode: 'ETIMEDOUT',
      frames: [{ file: 'control-plane/dist/routes/publish.js', line: 10, col: 5, fn: 'PublishService.run' }, { file: '<external>' }],
    });
    const text = JSON.stringify(out) + JSON.stringify(ev.crashNotes.map(toExportableCrashNote));
    for (const secret of ['Ruth', 'ruth', 'example.org', 'timed out', 'publish started', 'publish failed', 'http request', '/api/sessions/abc', 'astro line']) {
      expect(text).not.toContain(secret);
    }
  });

  it('reduces a crash note to codes, numbers and request ids', () => {
    seed();
    const [note] = fs.readdirSync(path.join(dir, 'crash-notes')).map((n) => JSON.parse(fs.readFileSync(path.join(dir, 'crash-notes', n), 'utf8')));
    expect(toExportableCrashNote(note)).toEqual({
      at: iso(61_000),
      component: 'runner',
      exitCode: 137,
      signal: 'SIGKILL',
      oom: true,
      uptimeMs: 90_000,
      inFlightRequestIds: ['b-k7-12'],
      lastLines: [{ ts: iso(30_000), component: 'runner', level: 'warn', durations: { totalMs: 30_000 } }],
    });
  });
});

describe('since last good names what it is based on (fix round 1)', () => {
  it('says which request last answered without an error, not "this step"', async () => {
    const { sinceLastGoodLine } = await import('../src/help/brief.js');
    const base = { lastGoodAt: '2026-12-15T00:01:18.682Z', events: [] as unknown[] };
    const failing = { ...base, events: [{ v: 1, t: 1, seq: 0, kind: 'request', requestId: 'b-x-1', method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502 }] };
    // Changed by design (fix round 5): a readable time, as the issue has it; fix round 7: no backticks on the page
    expect(sinceLastGoodLine(failing as never)).toBe('POST /api/sessions/:x/publish last answered without an error for anyone at 15 Dec 00:01:18 UTC.');
    expect(sinceLastGoodLine({ ...base, lastGoodAt: null } as never)).toBeNull();
  });
});
