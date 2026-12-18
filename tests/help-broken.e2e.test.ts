/**
 * Halley Help on broken days, end to end (owner decision 11): every broken state the practice
 * switch can produce, plus the phone offline and the main bundle failing to load. In each, the person
 * still gets **a verdict**, **a way to tell someone** (Text … with their code, Call …, Copy report),
 * and **a saved case that comes out the other side** when the state is cleared (the waiting tray
 * empties, the case is filed, and an outage folds into one issue).
 *
 * One stack, one state at a time (the practice switch is global). The waiting tray goes as soon as
 * Halley answers (decision 62: no random wait), so nothing here waits on the clock longer than the
 * Service Worker's own 8-second "no answer" limit.
 *
 * Decision 87: `pnpm test:e2e:webkit` runs the offline /help journeys (server 502 and the phone
 * offline) once more on WebKit, Safari's engine (`HALLEY_E2E_BROWSER=webkit`); the default run is Chromium.
 */
import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, signIn, startStack, webkit, type Browser, type HalleyStack, type Page } from './e2e-harness.js';

type BrowserContext = import('playwright').BrowserContext;

// Decision 51: contacts are email only, in the admin's order
const JOY = { name: 'Joy', how: 'Church office', email: 'office@thecrossing.website' };

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe('Halley Help on broken days: the practice switch, end to end (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;
  let adminCtx: BrowserContext;
  let admin: Page;

  const practice = async (state: string | null) => {
    const res = state ? await admin.request.put(`${stack.baseUrl}/api/help/practice`, { data: { state, minutes: 5 } }) : await admin.request.delete(`${stack.baseUrl}/api/help/practice`);
    if (res.status() !== 200) throw new Error(`practice ${state}: ${res.status()}`);
  };
  const helpCase = async (code: string) => {
    const res = await admin.request.get(`${stack.baseUrl}/api/help/cases/${code}`);
    return res.status() === 200 ? (((await res.json()) as { case: Record<string, unknown> }).case as Record<string, unknown> & { source: string; situation: string; queued: unknown; issueId?: string }) : null;
  };
  const sync = async () => {
    const res = await admin.request.post(`${stack.baseUrl}/api/help/sync`);
    if (res.status() !== 200) throw new Error(`sync: ${res.status()}`);
  };

  /** A person's device that has used Halley before: signed in, the Service Worker in charge, Help's files and contacts kept. */
  async function device(email: string, opts: { mobile?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
    const ctx = await browser.newContext({ viewport: opts.mobile ? { width: 390, height: 844 } : { width: 1280, height: 860 }, baseURL: stack.baseUrl, ...(opts.mobile ? { isMobile: true, hasTouch: true } : {}) });
    // The "is the internet up?" probe outside Halley answers (the test machine has no internet)
    await ctx.route('https://www.gstatic.com/**', (r) => r.fulfill({ status: 204, body: '' }));
    const page = await ctx.newPage();
    if (process.env.HALLEY_E2E_DEBUG) {
      ctx.on('console', (m) => console.log(`[${email}] ${m.type()}: ${m.text()}`));
      ctx.on('request', (r) => console.log(`[${email}] -> ${r.method()} ${r.url()}`));
      ctx.on('response', (r) => console.log(`[${email}] <- ${r.status()} ${r.url()}`));
    }
    await signIn(page, stack.baseUrl, email);
    await until(
      () =>
        page.evaluate(async () => {
          if (!navigator.serviceWorker.controller) return false;
          const name = (await caches.keys()).find((k) => k.startsWith('halley-help-'));
          if (!name) return false;
          const help = await caches.open(name);
          // Decision 58: the page at /help and its built files, from the one build
          const kept = (await help.keys()).map((r) => new URL(r.url).pathname);
          return kept.includes('/help') && kept.some((p) => /^\/assets\/help-[^/]+\.js$/.test(p)) && Boolean(localStorage.getItem('halley.help.config')?.includes('Joy')) && Boolean(localStorage.getItem('halley.help.identity'));
        }),
      'the Service Worker and Help’s own files',
    );
    return { ctx, page };
  }

  /** The broken-day page: the verdict, then the ways to tell someone, all with the code. */
  // Changed by design (fix round 5): the page's verdict no longer adds "That isn't your fault." under
  // its own "You didn't break anything" line
  async function helpPageSays(page: Page, verdict: string | RegExp): Promise<string> {
    const v = page.getByTestId('help-lite-verdict');
    let last = '';
    await until(async () => {
      const t = (await v.textContent().catch(() => '')) ?? '';
      last = t;
      return typeof verdict === 'string' ? t === verdict : verdict.test(t);
    }, `the verdict ${String(verdict)}`, 25_000).catch((err: Error) => {
      throw new Error(`${err.message} (the page said: "${last}" at ${page.url()})`);
    });
    const code = (await page.getByTestId('help-lite-code').textContent())!;
    const mail = await page.getByTestId('help-lite-email').getAttribute('href');
    if (!mail?.startsWith('mailto:office%40thecrossing.website?') || !decodeURIComponent(mail).includes(code)) throw new Error(`no Email Joy with the code: ${mail}`);
    if ((await page.locator('a[href^="tel:"], a[href^="sms:"]').count()) !== 0) throw new Error('a phone link is still there');
    if (!(await page.getByTestId('help-lite-copy').isVisible())) throw new Error('no Copy report');
    if (!(await page.getByTestId('help-lite-contacts').textContent())?.includes('office@thecrossing.website')) throw new Error('no contact email');
    return code;
  }

  async function leaveIt(page: Page): Promise<void> {
    await page.getByTestId('help-lite-leave').click();
    await page.getByTestId('help-lite-left').waitFor();
    await until(async () => (await page.getByTestId('help-lite-tray').getAttribute('data-waiting').catch(() => null)) === '1', 'the waiting tray to hold it');
  }

  /** A case arrives at Halley from this device: from the page (decision 62: the page only). */
  const filedFrom = (ctx: BrowserContext, status = 201) =>
    ctx.waitForEvent('response', { predicate: (r) => r.url().endsWith('/api/help/cases') && r.request().method() === 'POST' && r.status() === status, timeout: 20_000 });

  /** Halley is back: "Check again" → it answers → the tray goes (after this phone's random moment) and empties. */
  async function backAndSent(page: Page, code: string): Promise<void> {
    const sent = filedFrom(page.context());
    await page.getByTestId('help-lite-try-again').click();
    await sent;
    await until(async () => (await page.getByTestId('help-lite-tray').count()) === 0, 'the waiting tray to empty');
    await until(async () => Boolean(await helpCase(code)), `case ${code} to be filed`);
  }

  beforeAll(async () => {
    browser =
      process.env.HALLEY_E2E_BROWSER === 'webkit'
        ? await webkit.launch({ headless: true })
        : await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    // The real stop (decision 29) is on as in the Docker setup; the harness starts the control plane
    // again like Docker's restart policy, and the stop lasts seconds here, not minutes
    stack = await startStack('help-broken', { env: { HALLEY_HELP_TICK_MS: '600000', HALLEY_HELP_REAL_STOP: 'on', HALLEY_HELP_PRACTICE_QUICK: '1' }, restartLikeDocker: true });
    adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: stack.baseUrl });
    admin = await adminCtx.newPage();
    await signIn(admin, stack.baseUrl, 'admin@thecrossing.website');
    // The contacts are an admin setting (decision 8): nothing is built in
    const put = await admin.request.put(`${stack.baseUrl}/api/help/settings`, { data: { helpDailyCapUsd: 0.5, developerName: null, contacts: [JOY] } });
    if (put.status() !== 200) throw new Error(`settings: ${put.status()}`);
  });

  afterAll(async () => {
    await practice(null).catch((err) => console.warn('[e2e] practice off failed', err));
    await adminCtx?.close();
    await browser?.close();
    await stack?.close();
  });

  it('server 502 (a NAS error page): two people leave it with Halley; when it is back, one outage issue and one message each', async ({ expect }) => {
    const ruth = await device('ruth502@thecrossing.website');
    const tom = await device('tom502@thecrossing.website', { mobile: true });
    try {
      await practice('server_502');
      // Decision 77: Halley's own rehearsed 502 (with its mark): a 5xx counts as down
      await ruth.page.reload();
      const ruthCode = await helpPageSays(ruth.page, "Your internet is fine. Halley's server isn't answering.");
      expect(await ruth.page.getByTestId('help-lite-practice').textContent()).toContain('This is a rehearsal.');
      // Changed by design (fix round 1): the reassurance also says what is safe
      expect(await ruth.page.getByTestId('help-lite-reassure').textContent()).toBe("You didn't break anything. Anything Halley had already saved is safe.");
      expect(await ruth.page.locator('[data-testid="help-lite-checks"] [data-link]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-link')}:${e.getAttribute('data-state')}`))).toEqual(['phone:ok', 'address:ok', 'halley:down']);
      await leaveIt(ruth.page);
      expect(await ruth.page.getByTestId('help-lite-status').textContent()).toContain('Saved on this phone. Joy and the developer will know as soon as this is sent.');

      // A dead preview tab: the same help page
      const tab = await tom.ctx.newPage();
      await tab.goto(`${stack.baseUrl}/p/sess-none/`);
      await tab.getByText("Your internet is fine. Halley's server isn't answering.").waitFor({ timeout: 25_000 });
      await tab.close();

      await tom.page.reload();
      const tomCode = await helpPageSays(tom.page, "Your internet is fine. Halley's server isn't answering.");
      await leaveIt(tom.page);
      expect(await helpCase(ruthCode)).toBeNull();

      // Cleared: each phone sends after its own random moment; the server folds them into one outage
      await practice(null);
      await backAndSent(ruth.page, ruthCode);
      await backAndSent(tom.page, tomCode);
      // Fix round 4: said once: the ending card says Halley is back; no verdict repeating it
      expect(await ruth.page.getByTestId('help-lite-verdict').count()).toBe(0);
      // Fix round 3 (theme F): the rehearsal is over, so its banner has gone
      await expect.poll(() => ruth.page.getByTestId('help-lite-practice').count(), { timeout: 10_000 }).toBe(0);
      // It went and Halley answers: "Sent" once, nobody left to tell, nothing left to check
      // Decision 79: the code as Help's ticket stub
      expect(await ruth.page.getByTestId('help-lite-left-code').textContent()).toBe(ruthCode);
      expect(await ruth.page.getByTestId('help-lite-tell').count()).toBe(0);
      expect(await ruth.page.getByTestId('help-lite-try-again').count()).toBe(0);
      // Decision 50: an ending card with Back to Halley
      expect(await ruth.page.getByTestId('help-lite-ending').textContent()).toContain('Halley is back, your report went.');
      expect(await ruth.page.getByTestId('help-lite-back').isVisible()).toBe(true);
      await sync();
      const gh = stack.fakeGitHub.help;
      await until(() => [...gh.issues.values()].some((i) => i.body.includes('### Outage')), 'the outage issue');
      const outageIssues = [...gh.issues.values()].filter((i) => i.body.includes('### Outage'));
      expect(outageIssues).toHaveLength(1);
      expect(outageIssues[0]!.body).toContain('**Server snapshot taken after recovery**');
      // Fix round 3 (theme D): the outage issue holds the outage. The help page's failed checks are
      // failed requests recorded on the phone, with the phone's ids, and the server's rehearsed-fault
      // lines join them by id; when it went dark is known
      const body0 = outageIssues[0]!.body;
      expect(body0).not.toContain('No failed request recorded on this phone');
      expect(body0).toMatch(/- GET `\/api\/help\/ping` → 502/);
      expect(body0).toContain('- When it went dark:');
      expect(body0).not.toContain("so when it stopped isn't known");
      expect(body0).toContain('PRACTICE_SERVER_502');
      expect(body0).not.toContain('not enough evidence');
      // A rehearsal is marked as one everywhere (fix round 1): the title, the label, the first line
      expect(outageIssues[0]!.title.startsWith('[practice]')).toBe(true);
      expect(outageIssues[0]!.labels).toContain('help:practice');
      expect(outageIssues[0]!.body).toContain('> **Practice:** This was a practice run of');
      // Changed by design (fix round 7): the rehearsal is already over, so the pass that opens its issue
      // also closes it (decision 24); the close no longer waits a whole pass
      expect(outageIssues[0]!.state).toBe('closed');
      const ruthCase = await helpCase(ruthCode);
      const tomCase = await helpCase(tomCode);
      expect(ruthCase).toMatchObject({ source: 'help_page', situation: 'server_unreachable', practice: true });
      expect(tomCase).toMatchObject({ practice: true });
      expect((ruthCase!.outage as { id: string }).id).toBe((tomCase!.outage as { id: string }).id);
      const outages = ((await (await admin.request.get(`${stack.baseUrl}/api/help/outages`)).json()) as { outages: Array<{ cases: number; people: number; message: string; toldAt: string | null; practice: boolean }> }).outages;
      expect(outages[0]).toMatchObject({ cases: 2, people: 2, practice: true });
      // Never "It's fixed" for a rehearsal: nothing was fixed
      expect(outages[0]!.message).toBe('This was a practice run. Nothing was really down. Thank you, your report reached the developer.');
      expect(outages[0]!.message).not.toContain("It's fixed");
      expect(outages[0]!.toldAt).not.toBeNull();
      for (const c of [ruthCase!, tomCase!]) {
        const thread = (((await helpCase(c.code as string))!.thread as Array<{ body: string }>) ?? []).map((m) => m.body);
        expect(thread).toContain(outages[0]!.message);
      }
      // Joy's board: a rehearsal's cases left with it, so nobody needs telling (fix round 4)
      await admin.goto(`${stack.baseUrl}/?view=help-admin`, { waitUntil: 'networkidle' });
      expect(await admin.getByTestId('help-outage-practice').first().isVisible()).toBe(true);
      expect(await admin.getByTestId('help-outage').first().textContent()).toContain('Practice cases were cleared; nobody needs telling.');
      expect(await admin.getByTestId('help-outage').first().getByTestId('help-outage-message').count()).toBe(0);
      // Decision 24: the practice is off, so the rehearsal's issue closes itself, saying it was practice
      await sync();
      await until(() => outageIssues[0]!.state === 'closed', 'the practice outage issue to close itself');
      // Decision 82: as completed (only "answering again" closes as not planned)
      expect(outageIssues[0]!.state_reason).toBe('completed');
      expect(outageIssues[0]!.comments.some((c) => c.body.includes('This was a practice run: an admin was breaking Halley on purpose'))).toBe(true);
    } finally {
      await practice(null);
      await ruth.ctx.close();
      await tom.ctx.close();
    }
  });

  it('the office log’s links: from the Help board to the office log, back to the help page, and over again', async ({ expect }) => {
    const page = await adminCtx.newPage();
    try {
      await page.goto(`${stack.baseUrl}/?view=help-admin`);
      await page.getByTestId('help-office-log-link').click();
      await page.getByTestId('help-lite-office-log').waitFor();
      // Safari reloaded the office log here: a reload after the click raced the page load
      await page.getByTestId('office-log-back').click();
      await page.getByTestId('help-lite-checks').waitFor();
      expect(new URL(page.url()).hash).toBe('');
      expect(await page.getByTestId('help-lite-office-log').count()).toBe(0);
      await page.getByTestId('help-lite-office-log-link').click();
      await page.getByTestId('help-lite-office-log').waitFor();
      expect(new URL(page.url()).hash).toBe('#office-log');
    } finally {
      await page.close();
    }
  });

  it('server hangs 60 seconds: the page stops waiting, says so, keeps the report, and sends it when Halley answers', async ({ expect }) => {
    const ruth = await device('ruthhang@thecrossing.website');
    try {
      await practice('server_hang');
      await ruth.page.reload({ waitUntil: 'commit' });
      const code = await helpPageSays(ruth.page, "Your internet is fine. Halley's server isn't answering.");
      expect(await ruth.page.locator('[data-link="halley"]').getAttribute('data-state')).toBe('slow');
      // The hang rehearsal says it is practice too, from the one address the switch never breaks (fix round 1)
      await ruth.page.getByTestId('help-lite-practice').waitFor({ timeout: 10_000 });
      expect(await ruth.page.getByTestId('help-lite-practice').textContent()).toContain('This is a rehearsal.');
      await leaveIt(ruth.page);
      await practice(null);
      await backAndSent(ruth.page, code);
      const c = await helpCase(code);
      expect(c).toMatchObject({ moment: 'most_broken', queued: expect.objectContaining({ verdict: 'halley_not_answering' }) });
    } finally {
      await practice(null);
      await ruth.ctx.close();
    }
  });

  it('the phone is offline: "your phone isn’t connected", the help page and its built files from the phone’s own copy, sent when it is back', async ({ expect }) => {
    const ruth = await device('ruthoffline@thecrossing.website', { mobile: true });
    try {
      await ruth.ctx.setOffline(true);
      await ruth.page.reload();
      const code = await helpPageSays(ruth.page, "Your phone isn't connected to the internet. Halley is probably fine.");
      expect(await ruth.page.locator('[data-link="phone"]').getAttribute('data-state')).toBe('down');
      await leaveIt(ruth.page);
      // Changed by design (decision 62): the page sends it, and says so. Changed by design (fix round 5):
      // it waits for the phone, never "as soon as Halley is back", and the phone's return ends it
      expect(await ruth.page.getByTestId('help-lite-tray-when').textContent()).toBe("I'll send this when your phone is back online while this page is open, or next time you open Halley.");
      const sent = filedFrom(ruth.ctx);
      await ruth.ctx.setOffline(false);
      await sent;
      await until(async () => (await ruth.page.getByTestId('help-lite-tray').count()) === 0, 'the tray to empty');
      await until(async () => (await ruth.page.getByTestId('help-lite-ending').count()) === 1, 'the ending');
      expect(await ruth.page.getByTestId('help-lite-ending').textContent()).toContain('Your phone is back online. Your report went.');
      const c = await helpCase(code);
      expect(c).toMatchObject({ source: 'help_page', queued: expect.objectContaining({ verdict: 'phone_offline' }) });
      // A phone that was offline is not an outage
      expect(c!.outage).toBeNull();
    } finally {
      await ruth.ctx.close();
    }
  });

  // Changed by design (decision 58, one build only): there is no separate help bundle to open over
  // the app; the boot check sends the person to /help, built with the app, and its case form files
  it('the main bundle fails to load: the page at /help opens, with a verdict, a way to tell someone, and files the case', async ({ expect }) => {
    // Without the Service Worker here, so the app's own script really fails at the network
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl, serviceWorkers: 'block' });
    try {
      const page = await ctx.newPage();
      await signIn(page, stack.baseUrl, 'ruthbundle@thecrossing.website');
      await page.evaluate((joy) => localStorage.setItem('halley.help.config', JSON.stringify({ v: 1, at: '', contacts: [joy], developerName: 'the developer', repo: 'vrwarp/halley', publicUrl: '', practice: null })), JOY);
      await ctx.route(/\/assets\/index-[^/]+\.js$/, (r) => r.abort());
      await page.reload();
      // Fix round 4: the boot check says why it sent the phone, so the page never says "answering again"
      await page.waitForURL(/\/help\?from=boot$/, { timeout: 25_000 });
      const code = await helpPageSays(page, "Halley's server is answering, but Halley didn't open on this phone. You didn't break anything.");
      expect(await page.getByTestId('help-lite-open-halley').count()).toBe(0);
      expect(await page.getByTestId('help-lite-clear-copy').textContent()).toBe("Clear this phone's copy of Halley");
      const filed = page.waitForResponse((r) => r.url().endsWith('/api/help/cases') && r.status() === 201);
      expect(await page.getByTestId('help-lite-leave').textContent()).toBe('Send it to Halley');
      await page.getByTestId('case-form-details').locator('summary').click();
      await page.getByTestId('case-form-doing').fill('Opening Halley');
      await page.getByTestId('help-lite-leave').click();
      const sent = await filed;
      // The request-id chain stays (decision 58): the page's report carries the phone's id, echoed
      expect(sent.request().headers()['x-request-id']).toMatch(/^b-[A-Za-z0-9]+-\d+$/);
      expect(sent.headers()['x-request-id']).toBe(sent.request().headers()['x-request-id']);
      expect(Number(sent.headers()['x-halley-time'])).toBeGreaterThan(0);
      // Halley was never away: "Sent", not "Halley is back", and no Back to Halley into the same failure
      await until(async () => (await page.getByTestId('help-lite-status').textContent().catch(() => '')) === 'Sent. Joy and the developer have it.', 'sent');
      expect(await page.getByTestId('help-lite-ending').count()).toBe(0);
      expect(await helpCase(code)).toMatchObject({ source: 'help_page', situation: 'app_crashed', moment: 'broken', sentByPerson: true });
      // Reload: cleared, the app loads again
      await ctx.unroute(/\/assets\/index-[^/]+\.js$/);
      await page.getByTestId('help-lite-reload').click();
      await page.getByTestId('help-button').waitFor();
    } finally {
      await ctx.close();
    }
  });

  it('the AI is overloaded (529): Help runs in simple mode on its scripted cards, files the case, and it goes to the developer when cleared', async ({ expect }) => {
    const ruth = await device('ruthai@thecrossing.website');
    try {
      await practice('ai_529');
      await ruth.page.reload({ waitUntil: 'networkidle' });
      expect(await ruth.page.getByTestId('help-practice-banner').textContent()).toContain('The AI is overloaded (529)');
      await ruth.page.getByTestId('help-button').click();
      const status = ruth.page.getByTestId('help-status-line');
      await status.waitFor({ timeout: 20_000 });
      expect(await status.textContent()).toBe('Basic help mode: the AI assistant is currently unavailable, but you can still send a report.');
      expect(await ruth.page.getByTestId('help-answer-ask_person').textContent()).toBe('Ask Joy now');
      const filed = ruth.page.waitForResponse((r) => r.url().endsWith('/api/help/cases') && r.status() === 201);
      await ruth.page.getByTestId('help-answer-publish').click();
      await filed;
      await ruth.page.getByTestId('help-answer-stopped').click();
      const code = (await ruth.page.getByTestId('help-sheet-code').textContent())!;
      await until(async () => (await helpCase(code))?.brain === 'scripted', 'the case on the scripted brain');
      // (changed by design, fix round 6: `afterRecovery` only repeated `brain`, checked above)
      // Decision 30: Help's own agent call met the rehearsed 529 and logged it with its practice code;
      // the case's evidence found that line by the request's id (the phone recorded the request)
      await until(async () => {
        const dev = (await (await admin.request.get(`${stack.baseUrl}/api/help/cases/${code}/developer`)).json()) as { trace?: Array<{ side: string; text: string; requestId?: string | null }> };
        const ids = new Set((dev.trace ?? []).filter((t) => t.side === 'device' && t.requestId).map((t) => t.requestId));
        return Boolean(dev.trace?.some((t) => t.side === 'server' && t.text.includes('PRACTICE_AI_529') && ids.has(t.requestId ?? '')));
      }, 'the practice line in the case evidence, matched by request id');
      await practice(null);
      const told = ruth.page.waitForResponse((r) => r.url().includes(`/api/help/cases/${code}/send`) && r.status() === 200);
      await ruth.page.getByTestId('help-send-now').click();
      await told;
      await sync();
      await until(async () => [...stack.fakeGitHub.help.issues.values()].some((i) => i.body.includes(code)), 'the issue for the AI-down case');
    } finally {
      await practice(null);
      await ruth.ctx.close();
    }
  });

  it('email is refused: the lights say so, the case is filed, and it goes on when email is back', async ({ expect }) => {
    const ruth = await device('ruthmail@thecrossing.website');
    try {
      await practice('email_refused');
      await ruth.page.reload({ waitUntil: 'networkidle' });
      await ruth.page.getByTestId('help-button').click();
      const filed = ruth.page.waitForResponse((r) => r.url().endsWith('/api/help/cases') && r.status() === 201);
      await ruth.page.getByTestId('help-answer-publish').click();
      await filed;
      await ruth.page.getByTestId('help-answer-stopped').click();
      await ruth.page.getByTestId('help-lights-sentence').waitFor({ timeout: 15_000 });
      await ruth.page.getByText('Show me').click();
      const chain = ruth.page.getByTestId('help-lights-chain');
      await chain.waitFor();
      expect(await chain.locator('[data-lens="email"]').getAttribute('data-state')).toBe('down');
      expect(await ruth.page.getByTestId('help-answer-ask_person').isVisible()).toBe(true);
      const code = (await ruth.page.getByTestId('help-sheet-code').textContent())!;
      await until(async () => Boolean((await helpCase(code))?.lights), 'the lights on the case');
      expect(JSON.stringify((await helpCase(code))!.lights)).toContain('email_refused');
      await practice(null);
      const r = await (await ruth.page.request.get(`${stack.baseUrl}/api/help/lens/email`)).json();
      expect(r.state).not.toBe('down');
    } finally {
      await practice(null);
      await ruth.ctx.close();
    }
  });

  it('GitHub refuses Halley (401): "I’ve told the developer" stays true, the outbox says why it waits, and the issue opens when cleared', async ({ expect }) => {
    const ruth = await device('ruthgh401@thecrossing.website');
    try {
      await practice('github_401');
      await ruth.page.route('**/api/auth/me', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }));
      await ruth.page.reload();
      const card = ruth.page.getByTestId('load-error');
      await card.waitFor();
      const code = (await ruth.page.getByTestId('help-reference-code').textContent())!;
      const told = ruth.page.waitForResponse((r) => r.url().includes(`/api/help/cases/${code}/send`) && r.request().method() === 'POST');
      await card.getByRole('button', { name: 'Get help' }).click();
      await ruth.page.getByText("That didn't work. I've told the developer.").waitFor();
      await told;
      await ruth.page.unroute('**/api/auth/me');
      expect(await ruth.page.getByTestId('help-answer-ask_person').isVisible()).toBe(true);
      await sync();
      const board = (await (await admin.request.get(`${stack.baseUrl}/api/help/health-board`)).json()) as { outbox: Array<{ caseCode: string | null; reason: string | null }> };
      expect(board.outbox.find((o) => o.caseCode === code)?.reason).toMatch(/GitHub said 401/);
      expect([...stack.fakeGitHub.help.issues.values()].some((i) => i.body.includes(code))).toBe(false);
      await practice(null);
      // Cleared: "Try now" on the developer's board sends what waited
      const item = board.outbox.find((o) => o.caseCode === code) as unknown as { id: string };
      expect((await admin.request.post(`${stack.baseUrl}/api/help/outbox/${item.id}/retry`)).status()).toBe(200);
      await until(async () => [...stack.fakeGitHub.help.issues.values()].some((i) => i.body.includes(code)) || (await sync().then(() => false)), 'the issue to open');
    } finally {
      await practice(null);
      await ruth.ctx.close();
    }
  });

  it('the server’s disk is full: the step waits on the phone (saying so), with a way to tell someone, and is filed when cleared', async ({ expect }) => {
    const ruth = await device('ruthdisk@thecrossing.website');
    try {
      await practice('disk_full');
      await ruth.page.reload({ waitUntil: 'networkidle' });
      await ruth.page.getByTestId('help-button').click();
      const refused = ruth.page.waitForResponse((r) => r.url().endsWith('/api/help/cases') && r.status() === 507);
      await ruth.page.getByTestId('help-answer-publish').click();
      const refusedId = (await refused).headers()['x-request-id'];
      expect(refusedId).toBeTruthy();
      const waiting = ruth.page.getByTestId('help-waiting');
      await waiting.waitFor();
      expect(await waiting.textContent()).toContain("Halley's server is out of room just now. This waits on your phone and goes when it can.");
      const tell = ruth.page.getByTestId('help-tell-someone');
      await tell.waitFor();
      const code = (await ruth.page.getByTestId('help-sheet-code').textContent())!;
      expect(decodeURIComponent((await tell.getByTestId('help-email-contact').getAttribute('href'))!)).toContain(code);
      expect(await tell.getByTestId('help-waiting-tray').getAttribute('data-waiting')).toBe('1');
      expect(await helpCase(code)).toBeNull();
      await practice(null);
      // Next time Halley opens on this phone, the tray goes (after its random moment)
      const sent = filedFrom(ruth.ctx);
      await ruth.page.reload();
      await sent;
      await until(async () => Boolean(await helpCase(code)), 'the case to be filed');
      // Fix round 3 (theme J): the pill says where the report went, and never "reached" anyone it didn't
      const pill = ruth.page.getByTestId('help-tray-sent');
      await pill.waitFor({ timeout: 15_000 });
      await expect.poll(async () => (await pill.textContent()) ?? '', { timeout: 10_000 }).toMatch(new RegExp(`\\(${code}\\) (is in Halley|reached the developer|is in Halley for )`));
      // Decision 30: the rehearsed fault wrote a server log line with its practice code, under the
      // refused request's own id
      const lines = stack.logs.join('').split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(lines.some((l) => l.code === 'PRACTICE_DISK_FULL' && l.requestId === refusedId && l.level === 'error')).toBe(true);
      expect(await ruth.page.evaluate(async () => new Promise<number>((resolve) => {
        const open = indexedDB.open('halley-help-tray', 1);
        open.onsuccess = () => {
          const req = open.result.transaction('items').objectStore('items').count();
          req.onsuccess = () => resolve(req.result);
        };
      }))).toBe(0);
    } finally {
      await practice(null);
      await ruth.ctx.close();
    }
  });

  it('the preview stops: Halley’s own page says so with Get help; the help page’s verdict, a way to tell, and the case is filed', async ({ expect }) => {
    const ruth = await device('ruthpreview@thecrossing.website');
    try {
      await ruth.page.fill('input[placeholder*="Easter service times"]', 'Broken day preview');
      await ruth.page.click('button:has-text("New edit")');
      await ruth.page.waitForSelector('iframe', { timeout: 60_000 });
      await ruth.page.frameLocator('iframe').locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 60_000 });
      // The preview tab: the frame's own address (the site's base included)
      const previewUrl = new URL((await ruth.page.locator('iframe').getAttribute('src'))!, stack.baseUrl).href;
      await practice('preview_down');
      const tab = await ruth.ctx.newPage();
      await tab.goto(previewUrl);
      await tab.getByTestId('preview-stopped').waitFor();
      expect(await tab.getByTestId('preview-stopped').textContent()).toContain("You didn't break anything.");
      await tab.getByTestId('preview-stopped-help').click();
      const code = await helpPageSays(tab, "Halley is fine. Your draft's preview stopped.");
      const filed = filedFrom(ruth.ctx);
      await tab.getByTestId('help-lite-leave').click();
      await filed;
      expect(await helpCase(code)).toMatchObject({ source: 'help_page', situation: 'preview_not_loading', moment: 'broken' });
      await practice(null);
      await tab.goto(previewUrl);
      await tab.locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 30_000 });
    } finally {
      await practice(null);
      await ruth.ctx.close();
    }
  });
  it('the real stop (decision 29): the control plane really exits and comes back by itself; the help page says so, the report waits and is filed, the practice outage issue opens and closes, nothing is lost', async ({ expect }) => {
    const ruth = await device('ruthstop@thecrossing.website', { mobile: true });
    try {
      // Before: a draft and a filed case, which must both be there afterwards
      const draft = await ruth.page.request.post(`${stack.baseUrl}/api/sessions`, { data: { title: 'Real stop draft' } });
      expect(draft.status()).toBe(201);
      const draftId = ((await draft.json()) as { session: { id: string } }).session.id;
      await ruth.page.getByTestId('help-button').click();
      const filedBefore = ruth.page.waitForResponse((r) => r.url().endsWith('/api/help/cases') && r.request().method() === 'POST' && r.status() === 201);
      await ruth.page.getByTestId('help-answer-publish').click();
      await filedBefore;
      const before = (await ruth.page.getByTestId('help-sheet-code').textContent())!;
      await ruth.page.getByTestId('help-close').click();

      const gh = stack.fakeGitHub.help;
      const known = new Set(gh.issues.keys());
      // The admin's button: one confirm card first
      await admin.goto(`${stack.baseUrl}/?view=admin`, { waitUntil: 'networkidle' });
      const rs = admin.getByTestId('help-real-stop');
      await rs.waitFor();
      await rs.getByTestId('help-real-stop-start').click();
      expect(await rs.getByTestId('help-real-stop-confirm').textContent()).toContain('Nobody can use Halley until it is back');
      await rs.getByText('Not now').click();
      // Stopped for 12 seconds (the server's quick rehearsals only allow seconds)
      const stop = await admin.request.put(`${stack.baseUrl}/api/help/practice/real-stop`, { data: { minutes: 2, seconds: 12 } });
      expect(stop.status()).toBe(200);
      // Decision 47: announced first; Ruth's open phone shows the practice banner before Halley goes
      await expect.poll(() => ruth.page.getByTestId('help-practice-banner').count(), { timeout: 6_000 }).toBe(1);
      // Really stopped: nothing listens on Halley's address
      await until(async () => {
        try {
          await fetch(`${stack.baseUrl}/api/health`);
          return false;
        } catch (err) {
          void err; // refused: nothing listens
          return true;
        }
      }, 'the control plane to exit');

      // The phone: the help page's verdict, and the report left with Halley waits on the phone
      // (nothing answers at all here, so the page says the server can't be reached, not that it answered wrong)
      await ruth.page.reload();
      const code = await helpPageSays(ruth.page, "Your internet is fine. Halley's server can't be reached.");
      // ...and keeps it while Halley is away (it remembered the announcement)
      expect(await ruth.page.getByTestId('help-lite-practice').isVisible()).toBe(true);
      await leaveIt(ruth.page);

      // Back by itself (started again like Docker, it waited out the stop before listening)
      await until(async () => {
        try {
          return (await fetch(`${stack.baseUrl}/api/health`)).ok;
        } catch (err) {
          void err; // still waiting out the stop
          return false;
        }
      }, 'the control plane to come back by itself', 60_000);
      expect(stack.logs.join('')).toContain('HELP_REAL_STOP_WAITING');
      expect(stack.logs.join('')).toContain('HELP_REAL_STOP_BACK');
      await backAndSent(ruth.page, code);
      const after = await helpCase(code);
      expect(after).toMatchObject({ source: 'help_page', situation: 'server_unreachable', practice: true });

      // Nothing lost: the draft, the case filed before the stop
      expect(((await (await ruth.page.request.get(`${stack.baseUrl}/api/sessions`)).json()) as { sessions: Array<{ id: string }> }).sessions.some((x) => x.id === draftId)).toBe(true);
      expect(await helpCase(before)).not.toBeNull();

      // The outage issue opens, marked practice, and closes itself (the practice is over)
      await sync();
      const fresh = () => [...gh.issues.entries()].filter(([n, i]) => !known.has(n) && i.body.includes('### Outage')).map(([, i]) => i);
      await until(() => fresh().length > 0, 'the real-stop outage issue');
      expect(fresh()).toHaveLength(1);
      const issue = fresh()[0]!;
      expect(issue.title.startsWith('[practice]')).toBe(true);
      expect(issue.labels).toContain('help:practice');
      // Fix round 3 (theme D): the stop is in the issue: the server's own stop line, the cause, when it went dark
      expect(issue.body).toContain('PRACTICE_REAL_STOP');
      expect(issue.body).toContain('control-plane was stopped on purpose');
      expect(issue.body).toContain('- When it went dark:');
      expect(issue.body).not.toContain('not enough evidence');
      expect(issue.body).not.toContain('No failed request recorded on this phone');
      await sync();
      await until(() => issue.state === 'closed', 'the practice issue to close itself');
      expect(issue.comments.some((c) => c.body.includes('This was a practice run'))).toBe(true);
      // The admin sees when it was
      await admin.goto(`${stack.baseUrl}/?view=admin`, { waitUntil: 'networkidle' });
      await admin.getByTestId('help-real-stop-last').waitFor();
    } finally {
      await ruth.ctx.close();
    }
  });

  // Fix round 7 (decision 88): a real outage, outside the practice switch, just after the real-stop
  // rehearsal above. Halley's server is frozen (SIGSTOP, as a hung machine would be), then let go.
  it('a real outage (decision 88): the server freezes outside the practice switch; the report waits and goes, the people get the outage\'s own words, and its issue blames no rehearsal and closes by itself', async ({ expect }) => {
    const ruth = await device('ruthreal@thecrossing.website', { mobile: true });
    const gh = stack.fakeGitHub.help;
    const known = new Set(gh.issues.keys());
    try {
      const pid = stack.controlPlanePid();
      if (!pid) throw new Error('no control plane process');
      let code = '';
      process.kill(pid, 'SIGSTOP');
      try {
        await ruth.page.reload({ waitUntil: 'commit', timeout: 15_000 }).catch((err: Error) => void err);
        if ((await ruth.page.getByTestId('help-lite-verdict').count()) === 0) await ruth.page.goto(`${stack.baseUrl}/help`, { waitUntil: 'commit', timeout: 15_000 }).catch((err: Error) => void err);
        code = await helpPageSays(ruth.page, "Your internet is fine. Halley's server isn't answering.");
        // Not a rehearsal: no practice banner
        expect(await ruth.page.getByTestId('help-lite-practice').count()).toBe(0);
        await leaveIt(ruth.page);
      } finally {
        process.kill(pid, 'SIGCONT');
      }
      await backAndSent(ruth.page, code);
      expect(await ruth.page.getByTestId('help-lite-ending').textContent()).toContain('Halley is back, your report went.');
      expect(await helpCase(code)).toMatchObject({ moment: 'most_broken', practice: false });

      await sync();
      const fresh = () => [...gh.issues.entries()].filter(([n, i]) => !known.has(n) && i.body.includes('### Outage'));
      await until(() => fresh().length > 0, 'the real outage issue');
      const [, issue] = fresh()[0]!;
      expect(issue.title.startsWith('[practice]')).toBe(false);
      // Nothing restarted in this outage: the rehearsal's restart is not its cause, and the counts agree
      expect(issue.body).not.toMatch(/restarted (once|\d+ times) in the window/);
      expect(issue.body).toMatch(/Restarts in the window: control-plane 0/);
      // Halley wasn't answering: not "in front of Halley", no proxy to check, and Halley ends it itself
      expect(issue.body).toContain("Reproduced: no replay check (an outage: Halley wasn't answering)");
      expect(issue.body).not.toContain('Check the proxy or gateway');
      expect(issue.body).toContain('when the outage is over, Halley tells the people itself and closes this issue.');
      // No rehearsal's issue is "similar"
      const similar = /### Similar past issues\n([\s\S]*?)\n###/.exec(issue.body)![1]!;
      for (const [, n] of similar.matchAll(/#(\d+)/g)) expect(gh.issues.get(Number(n))!.title.startsWith('[practice]')).toBe(false);

      // It settles: one message to Ruth in the outage's own words, and the issue closes by itself, once
      await sync();
      await until(() => issue.state === 'closed', 'the real outage issue to close by itself');
      expect(issue.state_reason).toBe('not_planned');
      expect(issue.comments.filter((x) => x.body.includes('Halley answers again. The outage is over'))).toHaveLength(1);
      const thread = (((await helpCase(code))!.thread as Array<{ body: string }>) ?? []).map((m) => m.body);
      const told = thread.filter((m) => /^Halley was down .*Halley is working again\. Thank you for telling us\.$/.test(m));
      expect(told).toHaveLength(1);
      expect(thread.some((m) => m.includes('Halley is answering again'))).toBe(false);
    } finally {
      await ruth.ctx.close();
    }
  });
});
