/**
 * Decision 29: the practice switch's admin-only **real stop**. The control plane really stops (its
 * port closes, nothing answers, like a real outage) and comes back by itself after a few minutes, so a
 * rehearsal exercises the whole broken day: the help page's verdict, the waiting tray on phones, the
 * case filed when Halley is back, the outage issue (marked practice, closed by itself).
 *
 * How it comes back without a watchdog (decision 18) and without fighting Docker's restart policy:
 *
 * 1. The admin asks for it. Halley writes a note in its data folder (`help-practice-stop.json`: since,
 *    until, who), flushes Help's evidence, shuts down cleanly (in-flight requests finish, the database
 *    closes, logs are written) and exits with code 75.
 * 2. Whatever runs Halley starts it again at once: Docker's `restart: unless-stopped` (the compose
 *    files), or the local test harness. The new process finds the note and **waits, without
 *    listening**, until `until`, then starts normally. Restarting the container again meanwhile
 *    changes nothing (it reads the same note); deleting the note ends the wait within a second.
 * 3. Back: the note becomes `help-practice-stop.done.json` (with `backAt`), and the window is
 *    remembered as practice so cases left on phones meanwhile are marked as a rehearsal.
 *
 * Only offered where something restarts Halley (`HALLEY_HELP_REAL_STOP=on`, set in the compose
 * files) and only by the process that serves (it registers the handler that exits). A note older
 * than its window, or one asking for more than 15 minutes from now (a clock jump), is ignored.
 * Nothing is lost: phones keep their reports (the tray), case files are written before the stop
 * (intake writes first, evidence is flushed), drafts live in the workspaces and on disk.
 */
import fs from 'node:fs';
import path from 'node:path';
import { announceRealStop } from './practice.js';
import { logger } from '../log.js';
import { rememberPracticeWindow } from './practice.js';

export const REAL_STOP_EXIT_CODE = 75;
const NOTE = 'help-practice-stop.json';
const DONE = 'help-practice-stop.done.json';
/** Never wait longer than this, whatever the note says. */
export const REAL_STOP_MAX_MS = 15 * 60_000;

export interface RealStopNote {
  since: string;
  until: string;
  by: string;
  backAt?: string | null;
}

let handler: ((note: RealStopNote) => void) | null = null;

/** The serving process registers how it stops (a clean shutdown with exit code 75). Tests: null. */
export function setRealStopHandler(fn: ((note: RealStopNote) => void) | null): void {
  handler = fn;
}

/** Whether a real stop can be asked for here, and why not in plain words. */
export function realStopAvailability(env: NodeJS.ProcessEnv = process.env): { available: boolean; why: string | null } {
  if ((env.HALLEY_HELP_REAL_STOP || '').trim().toLowerCase() !== 'on') {
    return { available: false, why: "Nothing here starts Halley again by itself, so it can't really stop. (Halley's Docker setup can: HALLEY_HELP_REAL_STOP=on.)" };
  }
  if (!handler) return { available: false, why: "This copy of Halley can't stop itself." };
  return { available: true, why: null };
}

function readNote(file: string): RealStopNote | null {
  try {
    if (!fs.existsSync(file)) return null;
    const n = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<RealStopNote>;
    if (typeof n.since !== 'string' || typeof n.until !== 'string' || !Number.isFinite(Date.parse(n.since)) || !Number.isFinite(Date.parse(n.until))) return null;
    return { since: n.since, until: n.until, by: typeof n.by === 'string' ? n.by : 'an admin', backAt: typeof n.backAt === 'string' ? n.backAt : null };
  } catch (err) {
    logger.warn('help: the real-stop note could not be read; it is ignored', { code: 'HELP_REAL_STOP_NOTE_BAD', err });
    return null;
  }
}

function writeAtomic(file: string, body: string): void {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, body);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

/** The last real stop (from the done note), within a day. */
export function lastRealStop(dataDir: string, nowMs = Date.now()): RealStopNote | null {
  const done = readNote(path.join(dataDir, DONE));
  if (!done || nowMs - Date.parse(done.until) > 24 * 60 * 60_000) return null;
  return done;
}

/**
 * Starts the real stop: the note first (durably), then the serving process stops itself. The answer
 * goes out before the process exits.
 */
/** Decision 47: how long Halley announces "practice stop in 10 s" before it really stops. */
let announceDefaultMs = 10_000;

/** Tests: a shorter announcement. */
export function setRealStopAnnounceMs(ms: number): void {
  announceDefaultMs = ms;
}

export function startRealStop(dataDir: string, ms: number, by: string, nowMs = Date.now(), announceMs = announceDefaultMs): RealStopNote {
  const { available, why } = realStopAvailability();
  if (!available) throw new Error(why ?? 'not available');
  // Decision 47: the stop is announced first, so phones that are open learn it is practice and keep
  // the banner until Halley is back; the window starts now (the announcement is part of the rehearsal)
  const note: RealStopNote = { since: new Date(nowMs).toISOString(), until: new Date(nowMs + announceMs + Math.min(ms, REAL_STOP_MAX_MS)).toISOString(), by };
  announceRealStop(nowMs, Date.parse(note.until), by);
  fs.mkdirSync(dataDir, { recursive: true });
  writeAtomic(path.join(dataDir, NOTE), JSON.stringify(note));
  logger.info('help: practice: Halley announces a real stop', { code: 'HELP_REAL_STOP_ANNOUNCED', inMs: announceMs, until: note.until });
  const stop = handler!;
  setTimeout(() => {
    logger.error('help: practice: Halley really stops now and starts again by itself', { code: 'PRACTICE_REAL_STOP', practice: 'real_stop', until: note.until });
    setTimeout(() => stop(note), 300).unref?.();
  }, announceMs).unref?.();
  return note;
}

/**
 * At start, before anything listens: when a real stop is on, wait until its time is up (or the note
 * is deleted), then mark it done. Returns the note it waited for, or null.
 */
export async function waitOutRealStop(dataDir: string, opts: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {}): Promise<RealStopNote | null> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const file = path.join(dataDir, NOTE);
  const note = readNote(file);
  if (!note) return null;
  const until = Date.parse(note.until);
  if (until - now() > REAL_STOP_MAX_MS) {
    logger.warn('help: a real-stop note asks for too long; starting now', { code: 'HELP_REAL_STOP_NOTE_BAD', until: note.until });
  } else if (until > now()) {
    logger.info('help: practice: waiting out the real stop before starting', { code: 'HELP_REAL_STOP_WAITING', until: note.until });
    while (now() < until && fs.existsSync(file)) await sleep(Math.min(1000, Math.max(50, until - now())));
  }
  const back: RealStopNote = { ...note, backAt: new Date(now()).toISOString() };
  writeAtomic(path.join(dataDir, DONE), JSON.stringify(back));
  fs.rmSync(file, { force: true });
  logger.info('help: practice: Halley is back after the real stop', { code: 'HELP_REAL_STOP_BACK', since: note.since, until: note.until });
  return back;
}

/** Back after a real stop: its window counts as practice (cases left on phones meanwhile are rehearsals). */
export function rememberRealStop(dataDir: string, nowMs = Date.now()): RealStopNote | null {
  const done = lastRealStop(dataDir, nowMs);
  if (done) rememberPracticeWindow('real_stop', Date.parse(done.since), Date.parse(done.backAt ?? done.until), done.by);
  return done;
}
