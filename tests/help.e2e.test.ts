/**
 * Halley Help end to end, in a real browser against a real stack: the Help button on every
 * screen, the error card → Get help → a case filed with the card's reference code, a disabled
 * control's answer card, and the lights (one sentence, the chain behind Show me).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, signIn, startStack, type Browser, type HalleyStack } from './e2e-harness.js';

describe.concurrent('Halley Help (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    stack = await startStack('help');
  });

  afterAll(async () => {
    await browser?.close();
    await stack?.close();
  });

  it('source maps stay on the server (decision 25): no script points at one, the browser cannot fetch any, the server has them', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    try {
      const scripts: string[] = [];
      page.on('response', (r) => {
        if (r.request().resourceType() === 'script' || /\.m?js(\?|$)/.test(r.url())) scripts.push(r.url());
      });
      await page.goto(stack.baseUrl, { waitUntil: 'networkidle' });
      await signIn(page, stack.baseUrl, 'maps@thecrossing.website');
      await page.goto(`${stack.baseUrl}/help`, { waitUntil: 'networkidle' });
      const own = [...new Set(scripts.filter((u) => u.startsWith(stack.baseUrl)))];
      expect(own.some((u) => /\/assets\/index-[A-Za-z0-9_-]+\.js$/.test(u))).toBe(true);
      for (const url of own) {
        const res = await page.request.get(url);
        const body = await res.text();
        expect(body).not.toContain('sourceMappingURL');
        expect(res.headers()['sourcemap'] ?? res.headers()['x-sourcemap']).toBeUndefined();
        expect((await page.request.get(`${url.replace(/\?.*$/, '')}.map`)).status()).toBe(404);
      }
      // Every built asset's map, guessed from the page itself, is refused too
      const assets = await page.evaluate(() => [...document.querySelectorAll('script[src],link[href]')].map((e) => (e as HTMLScriptElement).src || (e as HTMLLinkElement).href));
      for (const a of assets.filter((u) => u.includes('/assets/'))) expect((await page.request.get(`${a}.map`)).status()).toBe(404);
      // The server keeps them, beside the served folder (the control plane maps frames with them)
      const kept = fs.readdirSync(path.resolve('packages/web/sourcemaps/assets'));
      const main = own.find((u) => /\/assets\/index-[A-Za-z0-9_-]+\.js$/.test(u))!;
      expect(kept).toContain(`${path.basename(new URL(main).pathname)}.map`);
    } finally {
      await context.close();
    }
  });

  it('the Help button is on the sign-in screen and the dashboard, and opens the sheet over the screen', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    try {
      await page.goto(stack.baseUrl, { waitUntil: 'networkidle' });
      await page.getByTestId('help-button').waitFor();
      await page.getByTestId('help-button').click();
      await page.getByText('What were you hoping to do?').waitFor();
      // Signed out: Help offers signing in, never a blank box
      expect(await page.getByTestId('help-answer-sign_in').isVisible()).toBe(true);
      await page.getByTestId('help-close').click();

      await signIn(page, stack.baseUrl, 'ruth@thecrossing.website');
      await page.getByTestId('help-button').click();
      const sheet = page.getByTestId('help-sheet');
      await sheet.waitFor();
      // Signed in, Help first asks its agent (here the fake AI answers with prose, so the scripted brain goes on)
      await sheet.getByText('What were you hoping to do?').waitFor();
      // The dashboard is still there under the sheet
      expect(await page.locator('input[placeholder*="Easter service times"]').count()).toBe(1);
      expect(await page.getByTestId('help-sheet-code').textContent()).toMatch(/^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/);
    } finally {
      await context.close();
    }
  });

  it('the lights: one sentence first, the chain with timings behind Show me; the case is filed after the first answer', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    try {
      await signIn(page, stack.baseUrl, 'lights@thecrossing.website');
      await page.getByTestId('help-button').click();
      const filed = page.waitForResponse((r) => r.url().endsWith('/api/help/cases') && r.request().method() === 'POST');
      await page.getByTestId('help-answer-publish').click();
      expect((await filed).status()).toBe(201);
      await page.getByTestId('help-answer-stopped').click();
      const sentence = page.getByTestId('help-lights-sentence');
      await sentence.waitFor({ timeout: 10_000 });
      // Changed by design (fix round 5): the person said publishing stopped, so the card is about a
      // failure and never says everything is fine
      // Changed by design (fix round 6): a computer is never called "your phone"
      expect(await sentence.textContent()).toBe("This computer and Halley's server answer now, so I couldn't see why yet.");
      expect(await page.getByTestId('help-lights-chain').count()).toBe(0);
      await page.getByText('Show me').click();
      const chain = page.getByTestId('help-lights-chain');
      await chain.waitFor();
      const lenses = await chain.locator('[data-lens]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-lens')}:${e.getAttribute('data-state')}`));
      expect(lenses.map((l) => l.split(':')[0])).toEqual(['phone', 'server', 'draft', 'preview', 'assistant', 'email', 'github']);
      expect(lenses).toContain('server:ok');
      expect(lenses).toContain('draft:not_applicable');
      expect(await chain.textContent()).toMatch(/\d+ ms/);
    } finally {
      await context.close();
    }
  });

  it('error card → Get help → the case is filed with the card’s reference code, and shows in My help', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    try {
      await signIn(page, stack.baseUrl, 'errorcard@thecrossing.website');
      // Halley's first call fails: the app shows the error card instead of "Something went wrong"
      await page.route('**/api/auth/me', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }));
      await page.reload();
      const card = page.getByTestId('load-error');
      await card.waitFor();
      expect(await card.textContent()).toContain("That didn't work.");
      expect(await card.textContent()).toContain("You didn't break anything.");
      expect(await page.getByText('Something went wrong').count()).toBe(0);
      const code = (await page.getByTestId('help-reference-code').textContent())!;
      expect(code).toMatch(/^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/);

      const filed = page.waitForResponse((r) => r.url().endsWith('/api/help/cases') && r.request().method() === 'POST');
      await card.getByRole('button', { name: 'Get help' }).click();
      const res = await filed;
      expect(res.status()).toBe(201);
      const body = (await res.json()) as { case: { code: string; source: string; device: { trigger: string | null } } };
      expect(body.case).toMatchObject({ code, source: 'error_card', device: { trigger: 'http_5xx' } });
      // Known problem: the short path
      await page.getByText("That didn't work. I've told the developer.").waitFor();

      await page.unroute('**/api/auth/me');
      await page.goto(`${stack.baseUrl}/?view=help`, { waitUntil: 'networkidle' });
      const row = page.getByTestId('help-case-row').filter({ hasText: code });
      await row.waitFor();
      // The short path said "I've told the developer": since slice 4 the case goes on to GitHub at once
      await expect.poll(async () => row.getByTestId('help-tracker').locator('[aria-current="step"]').textContent(), { timeout: 15_000 }).toBe('Sent to the developer');
    } finally {
      await context.close();
    }
  });

  it('a disabled control explains itself from the help documents', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    try {
      await signIn(page, stack.baseUrl, 'disabled@thecrossing.website');
      const newEdit = page.locator('[data-help-id="dashboard.new-edit"]');
      expect(await newEdit.isDisabled()).toBe(true);
      await newEdit.click({ force: true });
      await page.getByText('Type a title first. The button lights up as soon as there is one.').waitFor();
      expect(await page.getByText('From the help page “The dashboard, drafts and your account”.').isVisible()).toBe(true);
      // Nothing was asked before the answer, and nothing filed for a greyed-out button
      expect(await page.getByTestId('help-card').getAttribute('data-card')).toBe('disabled');
      const filed: string[] = [];
      page.on('request', (r) => {
        if (r.method() === 'POST' && r.url().endsWith('/api/help/cases')) filed.push(r.url());
      });
      await page.getByTestId('help-answer-thanks').click();
      expect(await page.getByTestId('help-sheet').count()).toBe(0);
      // Decision 74: a question Help answered keeps nothing: no case in My help, nothing on the board
      await page.waitForTimeout(500);
      expect(filed).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
