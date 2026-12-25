// Captures the screenshots that docs/help/*.md reference (docs/help/images/*.jpg) by driving the
// real app against the end-to-end fakes (fixture site, fake model, fake GitHub). No API keys.
//
//   pnpm build && pnpm help:screenshots                 # retake every screenshot
//   pnpm help:screenshots new-page page-visibility      # save only the named ones
//   then: pnpm help:build
//
// The whole flow always runs (later screens depend on earlier steps); naming shots only limits
// which files are written, so unrelated images are not rewritten.
//
// Add a shot here when a help document needs a new picture; keep them few, because the agent
// receives every picture of the topic it loads.
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, signIn, startStack, waitForPreviewEditMode, type FakeAnthropicRequest, type Page } from '../tests/e2e-harness.js';

const outDir = path.resolve('docs/help/images');
const VIEWPORT = { width: 1280, height: 800 };

const only = new Set(process.argv.slice(2));

/** Help's agent, scripted (as in tests/help.e2e.test.ts): a first card, then one that answers what was typed. */
function helpAgent(req: FakeAnthropicRequest): boolean {
  if (req.purpose !== 'help') return false;
  const typed = /"reply":"([^"]+)"/.exec(req.lastUserPrompt)?.[1];
  const input = typed
    ? { line: 'Thanks. I can send this to the developer now.', answers: [{ label: 'Tell the developer', do: { kind: 'send' } }, { label: 'Not now', do: { kind: 'close' } }] }
    : {
        line: "Your draft didn't open. Halley can restart it; your changes are kept.",
        answers: [
          { label: 'Restart my draft', do: { kind: 'repair', repair: 'restart_workspace' } },
          { label: 'Tell the developer', do: { kind: 'send' } },
          { label: 'Not now', do: { kind: 'close' } },
        ],
      };
  req.reply([{ type: 'tool_use', id: `toolu_help_${Date.now()}`, name: 'show_card', input }]);
  return true;
}
const taken = new Set<string>();

/** Playwright's own browser when installed, otherwise the first Chromium/Chrome found on the machine. */
async function launchBrowser() {
  const candidates = [
    process.env.HALLEY_E2E_CHROMIUM_PATH,
    undefined,
    '/opt/pw-browsers/chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  let lastError: unknown;
  for (const executablePath of candidates) {
    if (executablePath && !existsSync(executablePath)) continue;
    try {
      return await chromium.launch({ headless: true, executablePath });
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`No Chromium browser could be started. Set HALLEY_E2E_CHROMIUM_PATH to one. (${String(lastError)})`);
}

async function shot(page: Page, name: string): Promise<void> {
  taken.add(name);
  if (only.size > 0 && !only.has(name)) return;
  await page.waitForTimeout(500); // let popovers and toasts settle
  await page.screenshot({ path: path.join(outDir, `${name}.jpg`), type: 'jpeg', quality: 72 });
  console.log(`captured ${name}.jpg`);
}

async function main(): Promise<void> {
  await fs.mkdir(outDir, { recursive: true });
  const stack = await startStack('help-shots', { anthropic: helpAgent });
  const browser = await launchBrowser();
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

    // Browse: a click on plain text offers the two ways to change it
    await frame.locator('p').first().click();
    await frame.locator('button[data-offer="edit"]').waitFor({ state: 'visible', timeout: 10_000 });
    await shot(page, 'browse-click-offer');
    await frame.locator('button[data-offer="close"]').click();

    // Edit mode with a paragraph selected: the floating bar, then its More menu
    await page.click('button:has-text("Edit this page")');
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
    await page.waitForSelector('[data-page-status="done"]', { timeout: 60_000 });
    await frame.locator('h1:has-text("Women\'s Gathering")').waitFor({ timeout: 30_000 });

    // Page visibility choices in the preview toolbar
    await page.click('button[aria-label="Page visibility: Unlisted"]');
    await page.waitForSelector('button[role="radio"][aria-label="Public"]');
    await shot(page, 'page-visibility');
    await page.keyboard.press('Escape');

    // The draft's own menu
    await page.click('button[aria-label="More draft actions"]');
    // The first item, Get latest, is only shown in a narrow window; wait for one that is on screen
    await page.waitForSelector('button[role="menuitem"]:visible');
    await shot(page, 'draft-actions-menu');
    await page.keyboard.press('Escape');

    // Publish window before publishing and while it runs
    await page.click('button:has-text("Publish")');
    await page.waitForSelector('button:has-text("Publish to Live Site")');
    // Wait for the list of changes, not just the window
    await page.getByText('Loading your changes…').waitFor({ state: 'hidden', timeout: 60_000 });
    await page.waitForSelector('button:has-text("Publish to Live Site"):not([disabled])', { timeout: 60_000 });
    await page
      .getByText(/^Capturing (desktop|mobile)/)
      .waitFor({ state: 'hidden', timeout: 90_000 })
      .catch((err) => console.warn('publish-review: the Live vs Draft pictures were still being captured', err));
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

    // Help from the account menu: the agent's card, then Send
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Help', exact: true }).click();
    await page.getByTestId('help-card-line').waitFor({ timeout: 20_000 });
    await shot(page, 'help-sheet');
    await page.getByTestId('help-typed').fill('The draft for the Christmas Eve page would not open');
    await page.getByTestId('help-typed-send').click();
    await page.getByText('Thanks. I can send this to the developer now.').waitFor();
    await page.getByRole('button', { name: 'Tell the developer' }).click();
    await page.getByTestId('help-sent-line').waitFor({ timeout: 30_000 });

    // The Help board and a case, as an admin sees them
    const adminContext = await browser.newContext({ viewport: VIEWPORT, reducedMotion: 'reduce' });
    const admin = await adminContext.newPage();
    await signIn(admin, stack.baseUrl, 'admin@thecrossing.website');
    await admin.goto(`${stack.baseUrl}/?view=help-admin`, { waitUntil: 'networkidle' });
    await admin.getByTestId('help-board-row').first().waitFor({ timeout: 20_000 });
    await shot(admin, 'help-board');
    await admin.getByTestId('help-board-row').first().getByTestId('help-board-open').click();
    await admin.getByTestId('help-case-page').waitFor();
    await shot(admin, 'help-case');

    const unknown = [...only].filter((n) => !taken.has(n));
    if (unknown.length > 0) throw new Error(`No such screenshot: ${unknown.join(', ')}. Known: ${[...taken].join(', ')}`);
  } catch (err) {
    console.error(stack.logs.slice(-40).join(''));
    throw err;
  } finally {
    await browser.close();
    await stack.close();
  }
}

await main();
