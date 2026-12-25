/**
 * Background site checks: the coordinator that lets the user keep working while checks run, and
 * that brings a failure back to the agent only at a quiet moment. Driven by ManualClock.
 */
import type { SiteChecksStateDto, VerificationCheckResult } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { BackgroundChecks } from '../src/background-checks.js';
import { ManualClock } from '../src/clock.js';

type VerifyResult = { allPassed: boolean; results: VerificationCheckResult[] } | null;

const PASS: VerifyResult = { allPassed: true, results: [] };
const FAIL: VerifyResult = {
  allPassed: false,
  results: [{ name: 'astro build', command: 'npm run build', passed: false, durationMs: 1, output: 'boom' }],
};

function setup(opts: { maxAutoRepairs?: number } = {}) {
  const clock = new ManualClock();
  const pending: Array<(r: VerifyResult) => void> = [];
  const states: SiteChecksStateDto[] = [];
  const repairs: Array<{ whenBusy: boolean }> = [];
  const env = { busy: false, enabled: true, tree: 'tree-1', invalidated: 0, verifyCalls: 0 };
  // eslint-disable-next-line prefer-const
  let handle: { failRepairStart: boolean } & Record<string, any>;
  const checks = new BackgroundChecks({
    clock,
    verify: () => {
      env.verifyCalls += 1;
      return new Promise<VerifyResult>((resolve) => pending.push(resolve));
    },
    invalidate: () => {
      env.invalidated += 1;
    },
    treeKey: async () => env.tree,
    isAgentBusy: () => env.busy,
    enabled: () => env.enabled,
    startRepair: async (_results, whenBusy) => {
      if (handle.failRepairStart) throw new Error('agent runtime is not available');
      repairs.push({ whenBusy });
    },
    onState: (s) => states.push(s),
    autoFixDelayMs: 20_000,
    retryDelayMs: 1_000,
    recheckDelayMs: 15_000,
    maxAutoRepairs: opts.maxAutoRepairs,
  });
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  /** Resolves the oldest unresolved verify call. */
  const finish = async (r: VerifyResult) => {
    await flush();
    const resolve = pending.shift();
    if (!resolve) throw new Error('no verify call in flight');
    resolve(r);
    await flush();
  };
  const status = () => checks.getState().status;
  handle = { clock, checks, env, states, repairs, finish, flush, status, failRepairStart: false };
  return handle;
}

describe('BackgroundChecks', () => {
  it('a pass is silent: no repair, state ends at passed', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.flush();
    expect(t.status()).toBe('running');
    await t.finish(PASS);
    expect(t.status()).toBe('passed');
    expect(t.repairs).toHaveLength(0);
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('a second request for the same tree joins the running checks', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.flush();
    t.checks.request('agent');
    await t.flush();
    expect(t.env.verifyCalls).toBe(1);
  });

  it('files changing stops the run; the next request checks the new tree and the old result is ignored', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.flush();
    t.checks.markDirty('agent');
    expect(t.env.invalidated).toBe(1);
    expect(t.status()).toBe('idle');
    t.env.tree = 'tree-2';
    t.checks.request('agent');
    await t.flush();
    expect(t.env.verifyCalls).toBe(2);
    await t.finish(FAIL); // the stopped run reports late: must not count
    expect(t.status()).toBe('running');
    await t.finish(PASS);
    expect(t.status()).toBe('passed');
    expect(t.repairs).toHaveLength(0);
  });

  it('a failure while idle waits for the user, then starts the fix on its own', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.finish(FAIL);
    expect(t.checks.getState()).toMatchObject({ status: 'awaiting_user', failedChecks: ['astro build'], autoFixInMs: 20_000 });
    t.clock.advance(19_999);
    expect(t.repairs).toHaveLength(0);
    t.clock.advance(1);
    await t.flush();
    expect(t.repairs).toEqual([{ whenBusy: false }]);
    expect(t.status()).toBe('repairing');
  });

  it('user activity cancels the countdown; the fix then waits for the user to ask', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.finish(FAIL);
    t.checks.hold();
    expect(t.checks.getState().autoFixInMs).toBeUndefined();
    t.clock.advance(120_000);
    await t.flush();
    expect(t.repairs).toHaveLength(0);
    expect(t.status()).toBe('awaiting_user');
    await t.checks.fixNow();
    expect(t.repairs).toHaveLength(1);
  });

  it('a failure while the agent is busy is held until the turn ends', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.flush();
    t.env.busy = true; // the user asked something else meanwhile
    await t.finish(FAIL);
    expect(t.status()).toBe('failed_pending');
    expect(t.clock.pendingTimers()).toBe(0);
    expect(t.checks.isActive()).toBe(true);
    t.env.busy = false;
    t.checks.onAgentIdle();
    expect(t.status()).toBe('awaiting_user');
    t.clock.advance(20_000);
    await t.flush();
    expect(t.repairs).toHaveLength(1);
  });

  it('a held failure is dropped when that turn changed files', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.flush();
    t.env.busy = true;
    await t.finish(FAIL);
    t.checks.markDirty('agent');
    t.env.busy = false;
    t.checks.onAgentIdle();
    expect(t.status()).toBe('idle');
    expect(t.repairs).toHaveLength(0);
  });

  it('a preempted run is retried and never reported as a failure', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.finish(null);
    expect(t.status()).toBe('running');
    expect(t.repairs).toHaveLength(0);
    t.clock.advance(1_000);
    await t.finish(PASS);
    expect(t.status()).toBe('passed');
  });

  it('a result for a tree that moved under the run is checked again', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.flush();
    t.env.tree = 'tree-2';
    await t.finish(FAIL);
    expect(t.status()).toBe('running');
    t.clock.advance(0);
    await t.finish(PASS);
    expect(t.status()).toBe('passed');
  });

  it('failures of runs nobody asked the agent for stay silent', async () => {
    const t = setup();
    t.checks.request('other');
    await t.finish(FAIL);
    expect(t.status()).toBe('idle');
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('gives up after the automatic repairs are used; the user can still ask', async () => {
    const t = setup({ maxAutoRepairs: 1 });
    t.checks.request('agent');
    await t.finish(FAIL);
    t.clock.advance(20_000);
    await t.flush();
    expect(t.status()).toBe('repairing');
    // the repair turn ends without changing anything: the same tree still fails
    t.checks.onAgentIdle();
    await t.finish(FAIL);
    expect(t.status()).toBe('gave_up');
    expect(t.repairs).toHaveLength(1);
    await t.checks.fixNow();
    expect(t.repairs).toHaveLength(2);
  });

  it('a repair turn that edits files stays "repairing" and its re-check can pass', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.finish(FAIL);
    await t.checks.fixNow();
    t.env.busy = true;
    t.checks.markDirty('agent');
    expect(t.status()).toBe('repairing');
    t.env.tree = 'tree-2';
    t.checks.request('agent');
    await t.finish(PASS);
    expect(t.status()).toBe('passed');
    expect(t.checks.getState().attempts).toBe(0);
  });

  it('a repair turn that edits again while its own check runs is still checked at the end', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.finish(FAIL);
    await t.checks.fixNow();
    t.env.busy = true;
    t.checks.markDirty('agent');
    t.checks.request('agent');
    await t.flush();
    expect(t.env.verifyCalls).toBe(2);
    t.checks.markDirty('agent'); // one more edit: the check in progress is for the old tree
    await t.finish(null); // stopped by the edit
    t.checks.request('agent');
    await t.flush();
    expect(t.env.verifyCalls).toBe(3);
    t.env.busy = false;
    t.checks.onAgentIdle();
    await t.finish(PASS);
    expect(t.status()).toBe('passed');
  });

  it('a change by the user during a failure re-checks; a still-broken site is reported again, without a countdown', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.finish(FAIL);
    expect(t.checks.getState().autoFixInMs).toBe(20_000);
    t.checks.markDirty(); // inline edit
    t.env.tree = 'tree-2';
    expect(t.checks.getState()).toEqual({ status: 'running', attempts: 0 });
    // the runner's own idle re-check asks as "other": still treated as the agent's
    t.checks.request('other', 15_000);
    t.clock.advance(15_000);
    await t.finish(FAIL);
    expect(t.checks.getState()).toEqual({ status: 'awaiting_user', failedChecks: ['astro build'], attempts: 0 });
    t.clock.advance(120_000);
    await t.flush();
    expect(t.repairs).toHaveLength(0);
    await t.checks.fixNow();
    expect(t.repairs).toHaveLength(1);
  });

  it('a change by the user re-checks on its own even when nothing else asks, and a pass ends it quietly', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.finish(FAIL);
    t.checks.markDirty();
    t.env.tree = 'tree-2';
    t.clock.advance(15_000);
    await t.finish(PASS);
    expect(t.status()).toBe('passed');
    // verified again: later edits by the user are theirs, and stay silent
    t.checks.markDirty();
    expect(t.status()).toBe('idle');
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('after the user touched files, a new agent turn gets a fresh countdown', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.finish(FAIL);
    t.checks.markDirty();
    t.checks.markDirty('agent');
    expect(t.status()).toBe('idle');
    t.env.tree = 'tree-3';
    t.checks.request('agent');
    await t.finish(FAIL);
    expect(t.checks.getState().autoFixInMs).toBe(20_000);
  });

  it("a check of the user's own changes that falls due while the agent is busy runs once the agent is idle", async () => {
    const t = setup();
    t.env.busy = true;
    t.checks.request('other');
    await t.flush();
    expect(t.env.verifyCalls).toBe(0);
    t.env.busy = false;
    t.checks.onAgentIdle();
    await t.flush();
    expect(t.env.verifyCalls).toBe(1);
  });

  it('Fix it while the agent is busy with something else queues the fix behind that turn', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.finish(FAIL);
    t.checks.hold();
    t.env.busy = true; // the user asked a question; it is still being answered
    await t.checks.fixNow();
    expect(t.repairs).toEqual([{ whenBusy: true }]);
    expect(t.status()).toBe('repairing');
  });

  it('a fix that cannot be started leaves the problem on screen for the user', async () => {
    const t = setup();
    t.failRepairStart = true;
    t.checks.request('agent');
    await t.finish(FAIL);
    await t.checks.fixNow();
    expect(t.checks.getState()).toMatchObject({ status: 'awaiting_user', failedChecks: ['astro build'] });
    expect(t.checks.getState().autoFixInMs).toBeUndefined();
  });

  it('a countdown that runs out just as the user starts a turn does not start a fix', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.finish(FAIL);
    t.env.busy = true; // a message was sent without the hold reaching the server first
    t.clock.advance(20_000);
    await t.flush();
    expect(t.repairs).toHaveLength(0);
    expect(t.checks.getState()).toMatchObject({ status: 'awaiting_user' });
    expect(t.checks.getState().autoFixInMs).toBeUndefined();
  });

  it('checks that keep getting preempted stop retrying instead of spinning forever', async () => {
    const t = setup();
    t.checks.request('agent');
    for (let i = 0; i < 6; i++) {
      await t.finish(null);
      t.clock.advance(60_000);
    }
    await t.flush();
    expect(t.status()).toBe('idle');
    expect(t.clock.pendingTimers()).toBe(0);
    expect(t.repairs).toHaveLength(0);
  });

  it('does nothing in a session that cannot be edited', async () => {
    const t = setup();
    t.env.enabled = false;
    t.checks.request('agent');
    await t.flush();
    expect(t.env.verifyCalls).toBe(0);
  });

  it('suppressNextAutoFix still runs checks for status visibility, skips automatic repair countdown, and allows manual fixNow or later normal turns', async () => {
    const t = setup();
    t.checks.markDirty('agent');
    t.checks.suppressNextAutoFix();
    t.checks.request('agent');
    await t.finish(FAIL);

    expect(t.checks.getState()).toMatchObject({
      status: 'awaiting_user',
      failedChecks: ['astro build'],
      attempts: 0,
    });
    expect(t.checks.getState().autoFixInMs).toBeUndefined();

    t.clock.advance(120_000);
    await t.flush();
    expect(t.repairs).toHaveLength(0);

    // User can still explicitly click Fix it
    await t.checks.fixNow();
    expect(t.repairs).toHaveLength(1);

    // A subsequent normal agent turn gets an ordinary autoFixInMs countdown again
    t.checks.markDirty('agent');
    t.env.tree = 'tree-after-suppress';
    t.checks.request('agent');
    await t.finish(FAIL);
    expect(t.checks.getState().autoFixInMs).toBe(20_000);
  });

  it('onAgentAborted cancels countdowns and exits repairing cleanly without auto-relaunching repair', async () => {
    const t = setup();
    t.checks.request('agent');
    await t.finish(FAIL);
    t.clock.advance(20_000);
    await t.flush();
    expect(t.status()).toBe('repairing');
    expect(t.repairs).toHaveLength(1);

    // User clicks Stop during the repair turn
    t.checks.onAgentAborted();
    expect(t.checks.getState()).toMatchObject({
      status: 'awaiting_user',
      failedChecks: ['astro build'],
    });
    expect(t.checks.getState().autoFixInMs).toBeUndefined();

    // Agent becomes idle after abort: must NOT auto-start another repair turn
    t.checks.onAgentIdle();
    t.clock.advance(120_000);
    await t.flush();
    expect(t.repairs).toHaveLength(1);
  });
});
