/**
 * Halley Help never breaks the app, end to end in a real browser against a real stack: a drafts list
 * Halley cannot read still leaves Help working, and the report doesn't blame Help.
 */
import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, signIn, startStack, type Browser, type HalleyStack } from './e2e-harness.js';

describe.concurrent('Halley Help never breaks the app (E2E)', () => {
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

  it('a drafts list Halley cannot read never makes Help the thing that breaks; Help still opens and sends', async ({ expect }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const page = await ctx.newPage();
    try {
      await signIn(page, stack.baseUrl, 'malformed@thecrossing.website');
      await page.route('**/api/sessions', (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: '{"sessions": 7}' }) : r.continue()));
      await page.reload();
      // Help works, whatever the screen did with the odd list: from the error card, or the account menu
      const gotHelp = page.getByRole('button', { name: 'Get help' }).first();
      await page.waitForTimeout(1_500);
      if (await gotHelp.isVisible().catch(() => false)) await gotHelp.click();
      else {
        await page.getByRole('button', { name: 'Account menu' }).click();
        await page.getByRole('menuitem', { name: 'Help', exact: true }).click();
      }
      await page.getByTestId('help-fallback').waitFor({ timeout: 15_000 });
      await page.getByTestId('help-send').click();
      await page.getByTestId('help-sent-line').waitFor();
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

});
