/**
 * An emailed request end to end, in a real browser against a real stack (mail comes from a folder):
 * the email arrives, Halley makes the change and takes the before/after pictures, then sends its email.
 * "Review and publish" in it opens the publish window on the draft, which has gone to sleep meanwhile,
 * with those pictures already there. People who can't publish the draft just get the draft.
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { parseMail } from '../packages/control-plane/src/email/mime.js';
import { chromium, signIn, startStack, type Browser, type FakeAnthropicRequest, type HalleyStack } from './e2e-harness.js';

// `sed -i.bak`: a bare -i means something else to macOS's sed
function agent(req: FakeAnthropicRequest): boolean {
  if (!req.lower.includes('change the welcome')) return false;
  req.reply(
    req.isToolResult
      ? [{ type: 'text', text: 'The welcome line is changed.' }]
      : [{ type: 'tool_use', id: `toolu_${Date.now()}`, name: 'bash', input: { command: "sed -i.bak 's/Welcome to </Welcome all to </' src/pages/index.astro && rm src/pages/index.astro.bak" } }],
  );
  return true;
}

describe('Publish link in emails (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;
  let live: http.Server;
  let mail: string;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    live = http.createServer((_req, res) => res.setHeader('Content-Type', 'text/html').end('<title>Home</title><h1>Welcome to our community</h1>'));
    await new Promise<void>((resolve) => live.listen(0, '127.0.0.1', resolve));
    mail = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-e2e-mail-'));
    stack = await startStack('publish-link', {
      anthropic: agent,
      env: { HALLEY_MAIL_FIXTURES_DIR: mail, HALLEY_LIVE_SITE_URL: `http://127.0.0.1:${(live.address() as { port: number }).port}` },
    });
  });

  afterAll(async () => {
    await browser?.close();
    await stack?.close();
    live?.close();
    if (mail) await fs.rm(mail, { recursive: true, force: true });
  });

  it('opens the publish window with its pictures ready for whoever can publish, even when the draft was asleep', async ({ expect }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' });
    const other = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    try {
      const page = await context.newPage();
      await signIn(page, stack.baseUrl, 'admin@thecrossing.website');
      const api = `${stack.baseUrl}/api/admin`;
      const tenantId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
      const set = await context.request.put(`${api}/email/settings`, {
        data: { mode: 'on', mailbox: 'halley@thecrossing.website', internalDomains: ['thecrossing.website'], tenantId, webhookEnabled: false },
      });
      expect(set.ok(), await set.text()).toBe(true);
      await fs.mkdir(path.join(mail, 'inbox'), { recursive: true });
      await fs.writeFile(
        path.join(mail, 'inbox', '1.eml'),
        [
          'From: admin@thecrossing.website',
          'To: halley@thecrossing.website',
          'Subject: Welcome line',
          'Message-ID: <w1@thecrossing.website>',
          'X-MS-Exchange-Organization-AuthAs: Internal',
          `X-MS-Exchange-CrossTenant-Id: ${tenantId}`,
          'Content-Type: text/plain; charset=utf-8',
          '',
          'Please change the welcome line',
        ].join('\r\n'),
      );
      await context.request.post(`${api}/email/poll`);
      const outbox = path.join(mail, 'outbox');
      // Halley's answer, by its subject: after the digest hour (13:00 UTC) the daily digest is in the outbox too
      const answerFile = async (): Promise<string | null> => {
        for (const name of await fs.readdir(outbox).catch(() => [])) {
          const file = path.join(outbox, name);
          if (parseMail(await fs.readFile(file)).subject === 'Re: Welcome line') return file;
        }
        return null;
      };
      await expect.poll(async () => (await answerFile()) !== null, { timeout: 150_000, interval: 500 }).toBe(true);
      const sentFile = (await answerFile())!;
      const sent = parseMail(await fs.readFile(sentFile));
      expect(sent.subject).toBe('Re: Welcome line');
      // The card: a small picture of the change, inside the email itself
      expect(sent.text).toContain('Welcome line · Not live yet');
      const picture = sent.attachments.find((a) => a.contentId && sent.html!.includes(`cid:${a.contentId}`))!;
      expect(picture.contentType).toBe('image/jpeg');
      expect(picture.data.subarray(0, 2).toString('hex')).toBe('ffd8');
      const size = await page.evaluate(async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        return [img.width, img.height];
      }, `data:image/jpeg;base64,${picture.data.toString('base64')}`);
      expect(size).toEqual([390, 390]); // the phone version, so its words can be read
      if (process.env.HALLEY_E2E_KEEP) await fs.copyFile(sentFile, process.env.HALLEY_E2E_KEEP);
      const id = /Review and publish: \S*\/\?session=([^&\s]+)&publish=1/.exec(sent.text)![1]!;
      await page.goto('about:blank');
      expect((await context.request.post(`${api}/sessions/${id}/sleep`)).ok()).toBe(true);

      const shot = page.waitForResponse((r) => r.url().includes('/review/screenshot') && r.status() === 200, { timeout: 90_000 });
      await page.goto(`${stack.baseUrl}/?session=${id}&publish=1`);
      await page.getByRole('heading', { name: 'Review & publish changes' }).waitFor({ timeout: 30_000 });
      const publish = page.getByRole('button', { name: 'Publish to live site' });
      await expect.poll(() => publish.isEnabled(), { timeout: 90_000 }).toBe(true);
      // The pictures taken before the email went out, not new ones
      const { page: pictures } = (await (await shot).json()) as { page: { shots: { desktop: Record<string, string> } } };
      expect(pictures.shots.desktop.draftScreenshotDataUrl).toContain('/ready-snapshot/files/');
      expect(pictures.shots.desktop.liveScreenshotDataUrl).toContain('/ready-snapshot/files/');
      await page.locator('img[src^="blob:"]').first().waitFor();
      // The link opens it once: not again on a reload
      expect(page.url()).not.toContain('publish=1');
      await page.getByRole('button', { name: 'Close', exact: true }).first().click();
      await page.waitForTimeout(500); // closing also steps back in history
      await page.reload();
      await page.frameLocator('iframe').locator('h1:has-text("Welcome all to")').waitFor({ timeout: 60_000 });
      expect(await page.getByRole('heading', { name: 'Review & publish changes' }).count()).toBe(0);

      const guest = await other.newPage();
      await signIn(guest, stack.baseUrl, 'someone@thecrossing.website');
      await guest.goto(`${stack.baseUrl}/?session=${id}&publish=1`);
      await guest.getByText('Copy to my drafts').waitFor({ timeout: 30_000 });
      expect(await guest.getByRole('heading', { name: 'Review & publish changes' }).count()).toBe(0);
    } finally {
      await other.close();
      await context.close();
    }
  }, 240_000);
});
