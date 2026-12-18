/**
 * Halley Help end to end, in a real browser against a real stack (with a scripted fake AI for Help's
 * agent): Help from the account menu → the agent's card → Type it instead → Send → My help shows it
 * → the Help board lists it; the error card → Get help → the plain form when Help has no AI for a
 * signed-out person; a disabled control's answer beside it; and source maps kept on the server.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, signIn, startStack, type Browser, type HalleyStack, type FakeAnthropicRequest, type Page } from './e2e-harness.js';

/** Help's agent, scripted: a first card, then one that answers what the person typed. */
function helpAgent(req: FakeAnthropicRequest): boolean {
  if (req.purpose !== 'help') return false;
  const typed = /"reply":"([^"]+)"/.exec(req.lastUserPrompt)?.[1];
  const input = typed
    ? { line: `Thanks. I can send this to the developer now.`, answers: [{ label: 'Tell the developer', do: { kind: 'send' } }, { label: 'Not now', do: { kind: 'close' } }] }
    : { line: 'Publishing stopped before it finished. Your changes are still in your draft.', more: 'Halley keeps your draft as it is.', answers: [{ label: 'Tell the developer', do: { kind: 'send' } }, { label: 'It happened again', do: { kind: 'next' } }] };
  req.reply([{ type: 'tool_use', id: `toolu_help_${Date.now()}`, name: 'show_card', input }]);
  return true;
}

async function openHelpFromMenu(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Help', exact: true }).click();
}

describe.concurrent('Halley Help (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    stack = await startStack('help', { anthropic: helpAgent });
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

  it('Help from the account menu: the agent\'s card, Type it instead, Send, then My help and the Help board list it', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    try {
      await signIn(page, stack.baseUrl, 'ruth@thecrossing.website');
      // No Help tab on the edge of the screen any more
      expect(await page.getByTestId('help-button').count()).toBe(0);
      await openHelpFromMenu(page);
      const sheet = page.getByTestId('help-sheet');
      await sheet.waitFor();
      // The dashboard is still there under the sheet
      expect(await page.locator('input[placeholder*="Easter service times"]').count()).toBe(1);
      await expect.poll(async () => (await page.getByTestId('help-card-line').textContent().catch(() => null)) ?? '', { timeout: 15_000 }).toBe('Publishing stopped before it finished. Your changes are still in your draft.');
      await sheet.getByText('More').click();
      expect(await page.getByTestId('help-card-more').textContent()).toBe('Halley keeps your draft as it is.');
      const code = (await page.getByTestId('help-sheet-code').textContent())!;
      expect(code).toMatch(/^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/);
      // Type it instead: the words go to the agent as the reply
      await page.getByTestId('help-typed').fill('The notice never went up');
      await page.getByTestId('help-typed-send').click();
      await page.getByText('Thanks. I can send this to the developer now.').waitFor();
      const filed = page.waitForResponse((r) => r.url().endsWith('/api/help/cases') && r.request().method() === 'POST');
      const sent = page.waitForResponse((r) => r.url().endsWith(`/api/help/cases/${code}/send`) && r.request().method() === 'POST');
      await sheet.getByRole('button', { name: 'Tell the developer' }).click();
      expect((await filed).status()).toBe(201);
      expect((await sent).status()).toBe(200);
      expect(await page.getByTestId('help-sent-line').textContent()).toBe("Sent. You'll see it in My help.");
      await page.getByTestId('help-open-my-help').click();
      const row = page.getByTestId('help-case-row').filter({ hasText: code });
      await row.waitFor();
      await expect.poll(async () => row.getByTestId('help-case-line').textContent(), { timeout: 15_000 }).toBe('Sent to the developer.');

      const admin = await adminCtx.newPage();
      await signIn(admin, stack.baseUrl, 'admin@thecrossing.website');
      const c = ((await (await admin.request.get(`${stack.baseUrl}/api/help/cases/${code}`)).json()) as { case: { id: string; source: string; answers: Array<{ typed?: string }> } }).case;
      expect(c).toMatchObject({ source: 'menu', answers: [{ typed: 'The notice never went up' }, {}] });
      await admin.goto(`${stack.baseUrl}/?view=help-admin`, { waitUntil: 'networkidle' });
      await admin.getByTestId('help-board-row').first().waitFor();
      const board = (await (await admin.request.get(`${stack.baseUrl}/api/help/board`)).json()) as { cases: Array<{ id: string; code: string }> };
      const listed = board.cases.find((x) => x.code === code)!;
      expect(listed).toBeTruthy();
      // The row opens the case
      const rows = admin.getByTestId('help-board-row');
      expect(await rows.count()).toBe(board.cases.length);
      await rows.nth(board.cases.indexOf(listed)).getByTestId('help-board-open').click();
      await admin.getByTestId('help-case-page').waitFor();
      expect(await admin.getByTestId('help-case-page-code').textContent()).toBe(code);
    } finally {
      await context.close();
      await adminCtx.close();
    }
  });

  it('error card → Get help → signed out, Help asks plainly; Send files the case with the card’s reference code', async ({ expect }) => {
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

      await card.getByRole('button', { name: 'Get help' }).click();
      await page.getByText('What happened?').waitFor();
      expect(await page.getByTestId('help-sheet-code').textContent()).toBe(code);
      await page.getByTestId('help-words').fill('Halley would not open this morning');
      const filed = page.waitForResponse((r) => r.url().endsWith('/api/help/cases') && r.request().method() === 'POST');
      await page.getByTestId('help-send').click();
      const res = await filed;
      expect(res.status()).toBe(201);
      const body = (await res.json()) as { case: { code: string; source: string; device: { trigger: string | null } } };
      expect(body.case).toMatchObject({ code, source: 'error_card', device: { trigger: 'http_5xx' } });
      await page.getByTestId('help-sent-line').waitFor();

      await page.unroute('**/api/auth/me');
      await page.goto(`${stack.baseUrl}/?view=help`, { waitUntil: 'networkidle' });
      const row = page.getByTestId('help-case-row').filter({ hasText: code });
      await row.waitFor();
      await expect.poll(async () => row.getByTestId('help-case-line').textContent(), { timeout: 15_000 }).toBe('Sent to the developer.');
    } finally {
      await context.close();
    }
  });

  it('a disabled control explains itself beside it, from the help documents; nothing is filed', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    try {
      await signIn(page, stack.baseUrl, 'disabled@thecrossing.website');
      const filed: string[] = [];
      page.on('request', (r) => {
        if (r.method() === 'POST' && r.url().endsWith('/api/help/cases')) filed.push(r.url());
      });
      const newEdit = page.locator('[data-help-id="dashboard.new-edit"]');
      expect(await newEdit.isDisabled()).toBe(true);
      await newEdit.click({ force: true });
      await page.getByText('Type a title first. The button lights up as soon as there is one.').waitFor();
      expect(await page.getByText('From the help page “The dashboard, drafts and your account”.').isVisible()).toBe(true);
      expect(await page.getByTestId('help-sheet').count()).toBe(0);
      await page.keyboard.press('Escape');
      expect(await page.getByTestId('help-disabled-note').count()).toBe(0);
      await page.waitForTimeout(500);
      expect(filed).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
