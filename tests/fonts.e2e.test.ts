/**
 * Adding a font end to end, in a real browser against a real stack: attach a font file in the chat →
 * the agent installs it with `add_font` → it is in the Font menu in Edit mode → picking it changes
 * the page. Also: a file type Halley can't read is named, not silently dropped.
 * (Google Fonts itself is faked in packages/workspace-runner/test/fonts.test.ts; no network here.)
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, it } from 'vitest';
import {
  armPatchSaved,
  chromium,
  signIn,
  startStack,
  waitForPreviewEditMode,
  type Browser,
  type FakeAnthropicRequest,
  type HalleyStack,
} from './e2e-harness.js';

function fontAgent(req: FakeAnthropicRequest): boolean {
  if (!req.lower.includes('brandsans-bold.ttf')) return false;
  if (req.isToolResult) {
    req.reply([{ type: 'text', text: req.hadToolError ? `Font failed: ${req.toolResultText}` : 'Brand Sans is in your Font menu.' }]);
    return true;
  }
  const stagedId = /stagedId=([0-9a-f-]{36}) filename="BrandSans-Bold\.ttf"/.exec(req.lastUserPrompt)![1]!;
  req.reply([{ type: 'tool_use', id: `toolu_font_${Date.now()}`, name: 'add_font', input: { files: [{ stagedId, filename: 'BrandSans-Bold.ttf' }] } }]);
  return true;
}

describe('Adding a font (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    stack = await startStack('fonts', { anthropic: fontAgent });
  });

  afterAll(async () => {
    await browser?.close();
    await stack?.close();
  });

  it('installs an attached font file and offers it in the Font menu', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    try {
      const frame = page.frameLocator('iframe');
      await signIn(page, stack.baseUrl, 'fonts@thecrossing.website');
      await page.fill('input[placeholder*="Easter service times"]', 'Brand font');
      await page.click('button:has-text("New edit")');
      await frame.locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 90_000 });

      const picker = page.locator('input[type="file"][accept*=".woff2"]').first();
      const buffer = fs.readFileSync(path.resolve('packages/workspace-runner/test/fixtures/tiny-font.ttf'));
      await picker.setInputFiles([
        { name: 'BrandSans-Bold.ttf', mimeType: '', buffer },
        { name: 'brand-guide.pages', mimeType: '', buffer: Buffer.from('x') },
      ]);
      await page.getByText('brand-guide.pages was left out.').waitFor();
      await page.getByText('BrandSans-Bold.ttf', { exact: true }).first().waitFor();

      const box = page.locator('textarea').first();
      await box.fill('Add our brand font');
      await box.press('Enter');
      await page.getByText('Brand Sans is in your Font menu.').waitFor({ timeout: 60_000 });

      await page.click('button:has-text("Edit this page")');
      await waitForPreviewEditMode(page);
      // Installing the font refreshes the preview, which drops the selection: select again until it holds
      const style = frame.locator('button[data-act="style"]');
      await expect
        .poll(async () => {
          await frame.locator('p').first().click();
          await page.waitForTimeout(500);
          return style.isVisible();
        }, { timeout: 30_000 })
        .toBe(true);
      await style.click();
      const saved = await armPatchSaved(page);
      await frame.locator('button[data-font="brand-sans"]').click();
      await saved();
      const paragraph = frame.locator('p.font-brand-sans');
      await paragraph.waitFor({ timeout: 20_000 });
      expect(await paragraph.evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Brand Sans');
      // The file itself reaches the preview
      expect(await paragraph.evaluate(async (el) => (await el.ownerDocument.fonts.load('700 16px "Brand Sans"', 'A')).length)).toBe(1);
    } finally {
      await context.close();
    }
  });
});
