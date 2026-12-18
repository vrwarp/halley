/**
 * Halley Help and GitHub end to end, in a real browser against a real stack and a fake GitHub:
 * a broken case → an issue opened through the export gate → the Help board lists it with its issue
 * → the developer closes the issue on GitHub → the person's case says it is sorted.
 */
import { afterAll, beforeAll, describe, it } from 'vitest';
import { makeReferenceCode } from '../packages/shared/src/reference-code.js';
import { chromium, signIn, startStack, type Browser, type HalleyStack, type Page } from './e2e-harness.js';

const RUNNING = 'e2erun000000000000000000000000000000000a';

async function failAndGetHelp(page: Page): Promise<string> {
  // Halley's first call fails: the error card, then Get help on the short path
  await page.route('**/api/auth/me', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }));
  await page.reload();
  const card = page.getByTestId('load-error');
  await card.waitFor();
  const code = (await page.getByTestId('help-reference-code').textContent())!;
  const told = page.waitForResponse((r) => r.url().includes(`/api/help/cases/${code}/send`) && r.request().method() === 'POST');
  await card.getByRole('button', { name: 'Get help' }).click();
  await page.getByText("That didn't work. I've told the developer.").waitFor();
  await told;
  await page.unroute('**/api/auth/me');
  return code;
}

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe('Halley Help and GitHub (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    stack = await startStack('help-github', { env: { HALLEY_BUILD_SHA: RUNNING } });
  });

  afterAll(async () => {
    await browser?.close();
    await stack?.close();
  });

  it('broken case → issue through the gate → on the Help board with its issue → closed on GitHub → "This is sorted now"', async ({ expect }) => {
    const gh = stack.fakeGitHub.help;
    const ruthCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const tomCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: stack.baseUrl, isMobile: true, hasTouch: true });
    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: stack.baseUrl });
    try {
      // 1. Ruth's broken case opens an issue in Halley's own repository, through the export gate
      const ruth = await ruthCtx.newPage();
      await signIn(ruth, stack.baseUrl, 'ruthgithub@thecrossing.website');
      const before = new Set(gh.issues.keys());
      const ruthCode = await failAndGetHelp(ruth);
      await until(() => [...gh.issues.values()].some((i) => !before.has(i.number) && i.body.includes(ruthCode)), 'the issue to open');
      const issue = [...gh.issues.values()].find((i) => i.body.includes(ruthCode))!;
      // Changed by design (fix round 3, theme E): one 502 while Halley answered the filing is not an outage
      expect(issue.title).toBe('[help][broken][auth] One request failed while Halley answered');
      // Changed by design (fix round 1, theme H): the 502 came from in front of Halley (the server has
      // no line for it and answered everything else), so the issue no longer claims the server was
      // down: severity comes from the evidence, not from the situation's name
      expect(issue.labels).toEqual(expect.arrayContaining(['help', 'help:broken', 'area:auth', 'severity:medium']));
      expect(issue.labels).not.toContain('help:server-down');
      expect(issue.body).toContain(`case \`${ruthCode}\``);
      // Changed by design (decision 59): no "Person #N"
      expect(issue.body).toMatch(/\*\*Reporter:\*\* [a-z ]+, /);
      expect(issue.body).not.toMatch(/Person #\d/);
      expect(issue.body).toContain('pnpm repro --case');
      expect(issue.body).toContain('Paste this to your coding agent');
      expect(issue.body).toContain('Closing this issue closes the case in Halley');

      // The person sees "Sent to the developer.", never the GitHub number
      await ruth.goto(`${stack.baseUrl}/?view=help`, { waitUntil: 'networkidle' });
      const row = ruth.getByTestId('help-case-row').filter({ hasText: ruthCode });
      await row.waitFor();
      expect(await row.getByTestId('help-case-line').textContent()).toBe('Sent to the developer.');
      expect(await ruth.locator('body').innerText()).not.toMatch(new RegExp(`#${issue.number}\\b`));

      // 2. Tom hits the same problem: his report opens its own issue
      const tom = await tomCtx.newPage();
      await signIn(tom, stack.baseUrl, 'tomgithub@thecrossing.website');
      const tomCode = await failAndGetHelp(tom);
      await until(() => [...gh.issues.values()].some((i) => i.body.includes(tomCode)), "Tom's issue");
      expect([...gh.issues.values()].find((i) => i.body.includes(tomCode))!.number).not.toBe(issue.number);

      // Nothing personal left the church: no addresses, names or the church's site
      const out = gh.outwardText().toLowerCase();
      for (const secret of ['ruthgithub', 'tomgithub', 'thecrossing', 'fixture-site']) expect(out).not.toContain(secret);

      // 3. The admin's Help board: Halley's status by itself, and every report with its issue
      const admin = await adminCtx.newPage();
      await signIn(admin, stack.baseUrl, 'admin@thecrossing.website');
      await admin.goto(`${stack.baseUrl}/?view=help-admin`, { waitUntil: 'networkidle' });
      await expect.poll(async () => (await admin.getByTestId('help-board-status').textContent()) ?? '', { timeout: 15_000 }).toMatch(/^Halley (is fine|has trouble) right now/);
      const tomNumber = [...gh.issues.values()].find((i) => i.body.includes(tomCode))!.number;
      const issueTexts = async () => admin.getByTestId('help-board-issue').allTextContents();
      await expect.poll(issueTexts).toContain(`#${issue.number} · Open`);
      // Newest first: Tom's report above Ruth's
      const texts = await issueTexts();
      expect(texts.indexOf(`#${tomNumber} · Open`)).toBeLessThan(texts.indexOf(`#${issue.number} · Open`));
      expect(await admin.getByTestId('help-board-outbox').count()).toBe(0);

      // 4. The developer closes the issue on GitHub as completed: Check GitHub now, and the case is sorted
      gh.close(issue.number, 'completed');
      await admin.getByTestId('help-sync-github').click();
      await expect.poll(issueTexts).toContain(`#${issue.number} · Closed`);
      const caseId = ((await (await admin.request.get(`/api/help/cases/${ruthCode}`)).json()) as { case: { id: string } }).case.id;
      await ruth.goto(`${stack.baseUrl}/?view=help&case=${caseId}`, { waitUntil: 'networkidle' });
      await expect.poll(async () => (await ruth.getByTestId('help-case-line').textContent()) ?? '').toBe('This is sorted now. Thank you for telling us.');
    } finally {
      await ruthCtx.close();
      await tomCtx.close();
      await adminCtx.close();
    }
  });

  it('the issue opens with nothing personal; the trace matches the failing request by its exact id (fix round 1)', async ({ expect }) => {
    const gh = stack.fakeGitHub.help;
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    try {
      const page = await ctx.newPage();
      await signIn(page, stack.baseUrl, 'ruthgate@thecrossing.website');
      const before = new Set(gh.issues.keys());
      // The drafts list really reaches Halley, which logs it under the request id the phone sent
      // (a 404 on a route that isn't there); the phone is then answered 500 with Halley's own headers
      await page.route('**/api/sessions', async (route) => {
        const response = await route.fetch({ url: `${stack.baseUrl}/api/sessions-gone`, headers: await route.request().allHeaders() });
        await route.fulfill({ response, status: 500, body: '{"error":"Something went wrong"}' });
      });
      await page.reload();
      await page.locator('[data-help-id="load-error-bar.get-help"]').click();
      await page.unroute('**/api/sessions');
      await page.getByTestId('help-sheet-code').waitFor();
      // Decision 49: when Help can't tell the goal, its one question comes before anything is sent
      await page.getByTestId('help-card').waitFor();
      if (await page.getByTestId('help-goal-first').isVisible().catch(() => false)) await page.getByTestId('help-goal-first-skip').click();
      const code = (await page.getByTestId('help-sheet-code').textContent())!;
      const send = page.getByTestId('help-send-now');
      const sentRes = page.waitForResponse((r) => r.url().includes(`/api/help/cases/${code}/send`) && r.request().method() === 'POST');
      if (await send.isVisible().catch(() => false)) await send.click();
      else expect((await page.request.post(`/api/help/cases/${code}/send`, { data: {} })).status()).toBeLessThan(300);
      await sentRes.catch(() => undefined);
      await until(() => [...gh.issues.values()].some((i) => !before.has(i.number) && i.body.includes(code)), 'the issue for the gate case');
      const issue = [...gh.issues.values()].find((i) => !before.has(i.number) && i.body.includes(code))!;

      expect(issue.body.toLowerCase()).not.toContain('ruthgate');
      expect(issue.body.toLowerCase()).not.toContain('thecrossing');
      expect(issue.body).toContain('### Stitched trace');

      // Exact request-id match: the phone's failing request and the server's line for it carry one id
      const bundle = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(issue.body)![1]!) as { evidence: { requests: Array<{ requestId: string; route: string; status?: number; outcome: string }>; serverLines: Array<{ requestId?: string; status?: number }> } };
      const failed = [...bundle.evidence.requests].reverse().find((r) => r.outcome !== 'ok' && r.route.startsWith('/api/sessions'))!;
      expect(failed).toBeTruthy();
      expect(failed.status).toBe(500);
      const matched = bundle.evidence.serverLines.filter((l) => l.requestId === failed.requestId);
      expect(matched.length, `server lines: ${JSON.stringify(bundle.evidence.serverLines.map((l) => l.requestId))}`).toBeGreaterThan(0);
      // Never a substring match: an id that only starts with the failing one is not "its" line
      const marked = issue.body.split('\n').filter((l) => l.includes('**→**'));
      expect(marked.length).toBeGreaterThan(0);
      for (const l of marked) expect([...l.matchAll(/`(b-[a-z0-9]+-\d+)`/g)].map((m) => m[1])).toEqual([failed.requestId]);
      // The server's own line for it is in the evidence table, marked, with the status Halley logged
      expect(marked.some((l) => l.startsWith('|') && l.includes('`HTTP_REQUEST`') && l.includes('404'))).toBe(true);
      expect(issue.body).not.toContain('the server has no line for this request');
    } finally {
      await ctx.close();
    }
  });
  it("an editor's Help board is read only; a stuck moment the person sends goes to GitHub like any other report", async ({ expect }) => {
    const gh = stack.fakeGitHub.help;
    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: stack.baseUrl });
    const ruthCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const joyCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: stack.baseUrl });
    try {
      const admin = await adminCtx.newPage();
      await signIn(admin, stack.baseUrl, 'admin@thecrossing.website');
      expect((await admin.request.post('/api/admin/allowlist', { data: { kind: 'email', value: 'joyeditor@thecrossing.website', role: 'editor' } })).status()).toBe(201);
      // Ruth is only stuck, and sends it
      const ruth = await ruthCtx.newPage();
      await signIn(ruth, stack.baseUrl, 'ruthstuck@thecrossing.website');
      await ruth.getByTestId('help-button').click();
      const filed = ruth.waitForResponse((r) => r.url().endsWith('/api/help/cases') && r.request().method() === 'POST' && r.status() === 201);
      await ruth.getByTestId('help-answer-publish').click();
      await filed;
      const code = (await ruth.getByTestId('help-sheet-code').textContent())!;
      const c = ((await (await admin.request.get(`/api/help/cases/${code}`)).json()) as { case: { id: string; moment: string } }).case;
      expect(c.moment).toBe('stuck');
      const before = new Set(gh.issues.keys());
      expect((await ruth.request.post(`/api/help/cases/${code}/send`, { data: { confirmed: true } })).status()).toBe(200);
      await until(() => [...gh.issues.values()].some((i) => !before.has(i.number) && i.body.includes(code)), 'the issue for the stuck case');
      const issue = [...gh.issues.values()].find((i) => !before.has(i.number) && i.body.includes(code))!;
      expect(issue.labels).toContain('help:stuck');
      expect(issue.body.toLowerCase()).not.toContain('ruthstuck');
      expect(issue.body.toLowerCase()).not.toContain('thecrossing');

      const joy = await joyCtx.newPage();
      await signIn(joy, stack.baseUrl, 'joyeditor@thecrossing.website');
      await joy.goto(`${stack.baseUrl}/?view=help-admin`, { waitUntil: 'networkidle' });
      const row = joy.getByTestId('help-board-row').filter({ hasText: `#${issue.number} · Open` });
      await row.waitFor();
      // Read only for an editor: no Check GitHub now
      expect(await joy.getByTestId('help-sync-github').count()).toBe(0);
      await row.getByTestId('help-board-open').click();
      await joy.getByTestId('help-case-page').waitFor();
      expect(await joy.getByTestId('help-case-issue').textContent()).toBe(`GitHub: #${issue.number} · Open`);
    } finally {
      await adminCtx.close();
      await ruthCtx.close();
      await joyCtx.close();
    }
  });
  it('decision 31: a report with no request ids of its own carries the time window in full, other sessions\' lines marked "not matched by request id"', async ({ expect }) => {
    const gh = stack.fakeGitHub.help;
    const ctx = await browser.newContext({ baseURL: stack.baseUrl });
    const adminCtx = await browser.newContext({ baseURL: stack.baseUrl });
    try {
      // Someone else is using Halley meanwhile (their requests are in the server's notes)
      const admin = await adminCtx.newPage();
      await signIn(admin, stack.baseUrl, 'admin@thecrossing.website');
      // A report with nothing recorded on a device: no request ids of its own
      const phone = await ctx.newPage();
      const code = makeReferenceCode({ atMs: Date.now(), deviceId: 'WP' });
      const res = await phone.request.post('/api/help/cases', { data: { code, moment: 'most_broken', source: 'button', situation: 'server_unreachable', evidence: {}, answers: [], words: 'It will not open', sentByPerson: true } });
      expect(res.status()).toBe(201);
      const before = new Set(gh.issues.keys());
      expect((await phone.request.post(`/api/help/cases/${code}/send`, { data: { confirmed: true } })).status()).toBe(200);
      await until(() => [...gh.issues.keys()].some((n) => !before.has(n)), 'the issue for the report');
      const issue = [...gh.issues.entries()].find(([n]) => !before.has(n))![1];
      expect(issue.body).toContain('**not matched by request id**');
      const bundle = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(issue.body)![1]!) as { evidence: { matchedBy: string; serverLines: Array<{ requestId?: string; route?: string; notMatchedById?: boolean }> } };
      expect(bundle.evidence.matchedBy).toBe('time_window');
      // In full: other sessions' lines with their request ids and routes, each labelled
      const others = bundle.evidence.serverLines.filter((l) => l.notMatchedById);
      expect(others.length).toBeGreaterThan(0);
      expect(others.some((l) => Boolean(l.requestId) && Boolean(l.route))).toBe(true);
      // Still nothing personal
      expect(gh.outwardText().toLowerCase()).not.toContain('thecrossing');
    } finally {
      await ctx.close();
      await adminCtx.close();
    }
  });
});
