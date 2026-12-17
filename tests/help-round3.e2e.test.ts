/**
 * Halley Help, fix round 3 (the second walkthrough review), end to end in a real browser against a
 * real stack: Help never breaks the app (theme C); the undo never says "Sent" early (A, also in
 * help-round2); and the other person-facing fixes of the round, one test each.
 */
import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, signIn, startStack, type Browser, type HalleyStack } from './e2e-harness.js';

describe.concurrent('Halley Help, fix round 3 (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    stack = await startStack('help-round3');
  });

  afterAll(async () => {
    await browser?.close();
    await stack?.close();
  });

  it('C: a drafts list Halley cannot read never makes Help the thing that breaks; the Help tab still opens Help', async ({ expect }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const page = await ctx.newPage();
    try {
      await signIn(page, stack.baseUrl, 'malformed@thecrossing.website');
      await page.route('**/api/sessions', (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: '{"sessions": 7}' }) : r.continue()));
      await page.reload();
      // Help's tab is there and works, whatever the screen did with the odd list
      await page.getByTestId('help-button').waitFor();
      const gotHelp = page.getByRole('button', { name: 'Get help' }).first();
      await page.waitForTimeout(1_500);
      if (await gotHelp.isVisible().catch(() => false)) await gotHelp.click();
      else await page.getByTestId('help-button').click();
      await page.getByTestId('help-card').first().waitFor({ timeout: 15_000 });
      // Decision 49: the goal isn't known here, so the one question comes before anything is sent
      if (await page.getByTestId('help-goal-first').isVisible().catch(() => false)) await page.getByTestId('help-goal-first-skip').click();
      // Help's own hook threw nothing: the case Help filed doesn't blame Help, or Help's place hook
      const code = (await page.getByTestId('help-sheet-code').textContent())!;
      const admin = await ctx.browser()!.newContext({ baseURL: stack.baseUrl });
      try {
        const ap = await admin.newPage();
        await signIn(ap, stack.baseUrl, 'admin@thecrossing.website');
        let text = '';
        await expect
          .poll(async () => {
            const res = await ap.request.get(`/api/help/cases/${code}/developer`);
            if (res.status() !== 200) return '';
            text = ((await res.json()) as { forCodingAgent: string }).forCodingAgent;
            return text;
          }, { timeout: 30_000 })
          .not.toBe('');
        expect(text).not.toContain('Halley Help itself caused this');
        expect(text).not.toContain('useHelpPlace');
      } finally {
        await admin.close();
      }
      // And the sheet is Halley Help's own, not its fallback
      expect(await page.getByTestId('help-plain-fallback').count()).toBe(0);
    } finally {
      await ctx.close();
    }
  });

  it('K: a pulsing Help tab over the page tucks to its small "?" (never over a button), with a still cue for reduced motion; news is a dot on the tab', async ({ expect }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    try {
      await signIn(page, stack.baseUrl, 'tuck3@thecrossing.website');
      await page.evaluate(() => {
        const b = document.createElement('button');
        b.id = 'try-again-under-tab';
        b.textContent = 'Try again';
        b.style.cssText = 'position:fixed;left:0;top:55dvh;width:320px;height:20dvh;z-index:1';
        document.body.appendChild(b);
      });
      await page.route('**/api/sessions', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }) : r.continue()));
      await page.fill('input[placeholder*="Easter service times"]', 'Tuck while pulsing');
      await page.click('button:has-text("New edit")');
      const tab = page.getByTestId('help-button');
      await expect.poll(() => tab.getAttribute('data-help-pulse')).toBe('failure');
      // Pulsing, and still small over the page's button
      await expect.poll(() => tab.getAttribute('data-tucked'), { timeout: 10_000 }).toBe('true');
      expect(await tab.locator('span[aria-hidden]').first().isVisible()).toBe(true);
      const width = (await tab.boundingBox())!.width;
      expect(width).toBeLessThan(40);
      // Reduced motion: no animation, but a ring that doesn't move
      const look = await tab.evaluate((el) => ({ animation: getComputedStyle(el).animationName, shadow: getComputedStyle(el).boxShadow }));
      expect(look.animation).toBe('none');
      expect(look.shadow).not.toBe('none');
      // Nothing called "New" floats beside the tab over the page
      expect(await page.getByText('New', { exact: true }).count()).toBe(0);
    } finally {
      await ctx.close();
    }
  });

  it('M: what she typed comes back in her own words', async ({ expect }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: stack.baseUrl, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    try {
      await signIn(page, stack.baseUrl, 'typed3@thecrossing.website');
      await page.getByTestId('help-button').click();
      await page.getByTestId('help-type-instead').click();
      await page.getByTestId('help-typed').fill('The Harvest Supper notice for Saturday will not go on the front page');
      await page.getByText('Use these words').click();
      expect(await page.getByTestId('help-reflect-line').textContent()).toBe('Use “The Harvest Supper notice for Saturday will not go on the front page” as your answer?');
    } finally {
      await ctx.close();
    }
  });
});
