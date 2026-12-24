/**
 * The "Review and publish" button in Halley's emails (`/?session=ID&publish=1`), in a real browser
 * against a real stack: it opens the publish window on a draft that has gone to sleep, with the change
 * listed, its pictures loading once the preview is up, and Publish ready to click. People who can't
 * publish the draft just get the draft.
 */
import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, signIn, startStack, type Browser, type FakeAnthropicRequest, type HalleyStack } from './e2e-harness.js';

function agent(req: FakeAnthropicRequest): boolean {
  if (!req.lower.includes('change the welcome')) return false;
  req.reply(
    req.isToolResult
      ? [{ type: 'text', text: 'The welcome line is changed.' }]
      : [{ type: 'tool_use', id: `toolu_${Date.now()}`, name: 'bash', input: { command: "sed -i 's/Welcome to </Welcome all to </' src/pages/index.astro" } }],
  );
  return true;
}

describe('Publish link in emails (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    stack = await startStack('publish-link', { anthropic: agent });
  });

  afterAll(async () => {
    await browser?.close();
    await stack?.close();
  });

  it('opens the publish window for whoever can publish, even when the draft was asleep', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' });
    const other = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    try {
      const page = await context.newPage();
      await signIn(page, stack.baseUrl, 'admin@thecrossing.website');
      await page.fill('input[placeholder*="Easter service times"]', 'Welcome line');
      await page.click('button:has-text("New edit")');
      await page.frameLocator('iframe').locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 90_000 });
      const box = page.locator('textarea').first();
      await box.fill('Please change the welcome line');
      await box.press('Enter');
      await page.frameLocator('iframe').locator('h1:has-text("Welcome all to")').waitFor({ timeout: 60_000 });
      await page.getByText('The welcome line is changed.').first().waitFor();
      const id = new URL(page.url()).searchParams.get('session')!;
      await page.goto('about:blank');
      expect((await context.request.post(`${stack.baseUrl}/api/admin/sessions/${id}/sleep`)).ok()).toBe(true);

      const shot = page.waitForResponse((r) => r.url().includes('/review/screenshot') && r.status() === 200, { timeout: 90_000 });
      await page.goto(`${stack.baseUrl}/?session=${id}&publish=1`);
      await page.getByRole('heading', { name: 'Review & Publish Changes' }).waitFor({ timeout: 30_000 });
      const publish = page.getByRole('button', { name: 'Publish to Live Site' });
      await expect.poll(() => publish.isEnabled(), { timeout: 90_000 }).toBe(true);
      await shot;
      // The link opens it once: not again on a reload
      expect(page.url()).not.toContain('publish=1');
      await page.getByRole('button', { name: 'Close publish modal' }).click();
      await page.waitForTimeout(500); // closing also steps back in history
      await page.reload();
      await page.frameLocator('iframe').locator('h1:has-text("Welcome all to")').waitFor({ timeout: 60_000 });
      expect(await page.getByRole('heading', { name: 'Review & Publish Changes' }).count()).toBe(0);

      const guest = await other.newPage();
      await signIn(guest, stack.baseUrl, 'someone@thecrossing.website');
      await guest.goto(`${stack.baseUrl}/?session=${id}&publish=1`);
      await guest.getByText('Duplicate into my edit').waitFor({ timeout: 30_000 });
      expect(await guest.getByRole('heading', { name: 'Review & Publish Changes' }).count()).toBe(0);
    } finally {
      await other.close();
      await context.close();
    }
  }, 240_000);
});
