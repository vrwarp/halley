/**
 * Halley Help walking alongside, end to end in a real browser against a real stack: goal first
 * (guess → confirm → goal card → Not now → resumed in the same sitting), a repair with its probes
 * before and after, Ask Joy now (the case at the top of the admin list, with what the person saw),
 * and the ghost hand on the real button. The fake AI here answers Help's agent with prose, so every
 * flow also shows the scripted brain taking over.
 */
import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, signIn, startStack, type Browser, type HalleyStack, type Page } from './e2e-harness.js';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const contains = (outer: Box, inner: Box) =>
  outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;

async function helpCase(page: Page, code: string): Promise<Record<string, unknown>> {
  const res = await page.request.get(`/api/help/cases/${code}`);
  return ((await res.json()) as { case: Record<string, unknown> }).case;
}

describe.concurrent('Halley Help walking alongside (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    stack = await startStack('help-alongside');
  });

  afterAll(async () => {
    await browser?.close();
    await stack?.close();
  });

  // Changed by design (decision 63): a goal lasts one sitting; resumed on this page, never on another device
  it('goal guess → confirm → goal card → Not now → resumed in the same sitting, not on another device', async ({ expect }) => {
    const laptop = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: stack.baseUrl, isMobile: true, hasTouch: true });
    try {
      const page = await laptop.newPage();
      await signIn(page, stack.baseUrl, 'goal@thecrossing.website');
      // What the person does is the trail Help guesses from
      await page.locator('[data-help-id="dashboard.title"]').click();
      await page.getByTestId('help-button').click();
      await page.getByText("It looks like you're trying to start a new draft. Right?").waitFor({ timeout: 15_000 });
      expect(await page.getByTestId('help-thumb-drafts').count()).toBeGreaterThan(0);
      expect(await page.getByTestId('help-answer-something_else').isVisible()).toBe(true);
      await page.getByTestId('help-answer-goal.start_draft').click();
      const goalCard = page.getByTestId('help-sheet').getByTestId('help-goal-card');
      await goalCard.waitFor();
      expect(await goalCard.textContent()).toContain('Goal: Start a new draft · Step 2 of 2');
      const code = (await page.getByTestId('help-sheet-code').textContent())!;
      await page.getByTestId('help-goal-not-now').click();
      await page.getByTestId('help-sheet').waitFor({ state: 'detached' });
      const badge = page.getByTestId('help-goal-badge');
      await badge.waitFor();
      expect(await badge.textContent()).toBe('Start a new draft · step 2 of 2');
      const saved = await helpCase(page, code);
      expect(saved.goalState).toMatchObject({ goalId: 'start_draft', confidence: 'confirmed', paused: true });

      // The same sitting: the badge resumes the goal
      await badge.click();
      await page.getByText("Here's how: Tap New edit.").waitFor();
      expect(await page.getByTestId('help-sheet').getByTestId('help-goal-card').textContent()).toContain('Goal: Start a new draft · Step 2 of 2');
      // The scripted brain carried this: the fake AI answered with prose, which Help refuses
      expect((await helpCase(page, code)).brain).toBe('scripted');
      // Another device, the same person: no badge
      const p2 = await phone.newPage();
      await signIn(p2, stack.baseUrl, 'goal@thecrossing.website');
      await p2.getByTestId('help-button').waitFor();
      await p2.waitForResponse((r) => r.url().endsWith('/api/help/me')).catch(() => null);
      expect(await p2.getByTestId('help-goal-badge').count()).toBe(0);
    } finally {
      await laptop.close();
      await phone.close();
    }
  });

  it('the ghost hand points at the real button, never covering it, and moves on as steps are done', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const page = await context.newPage();
    try {
      await signIn(page, stack.baseUrl, 'ghost@thecrossing.website');
      await page.getByTestId('help-button').click();
      await page.getByTestId('help-show-me-how').click();
      await page.getByTestId('help-answer-goal.start_draft').click();
      const hand = page.getByTestId('help-ghost-hand');
      await hand.waitFor();
      expect(await hand.getAttribute('data-target')).toBe('dashboard.title');
      const input = page.locator('[data-help-id="dashboard.title"]');
      expect(contains((await hand.boundingBox())!, (await input.boundingBox())!)).toBe(true);
      // It takes no taps: the real box underneath still gets them
      expect(await hand.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
      await input.click();
      await input.fill('Update the Easter service times');
      await expect.poll(() => hand.getAttribute('data-target')).toBe('dashboard.new-edit');
      const button = page.locator('[data-help-id="dashboard.new-edit"]');
      expect(contains((await hand.boundingBox())!, (await button.boundingBox())!)).toBe(true);
      expect(await page.getByTestId('help-together-next').textContent()).toBe('Tap New edit.');
      // Nothing was filed: showing how is for before anything is wrong
      const mine = (await (await page.request.get('/api/help/cases')).json()) as { cases: unknown[] };
      expect(mine.cases).toHaveLength(0);
    } finally {
      await context.close();
    }
  });

  it('Ask Joy now: the person hears who has it; Joy sees the case first, with the same goal card', async ({ expect }) => {
    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const ruthCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    try {
      const admin = await adminCtx.newPage();
      await signIn(admin, stack.baseUrl, 'admin@thecrossing.website');
      const put = await admin.request.put('/api/help/settings', { data: { helpDailyCapUsd: 0.5, developerName: null, contacts: [{ name: 'Joy', how: 'Church office', email: null }] } });
      expect(put.status()).toBe(200);

      const ruth = await ruthCtx.newPage();
      await signIn(ruth, stack.baseUrl, 'ruth-asks@thecrossing.website');
      await ruth.locator('[data-help-id="dashboard.title"]').click();
      await ruth.getByTestId('help-button').click();
      await ruth.getByTestId('help-answer-goal.start_draft').click();
      const ask = ruth.getByTestId('help-answer-ask_person');
      expect(await ask.textContent()).toBe('Ask Joy now');
      await ask.click();
      await ruth.getByText("It's on Joy's Help board.").waitFor();
      const code = (await ruth.getByTestId('help-sheet-code').textContent())!;

      await admin.goto(`${stack.baseUrl}/?view=help-admin`, { waitUntil: 'networkidle' });
      const first = admin.getByTestId('help-case-row').first();
      await first.waitFor();
      expect(await first.getByTestId('help-case-code').textContent()).toBe(code);
      expect(await first.getByTestId('help-case-asked').textContent()).toBe('Asked for a person · Joy');
      await first.click();
      const saw = admin.getByTestId('help-case-saw');
      await saw.waitFor();
      expect(await saw.getByTestId('help-goal-card').textContent()).toContain('Goal: Start a new draft');
    } finally {
      await adminCtx.close();
      await ruthCtx.close();
    }
  });

  it('a repair proves itself: restart the preview, with the check before and after recorded on the case', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const page = await context.newPage();
    try {
      await signIn(page, stack.baseUrl, 'repair@thecrossing.website');
      await page.fill('input[placeholder*="Easter service times"]', 'Help repair');
      await page.click('button:has-text("New edit")');
      await page.waitForSelector('iframe', { timeout: 60_000 });
      await page.frameLocator('iframe').locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 60_000 });

      await page.getByTestId('help-button').click();
      const first = page.getByTestId('help-card');
      await first.waitFor();
      if ((await first.getAttribute('data-card')) === 'goal_guess') {
        // Help guessed from the trail (a new draft was just started): not that, it's the words
        await page.getByTestId('help-answer-something_else').click();
        await page.getByTestId('help-answer-goal.change_words').click();
        await page.getByTestId('help-answer-in_the_way').click();
      } else {
        await page.getByTestId('help-answer-edit').click();
      }
      await page.getByTestId('help-answer-preview').click();
      await page.getByTestId('help-answer-try').click();
      await page.getByTestId('help-answer-repair.restart_preview').click();
      // Restarts need one confirm card, with reassurance
      await page.getByText("Restart your draft's preview?").waitFor();
      expect(await page.getByTestId('help-reassure').textContent()).toBe("This won't lose your words.");
      const code = (await page.getByTestId('help-sheet-code').textContent())!;
      await page.getByTestId('help-answer-restart').click();
      const line = page.getByTestId('help-repair-line');
      await line.waitFor({ timeout: 60_000 });
      // Fix round 11 (Ken): this preview was showing before the restart, so the restart fixed nothing
      // Halley can see and Help says so plainly (the "fixed it" path is the unit tests')
      expect(await line.textContent()).toBe("Restart my draft's preview: it was already working, so that changed nothing Halley can see.");
      expect(await page.getByTestId('help-card-line').textContent()).toBe("That part was already working. I'll send what I saw.");

      const c = await helpCase(page, code);
      const repairs = c.repairs as Array<{ repair: string; outcome: string; before: { state: string; ms: number }; after: { state: string; ms: number }; reportQuietly: boolean }>;
      expect(repairs).toHaveLength(1);
      expect(repairs[0]).toMatchObject({ repair: 'restart_preview', outcome: 'not_fixed', before: { state: 'ok' }, after: { state: 'ok' }, reportQuietly: false });
      expect(repairs[0]!.after.ms).toBeGreaterThan(0);
      // "Already tried" is on the case (its repairs, with the checks before and after), said once: not
      // again as a conversation message (fix round 12)
      expect((c.thread as Array<{ body: string }>).some((m) => m.body.startsWith('Already tried'))).toBe(false);
    } finally {
      await context.close();
    }
  });

  // On its own, after the others: a second draft's preview starting at the same moment slowed the
  // repair test's preview restart past its 45 s check (the product's limit, not the test's)
  it.sequential("on a phone editor: Help points at the phone's Edit toggle and Publish, and doing the step ticks it (fix round 1)", async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: stack.baseUrl, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    try {
      await signIn(page, stack.baseUrl, 'phone-point@thecrossing.website');
      await page.fill('input[placeholder*="Easter service times"]', 'Phone pointing');
      await page.click('button:has-text("New edit")');
      await page.waitForSelector('iframe', { timeout: 60_000 });
      await page.frameLocator('iframe').locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 60_000 });
      // Change some words: the hand is on the phone's own Edit toggle
      await page.getByTestId('help-button').click();
      await page.getByTestId('help-show-me-how').click();
      await page.getByTestId('help-answer-goal.change_words').click();
      const hand = page.getByTestId('help-ghost-hand');
      await hand.waitFor();
      expect(await hand.getAttribute('data-target')).toBe('preview.edit-mode');
      const edit = page.locator('header [data-help-id="preview.edit-mode"]');
      expect(contains((await hand.boundingBox())!, (await edit.boundingBox())!)).toBe(true);
      // Tapping Edit ticks the step
      await edit.click();
      await expect.poll(async () => page.getByTestId('help-together-next').textContent()).toBe('Tap the words in the preview and type. Halley saves as you go.');
      await page.getByTestId('help-together-close').click();
      // Publish: the hand is on the phone's Publish button
      await page.getByTestId('help-button').click();
      await page.getByTestId('help-show-me-how').click();
      await page.getByTestId('help-answer-goal.publish').click();
      await expect.poll(() => page.getByTestId('help-ghost-hand').getAttribute('data-target')).toBe('editor.publish');
      const publish = page.locator('header [data-help-id="editor.publish"]');
      expect(contains((await page.getByTestId('help-ghost-hand').boundingBox())!, (await publish.boundingBox())!)).toBe(true);
      // The strip never covers what it points at
      const strip = (await page.getByTestId('help-together').boundingBox())!;
      const pb = (await publish.boundingBox())!;
      expect(strip.y > pb.y + pb.height || strip.y + strip.height < pb.y).toBe(true);
    } finally {
      await context.close();
    }
  });
});
