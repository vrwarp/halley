/**
 * Background site checks: critical user journeys, end to end.
 *
 * Real control plane, supervisor, runner, verify sandbox, Astro and browser; only the model and
 * GitHub are fakes. The model is scripted per prompt (see `scriptedModel`): it makes real edits and
 * calls the real `run_checks`, so every pass and failure below comes from the real check suite
 * ("Built page links" fails on a link to a page that does not exist).
 *
 * Set HALLEY_CUJ_SHOTS_DIR to write a screenshot at each beat (the visual walkthrough is built
 * from those).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  armPatchSaved,
  chromium,
  signIn,
  startStack,
  waitForPreviewEditMode,
  type Browser,
  type FakeAnthropicHandler,
  type HalleyStack,
  type Page,
} from './e2e-harness.js';

const AUTOFIX_DELAY_MS = 10_000;
const RECHECK_DELAY_MS = 3_000;
const SHOTS_DIR = process.env.HALLEY_CUJ_SHOTS_DIR;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function imNewPage(extra: string): string {
  return `---
import { url } from '../lib/url';
---
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>I'm New | Fixture</title></head>
  <body>
    <main>
      <h1>I'm New Here</h1>
      <p>We would love to welcome you this Sunday.</p>
      ${extra}
      <a href={url('/')}>Back Home</a>
    </main>
  </body>
</html>
`;
}

const BROKEN_LINK = `<a href={url('/volunteer-signup')}>Volunteer with us</a>`;
const FIXED_LINK = `<a href={url('/events')}>Volunteer with us</a>`;

/** Every model request of one stack, in order: was it part of Halley's own fix turn? */
type PurposeLog = Array<{ repair: boolean }>;

/**
 * The scripted model. Keywords in the user's latest message pick the behaviour:
 * - "banner" / "footer": a valid edit, then run_checks.
 * - "volunteer": an edit with a link to a missing page (fails "Built page links"), then run_checks.
 * - "quietly": a valid edit and no run_checks at all.
 * - "slowly": waits before answering (a long turn), no edit unless it also says "repair the link".
 * - `[Halley Check Failure]` (Halley's own repair turn): fixes the link and confirms with
 *   run_checks; with "stubborn" earlier in the conversation it cannot fix it; with "patient" it
 *   takes a while first.
 */
const scriptedModel = (purposesSeen: PurposeLog): FakeAnthropicHandler => async (req) => {
  const history = req.userTexts.join('\n').toLowerCase();
  const isRepair = req.lastUserPrompt.startsWith('[Halley Check Failure]');
  purposesSeen.push({ repair: isRepair });
  const write = (id: string, file: string, content: string) => ({
    type: 'tool_use' as const,
    id,
    name: 'write',
    input: { path: file, content },
  });
  const runChecks = (id: string) => ({ type: 'tool_use' as const, id, name: 'run_checks', input: {} });

  if (isRepair) {
    if (!req.isToolResult) {
      if (history.includes('patient')) await sleep(8_000);
      if (history.includes('stubborn')) {
        req.reply([runChecks(`toolu_repair_checks_${Date.now()}`)]);
      } else {
        req.reply([
          write(`toolu_repair_write_${Date.now()}`, 'src/pages/im-new.astro', imNewPage(FIXED_LINK)),
          runChecks(`toolu_repair_checks_${Date.now()}`),
        ]);
      }
      return true;
    }
    req.reply([
      {
        type: 'text',
        text: req.hadToolError
          ? "I couldn't fix this one on my own: the Volunteer link still points to a page that doesn't exist. Tell me which page it should open and I'll update it."
          : "Sorted. The new Volunteer link pointed to a page that doesn't exist, so I pointed it at the Events page instead.",
      },
    ]);
    return true;
  }

  const lower = req.lower;
  if (lower.includes('slowly')) {
    if (!req.isToolResult) {
      await sleep(lower.includes('very slowly') ? 22_000 : 14_000);
      if (lower.includes('repair the link')) {
        req.reply([
          write(`toolu_slow_write_${Date.now()}`, 'src/pages/im-new.astro', imNewPage(FIXED_LINK)),
          runChecks(`toolu_slow_checks_${Date.now()}`),
        ]);
        return true;
      }
    } else {
      req.reply([{ type: 'text', text: 'Done. The Volunteer link now opens the Events page.' }]);
      return true;
    }
    req.reply([{ type: 'text', text: 'Sunday services are at 10am, with coffee from 9:30am.' }]);
    return true;
  }
  if (lower.includes('volunteer')) {
    if (!req.isToolResult) {
      req.reply([
        write(`toolu_vol_write_${Date.now()}`, 'src/pages/im-new.astro', imNewPage(BROKEN_LINK)),
        runChecks(`toolu_vol_checks_${Date.now()}`),
      ]);
      return true;
    }
    req.reply([{ type: 'text', text: "Added a Volunteer link to the I'm New page." }]);
    return true;
  }
  if (lower.includes('banner') || lower.includes('footer') || lower.includes('quietly')) {
    if (!req.isToolResult) {
      const note = lower.includes('footer')
        ? '<p>Questions? Find us at the welcome desk.</p>'
        : lower.includes('quietly')
          ? '<p>Parking is free on Sundays.</p>'
          : '<p><strong>Welcome!</strong> We saved you a seat.</p>';
      const blocks = [write(`toolu_ok_write_${Date.now()}`, 'src/pages/im-new.astro', imNewPage(note))];
      req.reply(lower.includes('quietly') ? blocks : [...blocks, runChecks(`toolu_ok_checks_${Date.now()}`)]);
      return true;
    }
    req.reply([{ type: 'text', text: "Updated the I'm New page." }]);
    return true;
  }
  if (lower.includes('service times')) {
    req.reply([{ type: 'text', text: 'Sunday services are at 10am, with coffee from 9:30am.' }]);
    return true;
  }
  return false;
};

describe.concurrent('Background site checks: critical user journeys (real stack, scripted model)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined,
    });
    if (SHOTS_DIR) await fs.mkdir(SHOTS_DIR, { recursive: true });
  });

  afterAll(async () => {
    await browser?.close();
  });

  interface Journey {
    page: Page;
    stack: HalleyStack;
    purposes: PurposeLog;
    /** Path of a file in the draft's workspace on the server. */
    file: (rel: string) => Promise<string>;
  }

  /**
   * One journey: its own stack (so journeys cannot disturb each other), a signed-in editor with a
   * fresh draft open and the preview loaded.
   */
  async function journey(
    title: string,
    fn: (j: Journey) => Promise<void>,
    opts: { mobile?: boolean; autoFixDelayMs?: number } = {},
  ): Promise<void> {
    const purposes: PurposeLog = [];
    const stack = await startStack(`bgc-${title.replace(/\W+/g, '-').toLowerCase().slice(0, 24)}`, {
      anthropic: scriptedModel(purposes),
      // `npm run check` takes a few seconds, so there is a real window while checks are running
      fixture: { checkScript: 'node -e "setTimeout(() => console.log(\'astro check ok\'), 5000)"' },
      env: {
        HALLEY_CHECKS_AUTOFIX_DELAY_MS: String(opts.autoFixDelayMs ?? AUTOFIX_DELAY_MS),
        HALLEY_SPECULATIVE_IDLE_MS: String(RECHECK_DELAY_MS),
      },
    });
    const context = await browser.newContext(
      opts.mobile
        ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
        : { viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOTS_DIR ? 2 : 1 },
    );
    const page = await context.newPage();
    try {
      await signIn(page, stack.baseUrl, 'editor@thecrossing.website');
      await page.fill('input[placeholder*="Easter service times"]', title);
      await page.click('button:has-text("New edit")');
      await page.waitForSelector('iframe', { timeout: 60_000 });
      await page.frameLocator('iframe').locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 60_000 });
      await fn({ page, stack, purposes, file: (rel) => sessionFile(stack, page.url(), rel) });
    } catch (err) {
      const pages = context.pages();
      const last = pages[pages.length - 1];
      if (last) {
        await shot(last, `FAILED-${title.replace(/\W+/g, '-')}`).catch(() => undefined);
        const text = await last.locator('body').innerText({ timeout: 2_000 }).catch(() => '');
        console.error(`=== ${title}: page text ===\n${text.slice(-2_000)}`);
      }
      const lines = stack.logs.join('').split('\n').filter((l) => /background checks|verify|"level":"(warn|error)"/.test(l));
      console.error(`=== ${title}: server log (checks, warnings) ===\n${lines.slice(-60).join('\n').slice(-12_000)}`);
      throw err;
    } finally {
      await context.close();
      await stack.close();
    }
  }

  async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS_DIR) return;
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.jpg`), type: 'jpeg', quality: 82 });
  }

  const notice = (page: Page) => page.locator('[aria-label="Site checks"]');
  const send = async (page: Page, text: string) => {
    const input = page.locator('textarea').first();
    await input.fill(text);
    await input.press('Enter');
  };
  const waitNotice = (page: Page, text: string | RegExp, timeout = 60_000) =>
    notice(page).filter({ hasText: text }).waitFor({ state: 'visible', timeout });
  /** A repair has started. The chat says so; the row above the message box stays silent meanwhile. */
  const waitRepairStarted = (page: Page, timeout = 60_000) =>
    page
      .locator('aside')
      .getByText('Halley found a problem with the last change and is fixing it.')
      .last()
      .waitFor({ state: 'visible', timeout });
  /** Failure shown, no countdown running, waiting for the user. */
  const waitHeld = (page: Page, timeout = 60_000) =>
    notice(page)
      .filter({ hasText: 'Found a problem with the last change.' })
      .filter({ hasNotText: /Halley will/ })
      .waitFor({ state: 'visible', timeout });
  const waitNoNotice = (page: Page, timeout = 60_000) => notice(page).waitFor({ state: 'detached', timeout });
  const reply = (page: Page, text: string, timeout = 60_000) =>
    page.locator('aside').getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout });

  it('CUJ 1: an edit ends the turn at once; checks run behind it and a pass is silent', async () => {
    await journey('CUJ 1 pass is silent', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a welcome banner to the I\'m New page');
      await reply(page, "Updated the I'm New page.");
      // Halley has already answered, and the checks are still going
      await waitNotice(page, 'Checking the site');
      // the turn is over: the composer is back to a plain Send, nothing is queued
      expect(await page.locator('[aria-label="Queued messages"]').count()).toBe(0);
      await shot(page, '01a-turn-done-checks-running');
      await waitNoNotice(page);
      await shot(page, '01b-pass-is-silent');
      expect(await page.locator('aside').innerText()).not.toMatch(/Found a problem|fixing/i);
    });
  });

  it('CUJ 2: the user asks something else while the checks run; they are not cancelled', async () => {
    await journey('CUJ 2 keep chatting', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a welcome banner to the I\'m New page');
      await reply(page, "Updated the I'm New page.");
      await waitNotice(page, 'Checking the site');
      await send(page, 'What are the service times?');
      await reply(page, 'Sunday services are at 10am');
      // answered while the same checks are still running
      await waitNotice(page, 'Checking the site', 2_000);
      await shot(page, '02a-answered-while-checking');
      await waitNoNotice(page);
      await shot(page, '02b-checks-passed-quietly');
    });
  });

  it('CUJ 3: a second edit while the checks run restarts them on the new state', async () => {
    await journey('CUJ 3 second edit', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a welcome banner to the I\'m New page');
      await reply(page, "Updated the I'm New page.");
      await waitNotice(page, 'Checking the site');
      await send(page, 'Now add a footer note about the welcome desk');
      await page.locator('aside').getByText("Updated the I'm New page.").nth(1).waitFor({ timeout: 60_000 });
      await waitNotice(page, 'Checking the site');
      await shot(page, '03a-second-edit-rechecking');
      await waitNoNotice(page);
      // the published-ready state is the second edit, and it passed
      const source = await fs.readFile(await file('src/pages/im-new.astro'), 'utf8');
      expect(source).toContain('welcome desk');
      await shot(page, '03b-latest-state-passed');
    });
  });

  it('CUJ 4: the checks run even when Halley forgets to ask for them', async () => {
    await journey('CUJ 4 no run_checks', async ({ page, file, purposes, stack }) => {
      await send(page, 'Quietly add a parking note');
      await reply(page, "Updated the I'm New page.");
      await waitNotice(page, 'Checking the site');
      await shot(page, '04a-checks-started-at-turn-end');
      await waitNoNotice(page);
    });
  });

  it('CUJ 5: a failure with the user away: countdown, then Halley fixes it on its own', async () => {
    await journey('CUJ 5 walk away', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a volunteer link to the I\'m New page');
      await reply(page, 'Added a Volunteer link');
      await waitNotice(page, 'Checking the site');
      await waitNotice(page, /Halley will fix it in \d+s/);
      await shot(page, '05a-failure-countdown');
      expect(await notice(page).getByRole('button', { name: 'Fix it' }).count()).toBe(1);
      expect(await notice(page).getByRole('button', { name: 'Not now' }).count()).toBe(1);
      // nobody touches anything
      await waitRepairStarted(page, AUTOFIX_DELAY_MS + 15_000);
      await page.locator('aside').getByText('Halley found a problem with the last change and is fixing it.').waitFor();
      await shot(page, '05b-auto-fix-started');
      await reply(page, 'Sorted. The new Volunteer link pointed to a page');
      await waitNoNotice(page);
      await shot(page, '05c-fixed-and-passed');
      const source = await fs.readFile(await file('src/pages/im-new.astro'), 'utf8');
      expect(source).toContain("url('/events')");
      expect(source).toContain('Volunteer with us'); // the change the user asked for is kept
      // the fix turn is billed as check-repair (the purpose the proxy lets past the daily cap);
      // the user's own turn is ordinary chat
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(path.join(path.dirname(stack.repoDir), 'data', 'control-plane.sqlite'), { readOnly: true });
      try {
        const rows = db.prepare('SELECT purpose, COUNT(*) AS n FROM spend_events GROUP BY purpose').all() as Array<{ purpose: string; n: number }>;
        const byPurpose = Object.fromEntries(rows.map((r) => [r.purpose, Number(r.n)]));
        // one request per model step: the user's turn (edit, reply) and the fix turn (fix, reply)
        expect(byPurpose).toEqual({ chat: 2, 'check-repair': purposes.filter((p) => p.repair).length });
        expect(byPurpose['check-repair']).toBe(2);
      } finally {
        db.close();
      }
    });
  });

  it('CUJ 6: typing cancels the countdown; nothing starts until the user clicks Fix it', async () => {
    await journey('CUJ 6 typing holds', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a volunteer link to the I\'m New page');
      await waitNotice(page, /Halley will fix it in \d+s/);
      await page.locator('textarea').first().pressSequentially('Actually, can you also', { delay: 20 });
      await waitHeld(page);
      await shot(page, '06a-typing-stopped-the-countdown');
      expect(await notice(page).getByRole('button', { name: 'Not now' }).count()).toBe(0);
      await sleep(AUTOFIX_DELAY_MS + 3_000);
      // well past the deadline: still waiting for the user, draft text intact
      expect(await notice(page).innerText()).toMatch(/Found a problem with the last change\./);
      expect(await page.locator('aside').getByText('is fixing it').count()).toBe(0);
      expect(await page.locator('textarea').first().inputValue()).toBe('Actually, can you also');
      await notice(page).getByRole('button', { name: 'Fix it' }).click();
      await waitRepairStarted(page);
      await reply(page, 'Sorted. The new Volunteer link pointed to a page');
      await waitNoNotice(page);
      expect(await page.locator('textarea').first().inputValue()).toBe('Actually, can you also');
      await shot(page, '06b-fixed-on-request-draft-kept');
    });
  });

  it('CUJ 7: "Not now" holds the fix; sending a message also holds it and the chat goes on', async () => {
    await journey('CUJ 7 not now', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a volunteer link to the I\'m New page');
      await waitNotice(page, /Halley will fix it in \d+s/);
      await notice(page).getByRole('button', { name: 'Not now' }).click();
      await waitHeld(page);
      await shot(page, '07a-not-now');
      await send(page, 'What are the service times?');
      await reply(page, 'Sunday services are at 10am');
      await sleep(AUTOFIX_DELAY_MS + 2_000);
      // the question changed no files: the failure still stands, still held
      expect(await notice(page).innerText()).toMatch(/Found a problem with the last change\./);
      expect(await notice(page).getByRole('button', { name: 'Fix it' }).count()).toBe(1);
      expect(await page.locator('aside').getByText('is fixing it').count()).toBe(0);
      await shot(page, '07b-still-held-after-a-question');
    });
  });

  it('CUJ 8: a failure that arrives while Halley is busy waits for the turn to end', async () => {
    await journey('CUJ 8 busy', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a volunteer link to the I\'m New page');
      await reply(page, 'Added a Volunteer link');
      await send(page, 'Very slowly, tell me the service times');
      await waitNotice(page, 'Halley will come back to it after this');
      // Halley is still working on the question; nothing was interrupted
      expect(await page.locator('aside').getByText('Stop', { exact: true }).count()).toBeGreaterThan(0);
      expect(await notice(page).getByRole('button').count()).toBe(0);
      await shot(page, '08a-failure-held-while-busy');
      await reply(page, 'Sunday services are at 10am');
      await waitNotice(page, /Halley will fix it in \d+s/);
      await shot(page, '08b-countdown-after-the-turn');
      expect(await page.locator('aside').getByText('is fixing it').count()).toBe(0);
    });
  });

  it('CUJ 9: a held failure is dropped when the busy turn itself changes the site', async () => {
    await journey('CUJ 9 stale failure', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a volunteer link to the I\'m New page');
      await reply(page, 'Added a Volunteer link');
      await send(page, 'Very slowly repair the link so it opens the events page');
      await waitNotice(page, 'Halley will come back to it after this');
      await shot(page, '09a-old-failure-while-new-edit-in-progress');
      await reply(page, 'Done. The Volunteer link now opens the Events page.');
      // the old failure never turns into a repair: the new state is checked, and it passes
      await waitNoNotice(page);
      expect(await page.locator('aside').getByText('is fixing it').count()).toBe(0);
      await shot(page, '09b-new-state-passed-no-repair');
    });
  });

  it('CUJ 10: an inline edit by the user during a failure re-checks; the problem is reported again, without a countdown', async () => {
    // a long countdown: entering Edit mode and saving an inline edit takes a few seconds
    await journey('CUJ 10 fixing a typo by hand', async ({ page }) => {
      await send(page, 'Add a volunteer link to the I\'m New page');
      await waitNotice(page, /Halley will fix it in \d+s/);
      await page.getByRole('button', { name: 'Edit this page', exact: true }).click();
      await waitForPreviewEditMode(page);
      const pEl = page.frameLocator('iframe').locator('p').first();
      await pEl.click();
      await expect.poll(() => pEl.getAttribute('contenteditable'), { timeout: 10_000 }).toBe('true');
      const patchSaved = await armPatchSaved(page);
      await pEl.evaluate((el) => {
        el.textContent = 'Join us every Sunday morning at 10am. All are welcome!';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await pEl.evaluate((el) => el.blur());
      await patchSaved();
      // the notice does not vanish: it shows the re-check
      await waitNotice(page, 'Checking the site');
      await shot(page, '10a-inline-edit-rechecking');
      await waitHeld(page);
      expect(await notice(page).getByRole('button', { name: 'Fix it' }).count()).toBe(1);
      expect(await notice(page).getByRole('button', { name: 'Not now' }).count()).toBe(0);
      await shot(page, '10b-reported-again-no-countdown');
      await sleep(5_000);
      expect(await page.locator('aside').getByText('is fixing it').count()).toBe(0);
    }, { autoFixDelayMs: 45_000 });
  });

  it('CUJ 11: Halley cannot fix it: two automatic attempts, then it stops and offers Try again', async () => {
    await journey('CUJ 11 gives up', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a stubborn volunteer link to the I\'m New page');
      await waitNotice(page, /Halley will fix it in \d+s/);
      const cards = page.locator('aside').getByText('Halley found a problem with the last change and is fixing it.');
      await expect.poll(() => cards.count(), { timeout: 60_000 }).toBe(1);
      await expect.poll(() => cards.count(), { timeout: 90_000 }).toBe(2);
      await waitNotice(page, "Halley couldn't fix a problem with the last change on its own", 90_000);
      await shot(page, '11a-gave-up');
      await sleep(AUTOFIX_DELAY_MS + 3_000);
      expect(await cards.count()).toBe(2); // no third automatic attempt
      await notice(page).getByRole('button', { name: 'Try again' }).click();
      await expect.poll(() => cards.count(), { timeout: 30_000 }).toBe(3);
      await shot(page, '11b-try-again');
    });
  }, 300_000);

  it('CUJ 12: a message sent during the fix is queued and answered after it', async () => {
    await journey('CUJ 12 message during fix', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a volunteer link for patient people to the I\'m New page');
      await waitNotice(page, /Halley will fix it in \d+s/);
      await notice(page).getByRole('button', { name: 'Fix it' }).click();
      await waitRepairStarted(page);
      await send(page, 'What are the service times?');
      await page.locator('[aria-label="Queued messages"]').waitFor({ timeout: 10_000 });
      await shot(page, '12a-message-queued-during-fix');
      await reply(page, 'Sorted. The new Volunteer link pointed to a page');
      await reply(page, 'Sunday services are at 10am');
      await waitNoNotice(page);
      const text = await page.locator('aside').innerText();
      expect(text.indexOf('Sorted. The new Volunteer link')).toBeLessThan(text.indexOf('Sunday services are at 10am'));
      await shot(page, '12b-fix-then-answer');
    });
  });

  it('CUJ 13: reloading the page mid-countdown restores the notice with the time that is left', async () => {
    await journey('CUJ 13 reload', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a volunteer link to the I\'m New page');
      await waitNotice(page, /Halley will fix it in \d+s/);
      await sleep(3_000);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitNotice(page, /Halley will fix it in \d+s/, 30_000);
      const left = Number((await notice(page).innerText()).match(/in (\d+)s/)?.[1]);
      expect(left).toBeLessThanOrEqual(AUTOFIX_DELAY_MS / 1000 - 3);
      await shot(page, '13a-countdown-restored-after-reload');
      await waitRepairStarted(page, AUTOFIX_DELAY_MS + 10_000);
    });
  });

  it('CUJ 14: the user closes the tab during the countdown; the fix still happens and is there on return', async () => {
    await journey('CUJ 14 closed tab', async ({ page, file }) => {
      await send(page, 'Add a volunteer link to the I\'m New page');
      await waitNotice(page, /Halley will fix it in \d+s/);
      const url = page.url();
      const source = await file('src/pages/im-new.astro');
      await shot(page, '14a-about-to-close-the-tab');
      const context = page.context();
      await page.close();
      // no browser is connected: the countdown and the fix run on the server
      await expect
        .poll(async () => (await fs.readFile(source, 'utf8')).includes("url('/events')"), { timeout: 90_000, interval: 1_000 })
        .toBe(true);
      const back = await context.newPage();
      await back.goto(url, { waitUntil: 'domcontentloaded' });
      await back.locator('aside').getByText('Sorted. The new Volunteer link pointed to a page').waitFor({ timeout: 60_000 });
      await back.locator('aside').getByText('Halley found a problem with the last change and is fixing it.').waitFor();
      await waitNoNotice(back);
      await shot(back, '14b-back-later-already-fixed');
    });
  });

  it('CUJ 15: the user stops the fix mid-way; the problem is still reported, not forgotten', async () => {
    await journey('CUJ 15 stop the fix', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a volunteer link for patient people to the I\'m New page');
      await waitNotice(page, /Halley will fix it in \d+s/);
      await notice(page).getByRole('button', { name: 'Fix it' }).click();
      await waitRepairStarted(page);
      await page.locator('aside').getByRole('button', { name: 'Stop' }).first().click();
      await waitNotice(page, /Found a problem with the last change/, 60_000);
      await shot(page, '15a-stopped-fix-problem-still-shown');
      expect(await notice(page).getByRole('button', { name: 'Fix it' }).count()).toBe(1);
    });
  });

  it('CUJ 16: publishing while a failure is outstanding is blocked by the same checks', async () => {
    await journey('CUJ 16 going live', async ({ page, file, purposes, stack }) => {
      await send(page, 'Add a volunteer link to the I\'m New page');
      await waitNotice(page, /Halley will fix it in \d+s/);
      await notice(page).getByRole('button', { name: 'Not now' }).click();
      await page.locator('header button', { hasText: /^Publish/ }).click();
      await page.click('button:has-text("Publish to Live Site")');
      await page.getByText(/checks failed|Built page links/i).first().waitFor({ timeout: 60_000 });
      await shot(page, '16a-publish-blocked');
      expect(stack.fakeGitHub.getPrCount()).toBe(0);
    });
  });

  it('CUJ 17: on a phone, the failure notice appears in the chat card with the same choices', async () => {
    await journey(
      'CUJ 17 phone',
      async ({ page }) => {
        const chat = page.locator('[role="dialog"][aria-label="Halley chat"]');
        await chat.waitFor({ state: 'visible', timeout: 10_000 });
        await chat.locator('textarea').fill('Add a volunteer link to the I\'m New page');
        await chat.locator('button[aria-label="Send message"]').click();
        await chat.locator('[aria-label="Site checks"]').filter({ hasText: /Halley will fix it in \d+s/ }).waitFor({ timeout: 60_000 });
        await shot(page, '17a-phone-failure-notice');
        await chat.locator('[aria-label="Site checks"]').getByRole('button', { name: 'Not now' }).click();
        await chat.locator('[aria-label="Site checks"]').filter({ hasText: 'Found a problem with the last change.' }).filter({ hasNotText: /Halley will/ }).waitFor();
        await shot(page, '17b-phone-held');
      },
      { mobile: true },
    );
  });

});

/** Path of a file in the draft's workspace (found through the control plane's data dir). */
async function sessionFile(stack: HalleyStack, pageUrl: string, rel: string): Promise<string> {
  const id = pageUrl.match(/[0-9a-f]{8}-[0-9a-f-]{27}/)?.[0];
  if (!id) throw new Error(`no session id in ${pageUrl}`);
  const dataDir = path.join(path.dirname(stack.repoDir), 'data');
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6 || found.length > 0) return;
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (e.name === id) {
        found.push(p);
        return;
      }
      await walk(p, depth + 1);
    }
  };
  await walk(dataDir, 0);
  if (found.length === 0) throw new Error(`workspace of session ${id} not found under ${dataDir}`);
  return path.join(found[0]!, 'workspace', rel);
}
