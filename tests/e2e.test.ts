import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, it } from 'vitest';
import {
  armPatchSaved,
  execFileAsync,
  signIn,
  startStack,
  waitForPreviewEditMode,
  chromium,
  type Browser,
  type Page,
} from './e2e-harness.js';

describe.concurrent('Halley E2E (with fake Anthropic SSE + fake GitHub + real Astro & Playwright)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined,
    });
  });

  afterAll(async () => {
    await browser?.close();
  });

  it('signs in, creates unlisted page, edits inline, runs multi-page Pi turns, checks, and publishes via fake GitHub', async ({ expect }) => {
    const stack = await startStack('main-flow');
    const { baseUrl, fakeGitHub } = stack;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    let page: Page | null = null;
    try {
      page = await context.newPage();

      // 1. Sign in via dev-login UI
      await signIn(page, baseUrl, 'editor-main@thecrossing.website');

      // 2. Create session
      await page.fill('input[placeholder*="Easter service times"]', 'E2E Fake Flow');
      await page.click('button:has-text("New edit")');

      // Wait for editor & iframe preview to boot
      await page.waitForSelector('iframe', { timeout: 60_000 });
      const frameLocator = page.frameLocator('iframe');
      await frameLocator.locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 60_000 });

      // 3. Switch to Edit mode (Browse is default) and verify clicking a nested <span> inside <h1> promotes cleanly to the whole <h1>
      await page.click('button:has-text("Edit")');
      await waitForPreviewEditMode(page);
      const h1El = frameLocator.locator('h1').first();
      const h1Span = frameLocator.locator('h1 span.serif-accent');
      await h1Span.click();
      await expect.poll(() => h1El.getAttribute('contenteditable'), { timeout: 10_000 }).toBe('true');
      expect(await h1Span.getAttribute('contenteditable')).toBeNull();

      const pEl = frameLocator.locator('p').first();
      await pEl.click();
      // Desktop click begins editing once the bridge's inspect round-trip returns
      await expect.poll(() => pEl.getAttribute('contenteditable'), { timeout: 10_000 }).toBe('true');
      // Exiting <h1> must remove contenteditable completely (never leaving contenteditable="false")
      expect(await h1El.getAttribute('contenteditable')).toBeNull();
      const patchSaved = await armPatchSaved(page);
      await pEl.evaluate((el) => {
        el.textContent = 'Join us every Sunday morning at 10am — coffee at 9:30am!';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const T: Record<string, number> = {};
      const t0 = Date.now();
      const mark = (k: string, since: number) => { T[k] = Date.now() - since; console.log(`[timing] ${k}=${T[k]}`); };
      await pEl.evaluate((el) => el.blur());
      await patchSaved();
      mark('patchSaved', t0);

      // 3b. Test redesigned Unified Dark Bar: T Format stationary morph, Style preset, More -> Add block drill-down, Duplicate, and Undo
      const initialPCount = await frameLocator.locator('p').count();
      await frameLocator.locator('button[data-act="format"]').click();
      await frameLocator.locator('button[data-cmd="bold"]').waitFor({ state: 'visible', timeout: 5_000 });
      await frameLocator.locator('button[data-act="format-back"]').click();
      await frameLocator.locator('button[data-act="style"]').waitFor({ state: 'visible', timeout: 5_000 });

      await frameLocator.locator('button[data-act="style"]').click();
      await frameLocator.locator('button[data-align="center"]').click();
      await page.waitForTimeout(400);
      expect(await pEl.getAttribute('class')).toContain('text-center');

      await frameLocator.locator('button[data-act="more"]').click();
      await frameLocator.locator('button[data-more="add-drill"]').click();
      await frameLocator.locator('button[data-add="paragraph"]').waitFor({ state: 'visible', timeout: 5_000 });
      await frameLocator.locator('button[data-more="add-back"]').click();
      await pEl.evaluate(() => {
        const w = window as unknown as Record<string, number>;
        const n0 = document.querySelectorAll('p').length;
        w.__dupT0 = 0; w.__dupT1 = 0;
        document.addEventListener('click', (e) => { if (e.composedPath().some((n) => (n as Element).getAttribute?.('data-more') === 'duplicate') && !w.__dupT0) w.__dupT0 = performance.now(); }, true);
        new MutationObserver(() => { if (!w.__dupT1 && w.__dupT0 && document.querySelectorAll('p').length > n0) w.__dupT1 = performance.now(); }).observe(document.documentElement, { childList: true, subtree: true });
      });
      await frameLocator.locator('button[data-more="duplicate"]').click();
      await page.waitForTimeout(400);
      const dupAt400 = await frameLocator.locator('p').count();
      if (dupAt400 !== initialPCount + 1) {
        console.log(`[timing] duplicate NOT done at 400ms (count ${dupAt400}, want ${initialPCount + 1})`);
        await page.waitForTimeout(5000);
        console.log(`[timing] duplicate after 5.4s: count ${await frameLocator.locator('p').count()} url ${page.frames()[1]?.url()}`);
      }
      console.log(`[timing] duplicateDom=${await pEl.evaluate(() => { const w = window as unknown as Record<string, number>; return w.__dupT1 ? Math.round(w.__dupT1 - w.__dupT0) : -1; }).catch((e: unknown) => 'ERR ' + String(e))}`);
      expect(dupAt400).toBe(initialPCount + 1);

      await frameLocator.locator('button[data-act="undo"]').click();
      await page.waitForTimeout(400);
      expect(await frameLocator.locator('p').count()).toBe(initialPCount);

      // 4. Open New Page wizard via toolbar "+ New page" button and create an unlisted page
      await page.click('button[title="Create a new page"]');
      await page.fill('#new-page-title', "Women's Gathering");
      await page.fill('#new-page-purpose', 'Monthly coffee, prayer, and encouragement for women.');
      await page.click('button:has-text("More options")');
      await page.selectOption('select[aria-label="Page visibility"]', 'unlisted');
      const tCreate = Date.now();
      await page.click('button:has-text("Create page")');

      // Preview auto-navigates immediately to /womens-gathering and Pi fills real content
      await page.waitForSelector('text=Page ready', { timeout: 30_000 });
      mark('pageReady', tCreate);
      const tReady = Date.now();
      await frameLocator.locator('h1:has-text("Women\'s Gathering")').waitFor({ timeout: 15_000 }).catch(async (err: unknown) => {
        console.log(`[timing] NAV LOST: top=${page!.url()} frames=${page!.frames().map((f) => f.url()).join(' | ')} h1=${await frameLocator.locator('h1').first().textContent().catch(() => '?')}`);
        throw err;
      });
      mark('newPageH1', tReady);

      // Verify Page Switcher lists the new unlisted page with Unlisted badge
      await page.click('button[aria-label="Switch page"]');
      await page.waitForSelector('div[role="dialog"] button:has-text("/womens-gathering")');
      await page.click('div[role="dialog"] button:has-text("/womens-gathering")');

      // 4b. Test toolbar visibility toggle (Unlisted -> Public -> Unlisted)
      await page.click('button[aria-label="Page visibility: Unlisted"]');
      await page.click('button[role="radio"][aria-label="Public"]');
      await page.waitForSelector('button[aria-label="Page visibility: Public"]', { timeout: 10_000 });
      await page.click('button[aria-label="Page visibility: Public"]');
      await page.click('button[role="radio"][aria-label="Unlisted"]');
      await page.waitForSelector('button[aria-label="Page visibility: Unlisted"]', { timeout: 10_000 });

      // 4c. Test toolbar URL rename (/womens-gathering -> /womens-fellowship)
      await page.click('button[aria-label="Rename URL"]');
      await page.fill('#rename-slug', 'womens-fellowship');
      await page.click('button:has-text("Update URL")');
      await page.waitForSelector('button[aria-label="Switch page"]:has-text("/womens-fellowship")', {
        timeout: 15_000,
      });
      await frameLocator.locator('h1:has-text("Women\'s Gathering")').waitFor({ timeout: 15_000 });

      // 5. Pi Turn 2: Add Thanksgiving Potluck event, update /im-new, delete /events/summer-picnic
      const chatInput = page.locator('textarea');
      await chatInput.fill(
        'Add Thanksgiving Potluck event, update /im-new with kids check-in, and delete /events/summer-picnic',
      );
      await chatInput.press('Enter');
      await page.waitForSelector('text=Thanksgiving Potluck event', { timeout: 30_000 });

      // 5b. Pi Turn: Capture parallel desktop & mobile screenshots via shared control-plane Chromium
      await chatInput.fill('Take a screenshot of /im-new');
      await chatInput.press('Enter');
      await page.waitForSelector('text=shared browser!', { timeout: 30_000 });

      // 6. Pi Turn 3: Run checks
      await chatInput.fill('Run checks on the site');
      await chatInput.press('Enter');
      await page.waitForSelector('text=passed all site checks', { timeout: 30_000 });

      // 6b. Verify Diagnostics (Debug Trace) panel loads via More draft actions menu
      await page.click('button[aria-label="More draft actions"]');
      await page.click('button[role="menuitem"]:has-text("Diagnostics (for support)")');
      await page.waitForSelector('text=Agent Debug Trace', { timeout: 10_000 });
      await page.waitForSelector('text=[Current Preview]', { timeout: 10_000 });
      await page.click('button[title="Close debug panel"]');

      // 7. Publish via Modal -> fake GitHub PR + squash merge
      await page.click('button:has-text("Publish")');
      await page.click('button:has-text("Publish to Live Site")');
      await page.waitForSelector('button:has-text("Start new edit")', { timeout: 30_000 });

      expect(fakeGitHub.getPrCount()).toBe(1);
      expect(fakeGitHub.isMerged()).toBe(true);
    } catch (err) {
      const iframeSrc = page ? await page.locator('iframe').getAttribute('src').catch(() => null) : null;
      const iframeText = page ? await page.frameLocator('iframe').locator('body').innerText({ timeout: 2000 }).catch(() => null) : null;
      const chatText = page ? await page.locator('aside').innerText({ timeout: 2000 }).catch(() => null) : null;
      console.error('=== IFRAME STATE ===', { iframeSrc, iframeText, chatText });
      console.error('=== CONTROL PLANE LOGS ===\n' + stack.logs.join(''));
      throw err;
    } finally {
      await context.close();
      await stack.close();
    }
  });

  it('supports phone-sized (390x844, touch) editor: 2-step tap-to-edit, Ask Halley compact card, and auto-loaded mobile publish screenshots', async ({ expect }) => {
    const stack = await startStack('mobile');
    const { baseUrl } = stack;
    const shotsDir = process.env.HALLEY_CAPTURE_MOBILE_SHOTS_DIR;
    if (shotsDir) {
      await fs.mkdir(shotsDir, { recursive: true });
    }
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });

    try {
      const page = await context.newPage();

      // 1. Sign in on mobile and create a new draft
      await signIn(page, baseUrl, 'editor-mobile@thecrossing.website');

      await page.fill('input[placeholder*="Easter service times"]', 'Mobile E2E Edit');
      await page.click('button:has-text("New edit")');

      // Wait for preview iframe to boot
      await page.waitForSelector('iframe', { timeout: 60_000 });
      const frameLocator = page.frameLocator('iframe');
      await frameLocator.locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 60_000 });

      // Verify phone layout: full-bleed preview, floating chat bubble visible, no desktop sidebar
      const bubbleBtn = page.locator('button[aria-label="Open Halley chat"]');
      await bubbleBtn.waitFor({ state: 'visible', timeout: 10_000 });
      const asideVisible = await page.locator('aside').isVisible();
      expect(asideVisible).toBe(false);
      if (shotsDir) {
        await page.screenshot({ path: path.join(shotsDir, '01-mobile-editor-bubble.png') });
      }

      // 2. Switch to Edit mode -> Tap 1 selects paragraph without opening contentEditable
      await page.click('button:has-text("Edit")');
      await waitForPreviewEditMode(page);
      const pEl = frameLocator.locator('p').first();
      await pEl.click();

      // Fixed bottom floating dock appears inside shadow DOM with safe-zone clearance, 44px hit targets, and bubble hides
      const editTextBtn = frameLocator.locator('button[data-act="edit"]');
      await editTextBtn.waitFor({ state: 'visible', timeout: 10_000 });
      expect(await pEl.getAttribute('contenteditable')).not.toBe('true');
      await bubbleBtn.waitFor({ state: 'hidden', timeout: 5_000 });
      const dockGeom = await frameLocator.locator('.toolbar.touch').evaluate((tb) => {
        const cs = window.getComputedStyle(tb);
        const r = tb.getBoundingClientRect();
        const closeEl = tb.querySelector('button[data-act="close"]');
        const cr = closeEl ? closeEl.getBoundingClientRect() : null;
        return {
          left: Math.round(r.left),
          bottomGap: Math.round(window.innerHeight - r.bottom),
          radius: cs.borderTopLeftRadius,
          closeH: cr ? Math.round(cr.height) : 0,
        };
      });
      expect(dockGeom.left).toBe(12);
      expect(dockGeom.bottomGap).toBeGreaterThanOrEqual(26);
      expect(dockGeom.radius).toBe('22px');
      expect(dockGeom.closeH).toBeGreaterThanOrEqual(44);
      if (shotsDir) {
        await page.screenshot({ path: path.join(shotsDir, '02-mobile-touch-select-bar.png') });
      }

      // 3. Tap 2 ("Edit text") enters contentEditable, snaps keyboard bar flush, edits text, taps Done -> saves
      await editTextBtn.click();
      await expect.poll(() => pEl.getAttribute('contenteditable'), { timeout: 5_000 }).toBe('true');
      const editBarGeom = await frameLocator.locator('.toolbar.touch.editing').evaluate((tb) => {
        const r = tb.getBoundingClientRect();
        return { left: Math.round(r.left), bottomGap: Math.round(window.innerHeight - r.bottom) };
      });
      expect(editBarGeom.left).toBe(0);
      expect(editBarGeom.bottomGap).toBe(0);
      const patchSaved = await armPatchSaved(page);
      await pEl.evaluate((el) => {
        el.textContent = 'Join us every Sunday morning at 10am — mobile edit saved!';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await frameLocator.locator('button[data-act="done"]').click();
      await patchSaved();
      await bubbleBtn.waitFor({ state: 'visible', timeout: 5_000 });
      // The saved edit is reflected in the compact top bar ("Publish · 1") before the overflow check
      await page.locator('header button:has-text("Publish · 1")').waitFor({ timeout: 10_000 });

      // Ensure compact mobile top bar (now showing "Publish · 1") never overflows viewport width
      const overflowCheck = await page.evaluate(() => {
        const header = document.querySelector('header');
        return {
          docOverflow: document.documentElement.scrollWidth > window.innerWidth,
          headerOverflow: header ? header.scrollWidth > header.clientWidth : false,
        };
      });
      expect(overflowCheck).toEqual({ docOverflow: false, headerOverflow: false });

      // 4. Select heading -> tap "Ask Halley…" -> compact floating chat card opens with attached chip
      await frameLocator.locator('h1').first().click();
      await frameLocator.locator('button[data-act="ask"]').click();

      const chatDialog = page.locator('[role="dialog"][aria-label="Halley chat"]');
      await chatDialog.waitFor({ state: 'visible', timeout: 10_000 });
      await chatDialog.locator('[data-chip-key]').first().waitFor({ state: 'visible', timeout: 5_000 });
      if (shotsDir) {
        await page.screenshot({ path: path.join(shotsDir, '03-mobile-compact-chat-card.png') });
      }

      // Send a prompt from the compact card and wait for Halley's reply
      const mobileTextarea = chatDialog.locator('textarea');
      await mobileTextarea.fill('Run checks on the site');
      await chatDialog.locator('button[aria-label="Send message"]').click();
      await chatDialog.locator('text=passed all site checks').waitFor({ timeout: 30_000 });

      // Tapping inside the preview closes the compact card
      await frameLocator.locator('h1').first().click();
      await chatDialog.waitFor({ state: 'hidden', timeout: 5_000 });

      // Close any element selection before opening Publish
      const closeSelBtn = frameLocator.locator('button[data-act="close"]');
      if (await closeSelBtn.isVisible().catch(() => false)) {
        await closeSelBtn.click();
      }

      // 5. Open Publish -> change cards render immediately & mobile screenshots auto-load
      await page.click('button:has-text("Publish")');
      await page.waitForSelector('text=Review & Publish Changes', { timeout: 10_000 });
      // Auto-loaded mobile Draft screenshot appears with Mobile | Desktop toggle
      await page.locator('img[alt^="Draft "]').first().waitFor({ state: 'visible', timeout: 30_000 });
      await page.waitForSelector('button:has-text("Desktop")', { timeout: 5_000 });
      if (shotsDir) {
        await page.screenshot({ path: path.join(shotsDir, '04-mobile-publish-review.png') });
      }
    } catch (err) {
      console.error('=== MOBILE E2E CONTROL PLANE LOGS ===\n' + stack.logs.join(''));
      throw err;
    } finally {
      await context.close();
      await stack.close();
    }
  });

  it('shows Make a copy dialog with inline naming and orientation toast from Editor and Dashboard', async ({ expect }) => {
    const stack = await startStack('branch-off');
    const { baseUrl } = stack;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    try {
      const page = await context.newPage();

      await signIn(page, baseUrl, 'editor-branch@thecrossing.website');

      // Create source draft
      await page.fill('input[placeholder*="Easter service times"]', 'Branch Source Draft');
      await page.click('button:has-text("New edit")');

      await page.waitForSelector('iframe', { timeout: 60_000 });
      const frameLocator = page.frameLocator('iframe');
      await frameLocator.locator('h1').first().waitFor({ timeout: 60_000 });

      // 1. Open More draft actions -> Make a copy... -> modal appears with pre-filled name & plain-English reassurance
      await page.click('button[aria-label="More draft actions"]');
      await page.click('button[role="menuitem"]:has-text("Make a copy…")');
      const dialog = page.locator('[role="dialog"]');
      await dialog.waitFor({ state: 'visible', timeout: 5_000 });
      await dialog.locator('text=Make a copy of “Branch Source Draft”').waitFor({ timeout: 5_000 });
      await dialog.locator('text=Copies all page edits, images, and chat summary.').waitFor({ timeout: 5_000 });
      await dialog.locator('text=Leaves the original draft and live site unchanged.').waitFor({ timeout: 5_000 });
      expect(await dialog.locator('#make-copy-name').inputValue()).toBe('Branch Source Draft (Copy)');

      // Cancel keeps us in the original draft without creating a copy
      await dialog.locator('button:has-text("Cancel")').click();
      await dialog.waitFor({ state: 'hidden', timeout: 5_000 });
      await page.locator('header span:text-is("Branch Source Draft")').waitFor({ timeout: 5_000 });

      // Confirm Make a copy -> opens the new draft ("Branch Source Draft (Copy)") with orientation toast
      const firstIframeSrc = await page.locator('iframe').getAttribute('src');
      await page.click('button[aria-label="More draft actions"]');
      await page.click('button[role="menuitem"]:has-text("Make a copy…")');
      await dialog.waitFor({ state: 'visible', timeout: 5_000 });
      await dialog.locator('button[type="submit"]:has-text("Make a copy")').click();

      await page.locator('header span:text-is("Branch Source Draft (Copy)")').waitFor({ timeout: 30_000 });
      await page.locator('[data-testid="copied-from-toast"]').waitFor({ state: 'visible', timeout: 10_000 });
      await page.waitForSelector('iframe', { timeout: 60_000 });
      const secondIframeSrc = await page.locator('iframe').getAttribute('src');
      expect(secondIframeSrc).not.toBe(firstIframeSrc);

      // 2. Return to Dashboard -> both drafts exist with lineage; Make a copy with custom name works
      await page.click('button[title="Back to edits"]');
      await page.locator('h3:text-is("Branch Source Draft")').waitFor({ timeout: 10_000 });
      await page.locator('h3:text-is("Branch Source Draft (Copy)")').waitFor({ timeout: 10_000 });
      await page.locator('text=Copied from Branch Source Draft').waitFor({ timeout: 5_000 });

      const sourceCard = page
        .locator('div.group')
        .filter({ has: page.locator('h3:text-is("Branch Source Draft")') })
        .first();
      await sourceCard.locator('button:has-text("Make a copy")').click();

      await dialog.waitFor({ state: 'visible', timeout: 5_000 });
      await dialog.locator('text=Make a copy of “Branch Source Draft”').waitFor({ timeout: 5_000 });
      await dialog.locator('#make-copy-name').fill('Custom Copy Name');
      await dialog.locator('button[type="submit"]:has-text("Make a copy")').click();

      await page.locator('header span:text-is("Custom Copy Name")').waitFor({ timeout: 30_000 });
      await page.waitForSelector('iframe', { timeout: 60_000 });
      const thirdIframeSrc = await page.locator('iframe').getAttribute('src');
      expect(thirdIframeSrc).not.toBe(firstIframeSrc);
      expect(thirdIframeSrc).not.toBe(secondIframeSrc);
    } catch (err) {
      console.error('=== MAKE A COPY E2E CONTROL PLANE LOGS ===\n' + stack.logs.join(''));
      throw err;
    } finally {
      await context.close();
      await stack.close();
    }
  });

  it('isolates two concurrent preview tabs via Service Worker, completes durable background publish, and syncs second session from advanced main', async ({ expect }) => {
    const stack = await startStack('two-tabs');
    const { baseUrl } = stack;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    try {
      const pageA = await context.newPage();
      const pageB = await context.newPage();

      // Sign in on pageA (shares auth cookie across context)
      await signIn(pageA, baseUrl, 'editor-tabs@thecrossing.website');

      // Create Session B first so it starts at the current main SHA
      await pageB.goto(baseUrl, { waitUntil: 'networkidle' });
      await pageB.waitForSelector('input[placeholder*="Easter service times"]');
      await pageB.fill('input[placeholder*="Easter service times"]', 'Concurrent Tab B');
      await pageB.click('button:has-text("New edit")');

      // Create Session A in parallel tab
      await pageA.fill('input[placeholder*="Easter service times"]', 'Concurrent Tab A');
      await pageA.click('button:has-text("New edit")');

      const frameA = pageA.frameLocator('iframe');
      const frameB = pageB.frameLocator('iframe');
      await frameA.locator('h1').first().waitFor({ timeout: 60_000 });
      await frameB.locator('h1').first().waitFor({ timeout: 60_000 });

      // Verify Content Collection rendered on both tabs AND zero halley_preview_session cookie exists!
      await frameA.locator('small:has-text("Fall Fellowship Kickoff")').waitFor({ timeout: 10_000 });
      await frameB.locator('small:has-text("Fall Fellowship Kickoff")').waitFor({ timeout: 10_000 });
      const cookies = await context.cookies();
      expect(cookies.some((c) => c.name === 'halley_preview_session')).toBe(false);

      // Edit h1 inline on Tab A ONLY
      await pageA.click('button:has-text("Edit")');
      await waitForPreviewEditMode(pageA);
      const h1A = frameA.locator('h1').first();
      await h1A.click();
      await expect.poll(() => h1A.getAttribute('contenteditable'), { timeout: 10_000 }).toBe('true');
      const patchSaved = await armPatchSaved(pageA);
      await h1A.evaluate((el) => {
        el.textContent = 'Welcome to Crossing — Live From Tab A';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await h1A.evaluate((el) => el.blur());
      await patchSaved();

      // Tab B must remain completely isolated with original h1!
      await pageB.reload({ waitUntil: 'networkidle' });
      await frameB.locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 30_000 });

      // Publish Tab A. Depending on timing the modal either offers "Continue in background" (still
      // running) or completes outright ("Start new edit"): wait for whichever appears first.
      await pageA.click('button:has-text("Publish")');
      await pageA.click('button:has-text("Publish to Live Site")');
      const bgBtn = pageA.locator('button:has-text("Continue in background")');
      const doneBtn = pageA.locator('button:has-text("Start new edit")');
      await bgBtn.or(doneBtn).first().waitFor({ timeout: 30_000 });
      if (await bgBtn.isVisible()) {
        await bgBtn.click();
        await pageA.waitForSelector('header:has-text("Published"), button:has-text("Undo publication")', {
          timeout: 30_000,
        });
      } else {
        await doneBtn.waitFor({ timeout: 30_000 });
      }

      // Now Tab B pulls latest from advanced `main` via "Get latest" and receives Tab A's published h1!
      await pageB.click('button[title="Bring in the latest live website updates"]');
      await frameB.locator('h1:has-text("Welcome to Crossing — Live From Tab A")').waitFor({
        timeout: 30_000,
      });
    } catch (err) {
      console.error('=== 2-TAB ISOLATION & BG PUBLISH LOGS ===\n' + stack.logs.join(''));
      throw err;
    } finally {
      await context.close();
      await stack.close();
    }
  });

  it('reconciles stale sessions after abrupt restart, auto-syncs package.json scripts without killing astro or duplicating banners, and recovers preview across astro.config restarts', async ({ expect }) => {
    const stack = await startStack('restart-sync-recovery');
    const { repoDir } = stack;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    try {
      const page = await context.newPage();

      // 1. Sign in, create a draft, and save a local inline edit so the draft diverges from `main`
      await signIn(page, stack.baseUrl, 'editor-restart@thecrossing.website');
      await page.fill('input[placeholder*="Easter service times"]', 'Restart & Sync Draft');
      await page.click('button:has-text("New edit")');

      await page.waitForSelector('iframe', { timeout: 60_000 });
      const frame = page.frameLocator('iframe');
      await frame.locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 60_000 });

      await page.click('button:has-text("Edit")');
      await waitForPreviewEditMode(page);
      const pEl = frame.locator('p').first();
      await pEl.click();
      await expect.poll(() => pEl.getAttribute('contenteditable'), { timeout: 10_000 }).toBe('true');
      const patchSaved = await armPatchSaved(page);
      await pEl.evaluate((el) => {
        el.textContent = 'Join us every Sunday morning at 10am — parking on Oak St.';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await pEl.evaluate((el) => el.blur());
      await patchSaved();

      // 2. Push an upstream commit on `main` touching non-lifecycle `package.json` scripts + content
      // (mirrors the Optimize `verify:*` script commit that previously paused/killed `astro dev`).
      const pkgPath = path.join(repoDir, 'package.json');
      const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8')) as {
        scripts: Record<string, string>;
      };
      pkg.scripts['verify:seo'] = 'node -e "console.log(\'seo ok\')"';
      await fs.writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
      await fs.writeFile(
        path.join(repoDir, 'src/content/announcements/welcome.json'),
        JSON.stringify({ title: 'Winter Retreat Registration Open', date: '2026-12-04' }, null, 2) + '\n',
      );
      await execFileAsync('git', ['add', '-A'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'Add verify:seo script and winter retreat notice'], {
        cwd: repoDir,
      });

      // 3. Abruptly kill & restart the control plane + workspaces (leaving SQLite row as `running`).
      const restartedBaseUrl = await stack.restartControlPlane({ abrupt: true });
      const logCursorAfterRestart = stack.logs.length;

      // Navigate to the restarted control plane (auth cookie on 127.0.0.1 + SQLite session persist!)
      // and verify `/api/sessions` reconciled stale `running` -> `sleeping`.
      await page.goto(restartedBaseUrl, { waitUntil: 'networkidle' });
      await page.waitForSelector('input[placeholder*="Easter service times"]');
      const listed = await page.evaluate(async () => {
        const r = await fetch('/api/sessions');
        return (await r.json()) as {
          sessions: Array<{ id: string; title: string; status: string; astroReady?: boolean }>;
        };
      });
      const draftRow = listed.sessions.find((s) => s.title === 'Restart & Sync Draft');
      expect(draftRow).toBeTruthy();
      expect(draftRow?.status).toBe('sleeping');
      expect(draftRow?.astroReady).toBe(false);

      // 4. Open the draft: it wakes from sleep, mounts the preview iframe, and runs checkAndAutoSync().
      await page.click('a:has-text("Open draft →")');
      await page.waitForSelector('iframe', { timeout: 60_000 });
      const wokeFrame = page.frameLocator('iframe');

      // Both the user's saved inline edit AND the auto-synced upstream announcement render without manual refresh!
      await wokeFrame
        .locator('small:has-text("Winter Retreat Registration Open")')
        .waitFor({ timeout: 60_000 });
      await wokeFrame
        .locator('p:has-text("Join us every Sunday morning at 10am — parking on Oak St.")')
        .waitFor({ timeout: 15_000 });

      // Duplicate "The live site has N newer update(s)" banner must be cleared after auto-sync!
      expect(await page.locator('text=/The live site has \\d+ newer update/').isVisible()).toBe(
        false,
      );

      // Script-only `package.json` sync must NOT have paused/restarted `astro dev` after initial boot!
      const logsSinceWake = stack.logs.slice(logCursorAfterRestart).join('');
      expect(logsSinceWake).not.toContain('pause astro dev before dependency change');

      // 5. Push a second upstream commit touching `astro.config.mjs` + content, forcing a real `astro dev`
      // pause + restart during sync, and verify the preview automatically recovers (never stuck on 503).
      const astroCfgPath = path.join(repoDir, 'astro.config.mjs');
      const prevAstroCfg = await fs.readFile(astroCfgPath, 'utf8');
      await fs.writeFile(astroCfgPath, `${prevAstroCfg}\n// upstream config update\n`);
      await fs.writeFile(
        path.join(repoDir, 'src/content/announcements/welcome.json'),
        JSON.stringify({ title: 'Spring Baptism Sunday', date: '2027-04-04' }, null, 2) + '\n',
      );
      await execFileAsync('git', ['add', '-A'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'Update astro.config.mjs and spring announcement'], {
        cwd: repoDir,
      });

      // Click toolbar "Get latest" while concurrently reloading the preview iframe so any 503/restart window is exercised
      await page.evaluate(() => {
        const f = document.querySelector('iframe');
        if (f && f.contentWindow) {
          setTimeout(() => f.contentWindow?.location.reload(), 80);
        }
      });
      await page.click('button[title="Bring in the latest live website updates"]');

      await wokeFrame.locator('small:has-text("Spring Baptism Sunday")').waitFor({ timeout: 60_000 });
    } catch (err) {
      console.error('=== RESTART & SYNC RECOVERY LOGS ===\n' + stack.logs.join(''));
      throw err;
    } finally {
      await context.close();
      await stack.close();
    }
  });
});
