/**
 * Vitest globalSetup for the e2e suite (runs in the main vitest process).
 *
 * Every test and hook already has a timeout, so a run that is still alive long after that can only be
 * stuck outside a test: a worker that never exits because something keeps its event loop alive (a
 * leaked child process, socket or timer). Instead of hanging silently until CI kills the job, dump the
 * process tree and this process's active handles, then fail the run.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A whole run, not one test: about 5-8 minutes on a CI runner (the site-check journeys run two at
// a time, then the self-improvement group). 12 minutes still catches a hang well inside the
// 20 minutes CI allows the job.
const LIMIT_MS = Number(process.env.HALLEY_E2E_WATCHDOG_MS || 12 * 60_000);
/**
 * Names this run. The harness puts it into the name of every stack directory (see `startStack`;
 * the test workers inherit the variable), so the sweep below only ever reaches processes of this
 * run: two runs on one machine (two checkouts, or one file run next to the full suite) used to
 * kill each other's control planes when either of them finished.
 */
const RUN_ID = `r${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
// Always a fresh one: a suite started from inside another run's stack must not adopt that run's id
process.env.HALLEY_E2E_RUN_ID = RUN_ID;
/** Every e2e stack of this run lives under an os.tmpdir() dir with this prefix. */
const STACK_MARKER = path.join(os.tmpdir(), `halley-e2e-${RUN_ID}-`);

/** Last-resort cleanup: SIGKILL any process whose environment points into an e2e stack dir. */
function sweepStackProcesses(): number {
  if (process.platform !== 'linux') return 0;
  let killed = 0;
  for (const entry of fs.readdirSync('/proc')) {
    const pid = Number(entry);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    let environ = '';
    try {
      environ = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
    } catch {
      continue; // exited meanwhile, or not readable
    }
    if (!environ.includes(STACK_MARKER)) continue;
    try {
      process.kill(pid, 'SIGKILL');
      killed += 1;
    } catch {
      // already gone
    }
  }
  return killed;
}

export default function setup(): () => void {
  const timer = setTimeout(() => {
    console.error(`\n[e2e-watchdog] suite still running after ${Math.round(LIMIT_MS / 1000)}s; dumping state and failing.`);
    try {
      console.error(execFileSync('ps', ['-eo', 'pid,ppid,pgid,etime,stat,cmd', '--forest'], { encoding: 'utf8' }));
    } catch (err) {
      console.error('[e2e-watchdog] ps failed:', err);
    }
    const handles = (process as unknown as { _getActiveHandles?: () => unknown[] })._getActiveHandles?.() ?? [];
    const summary = handles.map((h) => (h as { constructor?: { name?: string } })?.constructor?.name ?? typeof h);
    console.error('[e2e-watchdog] active handles in vitest main:', summary.join(', '));
    console.error(`[e2e-watchdog] killed ${sweepStackProcesses()} e2e stack process(es) before exiting.`);
    process.exit(1);
  }, LIMIT_MS);
  timer.unref();
  return () => {
    clearTimeout(timer);
    const leaked = sweepStackProcesses();
    if (leaked > 0) console.warn(`[e2e-watchdog] teardown killed ${leaked} leaked e2e stack process(es).`);
  };
}
