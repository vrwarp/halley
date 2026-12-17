/**
 * Halley Help, the owner's round-2 decisions in the person's own screens, end to end in a real
 * browser against a real stack: a failure only pulses (27); the short undo after "Didn't work" (28);
 * "Ask Joy now" at any hour goes to Joy (35; no hours, 51); the person's replay is the storyboard with
 * the full replay one tap away (36); "Restart my draft" waits for the preview restart (37); on a
 * phone the quick card comes first (38); "Try it while I watch" right away (39); the status line (40);
 * the ticket stub (41); and the Help tab tucking away over content (a fix round 1 leftover).
 */
import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, signIn, startStack, type Browser, type HalleyStack, type Page } from './e2e-harness.js';

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const caseStatus = async (page: Page, code: string) => (await page.request.get(`/api/help/cases/${code}`)).status();

describe.concurrent('Halley Help, round 2 decisions (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    stack = await startStack('help-round2');
  });

  afterAll(async () => {
    await browser?.close();
    await stack?.close();
  });

  it('27: a failure the person just caused only pulses the Help button; nothing opens by itself', async ({ expect }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const page = await ctx.newPage();
    try {
      await signIn(page, stack.baseUrl, 'pulse@thecrossing.website');
      // Fix round 1 leftover: the Help tab tucks away while it sits over the page's content, and is still one tap away
      await page.evaluate(() => {
        const b = document.createElement('button');
        b.id = 'under-the-tab';
        b.textContent = 'Something on the page';
        b.style.cssText = 'position:fixed;left:0;top:55dvh;width:320px;height:20dvh;z-index:1';
        document.body.appendChild(b);
      });
      await expect.poll(() => page.getByTestId('help-button').getAttribute('data-tucked'), { timeout: 10_000 }).toBe('true');
      expect(await page.getByTestId('help-button').getAttribute('aria-label')).toBe('Help');
      expect(await page.getByTestId('help-button').locator('span[aria-hidden]').isVisible()).toBe(true);
      // Tucked (small, nothing pulsing), it still opens Help with one tap (the tap is never lost while it grows back)
      await page.getByTestId('help-button').click();
      await page.getByTestId('help-sheet').waitFor();
      await page.getByTestId('help-close').click();
      await page.evaluate(() => document.getElementById('under-the-tab')?.remove());
      await expect.poll(() => page.getByTestId('help-button').getAttribute('data-tucked'), { timeout: 10_000 }).toBeNull();
      await page.route('**/api/sessions', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }) : r.continue()));
      await page.fill('input[placeholder*="Easter service times"]', 'Pulse only');
      const failed = page.waitForResponse((r) => r.url().endsWith('/api/sessions') && r.request().method() === 'POST');
      await page.click('button:has-text("New edit")');
      expect((await failed).status()).toBe(502);
      await expect.poll(() => page.getByTestId('help-button').getAttribute('data-help-pulse')).toBe('failure');
      await page.waitForTimeout(1_000);
      expect(await page.getByTestId('help-sheet').count()).toBe(0);
    } finally {
      await ctx.close();
    }
  });

  it('28, 37, 39, 40: in the editor: the status line, the undo after "Didn\'t work", the preview restart before the draft\'s, and "Try it while I watch" right away', async ({ expect }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const page = await ctx.newPage();
    try {
      await signIn(page, stack.baseUrl, 'undo@thecrossing.website');
      await page.fill('input[placeholder*="Easter service times"]', 'Round two');
      await page.click('button:has-text("New edit")');
      await page.waitForSelector('iframe', { timeout: 60_000 });
      const pill = page.getByTestId('didnt-work-assistant');
      await pill.waitFor({ timeout: 60_000 });

      // 28: a mis-tap: Undo within the few seconds, and nothing is filed or sent
      await pill.click();
      const undo = page.getByTestId('help-undo');
      await undo.waitFor();
      expect(await undo.textContent()).toMatch(/Sending to .+ in \d+ s\./);
      // Fix round 3 (theme A): while the undo counts down, nothing on screen says it went
      // Fix round 4: the countdown is said once, in the bar with Undo
      expect(await page.getByTestId('help-status').textContent()).toBe('');
      expect(await page.getByTestId('help-sheet').textContent()).not.toMatch(/I've told|✓ ?Sent|Sent to |Told /);
      const code = (await page.getByTestId('help-sheet-code').textContent())!;
      await page.getByTestId('help-undo-button').click();
      expect(await page.getByTestId('help-withdrawn').textContent()).toContain('Taken back. Nothing was sent.');
      // After Undo the status line never says "Sent" (fix round 3)
      expect(await page.getByTestId('help-status').textContent()).toBe('Taken back: nothing was sent');
      await page.waitForTimeout(1_500);
      expect(await caseStatus(page, code)).toBe(404);
      await page.getByTestId('help-withdrawn-done').click();
      // Only a quiet note stays, on the Help board
      const admin = await adminCtx.newPage();
      await signIn(admin, stack.baseUrl, 'admin@thecrossing.website');
      await admin.goto(`${stack.baseUrl}/?view=help-admin`, { waitUntil: 'networkidle' });
      await expect.poll(async () => (await admin.getByTestId('help-stuck-notes').textContent()) ?? '').toContain('tapped “That didn’t work”, then took it back');

      // Not taken back: it goes after the undo
      await pill.click();
      await page.getByTestId('help-undo').waitFor();
      const second = (await page.getByTestId('help-sheet-code').textContent())!;
      await until(async () => (await caseStatus(page, second)) === 200, 'the report to go after the undo', 20_000);
      expect(await page.getByTestId('help-undo').count()).toBe(0);
      // 40: once it went, the status line says who has it and what about
      await expect.poll(async () => (await page.getByTestId('help-status').textContent()) ?? '').toMatch(/^Told .+ about the assistant$/);
      await page.getByTestId('help-close').click();

      // 37 and 39: the preview's problem: the preview restart first, "Try it while I watch" offered at once
      await page.getByTestId('help-button').click();
      const first = page.getByTestId('help-card');
      await first.waitFor();
      if ((await first.getAttribute('data-card')) === 'goal_guess') {
        await page.getByTestId('help-answer-something_else').click();
        await page.getByTestId('help-answer-goal.change_words').click();
        await page.getByTestId('help-answer-in_the_way').click();
      } else {
        await page.getByTestId('help-answer-edit').click();
      }
      await page.getByTestId('help-answer-preview').click();
      await page.getByTestId('help-answer-try').click();
      await page.getByTestId('help-answer-repair.restart_preview').waitFor();
      expect(await page.getByTestId('help-answer-watch').textContent()).toBe('Try it while I watch');
      expect(await page.getByTestId('help-answer-repair.restart_workspace').count()).toBe(0);
      expect(await page.getByTestId('help-answer-more_tries').count()).toBe(0);
      expect(await page.getByTestId('help-status').textContent()).toBe("Trying: your draft's preview");
      await page.getByTestId('help-answer-watch').click();
      // 39: now, or next time, as equal choices
      expect(await page.getByTestId('help-answer-watch_now').textContent()).toBe("Yes, I'll try it now");
      expect(await page.getByTestId('help-answer-watch_later').textContent()).toBe('Next time');

      // Fix round 7: past the offer: the person accepts, tries while Help watches, and the watch ends with what it saw
      await page.getByTestId('help-answer-watch_now').click();
      const strip = page.getByTestId('help-watch');
      await strip.waitFor();
      expect(await strip.textContent()).toMatch(/I'm watching · [12]:\d{2} left/);
      expect(await strip.textContent()).toContain('Try it now, the same way as before.');
      const watched = (await page.getByTestId('help-sheet-code').count()) > 0 ? (await page.getByTestId('help-sheet-code').textContent())! : null;
      const watchCode = watched ?? (await (async () => {
        const mine = ((await (await page.request.get('/api/help/cases')).json()) as { cases: Array<{ code: string }> }).cases;
        return mine[0]!.code;
      })());
      // The server knows it is watching this device's requests
      const detail = async () => ((await (await page.request.get(`/api/help/cases/${watchCode}`)).json()) as { case: { watch: { state: string; prefix: string | null } | null } }).case.watch;
      await expect.poll(async () => (await detail())?.state).toBe('running');
      // The try: the person presses Publish again; Help says what it saw, in Halley's words
      await page.locator('[data-help-id="editor.publish"]:visible').first().click();
      await expect.poll(async () => (await strip.textContent()) ?? '').toContain('You tapped Publish…');
      // The developer's live view gets this device's request lines while it watches
      const live = async () => ((await (await admin.request.get(`/api/help/cases/${watchCode}/live`)).json()) as { watching: boolean; lines: Array<{ requestId: string }> });
      await expect.poll(async () => (await live()).lines.length).toBeGreaterThan(0);
      expect((await live()).watching).toBe(true);
      const prefix = (await detail())!.prefix!;
      expect((await live()).lines.every((l) => l.requestId.startsWith(prefix))).toBe(true);
      await page.keyboard.press('Escape');
      // The try went through, and the strip said so
      await expect.poll(async () => (await strip.textContent()) ?? '').toContain('That went through.');
      // "That's it": the watch ends, the server is told what it saw, and Help finishes like a working repair (decision 94)
      await page.getByTestId('help-watch-done').click();
      await expect.poll(() => strip.count()).toBe(0);
      await expect.poll(async () => (await detail())?.state).toBe('done');
      await page.getByTestId('help-sheet').waitFor();
      expect(await page.getByTestId('help-sheet-code').textContent()).toBe(watchCode);
      expect(await page.getByTestId('help-card').getAttribute('data-card')).toBe('watch_worked');
      expect(await page.getByTestId('help-card-line').textContent()).toBe("That went through while I watched. I'll let the developer know anyway.");
      expect(await page.getByTestId('help-answer-carry_on').textContent()).toBe('Carry on');
      expect(await page.getByTestId('help-answer-send').count()).toBe(0);
      // The watched try is in the one "Tried:" line the helper reads, and Sam's view says what it saw
      const card = (await (await admin.request.get(`/api/help/cases/${watchCode}/card`)).json()) as { caseId: string; tenSeconds: string };
      expect(card.tenSeconds).toMatch(/Tried: .*try it while I watch — it went through/);
      await admin.goto(`${stack.baseUrl}/?view=help&case=${card.caseId}`, { waitUntil: 'networkidle' });
      await expect.poll(async () => (await admin.getByTestId('help-watch-live').textContent()) ?? '').toContain('Watched: it went through.');
      await page.getByTestId('help-answer-carry_on').click();
      await expect.poll(() => page.getByTestId('help-sheet').count()).toBe(0);
    } finally {
      await ctx.close();
      await adminCtx.close();
    }
  });

  it('35 and 41: "Ask Joy now" at night still goes to Joy (decision 51: no hours said); the ticket stub in My help', async ({ expect }) => {
    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const ruthCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    try {
      const admin = await adminCtx.newPage();
      await signIn(admin, stack.baseUrl, 'admin@thecrossing.website');
      const put = await admin.request.put('/api/help/settings', { data: { helpDailyCapUsd: 0.5, developerName: null, contacts: [{ name: 'Joy', how: 'Church office', email: null }] } });
      expect(put.status()).toBe(200);
      const ruth = await ruthCtx.newPage();
      // A Wednesday, just before midnight, on Ruth's own clock
      await ruth.clock.setFixedTime(new Date(2026, 11, 16, 23, 40));
      await signIn(ruth, stack.baseUrl, 'ruth-night@thecrossing.website');
      await ruth.locator('[data-help-id="dashboard.title"]').click();
      await ruth.getByTestId('help-button').click();
      await ruth.getByTestId('help-answer-goal.start_draft').click();
      await ruth.getByTestId('help-answer-ask_person').click();
      // Changed by design (decision 51): no hours are kept or said; it still goes to Joy
      await ruth.getByText("It's on Joy's Help board.").waitFor();
      expect(await ruth.getByText(/isn't in just now|from 9:00/).count()).toBe(0);
      const code = (await ruth.getByTestId('help-sheet-code').textContent())!;
      // It went to Joy all the same
      const asked = async () => ((await (await admin.request.get(`/api/help/cases/${code}`)).json()) as { case?: { askedPerson?: { name: string } | null } }).case?.askedPerson?.name;
      await expect.poll(asked).toBe('Joy');
      await ruth.getByTestId('help-close').click();
      // 41: the ticket stub with the code in My help, read out as "Your reference code"
      await ruth.goto(`${stack.baseUrl}/?view=help`, { waitUntil: 'networkidle' });
      const stub = ruth.getByTestId('help-case-stub').first();
      await stub.waitFor();
      expect(await stub.getAttribute('aria-label')).toMatch(/^Your reference code: H L P, /);
      expect(await ruth.getByTestId('help-case-code').first().textContent()).toBe(code);
    } finally {
      await adminCtx.close();
      await ruthCtx.close();
    }
  });

  it('36 and 38: on a phone, the quick card first after an error (the full walk on request); the person\'s replay is the storyboard, the full replay one tap away', async ({ expect }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: stack.baseUrl });
    const page = await ctx.newPage();
    try {
      await signIn(page, stack.baseUrl, 'phone-quick@thecrossing.website');
      await page.route('**/api/auth/me', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }));
      await page.reload();
      const card = page.getByTestId('load-error');
      await card.waitFor();
      const code = (await page.getByTestId('help-reference-code').textContent())!;
      await page.unroute('**/api/auth/me');
      await card.getByRole('button', { name: 'Get help' }).click();
      const first = page.getByTestId('help-card');
      await first.waitFor();
      expect(await first.getAttribute('data-card')).toBe('short');
      expect(await page.getByTestId('help-card-line').textContent()).toBe("That didn't work. I've told the developer.");
      await page.getByTestId('help-answer-walk').click();
      await expect.poll(() => first.getAttribute('data-card')).not.toBe('short');
      await page.getByTestId('help-close').click();
      await until(async () => (await caseStatus(page, code)) === 200, 'the case to be filed');
      // Fix round 3 (theme E): one 502 while Halley answered is an ordinary broken case, not an outage
      expect(((await (await page.request.get(`/api/help/cases/${code}`)).json()) as { case: { moment: string } }).case.moment).toBe('broken');
      // 36: the person's own case: the storyboard with "where Halley stopped", the full replay a tap away
      await page.goto(`${stack.baseUrl}/?view=help&case=${code}#replay`, { waitUntil: 'networkidle' });
      const replay = page.getByTestId('help-replay');
      await replay.waitFor();
      await page.getByTestId('replay-storyboard').waitFor();
      expect(await page.getByTestId('replay-scrubber').count()).toBe(0);
      expect(await page.getByTestId('help-replay-toggle').textContent()).toBe('See the full replay');
      await page.getByTestId('help-replay-toggle').click();
      await page.getByTestId('replay-scrubber').waitFor();
      // Owner's answer (fix round 3): the person's version (no clock times, codes or Help's internal
      // names), and it fits the phone's width
      expect(await page.getByTestId('replay').getAttribute('data-person')).toBe('true');
      const shown = (await page.getByTestId('replay').textContent()) ?? '';
      expect(shown).not.toMatch(/\d\d:\d\d:\d\d|502|Step \d+ of|answer what now|help known toggle/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    } finally {
      await ctx.close();
    }
  });
});
