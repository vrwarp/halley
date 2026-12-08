// Captures the screenshots that docs/help/*.md reference (docs/help/images/*.jpg) by driving the
// real app against the end-to-end fakes (fixture site, fake model, fake GitHub). No API keys.
//
//   pnpm build && pnpm help:screenshots     # then: pnpm help:build
//
// Add a shot here when a help document needs a new picture; keep them few, because the agent
// receives every picture of the topic it loads.
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, signIn, startStack, waitForPreviewEditMode, type Page } from '../tests/e2e-harness.js';

const outDir = path.resolve('docs/help/images');
const VIEWPORT = { width: 1280, height: 800 };

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(500); // let popovers and toasts settle
  await page.screenshot({ path: path.join(outDir, `${name}.jpg`), type: 'jpeg', quality: 72 });
  console.log(`captured ${name}.jpg`);
}

async function main(): Promise<void> {
  await fs.mkdir(outDir, { recursive: true });
  const stack = await startStack('help-shots');
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined,
  });
  try {
    const context = await browser.newContext({ viewport: VIEWPORT, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const frame = page.frameLocator('iframe');
    await signIn(page, stack.baseUrl, 'editor@thecrossing.website');

    // Editor, Browse mode: the overall layout
    await page.fill('input[placeholder*="Easter service times"]', 'Update Sunday service times');
    await page.click('button:has-text("New edit")');
    await frame.locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 90_000 });
    await shot(page, 'editor-overview');

    // Edit mode with a paragraph selected: the floating bar, then its More menu
    await page.click('button:has-text("Edit")');
    await waitForPreviewEditMode(page);
    const paragraph = frame.locator('p').first();
    await paragraph.click();
    await frame.locator('button[data-act="style"]').waitFor({ state: 'visible', timeout: 10_000 });
    await shot(page, 'edit-selected-text');
    await frame.locator('button[data-act="more"]').click();
    await frame.locator('button[data-more="duplicate"]').waitFor({ state: 'visible', timeout: 5_000 });
    await shot(page, 'edit-more-menu');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // New page window with its extra options open
    await page.click('button[title="Create a new page"]');
    await page.fill('#new-page-title', "Women's Gathering");
    await page.fill('#new-page-purpose', 'Monthly coffee, prayer, and encouragement for women.');
    await page.click('button:has-text("More options")');
    await shot(page, 'new-page');
    await page.selectOption('select[aria-label="Page visibility"]', 'unlisted');
    await page.click('button:has-text("Create page")');
    await page.waitForSelector('text=Page ready', { timeout: 60_000 });
    await frame.locator('h1:has-text("Women\'s Gathering")').waitFor({ timeout: 30_000 });

    // Page visibility choices in the preview toolbar
    await page.click('button[aria-label="Page visibility: Unlisted"]');
    await page.waitForSelector('button[role="radio"][aria-label="Public"]');
    await shot(page, 'page-visibility');
    await page.keyboard.press('Escape');

    // The draft's own menu
    await page.click('button[aria-label="More draft actions"]');
    await page.waitForSelector('button[role="menuitem"]');
    await shot(page, 'draft-actions-menu');
    await page.keyboard.press('Escape');

    // Publish window before publishing and while it runs
    await page.click('button:has-text("Publish")');
    await page.waitForSelector('button:has-text("Publish to Live Site")');
    await shot(page, 'publish-review');
    await page.click('button:has-text("Publish to Live Site")');
    await page.waitForSelector('button:has-text("Start new edit")', { timeout: 60_000 });
    await shot(page, 'publish-progress');

    // Dashboard with a published edit and a draft in progress
    await page.goto(stack.baseUrl, { waitUntil: 'networkidle' });
    await page.fill('input[placeholder*="Easter service times"]', 'Add Christmas Eve service page');
    await page.click('button:has-text("New edit")');
    await frame.locator('h1').first().waitFor({ timeout: 90_000 });
    await page.goto(stack.baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('input[placeholder*="Easter service times"]');
    await shot(page, 'dashboard');
  } catch (err) {
    console.error(stack.logs.slice(-40).join(''));
    throw err;
  } finally {
    await browser.close();
    await stack.close();
  }
}

await main();
