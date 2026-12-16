/**
 * Halley Help and GitHub end to end, in a real browser against a real stack and a fake GitHub:
 * a broken case → an issue opened through the export gate → a second person's +1 folds in → the
 * fix's pull request merges ("Fixed", waiting for the update) → the running build contains the fix
 * → the "fixed" message is drafted → the developer approves it → the person sees "Fixed, try again".
 */
import { afterAll, beforeAll, describe, it } from 'vitest';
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
      // Halley's own sign-in call answered 502: "Halley wasn't answering" (most things broken)
      expect(issue.title).toBe('[help][most-broken][server] Halley unreachable');
      expect(issue.labels).toEqual(expect.arrayContaining(['help', 'help:most-broken', 'area:server', 'severity:critical', 'help:server-down']));
      expect(issue.body).toContain(`case \`${ruthCode}\``);
      expect(issue.body).toMatch(/\*\*Reporter:\*\* Person #\d+ \(/);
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
      // The developer's parts are folded under one heading on the board (fix round 1)
      await admin.getByTestId('help-admin-fold').locator('summary').click();
      await admin.getByTestId('help-sync-github').click();
      await until(async () => (await tracker()).stage === 'fixed_live', 'the fix to reach Halley');
      await until(() => issue.comments.some((c) => c.body.includes('fixed-message ok')), 'the drafted message on the issue');

      // 5. The developer approves it with one tap on the case page
      const caseId = ((await (await admin.request.get(`/api/help/cases/${ruthCode}`)).json()) as { case: { id: string } }).case.id;
      await admin.goto(`${stack.baseUrl}/?view=help&case=${caseId}`, { waitUntil: 'networkidle' });
      // The triage line sits at the top; the full brief is folded under "For the developer" (fix round 1)
      await admin.getByTestId('help-dev-bar').waitFor();
      await admin.getByTestId('help-dev-fold').locator('summary').click();
      await admin.getByTestId('help-brief-triage').waitFor();
      expect(await admin.getByTestId('help-dev-issue-number').textContent()).toBe(`#${issue.number}`);
      await admin.getByTestId('help-approve-fixed').click();
      await admin.getByText('it went out').waitFor();

      // 6. Ruth sees "Fixed, try again", with Try again and the thank-you trail
      await ruth.goto(`${stack.baseUrl}/?view=help&case=${caseId}`, { waitUntil: 'networkidle' });
      const fixed = ruth.getByTestId('help-fixed-message');
      await fixed.waitFor();
      expect(await fixed.textContent()).toContain('Fixed, try again');
      expect(await fixed.textContent()).toContain('is fixed. Thank you for spotting it.');
      expect(await ruth.getByTestId('help-thanks').textContent()).toBe('Your report helped fix this for 2 people.');
      expect(await ruth.getByTestId('help-try-again').isVisible()).toBe(true);
      expect(await ruth.getByTestId('help-tracker').locator('[aria-current="step"]').textContent()).toBe("You've been told");
      await until(() => issue.comments.some((c) => c.body.includes('went out to 2 people')), 'the told comment');
    } finally {
      await ruthCtx.close();
      await tomCtx.close();
      await adminCtx.close();
    }
  });
});
