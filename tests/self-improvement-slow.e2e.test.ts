/**
 * Self-improvement, end to end: the scenarios that need many real builds of Halley.
 *
 * Runs only with HALLEY_E2E_SLOW=1 (about seven builds, some eight minutes). That is longer than
 * the suite's watchdog allows a whole run, so give it more: HALLEY_E2E_WATCHDOG_MS=1500000.
 * The stack is the one of
 * `self-improvement.e2e.test.ts`: real control plane, developer service, canary launcher and two
 * workspaces hosts; scripted model, fake GitHub, mail written to disk.
 *
 * - A slow-lane change (it alters an existing test) is checked and reviewed before any build
 *   contains it.
 * - A build whose supervisor does not stay up: the launcher returns to the last good build, the
 *   improved version stays usable, and the developer gets the change back.
 * - Checks that keep failing: two repairs, then the change is taken off, its users are emailed
 *   first, and the next build is without it.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { E2E_CODE_REPO, startStack, type HalleyStack } from './e2e-harness.js';
import {
  Client,
  createDraft,
  fileReport,
  followLogs,
  getReport,
  logTail,
  readOutbox,
  REPORTS,
  runTurn,
  saveLogs,
  selfImprovementModel,
  waitFor,
  waitForReport,
  type ModelLog,
} from './self-improvement-support.js';

const REPORTER = { email: 'robin.reporter@example.org', name: 'Robin Reporter' };
const ADMIN = { email: 'admin@thecrossing.website', name: 'Avery Admin' };

describe.skipIf(process.env.HALLEY_E2E_SLOW !== '1')('self-improvement, end to end: builds that go wrong', () => {
  let stack: HalleyStack;
  let admin: Client;
  let reporter: Client;
  let stopFollowing: () => void = () => undefined;
  const model: ModelLog = { triage: 0, developer: [], reviewer: 0 };

  const status = () => admin.get('/api/improvements/status');
  const audit = async () => (await admin.get<{ rows: Array<{ action: string; summary: string }> }>('/api/improvements/audit')).rows;
  const logText = () => stack.logs.join('');
  const builds = async () => (await fs.readdir(path.join(stack.dataDir, 'builds'))).filter((b) => /^\d{8}T/.test(b)).sort();
  const canaryState = async () =>
    JSON.parse(await fs.readFile(path.join(stack.dataDir, 'builds', 'canary-state.json'), 'utf8')) as {
      running: string;
      lastGood: string | null;
      failed: string[];
    };
  const quiet = (what: string, timeoutMs: number) =>
    waitFor(
      what,
      async () => {
        const s = await status();
        return s.canary.state === 'ok' && s.developer.state === 'idle' && s.developer.queued === 0 ? s : null;
      },
      timeoutMs,
      async () => `${JSON.stringify(await status())}\n${logTail(stack, 60)}`,
    );

  beforeAll(async () => {
    stack = await startStack('si-slow', { improvements: {}, anthropic: selfImprovementModel(model) });
    stopFollowing = followLogs(stack, 'self-improvement-slow');
    admin = new Client(() => stack.baseUrl, ADMIN.email, ADMIN.name);
    await admin.signIn();
    await admin.post('/api/admin/allowlist', { kind: 'email', value: REPORTER.email, role: 'contributor' });
    reporter = new Client(() => stack.baseUrl, REPORTER.email, REPORTER.name);
    await reporter.signIn();
    // The reporter uses the improved version: they are among the people a removal is announced to
    await reporter.post('/api/improvements/side', { side: 'improved' });
    await waitFor('the improved version and the developer to be up', async () => {
      const s = await status();
      return s.canary?.state === 'ok' && s.developer?.state === 'idle';
    }, 60_000);
  }, 120_000);

  afterAll(async () => {
    stopFollowing();
    if (stack) await saveLogs(stack, 'self-improvement-slow');
    await stack?.close();
  }, 60_000);

  it('holds a slow-lane change back until its checks and the reviewer have passed', async () => {
    const report = await fileReport(reporter, 'slowLane');
    // The developer's own job checks it and builds nothing
    const checked = await waitForReport(reporter, report.id, 'the slow-lane change to be live and ready', (r) => r.change?.state === 'ready', 240_000, stack);
    expect(checked.status).toBe('ready');
    const log = logText();
    const workDone = log.indexOf('"msg":"jobs: done"', log.indexOf('"type":"work","report":1'));
    const handedOver = log.indexOf('"msg":"build: handed over"');
    expect(workDone).toBeGreaterThan(0);
    // The first build was handed over after the work job (with its checks) had ended, by a rebuild
    expect(handedOver).toBeGreaterThan(workDone);
    expect(log.slice(0, handedOver)).toContain('"type":"rebuild"');
    expect(model.reviewer).toBe(1);
    // Checked once, before it went live: no second round of checks afterwards
    expect(log.match(/"msg":"jobs: started"[^\n]*"type":"checks"/g) ?? []).toHaveLength(0);
    expect(await builds()).toHaveLength(1);
    // The pull request says what the evidence run found: the altered test passes either way
    const pr = stack.fakeGitHub.listPrs(E2E_CODE_REPO).find((p) => p.headBranch === 'halley-fix/1-feature')!;
    expect(pr.draft).toBe(false);
    expect(pr.body).toContain('new tests fail without the change: NOT as expected');
    expect(pr.body).toContain('new tests pass with the change: as expected');
    await quiet('everything to settle after the slow-lane change', 120_000);
  }, 300_000);

  it('returns to the last good build when a new one does not stay up, and gives the change back to the developer', async () => {
    const good = (await status()).canary.buildId as string;
    const report = await fileReport(admin, 'supervisorExit');
    expect(report.number).toBe(2);

    // The build passes its trial run, is handed over, and its supervisor leaves again and again
    const rejected = await waitFor(
      'the launcher to give up on the build',
      async () => {
        const state = await canaryState();
        return state.failed.length > 0 ? state : null;
      },
      240_000,
      () => logTail(stack, 80),
    );
    const broken = rejected.failed[0]!;
    expect(broken).not.toBe(good);
    await waitFor('the improved version to be back on the last good build', async () => {
      const s = await status();
      return s.canary.state === 'ok' && s.canary.buildId === good;
    }, 60_000, async () => JSON.stringify(await status()));
    await waitFor('the refusal to be written down', async () => (await audit()).some((r) => r.action === 'canary.build_rejected'), 60_000);

    // Nothing of it counted as live: nobody was invited, and the report says it is being corrected
    const admins = await admin.get('/api/improvements/status');
    expect(admins.invitation).toBeNull();

    // The improved version is usable meanwhile: a draft there takes a turn
    const draft = await createDraft(reporter, 'Carol service');
    expect(draft.side).toBe('improved');
    await runTurn(reporter, draft.id, 'Please announce carol-service', 'The announcement "carol-service" is on the home page now.');

    // The developer corrects it; the next build holds and the change goes live
    const live = await waitForReport(admin, report.id, 'the corrected change of Report 2 to be ready', (r) => r.change?.state === 'ready', 300_000, stack);
    expect(live.status).toBe('ready');
    expect(model.developer.filter((d) => d.report === 'supervisorExit')).toEqual([
      { report: 'supervisorExit', repair: false, hasImage: false },
      { report: 'supervisorExit', repair: true, hasImage: false },
    ]);
    const now = await canaryState();
    expect(now.failed).toContain(broken);
    expect(now.running).not.toBe(broken);
    expect(now.running).not.toBe(good);
    await quiet('everything to settle after the corrected build', 120_000);
  }, 600_000);

  it('takes a change off after two repairs that did not help, telling its users first', async () => {
    const report = await fileReport(reporter, 'brokenTest');
    expect(report.number).toBe(3);
    const gone = await waitForReport(reporter, report.id, 'the change of Report 3 to be taken off', (r) => r.status === 'withdrawn', 540_000, stack);
    expect(gone.change?.state).toBe('withdrawn');
    // One turn to make it, two to repair it
    expect(model.developer.filter((d) => d.report === 'brokenTest').map((d) => d.repair)).toEqual([false, true, true]);
    expect(gone.thread.filter((m) => m.body.includes('A closer look found something to correct')).length).toBe(2);
    expect(gone.thread.at(-1)!.body).toContain('has been taken off the improved version');

    // Its users heard before it went: the announcement was sent before the removal was recorded
    const log = logText();
    const announced = log.indexOf(`A change you use is being taken back: ${REPORTS.brokenTest.title}`);
    const removed = log.indexOf('A change was taken off the improved version (Report 3)');
    expect(announced).toBeGreaterThan(0);
    expect(removed).toBeGreaterThan(announced);
    const mail = (await readOutbox(stack)).filter((m) => m.includes(REPORTER.email) && m.includes('is being taken back'));
    expect(mail.length).toBeGreaterThan(0);
    expect((await audit()).some((r) => r.action === 'change.removed')).toBe(true);

    // The next build is without it
    const s = await quiet('the build without the change', 240_000);
    const current = JSON.parse(await fs.readFile(path.join(stack.dataDir, 'builds', 'current.json'), 'utf8')) as { buildId: string; changes: string[] };
    expect(s.canary.buildId).toBe(current.buildId);
    expect(current.changes).not.toContain(gone.change!.id);
    await expect(fs.stat(path.join(stack.dataDir, 'builds', current.buildId, 'packages/web/src/lib/draft-count-label.ts'))).rejects.toThrow();
    // The other two changes are still in it
    expect(current.changes).toHaveLength(2);
    expect((await getReport(reporter, report.id)).change?.enabled).toBeDefined();
  }, 800_000);
});
