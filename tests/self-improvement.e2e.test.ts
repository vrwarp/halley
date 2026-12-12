/**
 * Self-improvement, end to end (docs/self-improvement.md).
 *
 * One stack: the real control plane with `HALLEY_IMPROVEMENTS=full`, the real developer service,
 * the real canary launcher, and two real workspaces hosts (normal and improved). The code the
 * developer works on is this checkout's own source; it really installs, builds and smoke-tests it,
 * and the launcher really switches the improved version to that build. Only the model (triage,
 * developer, reviewer: see `selfImprovementModel`), GitHub and the mail server are fakes.
 *
 * The steps share the stack and run in order; each one builds on what the one before left behind.
 * A few of them go through the browser the way a person does (the report dialog, "My reports",
 * the invitation card, "What changed", the admin overview); the full walkthrough of the user
 * journeys is `self-improvement-cuj.e2e.test.ts`.
 * The scenarios that need further builds of Halley (a build that breaks on start, checks that
 * keep failing) live in `self-improvement-slow.e2e.test.ts` (set HALLEY_E2E_SLOW=1).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, E2E_CODE_REPO, startStack, type Browser, type HalleyStack } from './e2e-harness.js';
import {
  Client,
  conversationText,
  createDraft,
  fileReport,
  findFiles,
  followLogs,
  getReport,
  gitIn,
  isCanaryChild,
  isCanaryLauncher,
  logTail,
  NOTE_SELECTOR,
  NOTE_TEXT,
  readOutbox,
  REPORTS,
  runTurn,
  saveLogs,
  selfImprovementModel,
  signalAll,
  stackProcesses,
  waitFor,
  waitForReport,
  type ModelLog,
  type ReportView,
  type SessionView,
  TINY_PNG,
  type TranscriptView,
} from './self-improvement-support.js';
import { fileThroughMenu, openAccountMenu, openHalley as openInSeat, sitDown } from './self-improvement-cuj-support.js';

const SITE_REPO = 'test/fixture-site';
const REPORTER = { email: 'riley.reporter@example.org', name: 'Riley Reporter' };
const ADMIN = { email: 'admin@thecrossing.website', name: 'Avery Admin' };

describe('self-improvement, end to end', () => {
  let stack: HalleyStack;
  let browser: Browser;
  let admin: Client;
  let reporter: Client;
  const model: ModelLog = { triage: 0, developer: [], reviewer: 0 };

  let stopFollowing: () => void = () => undefined;

  // Carried from step to step
  let noteReport: ReportView;
  let tallyReport: ReportView;
  let improvedDraft: SessionView;
  let improvedDraftTalk: string[];

  const status = () => admin.get('/api/improvements/status');
  const audit = async () => (await admin.get<{ rows: Array<{ action: string; summary: string }> }>('/api/improvements/audit')).rows;
  const codePrs = () => stack.fakeGitHub.listPrs(E2E_CODE_REPO);

  /**
   * Opens Halley as `who` in a browser and says where they landed and whether the scripted
   * developer's line is on the screen.
   */
  const openHalley = async (who: Client, urlPath = '/'): Promise<{ path: string; note: boolean }> => {
    const context = await browser.newContext();
    await context.addCookies(who.browserCookies());
    try {
      const page = await context.newPage();
      await page.goto(`${stack.baseUrl}${urlPath}`, { waitUntil: 'load' });
      await page.waitForSelector('#root > *', { timeout: 20_000 });
      const note = page.locator(NOTE_SELECTOR);
      const shown = (await note.count()) > 0;
      if (shown) expect(await note.textContent()).toBe(NOTE_TEXT);
      return { path: new URL(page.url()).pathname, note: shown };
    } finally {
      await context.close();
    }
  };

  beforeAll(async () => {
    stack = await startStack('si', { improvements: {}, anthropic: selfImprovementModel(model) });
    stopFollowing = followLogs(stack, 'self-improvement');
    browser = await chromium.launch({ executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    admin = new Client(() => stack.baseUrl, ADMIN.email, ADMIN.name);
    await admin.signIn();
    await admin.post('/api/admin/allowlist', { kind: 'email', value: REPORTER.email, role: 'contributor' });
    reporter = new Client(() => stack.baseUrl, REPORTER.email, REPORTER.name);
    await reporter.signIn();
  }, 120_000);

  afterAll(async () => {
    stopFollowing();
    if (stack) await saveLogs(stack, 'self-improvement');
    await browser?.close();
    await stack?.close();
  }, 60_000);

  it('starts with both versions serving and the developer idle', async () => {
    const s = await waitFor(
      'the improved version and the developer to be up',
      async () => {
        const now = await status();
        return now.canary?.state === 'ok' && now.developer?.state === 'idle' ? now : null;
      },
      60_000,
      async () => `status: ${JSON.stringify(await status())}\n${logTail(stack, 40)}`,
    );
    expect(s.level).toBe('full');
    expect(s.canary.buildId).toBe('image');
    expect(await openHalley(admin)).toEqual({ path: '/', note: false });
  }, 90_000);

  it('takes a report to a live change on the improved version, with a draft pull request', async () => {
    // The reporter files it the way a person does: account menu, dialog, a picture of what they
    // see, send. Then "My reports" lists it.
    const seat = await sitDown(browser, reporter);
    try {
      await openInSeat(seat.page, stack);
      expect(await fileThroughMenu(seat.page, { ...REPORTS.note, picture: TINY_PNG })).toBe(1);
      await seat.page.getByRole('button', { name: 'Done' }).click();
      await openAccountMenu(seat.page);
      await seat.page.getByRole('menuitem', { name: /My reports/ }).click();
      const row = seat.page.getByTestId('report-row-1');
      await row.waitFor({ timeout: 20_000 });
      expect(await row.textContent()).toContain(REPORTS.note.title);
    } finally {
      await seat.close();
    }
    const filed = (await reporter.get<{ reports: ReportView[] }>('/api/improvements/reports')).reports;
    expect(filed.map((r) => r.number)).toEqual([1]);
    noteReport = filed[0]!;

    // Triage, the developer's turn, the build, the launcher's switch: the change is live
    noteReport = await waitForReport(reporter, noteReport.id, 'the change of Report 1 to be live', (r) => ['live', 'checking', 'ready'].includes(r.change?.state ?? ''), 150_000, stack);
    expect(model.triage).toBe(1);
    // One turn of the developer, and its model was shown the screen capture
    expect(model.developer.filter((d) => d.report === 'note')).toEqual([{ report: 'note', repair: false, hasImage: true }]);

    // The improved version runs the new build; the normal version is untouched
    const s = await status();
    expect(s.canary.state).toBe('ok');
    expect(s.canary.buildId).not.toBe('image');
    // Nobody is moved over without asking: both people still get normal Halley, also at /next/
    expect(await openHalley(reporter)).toEqual({ path: '/', note: false });
    expect(await openHalley(admin, '/next/')).toEqual({ path: '/', note: false });

    // (The thread's "this is now live" and the invitation follow the move drill.)
    expect((await reporter.get('/api/improvements/status')).side).toBe('normal');
    expect(noteReport.change?.summary).toBe('A short line at the bottom of the screen now says where ideas go.');

    // A draft pull request on GitHub: the template's sections, and nobody's name or address
    const pr = await waitFor('the draft pull request of Report 1', () => codePrs()[0], 30_000, () => logTail(stack, 40));
    expect(pr.headBranch).toBe('halley-fix/1-feature');
    expect(pr.title).toBe('Report 1: A short line at the bottom of the screen now says where ideas go');
    for (const heading of ['Report 1', 'What changed', 'packages/web/src/lib/suggestion-note.ts']) expect(pr.body).toContain(heading);
    for (const personal of [REPORTER.email, REPORTER.name, 'Riley', ADMIN.email, REPORTS.note.title, 'pass a thought along']) {
      expect(`${pr.title}\n${pr.body}`).not.toContain(personal);
    }
    // The branch on GitHub holds the developer's commit: one commit on top of the code it started from
    expect(stack.fakeGitHub.listPrs(SITE_REPO)).toHaveLength(0);
  }, 200_000);

  it('runs the move drill after the build went live', async () => {
    const rows = await waitFor(
      'the move drill to finish',
      async () => {
        const all = await audit();
        return all.some((r) => r.action === 'drill.passed' || r.action === 'drill.failed') ? all : null;
      },
      120_000,
      () => logTail(stack, 60),
    );
    const drill = rows.find((r) => r.action.startsWith('drill.'))!;
    expect(drill.action, drill.summary).toBe('drill.passed');

    // Only now, with a build that drafts can be moved to, is the reporter invited to try it
    const mine = await waitFor(
      'the invitation of Report 1',
      async () => {
        const now = await reporter.get('/api/improvements/status');
        return now.invitation ? now : null;
      },
      30_000,
      () => logTail(stack, 40),
    );
    expect(mine.invitation.reportNumber).toBe(1);
    expect(mine.side).toBe('normal');
    // ...and the thread says what happened in plain words
    const thread = (await getReport(reporter, noteReport.id)).thread.map((m) => `${m.authorKind}: ${m.body}`).join('\n');
    expect(thread).toContain('This is now live on the improved version');
    await waitFor(
      'the invitation email',
      async () => (await readOutbox(stack)).some((m) => m.includes(REPORTER.email) && m.includes('Ready to try')),
      30_000,
      () => logTail(stack, 40),
    );
  }, 130_000);

  it('files a second report whose change touches the control plane', async () => {
    // Filed now so the developer works on it while the drafts below are used
    tallyReport = await fileReport(admin, 'tally');
    expect(tallyReport.number).toBe(2);
  });

  it('lets the reporter accept the invitation and work in a draft on the improved version', async () => {
    // In the browser: the card, "Try it", the improved version with its label and the change,
    // and "What changed"
    const seat = await sitDown(browser, reporter);
    try {
      await openInSeat(seat.page, stack);
      const card = seat.page.getByTestId('improvement-invitation');
      await card.waitFor({ timeout: 30_000 });
      expect(await card.textContent()).toContain('Report 1');
      await card.getByRole('button', { name: 'Try it' }).click();
      await seat.page.waitForURL(/\/next\//, { timeout: 30_000 });
      await seat.page.locator(NOTE_SELECTOR).waitFor({ timeout: 30_000 });
      expect(await seat.page.getByTestId('improved-label').first().textContent()).toContain('Improved version');
      await openAccountMenu(seat.page);
      await seat.page.getByRole('menuitem', { name: /What changed/ }).click();
      const change = seat.page.getByTestId('change-1');
      await change.waitFor({ timeout: 20_000 });
      expect(await change.textContent()).toContain('A short line at the bottom of the screen now says where ideas go.');
    } finally {
      await seat.close();
    }
    // The admin's improvements area opens on the overview
    const adminSeat = await sitDown(browser, admin);
    try {
      await openInSeat(adminSeat.page, stack);
      await openAccountMenu(adminSeat.page);
      await adminSeat.page.getByRole('menuitem', { name: /^Improvements/ }).click();
      await adminSeat.page.getByRole('tab', { name: /Overview/ }).waitFor({ timeout: 20_000 });
      expect(await adminSeat.page.getByTestId('canary-state').textContent()).toBe('Running');
    } finally {
      await adminSeat.close();
    }
    const mine = await reporter.get('/api/improvements/status');
    expect(mine.side).toBe('improved');
    expect(mine.invitation).toBeNull();
    // Halley now opens at the improved address for the reporter, with the change on the screen;
    // everyone else still gets normal Halley
    expect(await openHalley(reporter)).toEqual({ path: '/next/', note: true });
    expect(await openHalley(admin)).toEqual({ path: '/', note: false });

    improvedDraft = await createDraft(reporter, 'Harvest supper');
    expect(improvedDraft.side).toBe('improved');
    const t = await runTurn(reporter, improvedDraft.id, 'Please announce harvest-supper', 'The announcement "harvest-supper" is on the home page now.');
    improvedDraftTalk = conversationText(t);
    expect(improvedDraftTalk).toEqual(['user: Please announce harvest-supper', 'assistant: Done. The announcement "harvest-supper" is on the home page now.']);

    // The file is in the improved version's workspaces, not in the normal ones
    expect((await findFiles(path.join(stack.dataDir, 'canary'), 'harvest-supper.json')).length).toBeGreaterThan(0);
    expect(await findFiles(path.join(stack.dataDir, 'workspaces'), 'harvest-supper.json')).toHaveLength(0);

    // ...and its checkpoints are backed up to the control plane's mirror, where a broken improved
    // version cannot lose them
    const mirror = path.join(stack.dataDir, 'git-mirror', 'repo.git');
    await waitFor(
      'the draft to be backed up to the mirror',
      async () => {
        const refs = await gitIn(mirror, ['for-each-ref', '--format=%(refname)']);
        for (const ref of refs.split('\n').filter((r) => r && !r.endsWith('/main'))) {
          const files = await gitIn(mirror, ['ls-tree', '-r', '--name-only', ref]);
          if (files.includes('src/content/announcements/harvest-supper.json')) return ref;
        }
        return null;
      },
      60_000,
      async () => `refs in the mirror:\n${await gitIn(mirror, ['for-each-ref', '--format=%(refname) %(objectname:short)'])}`,
    );
  }, 200_000);

  it('moves a normal draft to the improved version and back, keeping the conversation', async () => {
    let draft = await createDraft(admin, 'Advent choir');
    expect(draft.side ?? 'normal').toBe('normal');
    const before = conversationText(await runTurn(admin, draft.id, 'Please announce advent-choir', 'The announcement "advent-choir" is on the home page now.'));

    ({ session: draft } = await admin.post<{ session: SessionView }>(`/api/sessions/${draft.id}/move`, { to: 'improved' }));
    expect(draft.side).toBe('improved');
    const there = await waitFor('the moved draft to answer', async () => {
      const t = await admin.get<TranscriptView>(`/api/sessions/${draft.id}/transcript`);
      return conversationText(t).length >= before.length ? t : null;
    }, 60_000);
    expect(conversationText(there)).toEqual(before);
    expect((await findFiles(path.join(stack.dataDir, 'canary'), 'advent-choir.json')).length).toBeGreaterThan(0);

    const id = draft.id;
    ({ session: draft } = await admin.post<{ session: SessionView }>(`/api/sessions/${id}/move`, { to: 'normal' }));
    expect(draft.id).toBe(id);
    expect(draft.side ?? 'normal').toBe('normal');
    const back = await waitFor('the draft to open on the normal version', () => admin.get<TranscriptView>(`/api/sessions/${id}/transcript`), 60_000);
    // A new conversation starts on the normal version: the earlier one is shown above it, with a note
    expect(back.priorThread?.handoff?.reason).toBeTruthy();
    expect(JSON.stringify(back.priorThread?.entries)).toContain('Please announce advent-choir');
    expect(JSON.stringify(back.priorThread?.entries)).toContain('The announcement \\"advent-choir\\" is on the home page now.');
    expect((await findFiles(path.join(stack.dataDir, 'workspaces'), 'advent-choir.json')).length).toBeGreaterThan(0);
  }, 240_000);

  it('offers "continue on normal" while the improved version is down, and loses nothing', async () => {
    // Hold the launcher still and stop everything it started: the improved version stays down
    const launcher = stackProcesses(stack).filter(isCanaryLauncher);
    expect(launcher).toHaveLength(1);
    signalAll(launcher, 'SIGSTOP');
    try {
      signalAll(stackProcesses(stack).filter(isCanaryChild), 'SIGKILL');
      await waitFor('the improved version to be seen as down', async () => (await status()).canary?.state === 'down', 60_000, async () => JSON.stringify(await status()));

      const res = await reporter.post<{ session: SessionView; continuedFrom: string }>(`/api/sessions/${improvedDraft.id}/continue-on-normal`);
      expect(res.continuedFrom).toBe(improvedDraft.id);
      expect(res.session.id).not.toBe(improvedDraft.id);
      expect(res.session.side ?? 'normal').toBe('normal');
      const copy = await waitFor('the copy on the normal version to open', async () => {
        const t = await reporter.get<TranscriptView>(`/api/sessions/${res.session.id}/transcript`);
        return t.priorThread ? t : null;
      }, 90_000, () => logTail(stack, 60));
      expect(copy.priorThread?.handoff?.reason).toBeTruthy();
      expect(JSON.stringify(copy.priorThread?.entries)).toContain('Please announce harvest-supper');
      const files = await waitFor('the copied files', async () => {
        const found = await findFiles(path.join(stack.dataDir, 'workspaces'), 'harvest-supper.json');
        return found.length > 0 ? found : null;
      }, 60_000);
      expect(files.length).toBeGreaterThan(0);
    } finally {
      signalAll(stackProcesses(stack).filter(isCanaryLauncher), 'SIGCONT');
    }

    // The improved version comes back with the same build; the original draft and its conversation are still there
    await waitFor('the improved version to come back', async () => (await status()).canary?.state === 'ok', 90_000, async () => `${JSON.stringify(await status())}\n${logTail(stack, 60)}`);
    const original = await waitFor('the original draft to answer again', async () => {
      await reporter.post(`/api/sessions/${improvedDraft.id}/wake`);
      const t = await reporter.get<TranscriptView>(`/api/sessions/${improvedDraft.id}/transcript`);
      return conversationText(t).length >= improvedDraftTalk.length ? t : null;
    }, 90_000, () => logTail(stack, 60));
    expect(conversationText(original)).toEqual(improvedDraftTalk);
    const { session } = await reporter.get<{ session: SessionView }>(`/api/sessions/${improvedDraft.id}`);
    expect(session.side).toBe('improved');
  }, 300_000);

  it('publishes from a draft on the improved version, with the checks run by the normal version', async () => {
    const logBefore = stack.logs.join('').length;
    // An editor publishes the contributor's draft
    await admin.post(`/api/sessions/${improvedDraft.id}/publish`, { title: 'Harvest supper', summary: 'Adds the harvest supper announcement.' });
    const sitePr = await waitFor('the site pull request', () => stack.fakeGitHub.listPrs(SITE_REPO)[0], 120_000, () => logTail(stack, 60));
    await waitFor(
      'the publish to complete',
      async () => {
        const { session } = await reporter.get<{ session: SessionView }>(`/api/sessions/${improvedDraft.id}`);
        return ['published', 'merged'].includes(session.status) ? session : null;
      },
      120_000,
      async () => `session: ${JSON.stringify((await reporter.get(`/api/sessions/${improvedDraft.id}`)).session)}\n${logTail(stack, 60)}`,
    );
    expect(stack.fakeGitHub.listPrs(SITE_REPO)[0]!.merged).toBe(true);
    // The checks ran for exactly the published commit, in a throwaway workspace of the normal host
    const verified = stack.logs
      .join('')
      .slice(logBefore)
      .split('\n')
      .filter((l) => l.includes('supervisor: verified commit in throwaway workspace'));
    expect(verified.length).toBeGreaterThan(0);
    const line = verified[verified.length - 1]!;
    expect(line).toContain(sitePr.headSha);
    expect(line).toContain(path.join(stack.dataDir, 'workspaces'));
    expect(line).not.toContain(path.join(stack.dataDir, 'canary'));
    expect(line).toMatch(/allPassed["=: ]+true/);
  }, 260_000);

  it('runs the full checks and the reviewer, then marks the pull request ready', async () => {
    noteReport = await waitForReport(reporter, noteReport.id, 'the change of Report 1 to be ready', (r) => r.change?.state === 'ready', 180_000, stack);
    expect(model.reviewer).toBeGreaterThan(0);
    const pr = codePrs().find((p) => p.headBranch === 'halley-fix/1-feature')!;
    expect(pr.draft).toBe(false);
    // The checks the developer ran are in the description, with the proof that the new test
    // fails without the change and passes with it
    expect(pr.body).toContain('new tests fail without the change');
    expect(pr.body).toContain('new tests pass with the change');
    expect(pr.body).not.toContain(REPORTER.email);
  }, 200_000);

  it('opens a pull request for a change that may not go live, and tells the admins', async () => {
    tallyReport = await waitForReport(admin, tallyReport.id, 'Report 2 to need the maintainer', (r) => r.status === 'needs_maintainer', 180_000, stack);
    expect(tallyReport.change?.state).toBe('blocked');
    const pr = await waitFor('the pull request of Report 2', () => codePrs().find((p) => p.headBranch === 'halley-fix/2-feature'), 60_000, () => logTail(stack, 60));
    expect(pr.body).toContain('packages/control-plane/src/improvements/tally-label.ts');
    expect(pr.body).toMatch(/Not live/);
    // Nothing of it reached the improved version: it still runs the build of Report 1 alone
    const builds = await fs.readdir(path.join(stack.dataDir, 'builds'));
    const current = JSON.parse(await fs.readFile(path.join(stack.dataDir, 'builds', 'current.json'), 'utf8')) as { buildId: string };
    expect(await findFiles(path.join(stack.dataDir, 'builds', current.buildId), 'tally-label.ts')).toHaveLength(0);
    expect(builds.filter((b) => /^\d{8}T/.test(b)), builds.join(', ')).toHaveLength(1);
    const rows = await audit();
    expect(rows.some((r) => /blocked|maintainer/i.test(`${r.action} ${r.summary}`))).toBe(true);
    const mail = (await readOutbox(stack)).filter((m) => m.includes(ADMIN.email) && /Report 2\b/.test(m));
    expect(mail.length).toBeGreaterThan(0);
  }, 260_000);

  it('rebuilds without a change that was switched off, and with it again when switched back on', async () => {
    const changeId = noteReport.change!.id;
    const buildBefore = (await status()).canary.buildId as string;
    await reporter.post(`/api/improvements/changes/${changeId}/off`);
    await waitFor(
      'the improved version to run a build without the change',
      async () => {
        const s = await status();
        return s.canary.state === 'ok' && s.canary.buildId !== buildBefore && s.developer.state === 'idle';
      },
      150_000,
      async () => `${JSON.stringify(await status())}\n${logTail(stack, 60)}`,
    );
    expect(await openHalley(reporter)).toEqual({ path: '/next/', note: false });
    expect((await getReport(reporter, noteReport.id)).change?.enabled).toBe(false);

    // The editor works: a draft on the improved version still takes a turn
    const draft = await createDraft(reporter, 'Winter coats');
    expect(draft.side).toBe('improved');
    await runTurn(reporter, draft.id, 'Please announce winter-coats', 'The announcement "winter-coats" is on the home page now.');

    // An editor switches it back on: the next build has it again
    const buildWithout = (await status()).canary.buildId as string;
    await admin.post(`/api/improvements/changes/${changeId}/on`);
    await waitFor(
      'the improved version to run a build with the change again',
      async () => {
        const s = await status();
        return s.canary.state === 'ok' && s.canary.buildId !== buildWithout && s.developer.state === 'idle';
      },
      150_000,
      async () => `${JSON.stringify(await status())}\n${logTail(stack, 60)}`,
    );
    expect(await openHalley(reporter)).toEqual({ path: '/next/', note: true });
    expect((await getReport(reporter, noteReport.id)).change?.enabled).toBe(true);
  }, 300_000);

  it('marks the change released when the maintainer merged its pull request', async () => {
    const pr = codePrs().find((p) => p.headBranch === 'halley-fix/1-feature')!;
    stack.fakeGitHub.mergePr(pr.number);
    await admin.post('/api/improvements/review/refresh');
    const report = await waitForReport(reporter, noteReport.id, 'Report 1 to be released', (r) => r.status === 'released', 30_000, stack);
    expect(report.change?.state).toBe('released');
    expect((await audit()).some((r) => r.action === 'change.released')).toBe(true);
  }, 60_000);

  it('leaves no process behind when the control plane stops', async () => {
    // A build may be under way (the release above asks for one): the developer, the launcher, the
    // improved version's host and every draft's runner have to go with the control plane
    expect(stackProcesses(stack).length).toBeGreaterThan(3);
    await stack.stopControlPlane();
    await waitFor(
      'every process of the stack to exit',
      () => stackProcesses(stack).length === 0,
      40_000,
      () => stackProcesses(stack).map((p) => `${p.pid} ${p.cmdline.slice(0, 200)}`).join('\n'),
    );
  }, 60_000);
});
