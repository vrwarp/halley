/**
 * Halley Help replay end to end (slice 6), in a real browser against a real stack and a fake GitHub:
 * a person with a planted name types planted words into Help (its agent, scripted here, reads them
 * back on its card), then hits a broken case (Halley's own call answering 502) and sends it from
 * Help → the issue in the fake GitHub carries the masked step strip, the admin path to the replay
 * and `help:replay-attached`, and nothing planted → an admin watches the replay (masked until Show
 * words, then the planted words are there) → the person watches their own short replay; someone
 * else can't → `pnpm repro --case` finds the bundle on the issue, writes a script with nothing
 * planted in it and runs it against Halley.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, startStack, type Browser, type FakeAnthropicRequest, type HalleyStack, type Page } from './e2e-harness.js';

const RUNNING = 'e2erun000000000000000000000000000000000c';
const PERSON = { email: 'thornreplay@thecrossing.website', name: 'Philippa Thornbury' };
const TYPED = 'Cornelius Wetherby wants the Harvest supper notice';
const PLANTED = ['philippa', 'thornbury', 'thornreplay', 'cornelius', 'wetherby', 'harvest supper'];

async function signInAs(page: Page, baseUrl: string, email: string, name: string): Promise<void> {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  const res = await page.request.post(`${baseUrl}/api/auth/dev-login`, { data: { email, name } });
  if (!res.ok()) throw new Error(`dev login answered ${res.status()}`);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('input[placeholder*="Easter service times"]');
}

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Help's agent, scripted: it reads the person's typed reply back on its card. */
function helpAgent(req: FakeAnthropicRequest): boolean {
  if (req.purpose !== 'help') return false;
  const typed = /"reply":"([^"]+)"/.exec(req.lastUserPrompt)?.[1];
  const line = typed ? `So: ${typed}. Shall I tell the developer?` : 'What went wrong?';
  req.reply([{ type: 'tool_use', id: `toolu_help_${Date.now()}`, name: 'show_card', input: { line, answers: [{ label: 'Tell the developer', do: { kind: 'send' } }] } }]);
  return true;
}

const planted = (text: string) => PLANTED.filter((p) => text.toLowerCase().includes(p));

describe('Halley Help replay (E2E)', () => {
  let browser: Browser;
  let stack: HalleyStack;
  let tmp: string;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    stack = await startStack('help-replay', { env: { HALLEY_BUILD_SHA: RUNNING }, anthropic: helpAgent });
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-repro-e2e-'));
  });

  afterAll(async () => {
    await browser?.close();
    await stack?.close();
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
  });

  it('broken case → replay for the admin and the person, masked strip on the issue, and the reproduction from the issue\'s bundle', async ({ expect }) => {
    const gh = stack.fakeGitHub.help;
    const ruthCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const tomCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: stack.baseUrl });
    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, baseURL: stack.baseUrl });
    try {
      // 1. Ruth (a planted name) types planted words into Help: they are on her screen, so in her replay
      const ruth = await ruthCtx.newPage();
      await signInAs(ruth, stack.baseUrl, PERSON.email, PERSON.name);
      await ruth.getByRole('button', { name: 'Account menu' }).click();
      await ruth.getByRole('menuitem', { name: 'Help', exact: true }).click();
      await ruth.getByText('What went wrong?').waitFor();
      await ruth.getByTestId('help-typed').fill(TYPED);
      await ruth.getByTestId('help-typed-send').click();
      await ruth.getByText(`So: ${TYPED}. Shall I tell the developer?`).waitFor();
      // Let the masked recording see the screen with the words on it
      await ruth.waitForTimeout(2_500);
      await ruth.getByTestId('help-close').click();
      await ruth.waitForTimeout(1_500);

      // 2. Halley's own call fails: the error card, Get help, Send (signed out here: Help asks plainly)
      await ruth.route('**/api/auth/me', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }));
      await ruth.reload();
      const card = ruth.getByTestId('load-error');
      await card.waitFor();
      const code = (await ruth.getByTestId('help-reference-code').textContent())!;
      const replaySent = ruth.waitForResponse((r) => r.url().includes(`/api/help/cases/${code}/replay`) && r.request().method() === 'POST');
      await card.getByRole('button', { name: 'Get help' }).click();
      await ruth.getByTestId('help-fallback').waitFor();
      await ruth.getByTestId('help-send').click();
      await ruth.getByTestId('help-sent-line').waitFor();
      expect((await replaySent).status()).toBe(200);
      await ruth.unroute('**/api/auth/me');

      // 3. The issue in the fake GitHub: masked step strip, the admin path, help:replay-attached, nothing planted
      const admin = await adminCtx.newPage();
      await signInAs(admin, stack.baseUrl, 'admin@thecrossing.website', 'Pastor Admin');
      const issueOf = () => [...gh.issues.values()].find((i) => i.body.includes(`halley-help case=${code} `));
      await until(() => Boolean(issueOf()), 'the issue to open');
      const issue = issueOf()!;
      await until(async () => {
        expect((await admin.request.post('/api/help/sync')).status()).toBe(200);
        return issue.labels.includes('help:replay-attached');
      }, 'help:replay-attached on the issue');
      expect(issue.body).toContain("### Steps (masked step strip; Help's own steps folded into one line)");
      expect(issue.body).toMatch(/^\d+\. (screen|tap|GET|POST|intent|error|network)/m);
      expect(issue.body).toContain(`/?view=help&case=${code}#replay`);
      expect(issue.body).toContain(`pnpm repro --case ${code}`);
      expect(planted(gh.outwardText())).toEqual([]);

      // 4. The admin watches it: masked until Show words; then Ruth's planted words are there
      const unmasked = (await (await admin.request.get(`/api/help/cases/${code}/replay`)).json()) as { layers: { a: { state: string }; b: { state: string } }; steps: unknown[] };
      expect(unmasked.layers.a.state).toBe('present');
      expect(unmasked.layers.b.state).toBe('present');
      expect(JSON.stringify(unmasked)).toContain(TYPED);
      expect(planted(JSON.stringify(await (await admin.request.get(`/api/help/cases/${code}/replay?masked=1`)).json()))).toEqual([]);
      await admin.goto(`${stack.baseUrl}/?view=help&case=${code}#replay`, { waitUntil: 'networkidle' });
      const view = admin.getByTestId('replay');
      await view.waitFor();
      expect(await admin.getByTestId('replay-layers').textContent()).toContain('Rebuilt screens:');
      expect(await admin.getByTestId('replay-state').count()).toBe(1);
      expect(planted((await view.textContent()) ?? '').filter((p) => p === 'cornelius')).toEqual([]);
      await admin.getByTestId('replay-show-words').click();
      let sawWords = false;
      for (let i = 0; i < 60 && !sawWords; i++) {
        const frame = admin.getByTestId('replay-frame');
        const frameText = (await frame.count()) > 0 ? ((await frame.textContent()) ?? '') : '';
        if (frameText.includes('Cornelius Wetherby')) sawWords = true;
        else if (await admin.getByTestId('replay-prev').isDisabled()) break;
        else await admin.getByTestId('replay-prev').click();
      }
      expect(sawWords).toBe(true);

      // 5. Ruth watches her own (a short storyboard, a big arrow at the failure); Tom (someone else) can't
      expect((await ruth.request.get(`/api/help/cases/${code}/replay`)).status()).toBe(200);
      await ruth.goto(`${stack.baseUrl}/?view=help&case=${code}`, { waitUntil: 'networkidle' });
      const own = ruth.getByTestId('help-replay');
      await own.getByTestId('replay-storyboard').waitFor();
      expect(await own.getByTestId('replay-failure-arrow').count()).toBe(1);
      expect(await own.textContent()).toContain('This is where Halley stopped. Not you.');
      // It fits the screen: no sideways scroll in the person's own replay
      expect(await own.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await ruth.getByTestId('help-replay-toggle').click();
      await ruth.getByTestId('replay-scrubber').waitFor();
      // Tom is a volunteer (a contributor), not Ruth and not the office
      expect((await admin.request.post('/api/admin/allowlist', { data: { kind: 'domain', value: 'volunteers.example', role: 'contributor' } })).status()).toBe(201);
      const tom = await tomCtx.newPage();
      expect((await tom.request.post(`${stack.baseUrl}/api/auth/dev-login`, { data: { email: 'tom@volunteers.example', name: 'Tom Bramble' } })).ok()).toBe(true);
      expect(((await (await tom.request.get('/api/auth/me')).json()) as { user: { role: string } }).user.role).toBe('contributor');
      expect((await tom.request.get(`/api/help/cases/${code}/replay`)).status()).toBe(404);

      // 6. The developer runs the reproduction from the issue's bundle against Halley. Changed by design
      // (fix round 1): it must fail before (here, the recorded failure replayed) and pass after
      const out = path.join(tmp, 'out');
      const runRepro = (args: string[]) =>
        new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
          execFile(process.execPath, ['repro/repro.mjs', '--case', code, '--base', stack.baseUrl, '--out', out, '--email', 'developer@thecrossing.website', ...args], { env: { ...process.env, GITHUB_TOKEN: 'e2e-token' }, timeout: 120_000 }, (err, stdout, stderr) =>
            resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr }),
          );
        });
      const repro = await runRepro(['--github-api', stack.fakeGitHub.url, '--repo', 'vrwarp/halley', '--commit', 'abcdef0123456789']);
      expect(planted(repro.stderr)).toEqual([]);
      // Changed by design (fix round 5): the ticks print only when they are the answer (exit 0)
      expect(repro.stdout).not.toContain('failed before ✓ · passes after ✓');
      expect(repro.stdout).toContain('Simulated from the recording (not run)');
      // Changed by design (fix round 3): this failure came from in front of Halley (the browser's 502, no
      // server line), so passing now proves no code fix
      expect(repro.stdout).toContain("Not proof: it came from in front of Halley, so this doesn't show a code fix.");
      expect(repro.code).toBe(6);
      const script = await fs.readFile(path.join(out, `case-${code}.mjs`), 'utf8');
      expect(script).toContain('export const STEPS');
      // The reproduction replays the person's steps, not their steps inside Help
      expect(script).not.toMatch(/"label": "help-/);
      // Nothing the gate would block: no planted name, address or typed words in the script or its output
      expect(planted(script)).toEqual([]);
      expect(planted(repro.stdout)).toEqual([]);
      // Nothing is posted on the issue
      expect(issue.comments).toEqual([]);

      // A run that never sees it fail says "couldn't reproduce", never "passes"
      const tamperedBundle = path.join(tmp, `case-${code}-tampered.json`);
      const bundle = JSON.parse(/```json\n([\s\S]+?)\n```/.exec(issue.body)![1]!) as { reproduction: { failing: { route: string } } };
      bundle.reproduction.failing.route = '/api/never/called';
      await fs.writeFile(tamperedBundle, JSON.stringify(bundle));
      const never = await runRepro(['--bundle', tamperedBundle]);
      expect(never.stdout).toMatch(/Couldn't reproduce/);
      expect(never.stdout).not.toContain('passes after ✓');
      expect(never.code).toBe(4);

      expect(planted(gh.outwardText())).toEqual([]);
    } finally {
      await ruthCtx.close();
      await tomCtx.close();
      await adminCtx.close();
    }
  });
});
