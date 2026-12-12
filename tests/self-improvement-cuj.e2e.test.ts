/**
 * Self-improvement, the walkthrough: eighteen journeys of the people who use the feature, each
 * driven through the real web app in a real browser (docs/self-improvement.md, "Walkthrough").
 *
 * Runs only with HALLEY_E2E_SLOW=1. Three stacks, one after the other (never side by side: each
 * builds all of Halley several times), about twenty real builds in all. That is far longer than
 * the suite's watchdog allows a run, so give it more:
 *
 *   HALLEY_E2E_SLOW=1 HALLEY_E2E_WATCHDOG_MS=3600000 \
 *     HALLEY_E2E_CHROMIUM_PATH=/path/to/chromium \
 *     pnpm exec vitest run -c vitest.e2e.config.ts tests/self-improvement-cuj.e2e.test.ts
 *
 * With HALLEY_E2E_SHOTS_DIR set, every journey also leaves screenshots there
 * (`cuj<NN>-<step>-<slug>.png`, two device pixels per CSS pixel) and `manifest.json` says what
 * each one shows. Emails and pull request descriptions are shown as simple pages made from what
 * the stack really sent.
 *
 * Nothing is answered in Halley's place: no request of a page is intercepted. The stacks are the
 * ones of `self-improvement.e2e.test.ts` (real control plane, developer service, canary launcher,
 * two workspaces hosts; scripted model, fake GitHub, mail written to disk). The seams used are
 * listed in the docs: the scripted model's reports, `POST /api/improvements/dev/advance-time`,
 * an email written into the mail-on-disk inbox, a commit on the code repository's base branch,
 * and a restart of the control plane with a changed environment.
 *
 * The steps of a group share its stack and run in order; each builds on what the one before left.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, E2E_CODE_REPO, startStack, type Browser, type HalleyStack, type Page } from './e2e-harness.js';
import {
  ADMIN,
  advanceTime,
  CONTRIBUTOR,
  CUJ_REPORTS,
  cujModel,
  deliverEmail,
  EDITOR,
  EDITOR_NORMAL,
  emptyLog,
  fileThroughMenu,
  fillReportDialog,
  MAINTAINER,
  mailPage,
  openAccountMenu,
  openHalley,
  outbox,
  pullRequestPage,
  SAVED_NOTE_SELECTOR,
  SAVED_NOTE_TEXT,
  sendReportDialog,
  shotOfPage,
  signedIn,
  sitDown,
  step,
  TYPING_HINT_SELECTOR,
  TYPING_HINT_TEXT,
  VOLUNTEER,
  VOLUNTEER_A,
  VOLUNTEER_B,
  waitForMail,
  Walkthrough,
  type CujReportKey,
  type Journey,
  type Seat,
} from './self-improvement-cuj-support.js';
import {
  Client,
  conversationText,
  createDraft,
  followLogs,
  gitIn,
  isCanaryChild,
  isCanaryLauncher,
  logTail,
  REPORTS,
  runTurn,
  saveLogs,
  signalAll,
  stackProcesses,
  waitFor,
  waitForReport,
  type ReportView,
  type SessionView,
  type TranscriptView,
} from './self-improvement-support.js';

const SLOW = process.env.HALLEY_E2E_SLOW === '1';
const SITE_REPO = 'test/fixture-site';
const HOUR = 60 * 60_000;

const walkthrough = new Walkthrough();

/** What every group needs: a stack, a browser, people who are signed in, and ways to look at reports. */
class Scene {
  stack!: HalleyStack;
  browser!: Browser;
  admin!: Client;
  readonly model = emptyLog();
  /** How far the stack's time was moved forward; browsers opened later are that far ahead too. */
  aheadMs = 0;
  private stopFollowing: () => void = () => undefined;
  private readonly seats: Seat[] = [];
  private readonly people = new Map<string, Client>();

  constructor(
    private readonly label: string,
    private readonly adminPerson: { email: string; name: string } = ADMIN,
  ) {}

  async start(env: NodeJS.ProcessEnv = {}): Promise<void> {
    await walkthrough.init();
    this.stack = await startStack(this.label, {
      improvements: {},
      anthropic: cujModel(this.model),
      // A cap the walkthrough does not reach by accident (journey 18 sets its own, in the settings)
      env: { HALLEY_ADMIN_EMAILS: `${ADMIN.email},${MAINTAINER.email}`, HALLEY_DEVELOPER_DAILY_CAP_USD: '20', ...env },
    });
    this.stopFollowing = followLogs(this.stack, this.label);
    this.browser = await chromium.launch({ executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    this.admin = await this.person(this.adminPerson);
  }

  async stop(): Promise<void> {
    this.stopFollowing();
    await walkthrough.save();
    if (this.stack) await saveLogs(this.stack, this.label);
    await this.browser?.close();
    await this.stack?.close();
  }

  /** The signed-in API client of a person (contributors are put on the allowlist first). */
  async person(who: { email: string; name: string }, role?: 'contributor'): Promise<Client> {
    const known = this.people.get(who.email);
    if (known) return known;
    if (role) await this.admin.post('/api/admin/allowlist', { kind: 'email', value: who.email, role });
    const client = await signedIn(this.stack, who);
    this.people.set(who.email, client);
    return client;
  }

  /** After a restart of the control plane (a new address): everyone signs in again. */
  async everyoneSignsInAgain(): Promise<void> {
    for (const client of this.people.values()) await client.signIn();
  }

  /** A browser window of `who`; closed with the scene unless closed earlier. */
  async seat(who: Client | null, opts: { phone?: boolean } = {}): Promise<Seat> {
    const seat = await sitDown(this.browser, who, { ...opts, ...(this.aheadMs ? { aheadMs: this.aheadMs } : {}) });
    this.seats.push(seat);
    return seat;
  }

  async later(hours: number): Promise<void> {
    await advanceTime(this.admin, hours);
    this.aheadMs += hours * HOUR;
  }

  status = () => this.admin.get('/api/improvements/status');
  audit = async () => (await this.admin.get<{ rows: Array<{ action: string; summary: string }> }>('/api/improvements/audit')).rows;
  codePrs = () => this.stack.fakeGitHub.listPrs(E2E_CODE_REPO);

  async reportByNumber(number: number): Promise<ReportView> {
    const { reports } = await this.admin.get<{ reports: Array<{ id: string; number: number }> }>('/api/improvements/reports?scope=all');
    const row = reports.find((r) => r.number === number);
    if (!row) throw new Error(`there is no Report ${number}`);
    return (await this.admin.get<{ report: ReportView }>(`/api/improvements/reports/${row.id}`)).report;
  }

  waitReport(number: number, what: string, pred: (r: ReportView) => boolean, timeoutMs: number): Promise<ReportView> {
    return waitFor(
      `Report ${number}: ${what}`,
      async () => {
        const r = await this.reportByNumber(number);
        return pred(r) ? r : null;
      },
      timeoutMs,
      async () => {
        const r = await this.reportByNumber(number);
        return `report: status=${r.status} change=${JSON.stringify(r.change)}\nthread:\n${r.thread.map((m) => `  [${m.authorKind}/${m.kind}] ${m.body}`).join('\n')}\n${logTail(this.stack, 60)}`;
      },
    );
  }

  quiet(what: string, timeoutMs: number) {
    return waitFor(
      what,
      async () => {
        const s = await this.status();
        return s.canary.state === 'ok' && s.developer.state === 'idle' && s.developer.queued === 0 ? s : null;
      },
      timeoutMs,
      async () => `${JSON.stringify(await this.status())}\n${logTail(this.stack, 60)}`,
    );
  }

  bothVersionsUp() {
    return waitFor(
      'the improved version and the developer to be up',
      async () => {
        const s = await this.status();
        return s.canary?.state === 'ok' && s.developer?.state === 'idle';
      },
      90_000,
      async () => `${JSON.stringify(await this.status())}\n${logTail(this.stack, 40)}`,
    );
  }
}

const LIVE = ['live', 'checking', 'ready', 'reworking'];
const isLive = (r: ReportView) => LIVE.includes(r.change?.state ?? '');
const threadOf = (r: ReportView) => r.thread.map((m) => m.body).join('\n');

/** Waits until the preview of the open draft shows the site (the frame has a heading). */
async function previewReady(page: Page): Promise<void> {
  await page.waitForSelector('iframe', { timeout: 60_000 });
  await page.frameLocator('iframe').first().locator('h1').first().waitFor({ timeout: 60_000 });
}

/** Starts a draft from the first screen and waits for its preview. */
async function startDraft(page: Page, title: string): Promise<string> {
  await page.getByPlaceholder(/Easter service times|Update Youth Summer Camp/).fill(title);
  await page.getByRole('button', { name: /New (edit|proposal)/ }).click();
  await page.waitForURL(/session=/, { timeout: 60_000 });
  await previewReady(page);
  return new URL(page.url()).searchParams.get('session')!;
}

/** Asks the assistant of the open draft (desktop layout) and waits for its answer. */
async function askAssistant(page: Page, text: string, expectReply: string): Promise<void> {
  const chat = page.locator('textarea').first();
  await chat.fill(text);
  await chat.press('Enter');
  await page.getByText(expectReply).first().waitFor({ timeout: 90_000 });
  // The turn is over when the assistant no longer offers to stop
  await page.getByRole('button', { name: 'Stop', exact: true }).first().waitFor({ state: 'hidden', timeout: 60_000 });
}

/** The same on a phone, where the chat is a card that opens over the preview. */
async function askAssistantOnPhone(page: Page, text: string, expectReply: string): Promise<void> {
  await page.locator('button[aria-label="Open Halley chat"]').click();
  const card = page.locator('[role="dialog"][aria-label="Halley chat"]');
  await card.waitFor({ state: 'visible', timeout: 10_000 });
  await card.locator('textarea').fill(text);
  await card.locator('button[aria-label="Send message"]').click();
  await card.getByText(expectReply).first().waitFor({ timeout: 90_000 });
}

async function openReportPage(page: Page, stack: HalleyStack, report: ReportView, base = '/'): Promise<void> {
  await openHalley(page, stack, `${base}?view=reports&report=${report.id}`);
  await page.getByTestId('report-status').waitFor({ timeout: 20_000 });
}

async function openAdminSection(page: Page, stack: HalleyStack, section: string, base = '/'): Promise<void> {
  await openHalley(page, stack, `${base}?view=improvements&section=${section}`);
  await page.getByRole('tab', { name: /Overview/ }).waitFor({ timeout: 20_000 });
}

/** Journey 8 has two halves, on two stacks: a change taken back (group B) and one turned off and on (group A). */
const j8 = walkthrough.journey(8, 'A change is taken back after its checks keep failing; another is turned off and on again', 'Robin, a contributor; Noor, a contributor; Erin, an editor');

/** A commit on the base branch of the code repository, as a merge of the maintainer would leave it. */
async function commitOnBase(stack: HalleyStack, file: string, content: string, message: string): Promise<string> {
  const dir = stack.codeRepo!.dir;
  await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
  await fs.writeFile(path.join(dir, file), content);
  await gitIn(dir, ['add', '-A']);
  await gitIn(dir, ['commit', '-q', '-m', message]);
  return gitIn(dir, ['rev-parse', 'HEAD']);
}

// =============================================================================================
// Group B: when things go wrong
// =============================================================================================

const ROBIN = { email: 'robin@example.org', name: 'Robin Reporter' };

describe.skipIf(!SLOW)('self-improvement walkthrough B: when things go wrong', () => {
  const scene = new Scene('cuj-b');
  let robin: Client;
  let vera: Client;
  let j11: Journey, j16: Journey, j18: Journey;
  const numbers: Record<string, number> = {};
  let newHead = '';

  const fileAs = async (who: Client, key: string, input: { kind: 'bug' | 'feature'; title: string; body: string }, base = '/') => {
    const seat = await scene.seat(who);
    try {
      await openHalley(seat.page, scene.stack, base);
      numbers[key] = await fileThroughMenu(seat.page, input);
    } finally {
      await seat.close();
    }
  };
  const frozenMails = async () => (await outbox(scene.stack)).filter((m) => m.to.includes(ADMIN.email) && m.subject.includes('The improved version is not taking new changes'));

  beforeAll(async () => {
    await scene.start();
    robin = await scene.person(ROBIN, 'contributor');
    vera = await scene.person(VOLUNTEER_A, 'contributor');
    j11 = walkthrough.journey(11, 'The improved version stops taking new changes until Halley is updated', 'Avery, the admin');
    j16 = walkthrough.journey(16, 'It stays that way through the daily restarts, and clears itself once production is updated', 'Avery, the admin');
    j18 = walkthrough.journey(18, "The developer reaches the day's limit", 'Avery, the admin; Robin, a contributor');
    await scene.bothVersionsUp();
    // Robin uses the improved version: he is among the people a removal is announced to
    await robin.post('/api/improvements/side', { side: 'improved' });
  }, 240_000);

  afterAll(() => scene.stop(), 120_000);

  it('journey 8: a change whose checks keep failing is taken back, and the people using it are told first', async () => {
    await fileAs(robin, 'broken', REPORTS.brokenTest, '/next/');
    const live = await scene.waitReport(numbers.broken!, 'to be live', isLive, 300_000);
    expect(live.change?.summary).toBe('A helper now words the count of drafts.');
    const seat = await scene.seat(robin);
    const { page } = seat;
    await openHalley(page, scene.stack, '/next/?view=changes');
    await page.getByTestId(`change-${numbers.broken}`).waitFor({ timeout: 20_000 });
    await j8.shot(page, 'live-being-checked', 'Robin asked for something, and the change went live on the improved version. In the background the full checks are still running.', { fullPage: true });

    // The checks fail; the developer corrects it twice; they still fail; the change comes off
    const gone = await scene.waitReport(numbers.broken!, 'to be taken back', (r) => r.status === 'withdrawn', 900_000);
    expect(gone.change?.state).toBe('withdrawn');
    expect(scene.model.developer.filter((d) => d.report === 'brokenTest' && d.repair)).toHaveLength(2);
    const before = await waitForMail(scene.stack, 'the notice before the removal', (m) => m.to.includes(ROBIN.email) && m.subject.includes('A change you use is being taken back'));
    await shotOfPage(scene.browser, j8, mailPage(before), 'email-before-removal', 'The checks kept failing, also after two corrections. Before the change comes off, the people who use the improved version get an email that says so and why.');
    const mails = await outbox(scene.stack);
    const iBefore = mails.findIndex((m) => m.subject.includes('A change you use is being taken back'));
    const iAfter = mails.findIndex((m) => m.subject.includes(`A change was taken off the improved version (Report ${numbers.broken})`));
    expect(iBefore).toBeGreaterThanOrEqual(0);
    expect(iAfter).toBeGreaterThan(iBefore);

    await openReportPage(page, scene.stack, gone, '/next/');
    const thread = (await page.getByTestId('report-thread').textContent()) ?? '';
    expect(thread).toContain('This change has been taken off the improved version. Why:');
    expect(thread).toContain('The report stays here');
    expect(thread).not.toMatch(/withdrawn|failed checks/i);
    await j8.shot(page, 'thread-taken-back', 'His report says in plain words that the change was taken off, why, and that the report stays open.', { fullPage: true });

    await scene.quiet('the build without the change', 300_000);
    await openHalley(page, scene.stack, '/next/?view=changes');
    await page.getByText('What changed').first().waitFor({ timeout: 20_000 });
    expect(await page.getByTestId(`change-${numbers.broken}`).count()).toBe(0);
    await j8.shot(page, 'what-changed-without-it', '"What changed" no longer lists it: it is not on the improved version any more.', { fullPage: true });
    await seat.close();

    const admin = await scene.seat(scene.admin);
    await openAdminSection(admin.page, scene.stack, 'changes');
    const card = admin.page.getByTestId(`change-${numbers.broken}`);
    await card.waitFor({ timeout: 20_000 });
    expect(await card.textContent()).toContain('Taken back off');
    await j8.shot(admin.page, 'admin-sees-taken-back', 'Editors and admins still see it in the improvements area, marked "Taken back off".', { fullPage: true });
    await admin.close();
  }, 1_500_000);

  it("journey 18: the day's limit is reached; a report waits until tomorrow, and the admin is told", async () => {
    const admin = await scene.seat(scene.admin);
    const { page } = admin;
    await openAdminSection(page, scene.stack, 'settings');
    await page.getByLabel('Dollars a day').fill('0.5');
    await j18.shot(page, 'daily-cap-setting', 'Avery sets a small daily cap for the developer: half a dollar a day.');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await waitFor('the cap to be saved', async () => (await scene.admin.get('/api/improvements/settings')).dailyCapUsd === 0.5, 20_000);

    // One report uses up the day
    await fileAs(robin, 'night', CUJ_REPORTS.night, '/next/');
    await scene.waitReport(numbers.night!, 'to be live', isLive, 300_000);
    await fileAs(robin, 'typing', CUJ_REPORTS.typing, '/next/');
    const held = await scene.waitReport(numbers.typing!, 'to be told it waits until tomorrow', (r) => threadOf(r).includes('We will pick this up tomorrow morning.'), 120_000);
    expect(isLive(held)).toBe(false);
    const s = await scene.status();
    expect(s.developer.state).toBe('held');
    expect(s.developer.message).toBe('We will pick this up tomorrow morning.');

    const robinSeat = await scene.seat(robin);
    await openReportPage(robinSeat.page, scene.stack, held, '/next/');
    expect(await robinSeat.page.getByTestId('report-thread').textContent()).toContain('We will pick this up tomorrow morning.');
    await j18.shot(robinSeat.page, 'tomorrow-morning', 'Robin files another report the same day. It is not lost and nobody talks about money: "We will pick this up tomorrow morning."', { fullPage: true });

    const mail = await waitForMail(scene.stack, "today's limit", (m) => m.to.includes(ADMIN.email) && m.subject.includes("The developer reached today's limit"));
    await shotOfPage(scene.browser, j18, mailPage(mail), 'email-limit-reached', 'The admins get one email a day about it.');
    expect((await outbox(scene.stack)).filter((m) => m.to.includes(ADMIN.email) && m.subject.includes("today's limit"))).toHaveLength(1);

    await openAdminSection(page, scene.stack, 'overview');
    expect(await page.getByTestId('developer-state').textContent()).toBe('We will pick this up tomorrow morning.');
    expect((await page.locator('body').textContent()) ?? '').toContain('Waiting until later');
    await j18.shot(page, 'overview-held', 'The overview shows the developer waiting, and how many jobs are in line.', { fullPage: true });
    await openAdminSection(page, scene.stack, 'spend');
    await page.getByTestId('spend-today').waitFor({ timeout: 20_000 });
    const today = (await page.getByTestId('spend-today').textContent()) ?? '';
    const shown = /\$(\d+\.\d\d) of \$0\.50/.exec(today);
    expect(shown, today).not.toBeNull();
    expect(Number(shown![1])).toBeGreaterThanOrEqual(0.5);
    const spend = (await page.locator('body').textContent()) ?? '';
    expect(spend).toContain('By report');
    expect(spend).toContain(`Report ${numbers.night}: ${CUJ_REPORTS.night.title}`);
    expect(spend).toContain('By person');
    expect(spend).toContain('Robin Reporter');
    await j18.shot(page, 'spend-page', 'The spend page: today against the cap, the month, and what each report and each person used.', {
      fullPage: true,
      note: 'The amounts are the real price list applied to the token counts the scripted model reports (about what one turn of a real developer on a small change uses).',
    });

    // The next morning the report is picked up
    await scene.later(24);
    const picked = await scene.waitReport(numbers.typing!, 'to be live the next day', isLive, 400_000);
    await openReportPage(robinSeat.page, scene.stack, picked, '/next/');
    await j18.shot(robinSeat.page, 'picked-up-next-day', 'The next morning the developer picks the report up, and the change goes live.', {
      fullPage: true,
      note: 'The next day is reached with the development time seam.',
    });
    await robinSeat.close();
    // Back to the install's cap for the rest of the walkthrough
    await scene.admin.raw('PUT', '/api/improvements/settings', { dailyCapUsd: null });
    await admin.close();
    await scene.quiet('the queue to empty', 400_000);
  }, 1_500_000);

  it('journey 11: Halley itself has moved on; the improved version takes no new changes, and people keep working', async () => {
    // The maintainer merged something that touches the control plane; production has not been updated yet
    await commitOnBase(scene.stack, 'packages/control-plane/src/release-note.ts', "export const RELEASE_NOTE = 'first';\n", 'Control plane: a release note');
    await fileAs(vera, 'larger', CUJ_REPORTS.larger);
    await waitFor('the improved version to be frozen', async () => (await scene.status()).canary.state === 'frozen', 400_000, async () => `${JSON.stringify(await scene.status())}\n${logTail(scene.stack, 60)}`);
    const mail = await waitForMail(scene.stack, 'the improved version takes no new changes', (m) => m.to.includes(ADMIN.email) && m.subject.includes('The improved version is not taking new changes'));
    await shotOfPage(scene.browser, j11, mailPage(mail), 'email-frozen', 'A merge changed a part of Halley that only an update brings. Until production is updated, new builds would not fit; the admins get one email that says so.');

    const admin = await scene.seat(scene.admin);
    await openAdminSection(admin.page, scene.stack, 'overview');
    expect(await admin.page.getByTestId('canary-state').textContent()).toBe('Running, but not taking new changes');
    await j11.shot(admin.page, 'overview-frozen', 'The overview: the improved version is running, but takes no new changes until Halley is updated.', { fullPage: true });
    await admin.close();

    const report = await scene.waitReport(numbers.larger!, 'to be told it waits for the update', (r) => threadOf(r).includes('It will show up on the improved version after the next update of Halley.'), 60_000);
    const veraSeat = await scene.seat(vera);
    await openReportPage(veraSeat.page, scene.stack, report);
    await j11.shot(veraSeat.page, 'reporter-is-told', 'Vera, whose change was made meanwhile, reads that it will show up after the next update.', { fullPage: true });
    await veraSeat.close();

    // People on the improved version keep working
    const seat = await scene.seat(robin);
    await openHalley(seat.page, scene.stack);
    await seat.page.waitForURL(/\/next\//, { timeout: 30_000 });
    await seat.page.getByTestId('improved-label').first().waitFor({ timeout: 20_000 });
    // The quiet note about it is for editors and admins; a contributor is not bothered with it
    expect(await seat.page.getByTestId('improved-frozen-note').count()).toBe(0);
    await j11.shot(seat.page, 'nothing-changes-for-people', 'For Robin, a contributor on the improved version, nothing changes: no warning, the same screen as before.');
    const editorSeat = await scene.seat(scene.admin);
    await openHalley(editorSeat.page, scene.stack);
    await editorSeat.page.getByTestId('improved-frozen-note').waitFor({ timeout: 20_000 });
    await j11.shot(editorSeat.page, 'editors-see-a-quiet-note', 'Editors and admins get one quiet line at the top, with a link to the details.');
    await editorSeat.close();
    const draftId = await startDraft(seat.page, 'Carol service');
    await askAssistant(seat.page, 'Please announce carol-service', 'The announcement "carol-service" is on the home page now.');
    expect((await robin.get<{ session: SessionView }>(`/api/sessions/${draftId}`)).session.side).toBe('improved');
    await previewReady(seat.page);
    await j11.shot(seat.page, 'people-keep-working', 'Everything that was there keeps working: Robin edits the website in a draft on the improved version as before.');
    await seat.close();
    expect(await frozenMails()).toHaveLength(1);
  }, 900_000);

  it('journey 16: it stays frozen through daily merges and restarts, and clears itself once production is updated', async () => {
    await scene.quiet('the developer to be idle', 300_000).catch(async () => {
      // "quiet" asks for state ok; frozen is what we expect here
      const s = await scene.status();
      if (s.canary.state !== 'frozen' || s.developer.state !== 'idle') throw new Error(`not settled: ${JSON.stringify(s)}`);
    });
    // The next day: another merge that touches the control plane, and the nightly restart
    newHead = await commitOnBase(scene.stack, 'packages/control-plane/src/release-note.ts', "export const RELEASE_NOTE = 'second';\n", 'Control plane: another release note');
    scene.stack.baseUrl = await scene.stack.restartControlPlane();
    scene.aheadMs = 0;
    await scene.everyoneSignsInAgain();
    // After the restart Halley asks for a build once; it still does not fit
    await waitFor(
      'the rebuild after the restart to be refused again',
      async () => {
        const s = await scene.status();
        const tried = scene.stack.logs.join('').split('halley-control-plane] listening').at(-1)!.includes('"type":"rebuild"');
        return tried && s.canary?.state === 'frozen' && s.developer?.state === 'idle' && s.developer.queued === 0;
      },
      400_000,
      async () => `${JSON.stringify(await scene.status())}\n${logTail(scene.stack, 60)}`,
    );
    expect(await frozenMails()).toHaveLength(1);
    const admin = await scene.seat(scene.admin);
    await openAdminSection(admin.page, scene.stack, 'overview');
    expect(await admin.page.getByTestId('canary-state').textContent()).toBe('Running, but not taking new changes');
    await j16.shot(admin.page, 'still-frozen', 'A day later: more merges, the nightly restart, another try. It still does not fit, and nobody is emailed a second time.', { fullPage: true });
    await admin.close();

    // Production is updated to the new code: the control plane starts with the new commit
    scene.stack.baseUrl = await scene.stack.restartControlPlane({ env: { HALLEY_DEPLOYED_COMMIT: newHead } });
    await scene.everyoneSignsInAgain();
    await waitFor('the improved version to take changes again', async () => (await scene.status()).canary?.state === 'ok', 500_000, async () => `${JSON.stringify(await scene.status())}\n${logTail(scene.stack, 80)}`);
    // (the thread says so, and she is invited, once the move drill of that build has passed)
    const live = await scene.waitReport(
      numbers.larger!,
      'to go live with the build after the update',
      (r) => isLive(r) && threadOf(r).includes('This is now live on the improved version'),
      500_000,
    );
    const after = await scene.seat(scene.admin);
    await openAdminSection(after.page, scene.stack, 'overview');
    expect(await after.page.getByTestId('canary-state').textContent()).toBe('Running');
    await j16.shot(after.page, 'running-again', 'Halley is updated. At its next start it asks for a fresh build by itself, and the improved version is running normally again.', { fullPage: true });
    await openAdminSection(after.page, scene.stack, 'log');
    await after.page.getByTestId('audit-log').waitFor({ timeout: 20_000 });
    await j16.shot(after.page, 'activity-log', 'The activity log has the whole story: frozen, the update, the new build.', {
      fullPage: true,
      note: 'The earlier journeys of this stack moved time a day ahead with the development time seam, and a restart puts the clock back: that is why rows dated Dec 10 sit below newer rows dated Dec 9. The order of the rows is the real order.',
    });
    await after.close();
    const veraSeat = await scene.seat(vera);
    await openReportPage(veraSeat.page, scene.stack, live);
    await j16.shot(veraSeat.page, 'waiting-change-is-live', "Vera's change, which had been waiting, is live now, and she is invited to try it.", { fullPage: true });
    await veraSeat.close();
    expect(await frozenMails()).toHaveLength(1);
  }, 1_500_000);
});

// =============================================================================================
// Group A: from a report to a change that is part of Halley
// =============================================================================================

describe.skipIf(!SLOW)('self-improvement walkthrough A: from a report to a released change', () => {
  const scene = new Scene('cuj-a');
  let editor: Client;
  let editorNormal: Client;
  let contributor: Client;
  let volunteer: Client;
  let vera: Client;
  let vic: Client;
  let maintainer: Client;

  // Journeys, in the order of the brief
  let j1: Journey, j2: Journey, j3: Journey, j4: Journey, j5: Journey, j6: Journey, j7: Journey;
  let j9: Journey, j10: Journey, j12: Journey, j13: Journey, j14: Journey, j15: Journey;

  // Carried from step to step
  const numbers: Partial<Record<CujReportKey | 'tally', number>> = {};
  const n = (key: CujReportKey | 'tally') => {
    const number = numbers[key];
    if (!number) throw new Error(`the report "${key}" has not been filed yet`);
    return number;
  };
  let erinSeat: Seat;
  let erinDraftId: string;
  let noorDraftId: string;
  let noorSecondDraft: SessionView;

  beforeAll(async () => {
    await scene.start();
    editor = await scene.person(EDITOR);
    editorNormal = await scene.person(EDITOR_NORMAL);
    maintainer = await scene.person(MAINTAINER);
    contributor = await scene.person(CONTRIBUTOR, 'contributor');
    volunteer = await scene.person(VOLUNTEER, 'contributor');
    vera = await scene.person(VOLUNTEER_A, 'contributor');
    vic = await scene.person(VOLUNTEER_B, 'contributor');
    j1 = walkthrough.journey(1, 'An editor reports a problem from the editor, is invited when it is fixed, and says it is fixed', 'Erin, an editor');
    j2 = walkthrough.journey(2, 'A contributor reports at night on a phone and comes back days later', 'Noor, a contributor on her phone');
    j3 = walkthrough.journey(3, 'The developer asks a question; it is answered from the emailed link, or goes ahead on a best guess', 'Walt, a volunteer');
    j4 = walkthrough.journey(4, 'An editor on the normal version reviews and publishes a draft made on the improved version', 'Sam, an editor who stays on the normal version');
    j5 = walkthrough.journey(5, 'A request that needs the control plane is not fixed today, and everyone is told plainly', 'Avery, the admin');
    j6 = walkthrough.journey(6, 'Publishing from a draft on the improved version', 'Erin, an editor on the improved version');
    j7 = walkthrough.journey(7, 'The improved version is down on a Saturday; the page is safe', 'Noor, a contributor on her phone');
    j9 = walkthrough.journey(9, 'Two volunteers ask for opposite things; the editors choose', 'Vera and Vic, volunteers; Erin, an editor');
    j10 = walkthrough.journey(10, "An editor files the pastor's emailed request on her behalf", 'Erin, an editor');
    j12 = walkthrough.journey(12, 'Improvements are paused until a date', 'Avery, the admin');
    j13 = walkthrough.journey(13, "Restoring a draft's conversation from a snapshot", 'Avery, the admin');
    j14 = walkthrough.journey(14, 'The review page: what to merge, and in which order', 'Morgan, who maintains Halley');
    j15 = walkthrough.journey(15, 'Asking for rework, then merging', 'Morgan, who maintains Halley');
    await scene.bothVersionsUp();
  }, 240_000);

  afterAll(() => scene.stop(), 120_000);

  it('journey 1: Erin reports a problem from the draft she is working in', async () => {
    erinSeat = await scene.seat(editor);
    const { page } = erinSeat;
    await openHalley(page, scene.stack);
    erinDraftId = await startDraft(page, 'Spring fair');
    await askAssistant(page, 'Please announce spring-fair', 'The announcement "spring-fair" is on the home page now.');
    await previewReady(page);

    await step(page, 'opening the report dialog from the draft', async () => {
      await page.click('button[aria-label="More draft actions"]');
      await page.getByRole('menuitem', { name: /Report a problem or suggest an improvement/ }).click();
    });
    const dialog = await fillReportDialog(page, CUJ_REPORTS.typing);
    // The draft she has open is already chosen
    expect(await dialog.getByLabel('Which draft is this about?').inputValue()).toBe(erinDraftId);
    await j1.shot(page, 'report-from-the-editor', 'Erin is working on a draft and something about Halley confuses her. From "More draft actions" she opens the report form. The draft she has open is already filled in.');
    numbers.typing = await sendReportDialog(page);
    expect(numbers.typing).toBe(1);
    await j1.shot(page, 'report-received', 'Halley confirms the report, gives it a number and says where she can follow it.');
    await page.getByRole('button', { name: 'Done' }).click();
  }, 240_000);

  it('journey 2: Noor reports from her phone at night, with a picture she chose', async () => {
    const seat = await scene.seat(contributor, { phone: true });
    const { page } = seat;
    await openHalley(page, scene.stack);
    const picture = await page.screenshot();
    await openAccountMenu(page);
    await j2.shot(page, 'phone-account-menu', 'It is late and Noor is on her phone. The account menu has "Report a problem or suggest an improvement".');
    await page.getByRole('menuitem', { name: /Report a problem or suggest an improvement/ }).click();
    const dialog = await fillReportDialog(page, { ...CUJ_REPORTS.night, picture });
    // The picture is shown before anything is sent, with a tick box to leave it out
    const tick = dialog.getByRole('checkbox', { name: /Attach this picture/ });
    expect(await tick.isChecked()).toBe(true);
    expect(await dialog.textContent()).toContain('This is exactly what will be sent. Untick it if it shows something private.');
    await dialog.getByText('Attach this picture').scrollIntoViewIfNeeded();
    await j2.shot(page, 'phone-report-with-picture', 'She writes what happened and chooses a picture from her phone. She sees exactly what will be sent and can untick it.');
    numbers.night = await sendReportDialog(page);
    await j2.shot(page, 'phone-report-received', 'The report has a number. She puts the phone away.');
    await page.getByRole('button', { name: 'Done' }).click();
    const report = await scene.reportByNumber(n('night'));
    const attached = report.attachments as Array<{ kind: string; label?: string }>;
    expect(attached.find((a) => a.kind === 'screen_capture')?.label).toBe('Picture chosen by the reporter');
    await seat.close();
  }, 120_000);

  it('the other people of the story file their reports', async () => {
    const file = async (who: Client, key: CujReportKey | 'tally') => {
      const seat = await scene.seat(who);
      try {
        await openHalley(seat.page, scene.stack);
        numbers[key] = await fileThroughMenu(seat.page, key === 'tally' ? REPORTS.tally : CUJ_REPORTS[key]);
      } finally {
        await seat.close();
      }
    };
    await file(volunteer, 'sorting');
    await file(volunteer, 'dates');
    await file(scene.admin, 'tally');
    await file(vera, 'larger');
    await file(vic, 'smaller');
    expect(Object.keys(numbers).sort()).toEqual(['dates', 'larger', 'night', 'smaller', 'sorting', 'tally', 'typing']);
  }, 180_000);

  it('journey 1: Erin is invited once her change is live, but not while she is typing', async () => {
    const { page } = erinSeat;
    // She goes on writing to the assistant while the developer works
    const chat = page.locator('textarea').first();
    await chat.click();
    await waitFor(
      'the invitation of Report 1',
      async () => {
        await chat.pressSequentially('and ', { delay: 30 });
        return (await editor.get('/api/improvements/status')).invitation?.reportNumber === 1;
      },
      200_000,
      () => logTail(scene.stack, 60),
    );
    // The invitation exists, and she is in the middle of a sentence: nothing interrupts her
    for (let i = 0; i < 8; i++) await chat.pressSequentially('still typing ', { delay: 40 });
    expect(await page.getByTestId('improvement-invitation').count()).toBe(0);
    await j1.shot(page, 'typing-not-interrupted', 'The change is live and Erin has been invited, but she is typing. Nothing pops up over her work.');

    // She stops and looks at the preview: now the card appears, in a corner
    await chat.fill('');
    await page.locator('header').first().click({ position: { x: 300, y: 10 } });
    const card = page.getByTestId('improvement-invitation');
    // (her screen asks for news every 45 s, so the card can be that far behind the invitation)
    await card.waitFor({ timeout: 60_000 });
    const words = (await card.textContent()) ?? '';
    expect(words).toContain('Your change is ready to try');
    expect(words).toContain(`Report 1, “${CUJ_REPORTS.typing.title}”`);
    expect(words).toContain('There you get every change people have asked for, not only yours.');
    expect(words).toContain('The screen will reload when you switch.');
    expect(words).toContain('You can go back to the normal version at any time from the account menu.');
    await j1.shot(page, 'invitation', 'When she pauses, a card in the corner says her change is ready and what switching means. It takes no focus and covers no text box.');
    // The thread of the report says it in plain words, and an email went out
    const report = await scene.reportByNumber(1);
    expect(threadOf(report)).toContain('This is now live on the improved version');
    await waitForMail(scene.stack, 'the invitation of Report 1', (m) => m.to.includes(EDITOR.email) && m.subject.includes('Ready to try'));

    await card.getByRole('button', { name: 'Try it' }).click();
    await page.waitForURL(/\/next\//, { timeout: 30_000 });
    await page.locator(TYPING_HINT_SELECTOR).waitFor({ timeout: 30_000 });
    expect(await page.locator(TYPING_HINT_SELECTOR).textContent()).toBe(TYPING_HINT_TEXT);
    expect(await page.getByTestId('improved-label').first().textContent()).toContain('Improved version');
    expect((await editor.get('/api/improvements/status')).side).toBe('improved');
    await j1.shot(page, 'on-the-improved-version', 'She switches. Halley reloads as the improved version: a green bar says so, and the tip she asked for is at the bottom of the screen.');
  }, 300_000);

  it('journey 1: Erin opens her report and says the problem is fixed', async () => {
    const { page } = erinSeat;
    await openAccountMenu(page);
    await page.getByRole('menuitem', { name: /My reports/ }).click();
    await page.getByTestId('report-row-1').click();
    await page.getByRole('heading', { name: 'Is your problem fixed?' }).waitFor({ timeout: 20_000 });
    await j1.shot(page, 'is-it-fixed', 'Under "My reports" the report tells its story and asks: "Is your problem fixed?"', { fullPage: true });
    await page.getByRole('button', { name: 'Yes', exact: true }).click();
    await page.getByTestId('feedback-given').waitFor({ timeout: 20_000 });
    await j1.shot(page, 'fixed-yes', 'She answers "Yes". The answer is kept with the report.', { fullPage: true });
    const report = await scene.reportByNumber(1);
    expect(threadOf(report)).toContain('Erin Editor says this is fixed.');
  }, 120_000);

  it('journey 5: a request that needs the control plane is not fixed today, and the admin is told', async () => {
    const report = await scene.waitReport(n('tally'), 'to need the maintainer', (r) => r.status === 'needs_maintainer', 400_000);
    expect(report.change?.state).toBe('blocked');
    const seat = await scene.seat(scene.admin);
    const { page } = seat;
    await openReportPage(page, scene.stack, report);
    expect(await page.getByTestId('report-status').textContent()).toBe('Waiting for the maintainer');
    const thread = (await page.getByTestId('report-thread').textContent()) ?? '';
    expect(thread).toContain('it cannot go live here');
    expect(thread).toContain('It has been handed to the maintainer.');
    await j5.shot(page, 'not-fixed-today', 'Avery asked for something that only an update of Halley can change. The report says so plainly: the work is written, it cannot go live here, the maintainer has it.', { fullPage: true });

    const mail = await waitForMail(scene.stack, 'Report needs the maintainer', (m) => m.to.includes(ADMIN.email) && m.subject.includes(`Report ${n('tally')} needs the person who maintains Halley`));
    await shotOfPage(scene.browser, j5, mailPage(mail), 'email-to-the-admin', 'The admins get an email that names the report and says the maintainer has to merge it.');

    await openAdminSection(page, scene.stack, 'review');
    const item = page.getByTestId(`review-item-${n('tally')}`);
    await item.waitFor({ timeout: 20_000 });
    expect(await item.textContent()).toContain('Cannot go live; needs a merge');
    await item.scrollIntoViewIfNeeded();
    await j5.shot(page, 'review-page-not-live', 'On the review page the maintainer sees its pull request marked "Cannot go live; needs a merge".', { fullPage: true });
    const pr = scene.codePrs().find((p) => p.headBranch.startsWith(`halley-fix/${n('tally')}-`))!;
    expect(pr.draft).toBe(true);
    expect(pr.body).toMatch(/Not live/);
    await shotOfPage(scene.browser, j5, pullRequestPage(pr), 'pull-request-not-live', 'The pull request on the code host says the same at the top: not live, needs a merge.');
    await seat.close();
  }, 480_000);

  it('journey 3: the developer asks Walt a question; he answers from the emailed link without signing in', async () => {
    const asked = await scene.waitReport(n('sorting'), 'to wait for an answer', (r) => r.status === 'question', 400_000);
    expect(threadOf(asked)).toContain(CUJ_REPORTS.sorting.question);
    const mail = await waitForMail(scene.stack, 'the question about the draft order', (m) => m.to.includes(VOLUNTEER.email) && m.subject.includes(`A question about Report ${n('sorting')}`));
    expect(mail.body).toContain(CUJ_REPORTS.sorting.question);
    await shotOfPage(scene.browser, j3, mailPage(mail), 'question-email', 'The developer needs to know something before it can go on. Walt gets the question by email, with a link.');

    const link = /https?:\/\/\S+improvementAnswer=\S+/.exec(mail.body)?.[0];
    expect(link, mail.body).toBeTruthy();
    // Nobody is signed in in this window
    const seat = await scene.seat(null, { phone: true });
    const { page } = seat;
    await page.goto(link!, { waitUntil: 'load' });
    const answerPage = page.getByTestId('answer-link-page');
    await answerPage.waitFor({ timeout: 20_000 });
    expect(await answerPage.textContent()).toContain(CUJ_REPORTS.sorting.question);
    await page.getByLabel('Your answer').fill('The one I opened last, please.');
    await j3.shot(page, 'answer-without-signing-in', 'The link opens a small page with the question. Walt answers on his phone without signing in.');
    await page.getByRole('button', { name: 'Send answer' }).click();
    await page.getByText('Thank you, your answer was sent').waitFor({ timeout: 20_000 });
    await j3.shot(page, 'answer-sent', 'His answer is sent. The link works once.');
    await seat.close();

    // Work continues with his answer
    const done = await scene.waitReport(n('sorting'), 'to be live after the answer', isLive, 400_000);
    expect(threadOf(done)).toContain('The one I opened last, please.');
    const walt = await scene.seat(volunteer);
    await openReportPage(walt.page, scene.stack, done);
    await j3.shot(walt.page, 'work-continued', 'The developer went on with his answer. Later, in Halley, the report shows the question, his answer and that the change is ready to try.', { fullPage: true });
    await walt.close();
  }, 900_000);

  it('journey 9: Vic asks for the opposite of what Vera asked for; the editors choose', async () => {
    const asked = await scene.waitReport(n('smaller'), 'to wait for the editors', (r) => r.status === 'question', 300_000);
    expect(threadOf(asked)).toContain(`This goes against Report ${n('larger')}`);

    // Vic sees that the editors were asked; the question itself is theirs
    const vicSeat = await scene.seat(vic);
    await openReportPage(vicSeat.page, scene.stack, asked);
    expect(await vicSeat.page.getByTestId('report-status').textContent()).toBe('Waiting for the editors to choose');
    expect(await vicSeat.page.getByTestId('report-thread').textContent()).toContain('The editors have been asked to choose.');
    // The question is for the editors: Vic is not asked to answer something he cannot see
    expect((await vicSeat.page.locator('body').textContent()) ?? '').not.toContain('A question is waiting');
    expect(await vicSeat.page.getByRole('button', { name: 'Send answer' }).count()).toBe(0);
    await j9.shot(vicSeat.page, 'reporter-is-told', 'Vera asked for bigger letters in the chat; Vic then asked for smaller ones. Vic is told that this is the opposite of another request and that the editors will choose.', { fullPage: true });
    await vicSeat.close();

    const { page } = erinSeat;
    await openAdminSection(page, scene.stack, 'reports', '/next/');
    await page.getByRole('tab', { name: /Reports \(1\)/ }).waitFor({ timeout: 20_000 });
    await j9.shot(page, 'editors-have-a-question', 'Erin, an editor, sees in the improvements area that one report waits for the editors.');
    await openReportPage(page, scene.stack, asked, '/next/');
    const question = (await page.getByTestId('report-thread').textContent()) ?? '';
    expect(question).toContain('only editors see this');
    expect(question).toContain('Editors: which one should');
    await page.getByLabel('Your answer').fill('Keep the bigger letters. Most of our volunteers asked for them.');
    await j9.shot(page, 'editor-answers', 'The question names both reports. Erin writes what the editors decide.', { fullPage: true });
    await page.getByRole('button', { name: 'Send answer' }).click();

    const closed = await scene.waitReport(n('smaller'), 'to be joined to the other report', (r) => r.status === 'closed', 300_000);
    expect(threadOf(closed)).toContain(`This was joined to Report ${n('larger')}`);
    await openReportPage(page, scene.stack, closed, '/next/');
    expect(await page.getByTestId('report-status').textContent()).toBe('Joined to another report');
    await j9.shot(page, 'decided', "The editors' answer is in the thread, and the report is joined to the one that goes ahead. Vic hears about it there.", { fullPage: true });
    expect(scene.model.triaged.filter((t) => t.report === 'smaller').map((t) => t.outcome)).toEqual(['contradicts', 'duplicate']);
  }, 700_000);

  it('journey 3: a question nobody answers goes ahead on a best guess after the waiting time', async () => {
    const asked = await scene.waitReport(n('dates'), 'to wait for an answer', (r) => r.status === 'question', 300_000);
    expect(threadOf(asked)).toContain(CUJ_REPORTS.dates.question);
    // Everything that was started is finished before the days pass
    await scene.waitReport(n('larger'), 'to be live', isLive, 600_000);
    await scene.waitReport(n('night'), 'to be live', isLive, 300_000);
    await scene.quiet('the developer to finish what is in the queue', 400_000);

    // The admin sets how long a question waits
    const seat = await scene.seat(scene.admin);
    const { page } = seat;
    await openAdminSection(page, scene.stack, 'settings');
    await page.getByLabel('Wait this many days').fill('2');
    await page.getByLabel('Wait this many days').scrollIntoViewIfNeeded();
    await j3.shot(page, 'waiting-time-setting', 'Walt has a second report with a question, and this time he is away. The admin has set how long a question waits (two days) and what happens then.');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await waitFor('the setting to be saved', async () => (await scene.admin.get('/api/improvements/settings')).questionTimeoutDays === 2, 20_000);
    await seat.close();

    // Three days pass (the development seam: the feature's time moves forward, its periodic pass runs)
    await scene.later(74);
    const guessed = await scene.waitReport(n('dates'), 'to be live on a best guess', isLive, 400_000);
    expect(threadOf(guessed)).toContain('No answer came in time, so the developer is going ahead on its best guess.');
    const walt = await scene.seat(volunteer);
    await openReportPage(walt.page, scene.stack, guessed);
    expect(await walt.page.locator('body').textContent()).toContain('Best guess.');
    await j3.shot(walt.page, 'best-guess', 'Three days later nobody has answered. The developer went ahead the way that seemed most likely; the report is clearly marked "Best guess" and asks Walt to say if it guessed wrong.', {
      note: 'The three days are reached with the development time seam (POST /api/improvements/dev/advance-time); the browser clock is set ahead to match.',
    });
    await walt.close();
  }, 1_500_000);

  it('journey 2: days later Noor finds her report, the invitation and what changed', async () => {
    const report = await scene.reportByNumber(n('night'));
    expect(isLive(report)).toBe(true);
    const seat = await scene.seat(contributor, { phone: true });
    const { page } = seat;
    await openHalley(page, scene.stack);
    const card = page.getByTestId('improvement-invitation');
    await card.waitFor({ timeout: 30_000 });
    expect(await card.textContent()).toContain(`Report ${n('night')}`);
    // On a phone the card sits at the bottom and leaves the top of the screen alone
    const box = (await card.boundingBox())!;
    expect(box.y).toBeGreaterThan(300);
    await j2.shot(page, 'phone-invitation-waiting', 'Three days later she opens Halley again. A card at the bottom says the change she asked for is ready to try; the rest of the screen stays usable.', {
      note: 'The days in between are reached with the development time seam; the browser clock is set ahead to match.',
    });
    await card.getByText('What happens when I switch?').click();
    await j2.shot(page, 'phone-what-switching-means', 'One tap shows what switching means before she decides.');

    // The card steps aside while the menu is open
    await openAccountMenu(page);
    expect(await card.count()).toBe(0);
    await page.getByRole('menuitem', { name: /My reports/ }).click();
    await page.getByTestId(`report-row-${n('night')}`).waitFor({ timeout: 20_000 });
    await page.getByTestId(`report-row-${n('night')}`).click();
    await page.getByTestId('report-thread').waitFor({ timeout: 20_000 });
    expect(await page.getByTestId('report-thread').textContent()).toContain('This is now live on the improved version');
    expect(await page.locator('body').textContent()).toContain('Picture chosen by the reporter');
    // On the page of the report itself the card stays away: the page asks the same thing
    expect(await card.count()).toBe(0);
    await j2.shot(page, 'phone-report-thread', 'The report shows her words, the picture she chose and what happened since. The card stays out of the way here: the page itself asks whether it is fixed.');

    await openHalley(page, scene.stack, '/?view=changes');
    await page.getByTestId(`change-${n('night')}`).waitFor({ timeout: 20_000 });
    const changes = (await page.locator('body').textContent()) ?? '';
    expect(changes).toContain('A small line on the screen now says that your work is kept as you go.');
    expect(changes).toContain('asked for by you');
    await j2.shot(page, 'phone-what-changed', '"What changed" lists every change on the improved version in plain words, hers among them.', { fullPage: true });

    // She tries it
    await openHalley(page, scene.stack);
    await page.getByTestId('improvement-invitation').getByRole('button', { name: 'Try it' }).click();
    await page.waitForURL(/\/next\//, { timeout: 30_000 });
    await page.locator(SAVED_NOTE_SELECTOR).waitFor({ timeout: 30_000 });
    expect(await page.locator(SAVED_NOTE_SELECTOR).textContent()).toBe(SAVED_NOTE_TEXT);
    await j2.shot(page, 'phone-improved-version', 'She tries it. The improved version says so at the top, and the line she asked for is there.');
    await seat.close();
  }, 300_000);

  it('journey 4: Sam, on the normal version, reviews and publishes the proposal Noor made on the improved version', async () => {
    // Noor proposes a change from the improved version
    const noor = await scene.seat(contributor, { phone: true });
    await openHalley(noor.page, scene.stack);
    await noor.page.waitForURL(/\/next\//, { timeout: 30_000 });
    noorDraftId = await startDraft(noor.page, 'Harvest supper');
    await askAssistantOnPhone(noor.page, 'Please announce harvest-supper', 'The announcement "harvest-supper" is on the home page now.');
    await step(noor.page, 'sending the proposal for review', async () => {
      await noor.page.locator('button[aria-label="Close chat card"]').click();
      await noor.page.getByRole('button', { name: 'Submit', exact: true }).first().click();
      await noor.page.getByText('Review & Send Proposal').waitFor({ timeout: 30_000 });
      await noor.page.getByRole('button', { name: 'Send for review' }).last().click();
      await noor.page.getByText(/Submitted for review/).first().waitFor({ timeout: 120_000 });
    });
    await j4.shot(noor.page, 'proposal-sent-from-improved', 'Noor, a contributor, made a proposal in a draft on the improved version and sent it for review.');
    await noor.close();
    expect((await contributor.get<{ session: SessionView }>(`/api/sessions/${noorDraftId}`)).session.side).toBe('improved');

    // Sam never switched
    expect((await editorNormal.get('/api/improvements/status')).side).toBe('normal');
    const sam = await scene.seat(editorNormal);
    const { page } = sam;
    await openHalley(page, scene.stack);
    await page.getByText('PROPOSALS TO REVIEW', { exact: false }).first().waitFor({ timeout: 20_000 });
    expect(new URL(page.url()).pathname).toBe('/');
    await j4.shot(page, 'normal-dashboard-proposal', 'Sam is an editor who stays on the normal version. Her first screen shows the proposal waiting for review.');
    await step(page, 'opening the proposal', async () => {
      await page.getByText(/Review proposal/).first().click();
      await page.waitForURL(/\/next\/\?session=/, { timeout: 30_000 });
      await page.locator('button[title="Approve and publish to live site"]').waitFor({ timeout: 60_000 });
    });
    // The draft lives on the improved version, so it opens in the improved app; Sam herself stays on normal
    const label = page.locator('[data-testid="improved-label"]:visible').first();
    await label.waitFor({ timeout: 20_000 });
    expect(await label.textContent()).toContain('Improved version');
    expect((await editorNormal.get('/api/improvements/status')).side).toBe('normal');
    // (the picture is taken once the live-next-to-draft comparison has been drawn)
    await page.getByText(/Capturing (desktop|mobile)/).first().waitFor({ state: 'hidden', timeout: 90_000 });
    await j4.shot(page, 'opens-in-the-improved-app', 'Opening it takes her to the improved version of the editor for this one draft (the green label says so). She did not have to switch, and her own drafts stay on the normal version.');

    const before = scene.stack.fakeGitHub.listPrs(SITE_REPO).length;
    await step(page, 'approving and publishing', async () => {
      await page.locator('button[title="Approve and publish to live site"]').click();
      const confirm = page.getByRole('button', { name: /Publish to Live Site/ });
      await confirm.waitFor({ timeout: 30_000 });
      await page.getByText('Loading your changes').waitFor({ state: 'hidden', timeout: 60_000 });
      await page.getByText(/Capturing (desktop|mobile)/).first().waitFor({ state: 'hidden', timeout: 90_000 });
      await j4.shot(page, 'review-and-publish', 'She reviews what changes on the website and publishes.');
      await confirm.click();
    });
    await waitFor(
      'the proposal to be published',
      async () => {
        const { session } = await editorNormal.get<{ session: SessionView }>(`/api/sessions/${noorDraftId}`);
        return ['published', 'merged'].includes(session.status);
      },
      180_000,
      () => logTail(scene.stack, 60),
    );
    const sitePrs = scene.stack.fakeGitHub.listPrs(SITE_REPO);
    expect(sitePrs.length).toBe(before + 1);
    expect(sitePrs.at(-1)!.merged).toBe(true);
    await page.getByText(/Live on your website|Start new edit|Published/).first().waitFor({ timeout: 60_000 });
    await j4.shot(page, 'published', "Noor's change passed the checks and is merged into the website. Sam is still on the normal version.", {
      note: 'The last step, the website host putting the new pages online, has no counterpart in the test stack (the code host is a fake), so the list stops at step 4 of 5.',
    });
    await sam.close();
  }, 600_000);

  it('journey 6: Erin publishes from a draft on the improved version; the checks run on the normal side', async () => {
    const seat = await scene.seat(editor);
    const { page } = seat;
    await openHalley(page, scene.stack);
    await page.waitForURL(/\/next\//, { timeout: 30_000 });
    const draftId = await startDraft(page, 'Advent choir');
    expect((await editor.get<{ session: SessionView }>(`/api/sessions/${draftId}`)).session.side).toBe('improved');
    await askAssistant(page, 'Please announce advent-choir', 'The announcement "advent-choir" is on the home page now.');
    await previewReady(page);
    await j6.shot(page, 'draft-on-improved', 'Erin works in a draft on the improved version (the label next to the title says so).');

    const logBefore = scene.stack.logs.join('').length;
    await page.locator('header button:has-text("Publish")').first().click();
    await page.getByText('Review & Publish Changes').waitFor({ timeout: 30_000 });
    const confirm = page.getByRole('button', { name: /Publish to Live Site/ });
    await confirm.waitFor({ timeout: 30_000 });
    await page.getByText('Loading your changes').waitFor({ state: 'hidden', timeout: 60_000 });
    await page.getByText(/Capturing (desktop|mobile)/).first().waitFor({ state: 'hidden', timeout: 90_000 });
    await j6.shot(page, 'publish-modal', 'Publishing looks the same as always: what changes, live next to draft.');
    await confirm.click();
    // While it runs, the modal names the steps, and says why this one takes a little longer
    await page.getByText(/publishing is always done by the normal version/).waitFor({ timeout: 60_000 });
    await j6.shot(page, 'publish-steps', 'While it runs, the steps are listed. One line explains that the check takes a little longer because publishing is always done by the normal version.');
    const sitePr = await waitFor(
      'the publish to complete',
      async () => {
        const { session } = await editor.get<{ session: SessionView }>(`/api/sessions/${draftId}`);
        return ['published', 'merged'].includes(session.status) ? scene.stack.fakeGitHub.listPrs(SITE_REPO).at(-1) : null;
      },
      240_000,
      () => logTail(scene.stack, 60),
    );
    await page.getByText(/Live on your website/).first().waitFor({ timeout: 60_000 });
    await j6.shot(page, 'published', 'The checks ran on the normal side and passed; the announcement is merged into the website.', {
      note: 'The last step, the website host putting the new pages online, has no counterpart in the test stack (the code host is a fake), so the list stops at step 4 of 5.',
    });
    // The checks ran for exactly the published commit, in a throwaway workspace of the normal host
    const verified = scene.stack.logs
      .join('')
      .slice(logBefore)
      .split('\n')
      .filter((l) => l.includes('supervisor: verified commit in throwaway workspace'));
    expect(verified.length).toBeGreaterThan(0);
    const line = verified.at(-1)!;
    expect(line).toContain(sitePr!.headSha);
    expect(line).toContain(path.join(scene.stack.dataDir, 'workspaces'));
    expect(line).not.toContain(path.join(scene.stack.dataDir, 'canary'));
    // Steps are only recorded when screenshots are taken (HALLEY_E2E_SHOTS_DIR)
    const lastStep = j6.entry.steps.at(-1);
    if (lastStep) lastStep.note = `Evidence from the log of the run: the normal workspaces host verified the published commit ${sitePr!.headSha.slice(0, 10)} in a throwaway workspace under data/workspaces (not under data/canary).`;
    await seat.close();
  }, 600_000);

  it('journey 7: the improved version is down; Noor is told her page is safe and continues on the normal version', async () => {
    noorSecondDraft = await createDraft(contributor, 'Winter coats');
    expect(noorSecondDraft.side).toBe('improved');
    const talk = conversationText(await runTurn(contributor, noorSecondDraft.id, 'Please announce winter-coats', 'The announcement "winter-coats" is on the home page now.'));
    // The draft's last checkpoint is with the control plane, where a broken improved version cannot lose it
    const mirror = path.join(scene.stack.dataDir, 'git-mirror', 'repo.git');
    await waitFor(
      'the draft to be backed up',
      async () => {
        const refs = await gitIn(mirror, ['for-each-ref', '--format=%(refname)']);
        for (const ref of refs.split('\n').filter((r) => r && !r.endsWith('/main'))) {
          if ((await gitIn(mirror, ['ls-tree', '-r', '--name-only', ref])).includes('announcements/winter-coats.json')) return ref;
        }
        return null;
      },
      90_000,
    );

    const launcher = stackProcesses(scene.stack).filter(isCanaryLauncher);
    expect(launcher).toHaveLength(1);
    signalAll(launcher, 'SIGSTOP');
    let copyId = '';
    try {
      signalAll(stackProcesses(scene.stack).filter(isCanaryChild), 'SIGKILL');
      await waitFor('the improved version to be seen as down', async () => (await scene.status()).canary?.state === 'down', 90_000, async () => JSON.stringify(await scene.status()));

      const noor = await scene.seat(contributor, { phone: true });
      const { page } = noor;
      await openHalley(page, scene.stack, `/next/?session=${noorSecondDraft.id}`);
      const calm = page.getByTestId('continue-on-normal');
      await calm.waitFor({ timeout: 60_000 });
      const words = (await calm.textContent()) ?? '';
      expect(words).toContain('Your page is safe');
      expect(words).toContain('Nothing is taken away: the original draft will be there when the improved version is back.');
      // Calm means calm: no red error banner on top of it
      expect(await page.getByTestId('editor-error-notice').count()).toBe(0);
      await j7.shot(page, 'your-page-is-safe', 'Saturday evening. The improved version is not running, and Noor opens her draft. Instead of an error she reads: "Your page is safe", and what she can do.');
      await calm.getByRole('button', { name: 'Continue on the normal version' }).click();
      await page.waitForURL((url) => url.pathname === '/' && url.searchParams.has('session') && url.searchParams.get('session') !== noorSecondDraft.id, { timeout: 120_000 });
      copyId = new URL(page.url()).searchParams.get('session')!;
      const notice = page.locator('[data-testid="handoff-notice"]:visible').first();
      await step(page, 'opening the copy on the normal version', async () => {
        // On a phone the chat is a small card; the earlier conversation is under "Show history"
        await page.locator('button[aria-label="Open Halley chat"]').click();
        await page.getByRole('button', { name: /Show history/ }).click();
        await notice.waitFor({ timeout: 90_000 });
      });
      expect(await notice.textContent()).toContain('Summary of the earlier conversation');
      await j7.shot(page, 'new-draft-with-summary', 'She continues on the normal version: a new draft with her page as it was last saved. The chat starts from a summary of the earlier conversation, which she can still read.');
      await noor.close();

      const admin = await scene.seat(scene.admin);
      await openAdminSection(admin.page, scene.stack, 'overview');
      expect(await admin.page.getByTestId('canary-state').textContent()).toBe('Not reachable');
      await j7.shot(admin.page, 'admin-sees-it-is-down', 'The admin overview says the improved version is not reachable, and that people with drafts there are offered to continue on the normal version.');
      await admin.close();
    } finally {
      signalAll(stackProcesses(scene.stack).filter(isCanaryLauncher), 'SIGCONT');
    }
    // Her page came along
    const copy = await contributor.get<TranscriptView>(`/api/sessions/${copyId}/transcript`);
    expect(JSON.stringify(copy.priorThread?.entries)).toContain('Please announce winter-coats');

    // Later the improved version is back, and the original draft with its conversation is still there
    await waitFor('the improved version to come back', async () => (await scene.status()).canary?.state === 'ok', 120_000, async () => `${JSON.stringify(await scene.status())}\n${logTail(scene.stack, 60)}`);
    await waitFor(
      'the original draft to answer again',
      async () => {
        await contributor.post(`/api/sessions/${noorSecondDraft.id}/wake`);
        const t = await contributor.get<TranscriptView>(`/api/sessions/${noorSecondDraft.id}/transcript`);
        return conversationText(t).length >= talk.length;
      },
      // (a workspace that could not start while the improved version was down is retried after a minute)
      240_000,
      () => logTail(scene.stack, 60),
    );
    const noor = await scene.seat(contributor, { phone: true });
    await openHalley(noor.page, scene.stack, `/next/?session=${noorSecondDraft.id}`);
    await previewReady(noor.page);
    await noor.page.locator('button[aria-label="Open Halley chat"]').click();
    await noor.page.getByRole('button', { name: /Show history/ }).click();
    await noor.page.locator(':visible', { hasText: /^Done\. The announcement "winter-coats" is on the home page now\.$/ }).last().waitFor({ timeout: 60_000 });
    await j7.shot(noor.page, 'original-draft-still-there', 'On Monday the improved version is back. The original draft is still there, with its whole conversation.');
    await noor.close();
  }, 900_000);

  it('journeys 12 and 10: improvements are paused until a date; a report filed for the pastor waits, then is sorted', async () => {
    const admin = await scene.seat(scene.admin);
    await openAdminSection(admin.page, scene.stack, 'overview');
    const until = new Date(Date.now() + scene.aheadMs + 5 * 24 * HOUR).toISOString().slice(0, 10);
    await admin.page.getByLabel('Pause improvements until').fill(until);
    await admin.page.getByLabel('Pause improvements until').scrollIntoViewIfNeeded();
    await j12.shot(admin.page, 'choose-a-date', 'Holy Week is coming and nothing should change. Avery picks a date in the improvements overview.', { fullPage: true });
    await admin.page.getByRole('button', { name: 'Pause until this date' }).click();
    await admin.page.getByTestId('paused-until').waitFor({ timeout: 20_000 });
    await j12.shot(admin.page, 'paused', 'Improvements are paused until that date. Reports can still be filed; they wait.', { fullPage: true });

    // The pastor's email arrives in Halley's mailbox (the real intake reads it)
    await deliverEmail(scene.stack, scene.admin, {
      from: 'grace@thecrossing.website',
      fromName: 'Pastor Grace',
      subject: 'welcome page sunday time??',
      body: 'hi - the welcme page stil says 9 for sunday, shld be 1030 since sept. sent from my phone\n\nGrace',
    });
    await waitFor(
      'the email to be in the log of received emails',
      async () => (await editor.get<{ emails: Array<{ subject: string }> }>('/api/improvements/inbound-emails')).emails.some((m) => m.subject.includes('welcome page sunday time')),
      60_000,
      () => logTail(scene.stack, 40),
    );

    const { page } = erinSeat;
    await openAdminSection(page, scene.stack, 'reports', '/next/');
    await page.getByRole('button', { name: 'File a report for someone' }).click();
    const dialog = await fillReportDialog(page, { ...CUJ_REPORTS.pastor, onBehalfOf: 'Pastor Grace', emailLabel: /welcome page sunday time/ });
    await dialog.getByLabel('In a few words').scrollIntoViewIfNeeded();
    await j10.shot(page, 'file-for-someone', 'Pastor Grace does not use Halley; she sent a hurried email. Erin, an editor, opens "File a report for someone" and writes down what the pastor meant.');
    await dialog.getByLabel('The email it came in with (optional)').scrollIntoViewIfNeeded();
    await j10.shot(page, 'on-behalf-with-the-email', 'Further down she says who it is for and picks the email from the list of emails Halley received.');
    numbers.pastor = await sendReportDialog(page);
    await page.getByRole('button', { name: 'Follow this report' }).click();
    await page.getByTestId('report-status').waitFor({ timeout: 20_000 });
    const body = (await page.locator('body').textContent()) ?? '';
    expect(body).toContain('Pastor Grace');
    expect(body).toContain('Email: ');
    await j10.shot(page, 'report-with-email', 'The report says who it is for and carries the email. Erin gets the questions and updates for her.', { fullPage: true });

    // While paused it waits, and says so in plain words
    const waiting = await scene.reportByNumber(n('pastor'));
    expect(waiting.status).toBe('triage');
    expect(scene.model.triaged.some((t) => t.report === 'pastor')).toBe(false);
    const s = await scene.status();
    expect(s.developer.state).toBe('paused');
    expect(s.developer.message).toBe(`Improvements are paused until ${until}.`);
    await openAdminSection(admin.page, scene.stack, 'overview');
    expect(await admin.page.getByTestId('developer-state').textContent()).toMatch(/^Improvements are paused until \d{4}-\d\d-\d\d\.$/);
    expect((await admin.page.locator('body').textContent()) ?? '').toContain('Paused');
    await j12.shot(admin.page, 'report-waits', 'A report filed meanwhile waits its turn. The overview says the developer is paused, until when, and that one report is waiting in line.', { fullPage: true });

    await admin.page.getByRole('button', { name: 'End the pause' }).click();
    await admin.page.getByLabel('Pause improvements until').waitFor({ timeout: 20_000 });
    await j12.shot(admin.page, 'pause-ended', 'After the week Avery ends the pause, and work starts again.', { fullPage: true });
    await admin.close();

    // The report is about the website's words, not about Halley: it is handed on, in plain words
    const sorted = await scene.waitReport(n('pastor'), 'to be sorted', (r) => r.status === 'closed', 120_000);
    expect(threadOf(sorted)).toContain('This is about the content of the website, not about Halley itself.');
    await openReportPage(page, scene.stack, sorted, '/next/');
    expect(await page.getByTestId('report-status').textContent()).toBe('A matter for the website itself');
    await j10.shot(page, 'sorted', 'Once the pause ends the report is sorted: it is about the words on the website, so it belongs with the site assistant. The report says where to go next.', { fullPage: true });
  }, 400_000);

  it('journey 8: Noor turns a change off, with her name on it; Erin sees who and turns it back on', async () => {
    await scene.quiet('everything to settle before a change is turned off', 300_000);
    const buildBefore = (await scene.status()).canary.buildId as string;
    const noor = await scene.seat(contributor);
    await openHalley(noor.page, scene.stack, '/next/?view=changes');
    const card = noor.page.getByTestId(`change-${n('typing')}`);
    await card.waitFor({ timeout: 20_000 });
    await card.getByRole('button', { name: /^Turn off: / }).click();
    const confirm = noor.page.locator('[role="dialog"], [role="alertdialog"]').filter({ hasText: 'Turn this change off?' });
    await confirm.waitFor({ timeout: 10_000 });
    expect(await confirm.textContent()).toContain('It is noted with your name, and an editor can turn it back on.');
    await j8.shot(noor.page, 'turn-off-confirm', 'The tip at the bottom of the screen is in Noor\'s way. She turns that change off; Halley says this is for everyone and is noted with her name.');
    await confirm.getByRole('button', { name: 'Turn it off' }).click();
    await noor.page.getByTestId('turned-off-by').waitFor({ timeout: 20_000 });
    await noor.close();
    await waitFor(
      'the improved version to run a build without the change',
      async () => {
        const s = await scene.status();
        return s.canary.state === 'ok' && s.canary.buildId !== buildBefore && s.developer.state === 'idle' && s.developer.queued === 0;
      },
      240_000,
      async () => `${JSON.stringify(await scene.status())}\n${logTail(scene.stack, 60)}`,
    );

    const { page } = erinSeat;
    await openHalley(page, scene.stack, '/next/?view=changes');
    const mine = page.getByTestId(`change-${n('typing')}`);
    await mine.waitFor({ timeout: 20_000 });
    expect(await mine.getByTestId('turned-off-by').textContent()).toContain('Noor Contributor');
    expect(await page.locator(TYPING_HINT_SELECTOR).count()).toBe(0);
    await mine.scrollIntoViewIfNeeded();
    await j8.shot(page, 'who-turned-it-off', 'Erin misses her tip. "What changed" shows the change as turned off, and by whom.', { fullPage: true });
    expect((await scene.audit()).some((r) => r.action === 'change.off' && r.summary.includes('Noor Contributor'))).toBe(true);
  }, 500_000);

  it('journey 14: Morgan reads the review page', async () => {
    const seat = await scene.seat(maintainer);
    const { page } = seat;
    await openAdminSection(page, scene.stack, 'review');
    const chain = page.getByTestId('review-chain');
    await chain.waitFor({ timeout: 20_000 });
    const items = await page.locator('[data-testid^="review-item-"]').count();
    expect(items).toBeGreaterThanOrEqual(5);
    // Two changes touch the same file: they are a chain, to merge together, oldest first
    const chainWords = (await chain.textContent()) ?? '';
    expect(chainWords).toContain('A chain of 2: merge these together, in this order');
    expect(chainWords).toContain(`Touches the same files as Report ${n('night')}`);
    expect(chainWords).toContain(`Touches the same files as Report ${n('typing')}`);
    const first = page.getByTestId(`review-item-${n('typing')}`);
    const firstWords = (await first.textContent()) ?? '';
    expect(firstWords).toMatch(/3 files, \+\d+ −0/);
    expect(firstWords).toContain('3 days ago');
    expect(firstWords).toContain('Turned off by Noor Contributor');
    expect(firstWords).toContain('Checks passed');
    expect(firstWords).toContain('Reviewer has no concerns');
    await j14.shot(page, 'review-page', 'Morgan maintains Halley. The review page lists the waiting pull requests in the order they are best merged: size, age, checks, the reviewer, and which ones belong together because they touch the same file. One is marked as turned off.', {
      fullPage: true,
      note: 'The ages come from the development time seam (three days were moved forward earlier in the walkthrough).',
    });

    await first.getByText('Technical details').click();
    const details = first.getByTestId('technical-details');
    expect(await details.textContent()).toContain('packages/web/src/main.tsx');
    expect(await details.textContent()).toContain('packages/web/src/lib/typing-hint.ts');
    await first.scrollIntoViewIfNeeded();
    await j14.shot(page, 'technical-details', 'The technical side stays folded away until she asks for it: files, size, checks and the pull request.', { fullPage: true });

    // The link goes to the pull request on the code host
    const pr = scene.codePrs().find((p) => p.headBranch.startsWith(`halley-fix/${n('typing')}-`))!;
    const link = first.getByRole('link', { name: new RegExp(`Pull request #${pr.number}`) }).first();
    expect(await link.getAttribute('href')).toMatch(new RegExp(`/pull/${pr.number}$`));
    expect(pr.draft).toBe(false);
    for (const personal of [EDITOR.email, EDITOR.name, CUJ_REPORTS.typing.title, 'ten minutes']) expect(`${pr.title}\n${pr.body}`).not.toContain(personal);
    await shotOfPage(scene.browser, j14, pullRequestPage(pr), 'pull-request', 'The pull request itself, as it reads on the code host: what was reported in plain words, what changed, the checks that ran. No names, no addresses, none of the reporter\'s own words.');

    const blocked = page.getByTestId(`review-item-${n('tally')}`);
    await blocked.scrollIntoViewIfNeeded();
    await j14.shot(page, 'needs-a-merge', 'Further down: the change that cannot go live by itself, and the list of reports the developer could not fix itself.');
    await seat.close();
  }, 200_000);

  it('journey 8: Erin turns the change back on', async () => {
    const buildBefore = (await scene.status()).canary.buildId as string;
    const { page } = erinSeat;
    await openHalley(page, scene.stack, '/next/?view=changes');
    const mine = page.getByTestId(`change-${n('typing')}`);
    await mine.getByRole('button', { name: /^Turn back on: / }).click();
    const confirm = page.locator('[role="dialog"], [role="alertdialog"]').filter({ hasText: 'Turn this change back on?' });
    await confirm.waitFor({ timeout: 10_000 });
    await j8.shot(page, 'turn-back-on', 'An editor can turn it back on. That is noted with her name too.');
    await confirm.getByRole('button', { name: 'Turn it back on' }).click();
    await waitFor(
      'the improved version to run a build with the change again',
      async () => {
        const s = await scene.status();
        return s.canary.state === 'ok' && s.canary.buildId !== buildBefore && s.developer.state === 'idle' && s.developer.queued === 0;
      },
      240_000,
      async () => `${JSON.stringify(await scene.status())}\n${logTail(scene.stack, 60)}`,
    );
    await openHalley(page, scene.stack, '/next/');
    await page.locator(TYPING_HINT_SELECTOR).waitFor({ timeout: 30_000 });
    expect((await scene.audit()).some((r) => r.action === 'change.on' && r.summary.includes('Erin Editor'))).toBe(true);
  }, 400_000);

  it('journey 15: Morgan asks for rework, then merges; the change becomes part of Halley', async () => {
    const seat = await scene.seat(maintainer);
    const { page } = seat;
    await openAdminSection(page, scene.stack, 'changes');
    const card = page.getByTestId(`change-${n('larger')}`);
    await card.waitFor({ timeout: 20_000 });
    await card.getByRole('button', { name: 'Ask for rework' }).click();
    const dialog = page.locator('[role="dialog"], [role="alertdialog"]').filter({ hasText: 'What should be different?' });
    await dialog.waitFor({ timeout: 10_000 });
    expect(await dialog.textContent()).toContain('stays on the improved version while it is reworked');
    await dialog.getByLabel('What should be different?').fill('Please say which size is the default.');
    await j15.shot(page, 'ask-for-rework', 'Morgan is not happy with one change yet. She asks for rework and says what should be different. The change stays on while it is reworked.');
    await dialog.getByRole('button', { name: 'Ask for rework' }).click();
    await waitFor('the change to be marked as being reworked', async () => (await card.textContent())?.includes('Being reworked'), 20_000);
    const cardWords = (await card.textContent()) ?? '';
    expect(cardWords).toContain('Trial, may change');
    await card.scrollIntoViewIfNeeded();
    await j15.shot(page, 'being-reworked', 'The change now reads "Being reworked". It is still on the improved version, still marked as a trial.', { fullPage: true });
    const reworking = await scene.reportByNumber(n('larger'));
    expect(reworking.change?.state).toBe('reworking');
    expect(reworking.change?.enabled).toBe(true);

    // The developer corrects it; the checks and the reviewer pass again
    const ready = await scene.waitReport(n('larger'), 'to be ready again after the rework', (r) => r.change?.state === 'ready', 500_000);
    expect(scene.model.developer.some((d) => d.repair)).toBe(true);
    const pr = scene.codePrs().find((p) => p.headBranch.startsWith(`halley-fix/${n('larger')}-`))!;
    expect(pr.draft).toBe(false);
    expect(ready.change?.enabled).toBe(true);

    // She merges on the code host; Halley notices at its next look (asked for here instead of waiting five minutes)
    scene.stack.fakeGitHub.mergePr(pr.number);
    await maintainer.post('/api/improvements/review/refresh');
    const released = await scene.waitReport(n('larger'), 'to be released', (r) => r.status === 'released', 60_000);
    expect(released.change?.state).toBe('released');
    await shotOfPage(scene.browser, j15, pullRequestPage(scene.codePrs().find((p) => p.number === pr.number)!), 'merged-on-the-code-host', 'After the rework the checks pass again, and Morgan merges the pull request on the code host.');
    await openAdminSection(page, scene.stack, 'changes');
    await waitFor('the change to read as part of Halley', async () => (await page.getByTestId(`change-${n('larger')}`).textContent())?.includes('Part of Halley now'), 20_000);
    await page.getByTestId(`change-${n('larger')}`).scrollIntoViewIfNeeded();
    await j15.shot(page, 'part-of-halley', 'Halley sees the merge. The change is now "Part of Halley now" and no longer a trial.', { fullPage: true });
    const veraSeat = await scene.seat(vera);
    await openReportPage(veraSeat.page, scene.stack, released);
    await j15.shot(veraSeat.page, 'reporter-sees-release', 'Vera, who asked for it, reads in her report that it has become part of Halley.', { fullPage: true });
    await veraSeat.close();
    await seat.close();
  }, 800_000);

  it("journey 13: Avery restores a draft's conversation from a snapshot", async () => {
    await scene.quiet('the builds to settle', 400_000);
    // Something is said in the draft after the last build took its snapshot
    const before = await waitFor(
      'the draft on the improved version to be open',
      async () => {
        await contributor.post(`/api/sessions/${noorSecondDraft.id}/wake`);
        const t = conversationText(await contributor.get<TranscriptView>(`/api/sessions/${noorSecondDraft.id}/transcript`));
        return t.length > 0 ? t : null;
      },
      180_000,
      () => logTail(scene.stack, 60),
    );
    await runTurn(contributor, noorSecondDraft.id, 'Please announce coat-drive-thanks', 'The announcement "coat-drive-thanks" is on the home page now.');

    const seat = await scene.seat(scene.admin);
    const { page } = seat;
    await openAdminSection(page, scene.stack, 'version');
    const list = page.getByTestId('snapshot-list');
    await list.waitFor({ timeout: 20_000 });
    const rows = list.locator('li');
    expect(await rows.count()).toBeGreaterThanOrEqual(3);
    await list.scrollIntoViewIfNeeded();
    await j13.shot(page, 'snapshots', 'Before a new build first opens a draft, Halley saves that draft\'s conversation. Avery sees the snapshots, newest first.', { fullPage: true });
    const withDraft = rows.filter({ hasText: /[1-9]\d* drafts?/ }).first();
    await withDraft.getByRole('button', { name: 'Restore…' }).click();
    const dialog = page.getByTestId('restore-dialog');
    await dialog.waitFor({ timeout: 10_000 });
    await dialog.getByText('Winter coats', { exact: true }).click();
    await j13.shot(page, 'choose-the-draft', 'She picks the snapshot and the draft whose conversation should come back.');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    expect(await dialog.textContent()).toContain('Messages written after the snapshot are no longer shown.');
    expect(await dialog.textContent()).toContain('The page itself is not changed.');
    await j13.shot(page, 'what-restoring-does', 'Halley says what restoring does: the draft is stopped, later messages are no longer shown (kept as a backup file), the page is not changed.');
    await dialog.getByRole('button', { name: 'Restore the conversation' }).click();
    await page.getByText('The conversation was restored').waitFor({ timeout: 60_000 });
    await j13.shot(page, 'restored', 'The conversation is restored.');
    await page.getByRole('button', { name: 'Done' }).click();
    expect((await scene.audit()).some((r) => r.action === 'snapshot.restore')).toBe(true);
    await seat.close();

    // In the draft: the conversation as it was at the snapshot, without the later message
    const after = await waitFor(
      'the draft to open with the restored conversation',
      async () => {
        await contributor.post(`/api/sessions/${noorSecondDraft.id}/wake`);
        const t = conversationText(await contributor.get<TranscriptView>(`/api/sessions/${noorSecondDraft.id}/transcript`));
        return t.length > 0 ? t : null;
      },
      120_000,
      () => logTail(scene.stack, 60),
    );
    expect(after).toEqual(before);
    expect(after.join('\n')).not.toContain('coat-drive-thanks');
    const noor = await scene.seat(contributor);
    await openHalley(noor.page, scene.stack, `/next/?session=${noorSecondDraft.id}`);
    await previewReady(noor.page);
    await noor.page.getByText('The announcement "winter-coats" is on the home page now.').first().waitFor({ timeout: 60_000 });
    expect(await noor.page.getByText('coat-drive-thanks').count()).toBe(0);
    await j13.shot(noor.page, 'draft-after-restore', 'In the draft the conversation is as it was when the snapshot was taken. The page in the preview is untouched.');
    await noor.close();
  }, 800_000);
});

// =============================================================================================
// Group C: another church, at level `reports` and at level `off`
// =============================================================================================

const DANA = { email: 'dana@stmarks.example', name: 'Dana Warden' };
const PAT = { email: 'pat@stmarks.example', name: 'Pat Sidesman' };

describe.skipIf(!SLOW)('self-improvement walkthrough C: a church that only collects reports', () => {
  const scene = new Scene('cuj-c', DANA);
  let pat: Client;
  let j17: Journey;

  beforeAll(async () => {
    await scene.start({ HALLEY_IMPROVEMENTS: 'reports', HALLEY_ADMIN_EMAILS: DANA.email, HALLEY_ALLOWED_DOMAINS: 'stmarks.example' });
    pat = await scene.person(PAT);
    j17 = walkthrough.journey(17, 'Another church collects reports only: no developer, no improved version', 'Dana, the admin of another church; Pat, one of its editors');
  }, 240_000);

  afterAll(() => scene.stop(), 120_000);

  it('journey 17: people can report and follow their reports; nothing mentions an improved version', async () => {
    const s = await scene.status();
    expect(s).toMatchObject({ level: 'reports', canary: null, developer: null, invitation: null });
    const seat = await scene.seat(pat);
    const { page } = seat;
    await openHalley(page, scene.stack);
    await openAccountMenu(page);
    const items = await page.getByRole('menuitem').allTextContents();
    expect(items.map((i) => i.trim())).toEqual(['Report a problem or suggest an improvement', 'My reports', 'Improvements', 'Sign out']);
    await j17.shot(page, 'menu-at-level-reports', "St Mark's runs Halley with reports only. Pat's account menu has the report form and \"My reports\", and nothing about an improved version.");
    await page.getByRole('menuitem', { name: /Report a problem or suggest an improvement/ }).click();
    await fillReportDialog(page, CUJ_REPORTS.typing);
    const number = await sendReportDialog(page);
    expect(number).toBe(1);
    await j17.shot(page, 'report-received', 'Pat reports a problem. Halley keeps it and gives it a number.');
    await page.getByRole('button', { name: 'Follow this report' }).click();
    await page.getByTestId('report-status').waitFor({ timeout: 20_000 });
    const words = (await page.locator('body').textContent()) ?? '';
    expect(words).not.toMatch(/improved version/i);
    await j17.shot(page, 'what-the-reporter-sees', 'The report stays here for the people who look after Halley. Nothing promises an automatic fix.', { fullPage: true });
    await seat.close();
    // Nothing of the developer or the improved version exists at this level
    expect((await scene.admin.raw('GET', '/api/improvements/changes')).status).toBe(404);
    expect((await scene.admin.raw('GET', '/api/improvements/review')).status).toBe(404);
    expect((await scene.admin.raw('POST', '/api/improvements/side', { side: 'improved' })).status).toBe(404);
    expect(scene.model.triage).toBe(0);
  }, 200_000);

  it('journey 17: the admin gets an email about the new report and sees it, with the activity log', async () => {
    const mail = await waitForMail(scene.stack, 'a new report', (m) => m.to.includes(DANA.email) && m.subject.includes('Report 1'));
    await shotOfPage(scene.browser, j17, mailPage(mail), 'email-new-report', 'Dana, the admin, gets an email about the new report.');
    const seat = await scene.seat(scene.admin);
    const { page } = seat;
    await openHalley(page, scene.stack);
    await openAccountMenu(page);
    await page.getByRole('menuitem', { name: /^Improvements/ }).click();
    await page.getByRole('tab', { name: /Reports/ }).waitFor({ timeout: 20_000 });
    const tabs = (await page.getByRole('tab').allTextContents()).map((t) => t.trim());
    expect(tabs).toEqual(['Reports', 'Activity log']);
    expect(await page.getByTestId('report-row-1').textContent()).toContain(CUJ_REPORTS.typing.title);
    expect(await page.getByTestId('canary-state').count()).toBe(0);
    expect(await page.getByTestId('developer-state').count()).toBe(0);
    expect((await page.locator('body').textContent()) ?? '').not.toMatch(/improved version/i);
    await j17.shot(page, 'admin-reports', 'In the improvements area she sees every report. There are two tabs only: the reports and the activity log.', { fullPage: true });
    await page.getByRole('tab', { name: 'Activity log' }).click();
    await page.getByTestId('audit-log').waitFor({ timeout: 20_000 });
    expect(await page.getByTestId('audit-log').textContent()).toContain('Pat Sidesman filed Report 1.');
    await j17.shot(page, 'admin-activity-log', 'The activity log says who filed what.', { fullPage: true });
    await seat.close();
  }, 200_000);

  it('journey 17: with the feature switched off, the account menu has nothing of it', async () => {
    scene.stack.baseUrl = await scene.stack.restartControlPlane({ env: { HALLEY_IMPROVEMENTS: 'off' } });
    await scene.everyoneSignsInAgain();
    expect((await pat.raw('GET', '/api/improvements/status')).status).toBe(404);
    const seat = await scene.seat(pat);
    const { page } = seat;
    await openHalley(page, scene.stack);
    await openAccountMenu(page);
    expect((await page.getByRole('menuitem').allTextContents()).map((i) => i.trim())).toEqual(['Sign out']);
    expect((await page.locator('body').textContent()) ?? '').not.toMatch(/improved version|Report a problem/i);
    await j17.shot(page, 'menu-at-level-off', 'A church that switches the feature off entirely sees none of it: the account menu is as it always was.');
    await seat.close();
  }, 200_000);
});
