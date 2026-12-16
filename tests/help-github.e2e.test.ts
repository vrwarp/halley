/**
 * Halley Help and GitHub end to end, in a real browser against a real stack and a fake GitHub:
 * a broken case → an issue opened through the export gate → a second person's +1 folds in → the
 * fix's pull request merges ("Fixed", waiting for the update) → the running build contains the fix
 * → the "fixed" message is drafted → the developer approves it → the person sees "Fixed, try again".
 */
import { afterAll, beforeAll, describe, it } from 'vitest';
import { makeReferenceCode } from '../packages/shared/src/reference-code.js';
import { chromium, signIn, startStack, type Browser, type HalleyStack, type Page } from './e2e-harness.js';

const RUNNING = 'e2erun000000000000000000000000000000000a';
const FIX = 'e2efix000000000000000000000000000000000b';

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

  it('broken case → issue through the gate → +1 fold → PR merged → running build has the fix → fixed message approved → "Fixed, try again"', async ({ expect }) => {
    const gh = stack.fakeGitHub.help;
    const ruthCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const tomCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: stack.baseUrl, isMobile: true, hasTouch: true });
    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: stack.baseUrl });
    try {
      // 1. Ruth's broken case opens an issue in Halley's own repository, through the export gate
      const ruth = await ruthCtx.newPage();
      await signIn(ruth, stack.baseUrl, 'ruthgithub@thecrossing.website');
      const ruthCode = await failAndGetHelp(ruth);
      await until(() => gh.issues.size === 1, 'the issue to open');
      const issue = [...gh.issues.values()][0]!;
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

      // The person sees "Sent to the developer", never the GitHub number
      await ruth.goto(`${stack.baseUrl}/?view=help`, { waitUntil: 'networkidle' });
      const row = ruth.getByTestId('help-case-row').filter({ hasText: ruthCode });
      await row.waitFor();
      expect(await row.getByTestId('help-tracker').locator('[aria-current="step"]').textContent()).toBe('Sent to the developer');
      expect(await ruth.locator('body').innerText()).not.toMatch(new RegExp(`#${issue.number}\\b`));

      // 2. Tom hits the same problem: a +1 comment with new evidence only, and the counter in the title
      const tom = await tomCtx.newPage();
      await signIn(tom, stack.baseUrl, 'tomgithub@thecrossing.website');
      await failAndGetHelp(tom);
      await until(() => issue.comments.some((c) => c.body.includes('**+1**')), 'the +1 comment');
      expect(gh.issues.size).toBe(1);
      expect(issue.title).toMatch(/\(x2\)$/);
      expect(issue.comments.find((c) => c.body.includes('**+1**'))!.body).toContain('2 people, 2 times');

      // Nothing personal left the church: no addresses, names or the church's site
      const out = gh.outwardText().toLowerCase();
      for (const secret of ['ruthgithub', 'tomgithub', 'thecrossing', 'fixture-site']) expect(out).not.toContain(secret);

      // 3. A pull request fixes it and merges: "Fixed", waiting for the update
      const admin = await adminCtx.newPage();
      await signIn(admin, stack.baseUrl, 'admin@thecrossing.website');
      const pr = gh.openPr(issue.number);
      gh.mergePr(pr, FIX);
      expect((await admin.request.post('/api/help/sync')).status()).toBe(200);
      const tracker = async () => (await (await ruth.request.get(`/api/help/cases/${ruthCode}/tracker`)).json()) as { stage: string; fixed: { text: string } | null };
      expect((await tracker()).stage).toBe('fixed');
      expect((await tracker()).fixed).toBeNull();

      // 4. The running build contains the fix: "Fixed, try again", and the "fixed" message is drafted
      gh.contains.add(FIX);
      await admin.goto(`${stack.baseUrl}/?view=help-admin`, { waitUntil: 'networkidle' });
      // Changed by design (decision 33): the developer's and admins' sections are open on the board, for everyone on it
      await admin.getByTestId('help-dev-sections').waitFor();
      await admin.getByTestId('help-sync-github').click();
      await until(async () => (await tracker()).stage === 'fixed_live', 'the fix to reach Halley');
      await until(() => issue.comments.some((c) => c.body.includes('fixed-message ok')), 'the drafted message on the issue');

      // 5. The developer approves it with one tap on the case page
      const caseId = ((await (await admin.request.get(`/api/help/cases/${ruthCode}`)).json()) as { case: { id: string } }).case.id;
      await admin.goto(`${stack.baseUrl}/?view=help&case=${caseId}`, { waitUntil: 'networkidle' });
      // The triage line sits at the top; the full brief is folded under "For the developer" (fix round 1)
      await admin.getByTestId('help-dev-bar').waitFor();
      await admin.getByTestId('help-dev-fold').locator(':scope > summary').click();
      await admin.getByTestId('help-brief-triage').waitFor();
      expect(await admin.getByTestId('help-dev-issue-number').textContent()).toBe(`#${issue.number}`);
      // Changed by design (decision 23): with no replay check Approve and send waits; the developer
      // taps "Can't be replayed, send anyway", which is recorded on the issue
      expect(await admin.getByTestId('help-approve-fixed').isDisabled()).toBe(true);
      expect(await admin.getByTestId('help-approve-waits').textContent()).toContain('failed before ✓ · passes after ✓');
      await admin.getByTestId('help-send-anyway').click();
      await admin.getByText('it went out').waitFor();
      expect(await admin.getByTestId('help-dev-fixed-sent').textContent()).toContain("Sent without a replay check (“Can't be replayed”)");
      // Changed by design (fix round 3 should-fix): the sentence after the bold line starts with a capital
      await until(() => issue.comments.some((c) => c.body.includes('**Sent without a replay check.** An admin in Halley chose')), 'the send-anyway note on the issue');

      // 6. Ruth sees "Fixed, try again", with Try again and the thank-you trail
      await ruth.goto(`${stack.baseUrl}/?view=help&case=${caseId}`, { waitUntil: 'networkidle' });
      const fixed = ruth.getByTestId('help-fixed-message');
      await fixed.waitFor();
      // Changed by design (decision 91, fix round 7): no sentence from the developer, so no "What changed" heading
      expect(await fixed.textContent()).not.toContain('What changed');
      // Changed by design (decision 72, fix round 5): said once, in the tracker line; the box adds the thanks and Try again
      expect(await ruth.getByTestId('help-tracker-line').textContent()).toContain('changed Halley because of what you told us. Please try it again.');
      expect(await fixed.textContent()).not.toContain('changed Halley because');
      expect(await ruth.getByTestId('help-thanks').textContent()).toBe('Your report helped 2 people.');
      expect(await ruth.getByTestId('help-try-again').isVisible()).toBe(true);
      expect(await ruth.getByTestId('help-tracker').locator('[aria-current="step"]').textContent()).toBe("You've been told");
      await until(() => issue.comments.some((c) => c.body.includes('went out to 2 people')), 'the told comment');
    } finally {
      await ruthCtx.close();
      await tomCtx.close();
      await adminCtx.close();
    }
  });

  // Changed by design (decision 83): there is no technical summary to hold back; the held field is
  // now the office's reason, in the decisions 32 and 33 journey below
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
  it('decisions 32 and 33: Joy (an editor) sees the developer and admin sections, read only, and sends a stuck case to the developer by hand; a reason with an address is held back and the issue still opens (decisions 26 and 45)', async ({ expect }) => {
    const gh = stack.fakeGitHub.help;
    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: stack.baseUrl });
    const ruthCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const joyCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: stack.baseUrl });
    try {
      const admin = await adminCtx.newPage();
      await signIn(admin, stack.baseUrl, 'admin@thecrossing.website');
      expect((await admin.request.post('/api/admin/allowlist', { data: { kind: 'email', value: 'joyeditor@thecrossing.website', role: 'editor' } })).status()).toBe(201);
      // Ruth is only stuck: Help keeps it in Halley as a quiet note
      const ruth = await ruthCtx.newPage();
      await signIn(ruth, stack.baseUrl, 'ruthstuck@thecrossing.website');
      await ruth.getByTestId('help-button').click();
      const filed = ruth.waitForResponse((r) => r.url().endsWith('/api/help/cases') && r.request().method() === 'POST' && r.status() === 201);
      await ruth.getByTestId('help-answer-publish').click();
      await filed;
      const code = (await ruth.getByTestId('help-sheet-code').textContent())!;
      const c = ((await (await admin.request.get(`/api/help/cases/${code}`)).json()) as { case: { id: string; moment: string; issueId: string | null } }).case;
      expect(c.moment).toBe('stuck');
      const before = new Set(gh.issues.keys());

      const joy = await joyCtx.newPage();
      await signIn(joy, stack.baseUrl, 'joyeditor@thecrossing.website');
      // 33: the board's developer and admin sections are there for her, open, and read only
      await joy.goto(`${stack.baseUrl}/?view=help-admin`, { waitUntil: 'networkidle' });
      await joy.getByTestId('help-dev-sections').waitFor();
      await joy.getByTestId('help-issues-table').waitFor();
      expect(await joy.getByTestId('help-dev-sections-readonly').textContent()).toBe('Only admins can change these.');
      expect(await joy.getByTestId('help-sync-github').count()).toBe(0);
      // 32: on Ruth's stuck case, Send to the developer
      await joy.goto(`${stack.baseUrl}/?view=help&case=${c.id}`, { waitUntil: 'networkidle' });
      // Decision 45: her reason goes through the export gate; one with an address is left out (decision 26)
      await joy.getByTestId('help-joy-send-reason').fill('ruthstuck@thecrossing.website could not find Publish');
      await joy.getByTestId('help-joy-send').click();
      await until(() => [...gh.issues.keys()].some((n) => !before.has(n)), 'the issue for the stuck case');
      const issue = [...gh.issues.entries()].find(([n]) => !before.has(n))![1];
      expect(issue.body).toContain(code);
      // The gate left one field out, said which and why, and opened the issue anyway
      expect(issue.body).toContain('> **Held back by the export gate:** office reason (an email address');
      expect(issue.body).toContain('Those parts stay in Halley; the rest is below.');
      expect(issue.body.toLowerCase()).not.toContain('ruthstuck');
      expect(issue.body.toLowerCase()).not.toContain('thecrossing');
      // Halley's own record of what went says what was held back, by field and reason, never the words
      const receipt = (await (await admin.request.get(`/api/help/cases/${code}/receipt`)).json()) as { outward: { held?: Array<{ field: string; reason: string }> } };
      expect(receipt.outward.held?.map((h) => h.field)).toContain('office reason');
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
      // A report with nothing recorded on a device. Changed by design (decision 58): the server-rendered
      // /help form is gone, and the page at /help records its own requests with ids, so this is a
      // report sent the way the page sends one, with empty evidence
      const phone = await ctx.newPage();
      const code = makeReferenceCode({ atMs: Date.now(), deviceId: 'WP' });
      const res = await phone.request.post('/api/help/cases', { data: { code, moment: 'most_broken', source: 'help_page', situation: 'server_unreachable', evidence: {}, answers: [], words: 'What they were trying to do: publishing\nIt will not open', sentByPerson: true } });
      expect(res.status()).toBe(201);
      const before = new Set(gh.issues.keys());
      expect((await admin.request.post(`/api/help/cases/${code}/send-to-developer`)).status()).toBe(200);
      await until(() => [...gh.issues.keys()].some((n) => !before.has(n)), 'the issue for the /help report');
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
