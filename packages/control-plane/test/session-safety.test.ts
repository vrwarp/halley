import { afterEach, describe, expect, it } from 'vitest';
import { TRANSCRIPT_CAPTURES_KEPT } from '../src/db.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { KeyedCoalescer, SessionSafetyService } from '../src/session-safety.js';
import { FakeClock } from './helpers/fake-clock.js';
import { cleanupTestDbs, makeTestDb, makeTestSession } from './helpers/safety-fixtures.js';

afterEach(cleanupTestDbs);

/** Lets promise continuations and immediates run without moving the fake clock. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('KeyedCoalescer (branch backup debounce)', () => {
  function setup(run: (key: string) => Promise<unknown> = async () => {}) {
    const clock = new FakeClock();
    const runs: string[] = [];
    const errors: string[] = [];
    const coalescer = new KeyedCoalescer({
      clock,
      delayMs: 2_000,
      run: async (key) => {
        runs.push(key);
        await run(key);
      },
      onError: (key, err) => errors.push(`${key}: ${(err as Error).message}`),
    });
    return { clock, runs, errors, coalescer };
  }

  it('turns a burst of requests into one run after the quiet time', async () => {
    const { clock, runs, coalescer } = setup();
    coalescer.request('a');
    await clock.advance(1_500);
    coalescer.request('a');
    await clock.advance(1_500);
    coalescer.request('a');
    await clock.advance(1_999);
    expect(runs).toEqual([]);
    await clock.advance(1);
    await coalescer.settled();
    expect(runs).toEqual(['a']);
    await flush();
    expect(coalescer.pendingKeys).toEqual([]);
  });

  it('keeps keys independent', async () => {
    const { clock, runs, coalescer } = setup();
    coalescer.request('a');
    await clock.advance(1_000);
    coalescer.request('b');
    await clock.advance(1_000);
    expect(runs).toEqual(['a']);
    await clock.advance(1_000);
    expect(runs).toEqual(['a', 'b']);
  });

  it('a steady stream of requests cannot postpone the run beyond the maximum wait', async () => {
    const { clock, runs, coalescer } = setup();
    // One request a second for a minute: the quiet time never elapses
    for (let i = 0; i < 60 && runs.length === 0; i++) {
      coalescer.request('a');
      await clock.advance(1_000);
    }
    expect(runs).toEqual(['a']);
    // maxWaitMs is 10 x delayMs = 20 s, plus the last quiet time
    expect(clock.now() - Date.parse('2026-01-01T00:00:00Z')).toBeLessThanOrEqual(22_000);
  });

  it('runs once more, not concurrently, when requests arrive during a run', async () => {
    const gate = deferred();
    let active = 0;
    let maxActive = 0;
    const { clock, runs, coalescer } = setup(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      if (runs.length === 1) await gate.promise;
      active--;
    });
    coalescer.request('a');
    await clock.advance(2_000);
    expect(runs).toEqual(['a']);
    coalescer.request('a');
    coalescer.request('a');
    coalescer.request('a');
    await clock.advance(10_000);
    expect(runs).toEqual(['a']);

    gate.resolve();
    await flush();
    await clock.advance(2_000);
    await coalescer.settled();
    expect(runs).toEqual(['a', 'a']);
    expect(maxActive).toBe(1);
  });

  it('reports a failed run and retries on the next request', async () => {
    let fail = true;
    const { clock, runs, errors, coalescer } = setup(async () => {
      if (fail) throw new Error('mirror unreachable');
    });
    coalescer.request('a');
    await clock.advance(2_000);
    await flush();
    expect(errors).toEqual(['a: mirror unreachable']);

    fail = false;
    coalescer.request('a');
    await clock.advance(2_000);
    await flush();
    expect(runs).toEqual(['a', 'a']);
    expect(errors).toHaveLength(1);
  });

  it('forget and dispose drop pending runs', async () => {
    const { clock, runs, coalescer } = setup();
    coalescer.request('a');
    coalescer.request('b');
    coalescer.forget('a');
    expect(coalescer.pendingKeys).toEqual(['b']);
    coalescer.dispose();
    coalescer.request('c');
    await clock.advance(60_000);
    expect(runs).toEqual([]);
  });
});

describe('SessionSafetyService', () => {
  function setup(opts: { backup?: WorkspaceDriver['backupSessionBranch'] | null; transcript?: () => Response } = {}) {
    const clock = new FakeClock();
    const { db } = makeTestDb(clock);
    const backups: string[] = [];
    const fetched: string[] = [];
    const driver = {
      ...(opts.backup === null
        ? {}
        : {
            backupSessionBranch:
              opts.backup ??
              (async (s: { id: string }) => {
                backups.push(s.id);
              }),
          }),
    } as WorkspaceDriver;
    let transcript = opts.transcript ?? (() => Response.json({ entries: [{ role: 'user', text: 'hello' }] }));
    const safety = new SessionSafetyService({
      db,
      driver,
      clock,
      runnerFetch: (async (url: string) => {
        fetched.push(url);
        return transcript();
      }) as never,
    });
    return {
      clock,
      db,
      backups,
      fetched,
      safety,
      setTranscript: (next: () => Response) => {
        transcript = next;
      },
    };
  }

  it('backs the branch up once after a burst of checkpoints, off the request path', async () => {
    const { clock, db, backups, safety } = setup();
    const s = makeTestSession(db);
    safety.noteCheckpoint(s.id);
    safety.noteCheckpoint(s.id);
    safety.noteCheckpoint(s.id);
    // Nothing happened synchronously: the checkpoint's request is not held up
    expect(backups).toEqual([]);
    await clock.advance(1_999);
    expect(backups).toEqual([]);
    await clock.advance(1);
    await safety.settled();
    expect(backups).toEqual([s.id]);
  });

  it('a failed backup does not throw, and the next checkpoint tries again', async () => {
    let attempts = 0;
    const { clock, db, safety } = setup({
      backup: async () => {
        attempts++;
        if (attempts === 1) throw new Error('supervisor unreachable');
      },
    });
    const s = makeTestSession(db);
    safety.noteCheckpoint(s.id);
    await clock.advance(2_000);
    await safety.settled();
    expect(attempts).toBe(1);
    safety.noteCheckpoint(s.id);
    await clock.advance(2_000);
    await safety.settled();
    expect(attempts).toBe(2);
  });

  it('skips drafts with nothing to back up and never races a publish', async () => {
    const { db, backups, safety } = setup();
    const browse = makeTestSession(db, { kind: 'browse' });
    const publishing = makeTestSession(db);
    db.updateSession(publishing.id, { publish_state: 'verifying' });
    const expired = makeTestSession(db);
    db.updateSession(expired.id, { volume_expired_at: '2026-01-01T00:00:00.000Z' });
    const plain = makeTestSession(db);

    expect(await safety.backupBranch(browse.id)).toBe('skipped');
    expect(await safety.backupBranch(publishing.id)).toBe('skipped');
    expect(await safety.backupBranch(expired.id)).toBe('skipped');
    expect(await safety.backupBranch('no-such-session')).toBe('skipped');
    expect(await safety.backupBranch(plain.id)).toBe('backed_up');
    expect(backups).toEqual([plain.id]);
  });

  it('does nothing when the driver cannot back branches up, or the draft was deleted meanwhile', async () => {
    const without = setup({ backup: null });
    const a = makeTestSession(without.db);
    without.safety.noteCheckpoint(a.id);
    await without.clock.advance(10_000);
    expect(await without.safety.backupBranch(a.id)).toBe('skipped');

    const { clock, db, backups, safety } = setup();
    const b = makeTestSession(db);
    safety.noteCheckpoint(b.id);
    safety.noteTurnEnded(b.id);
    safety.forget(b.id);
    db.deleteSession(b.id);
    await clock.advance(10_000);
    await safety.settled();
    expect(backups).toEqual([]);
  });

  it('captures the transcript at the end of a turn', async () => {
    const { clock, db, fetched, safety } = setup();
    const s = makeTestSession(db);
    db.updateSession(s.id, { runner_url: 'http://runner:4001' });
    safety.noteTurnEnded(s.id);
    expect(fetched).toEqual([]);
    await clock.advance(500);
    await safety.settled();
    expect(fetched).toEqual(['http://runner:4001/internal/transcript']);
    const latest = db.getLatestTranscriptCapture(s.id);
    expect(JSON.parse(latest!.transcriptJson)).toEqual({ entries: [{ role: 'user', text: 'hello' }] });
    expect(latest!.sessionId).toBe(s.id);
    expect(latest!.capturedAt).toBe(new Date(clock.now()).toISOString());
  });

  it('does not store empty, failed or malformed transcripts', async () => {
    const { db, safety, setTranscript } = setup({ transcript: () => Response.json({ entries: [] }) });
    const s = makeTestSession(db);
    expect(await safety.captureTranscript(s.id)).toBe('skipped'); // no runner yet
    db.updateSession(s.id, { runner_url: 'http://runner:4001' });
    expect(await safety.captureTranscript(s.id)).toBe('skipped');
    setTranscript(() => new Response('nope', { status: 502 }));
    await expect(safety.captureTranscript(s.id)).rejects.toThrow(/HTTP 502/);
    setTranscript(() => new Response('<html>'));
    await expect(safety.captureTranscript(s.id)).rejects.toThrow(/not JSON/);
    expect(db.getLatestTranscriptCapture(s.id)).toBeNull();
  });

  it('a failing capture is logged, not thrown, and the next turn tries again', async () => {
    const { clock, db, safety, setTranscript } = setup({ transcript: () => new Response('down', { status: 503 }) });
    const s = makeTestSession(db);
    db.updateSession(s.id, { runner_url: 'http://runner:4001' });
    safety.noteTurnEnded(s.id);
    await clock.advance(500);
    await safety.settled();
    expect(db.getLatestTranscriptCapture(s.id)).toBeNull();
    setTranscript(() => Response.json({ entries: [1] }));
    safety.noteTurnEnded(s.id);
    await clock.advance(500);
    await safety.settled();
    expect(db.getLatestTranscriptCapture(s.id)).not.toBeNull();
  });
});

describe('transcript captures and sides in the database', () => {
  it('keeps the last five captures per draft, newest first', async () => {
    const clock = new FakeClock();
    const { db } = makeTestDb(clock);
    const a = makeTestSession(db);
    const b = makeTestSession(db);
    expect(TRANSCRIPT_CAPTURES_KEPT).toBe(5);
    for (let i = 1; i <= 8; i++) {
      db.saveTranscriptCapture(a.id, JSON.stringify({ turn: i }));
      await clock.advance(1_000);
    }
    db.saveTranscriptCapture(b.id, JSON.stringify({ turn: 'b' }));

    const kept = db.listTranscriptCaptures(a.id);
    expect(kept.map((c) => JSON.parse(c.transcriptJson).turn)).toEqual([8, 7, 6, 5, 4]);
    expect(db.getLatestTranscriptCapture(a.id)!.transcriptJson).toBe('{"turn":8}');
    // Another draft's captures are not counted or pruned
    expect(db.listTranscriptCaptures(b.id)).toHaveLength(1);
    expect(kept[0]!.capturedAt > kept[4]!.capturedAt).toBe(true);
  });

  it('does not store the same transcript twice in a row', () => {
    const { db } = makeTestDb(new FakeClock());
    const s = makeTestSession(db);
    const first = db.saveTranscriptCapture(s.id, '{"entries":[1]}');
    const again = db.saveTranscriptCapture(s.id, '{"entries":[1]}');
    expect(again.id).toBe(first.id);
    expect(db.listTranscriptCaptures(s.id)).toHaveLength(1);
  });

  it('removes captures with their draft', () => {
    const { db } = makeTestDb(new FakeClock());
    const s = makeTestSession(db);
    db.saveTranscriptCapture(s.id, '{"entries":[1]}');
    db.deleteSession(s.id);
    expect(db.listTranscriptCaptures(s.id)).toEqual([]);
  });

  it('drafts and users start on the normal side; DTOs only mention the improved side', () => {
    const { db } = makeTestDb(new FakeClock());
    const normal = makeTestSession(db);
    const improved = makeTestSession(db, { side: 'improved' });
    const alice = db.getUserByEmail('alice@example.com')!;
    expect(db.getSession(normal.id)!.side).toBe('normal');
    expect(db.getSession(improved.id)!.side).toBe('improved');
    expect(db.toSessionDto(db.getSession(normal.id)!, alice)).not.toHaveProperty('side');
    expect(db.toSessionDto(db.getSession(improved.id)!, alice).side).toBe('improved');

    expect(db.getUserSide(alice.id)).toBe('normal');
    expect(alice).not.toHaveProperty('side');
    db.setUserSide(alice.id, 'improved');
    expect(db.getUserSide(alice.id)).toBe('improved');
    expect(db.getUserById(alice.id)!.side).toBe('improved');
    // The user's side does not move drafts that already exist
    expect(db.getSession(normal.id)!.side).toBe('normal');

    expect(db.resetAllUserSides()).toBe(1);
    expect(db.getUserSide(alice.id)).toBe('normal');
    expect(db.getUserSide('no-such-user')).toBe('normal');
  });
});
