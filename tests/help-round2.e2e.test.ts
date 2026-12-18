/**
 * Halley Help on a phone, end to end in a real browser against a real stack: after an error, Help
 * sends the report from the phone, and the person's own replay is the storyboard with the full
 * replay one tap away.
 */
import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, signIn, startStack, type Browser, type HalleyStack, type Page } from './e2e-harness.js';

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const caseStatus = async (page: Page, code: string) => (await page.request.get(`/api/help/cases/${code}`)).status();

describe.concurrent('Halley Help on a phone (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    stack = await startStack('help-round2');
  });

  afterAll(async () => {
    await browser?.close();
    await stack?.close();
  });

  it('on a phone: Get help after an error sends the report; the person\'s replay is the storyboard, the full replay one tap away', async ({ expect }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: stack.baseUrl });
    const page = await ctx.newPage();
    try {
      await signIn(page, stack.baseUrl, 'phone-quick@thecrossing.website');
      await page.route('**/api/auth/me', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }));
      await page.reload();
      const card = page.getByTestId('load-error');
      await card.waitFor();
      const code = (await page.getByTestId('help-reference-code').textContent())!;
      await card.getByRole('button', { name: 'Get help' }).click();
      await page.getByTestId('help-fallback').waitFor();
      await page.getByTestId('help-send').click();
      await page.getByTestId('help-sent-line').waitFor();
      await page.unroute('**/api/auth/me');
      await until(async () => (await caseStatus(page, code)) === 200, 'the case to be filed');
      // One 502 while Halley answered is an ordinary broken case, not an outage
      expect(((await (await page.request.get(`/api/help/cases/${code}`)).json()) as { case: { moment: string } }).case.moment).toBe('broken');
      // 36: the person's own case: the storyboard with "where Halley stopped", the full replay a tap away
      await page.goto(`${stack.baseUrl}/?view=help&case=${code}#replay`, { waitUntil: 'networkidle' });
      const replay = page.getByTestId('help-replay');
      await replay.waitFor();
      await page.getByTestId('replay-storyboard').waitFor();
      expect(await page.getByTestId('replay-scrubber').count()).toBe(0);
      expect(await page.getByTestId('help-replay-toggle').textContent()).toBe('See the full replay');
      await page.getByTestId('help-replay-toggle').click();
      await page.getByTestId('replay-scrubber').waitFor();
      // The person's version (no clock times, codes or Help's internal names), and it fits the phone's width
      expect(await page.getByTestId('replay').getAttribute('data-person')).toBe('true');
      const shown = (await page.getByTestId('replay').textContent()) ?? '';
      expect(shown).not.toMatch(/\d\d:\d\d:\d\d|502|Step \d+ of|answer what now|help known toggle/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    } finally {
      await ctx.close();
    }
  });
});
