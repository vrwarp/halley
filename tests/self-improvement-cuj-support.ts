/**
 * Support for the self-improvement walkthrough (`self-improvement-cuj.e2e.test.ts`): the people of
 * the story, the reports they file and what the scripted model makes of each, helpers that act in
 * a real browser, and the screenshots with their manifest.
 *
 * Nothing here answers for Halley: every page talks to the real control plane of the stack. The
 * only stand-ins are the ones of the other self-improvement suites (the scripted model, the fake
 * GitHub, mail written to disk).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { BrowserContext, Locator } from 'playwright';
import type { Browser, FakeAnthropicBlock, FakeAnthropicHandler, FakeAnthropicRequest, HalleyStack, Page } from './e2e-harness.js';
import { Client, selfImprovementModel, waitFor, type ModelLog } from './self-improvement-support.js';

// ---------------------------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------------------------

export const ADMIN = { email: 'admin@thecrossing.website', name: 'Avery Admin' };
/** The person who looks after Halley: reviews and merges the developer's pull requests. */
export const MAINTAINER = { email: 'morgan@thecrossing.website', name: 'Morgan Maintainer' };
export const EDITOR = { email: 'erin@thecrossing.website', name: 'Erin Editor' };
/** An editor who stays on the normal version. */
export const EDITOR_NORMAL = { email: 'sam@thecrossing.website', name: 'Sam Steward' };
export const CONTRIBUTOR = { email: 'noor@example.org', name: 'Noor Contributor' };
export const VOLUNTEER = { email: 'walt@example.org', name: 'Walt Volunteer' };
export const VOLUNTEER_A = { email: 'vera@example.org', name: 'Vera Volunteer' };
export const VOLUNTEER_B = { email: 'vic@example.org', name: 'Vic Volunteer' };

export const DESKTOP = { width: 1280, height: 800 };
export const PHONE = { width: 390, height: 844 };

// ---------------------------------------------------------------------------------------------
// The reports of the walkthrough, and what the scripted developer does with each
// ---------------------------------------------------------------------------------------------

/** The line the change of the `typing` report puts on the screen. */
export const TYPING_HINT_TEXT = 'Tip: click any words in the preview to change them.';
export const TYPING_HINT_SELECTOR = '#halley-typing-hint';
/** The line the change of the `night` report puts on the screen. */
export const SAVED_NOTE_TEXT = 'Your work is kept as you go.';
export const SAVED_NOTE_SELECTOR = '#halley-saved-note';

const TYPING_HINT_SOURCE = `/** A short tip that the words in the preview can be changed in place. */
export const TYPING_HINT_TEXT = '${TYPING_HINT_TEXT}';

export function mountTypingHint(doc: Document = document): HTMLElement {
  const existing = doc.getElementById('halley-typing-hint');
  if (existing) return existing;
  const hint = doc.createElement('div');
  hint.id = 'halley-typing-hint';
  hint.textContent = TYPING_HINT_TEXT;
  hint.style.cssText =
    'position:fixed;left:8px;bottom:8px;z-index:5;padding:2px 8px;border-radius:6px;font:12px system-ui;background:#dcfce7;color:#14532d;pointer-events:none';
  doc.body.appendChild(hint);
  return hint;
}
`;

const TYPING_HINT_TEST_SOURCE = `// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { mountTypingHint, TYPING_HINT_TEXT } from './typing-hint.js';

describe('mountTypingHint', () => {
  it('adds the tip once', () => {
    document.body.innerHTML = '';
    const first = mountTypingHint();
    expect(mountTypingHint()).toBe(first);
    expect(document.querySelectorAll('#halley-typing-hint')).toHaveLength(1);
    expect(first.textContent).toBe(TYPING_HINT_TEXT);
  });
});
`;

/** Added at the end of main.tsx (the `night` change adds its line at the top of the same file). */
const TYPING_HINT_MAIN = `printf '%s\\n' "import { mountTypingHint } from './lib/typing-hint.js';" "" "mountTypingHint();" >> packages/web/src/main.tsx`;

const SAVED_NOTE_SOURCE = `/** Says that nothing typed is lost. Mounts itself when the app starts. */
export const SAVED_NOTE_TEXT = '${SAVED_NOTE_TEXT}';

function mountSavedNote(): void {
  if (typeof document === 'undefined' || document.getElementById('halley-saved-note')) return;
  const note = document.createElement('div');
  note.id = 'halley-saved-note';
  note.textContent = SAVED_NOTE_TEXT;
  note.style.cssText =
    'position:fixed;left:8px;bottom:36px;z-index:5;padding:2px 8px;border-radius:6px;font:12px system-ui;background:#e0f2fe;color:#0c4a6e;pointer-events:none';
  document.body.appendChild(note);
}

mountSavedNote();
`;
const SAVED_NOTE_MAIN = `sed -i "1i import './lib/saved-note.js';" packages/web/src/main.tsx`;

const lib = (name: string, source: string): FakeAnthropicBlock => tool('write', { path: `packages/web/src/lib/${name}.ts`, content: source });

interface Script {
  kind: 'bug' | 'feature';
  title: string;
  body: string;
  /** What the scripted triage answers (default: ready). */
  triage?: 'ready' | 'site_content' | 'contradicts';
  /** The developer asks this before it does anything; it goes on once the thread holds its question. */
  question?: string;
  tools?: FakeAnthropicBlock[];
  /** COMMIT, PROBLEM, SUMMARY of the developer's last message. */
  final?: [string, string, string];
  /** What a correction does (a rework the maintainer asked for). */
  repairTools?: FakeAnthropicBlock[];
}

let toolSeq = 0;
function tool(name: string, input: Record<string, unknown>): FakeAnthropicBlock {
  return { type: 'tool_use', id: `toolu_cuj_${name}_${++toolSeq}`, name, input };
}
const finalMessage = (status: string, commit: string, problem: string, summary: string): FakeAnthropicBlock[] => [
  { type: 'text', text: [`STATUS: ${status}`, `COMMIT: ${commit}`, `PROBLEM: ${problem}`, `SUMMARY: ${summary}`].join('\n') },
];

/**
 * Reports of the walkthrough. Their words must not reappear in what the developer writes (the
 * privacy scan holds a change back when five words in a row match the report).
 */
export const CUJ_REPORTS = {
  typing: {
    kind: 'bug',
    title: 'I cannot tell which words I can change',
    body: 'In the editor I wanted to fix a typo in the page on the right. I clicked around and nothing told me whether typing there was possible. It cost me ten minutes.',
    tools: [lib('typing-hint', TYPING_HINT_SOURCE), lib('typing-hint.test', TYPING_HINT_TEST_SOURCE), tool('bash', { command: TYPING_HINT_MAIN })],
    final: ['Show a tip about editing in the preview', 'Nothing said that preview text is editable.', 'A short tip at the bottom of the screen now says that words in the preview can be clicked and changed.'],
  },
  night: {
    kind: 'bug',
    title: 'Not sure my late edits were kept',
    body: 'I was fixing the bulletin on my phone after the kids went to bed. Nothing on the screen said whether what I typed had been stored, so I did it twice.',
    tools: [lib('saved-note', SAVED_NOTE_SOURCE), tool('bash', { command: SAVED_NOTE_MAIN })],
    final: ['Say that work is kept', 'The screen gave no sign that edits are stored.', 'A small line on the screen now says that your work is kept as you go.'],
  },
  sorting: {
    kind: 'feature',
    title: 'Put my drafts in a better order',
    body: 'The list of drafts on the first screen jumps around. I would like it arranged so I find things quickly.',
    question: 'Which would help you more: the draft you opened last at the top, or the newest draft at the top?',
    tools: [
      lib(
        'draft-order',
        `export function byLastOpened<T extends { openedAt: number }>(drafts: readonly T[]): T[] {\n  return [...drafts].sort((a, b) => b.openedAt - a.openedAt);\n}\n`,
      ),
    ],
    final: ['Order drafts by last opened', 'The order of the draft list was hard to follow.', 'Drafts can now be ordered so the one opened last comes first.'],
  },
  dates: {
    kind: 'feature',
    title: 'Dates are hard to read',
    body: 'The dates next to each draft look like computer codes to me. Could they be written the way people say them?',
    question: 'Would you like the weekday included, as in "Sunday 4 October"?',
    tools: [
      lib(
        'date-words',
        `export function dateInWords(d: Date): string {\n  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });\n}\n`,
      ),
    ],
    final: ['Write dates in words', 'Dates were shown in a technical form.', 'Dates can now be written out in words, with the weekday.'],
  },
  larger: {
    kind: 'feature',
    title: 'Chat letters are too small for me',
    body: 'I read the assistant messages without my glasses most days. Bigger letters in the conversation would help a lot.',
    tools: [lib('chat-text-size', `export const CHAT_TEXT_SIZES = ['normal', 'large'] as const;\nexport type ChatTextSize = (typeof CHAT_TEXT_SIZES)[number];\n`)],
    final: ['Add a large text size for the chat', 'The chat text was too small for some readers.', 'The conversation can now be shown in a larger text size.'],
    repairTools: [tool('bash', { command: `printf '%s\\n' "" "export const DEFAULT_CHAT_TEXT_SIZE: ChatTextSize = 'normal';" >> packages/web/src/lib/chat-text-size.ts` })],
  },
  smaller: {
    kind: 'feature',
    title: 'Chat letters take up too much room',
    body: 'On my little laptop the conversation fills the whole window. Tinier letters there would let me see more at once.',
    triage: 'contradicts',
  },
  pastor: {
    kind: 'bug',
    title: 'Sunday time is wrong on the welcome page',
    body: 'Pastor Grace wrote in. The welcome page still gives the old hour for the Sunday gathering; it moved to half past ten in September.',
    triage: 'site_content',
  },
} satisfies Record<string, Script>;
export type CujReportKey = keyof typeof CUJ_REPORTS;

/**
 * What the scripted model says it used, so the spend pages show amounts a person can read: about
 * what one turn of a real developer on a small change costs (the real price list is applied).
 */
const DEVELOPER_USAGE = { inputTokens: 900_000, outputTokens: 40_000 };
const TRIAGE_USAGE = { inputTokens: 6_000, outputTokens: 300 };

function cujReportOf(req: FakeAnthropicRequest): CujReportKey | null {
  const all = req.userTexts.join('\n');
  for (const key of Object.keys(CUJ_REPORTS) as CujReportKey[]) {
    if (all.includes(`Title: ${CUJ_REPORTS[key].title}`)) return key;
  }
  return null;
}

export interface CujModelLog extends ModelLog {
  /** What the scripted triage answered, by report. */
  triaged: Array<{ report: CujReportKey; outcome: string }>;
  /** Questions the scripted developer asked. */
  asked: CujReportKey[];
}

/**
 * The scripted model of the walkthrough: the reports of `CUJ_REPORTS`, and for everything else
 * the model of the other self-improvement suites (its reports, the reviewer, site drafts).
 */
export function cujModel(log: CujModelLog): FakeAnthropicHandler {
  const base = selfImprovementModel(log);
  return (req) => {
    const key = cujReportOf(req);
    if (!key) return base(req);
    const script: Script = CUJ_REPORTS[key];
    const all = req.userTexts.join('\n');
    if (req.system.includes('You sort incoming reports for Halley')) {
      log.triage++;
      let answer: { outcome: string; message: string; duplicateOf?: number | null } = {
        outcome: 'ready',
        message: 'Thank you for telling us. Work on this will start soon.',
      };
      if (script.triage === 'site_content') {
        answer = { outcome: 'site_content', message: 'Thank you. This is about the words on the church website, so the site assistant is the right helper for it.' };
      } else if (script.triage === 'contradicts') {
        const other = new RegExp(`- Report (\\d+) \\[[^\\]]*\\]: ${CUJ_REPORTS.larger.title}`).exec(all);
        const number = other ? Number(other[1]) : null;
        answer = all.includes('(answer):')
          ? { outcome: 'duplicate', message: 'The editors have decided. What they chose is being done under the other report, and you will hear about it there.', duplicateOf: number }
          : { outcome: 'contradicts', message: 'Thank you. Someone else asked for the opposite, so the editors will decide which way to go.', duplicateOf: number };
      }
      log.triaged.push({ report: key, outcome: answer.outcome });
      req.reply([{ type: 'text', text: JSON.stringify(answer) }], TRIAGE_USAGE);
      return true;
    }
    if (!req.system.includes('You are the developer of Halley')) return base(req);
    const repair = req.lastUserPrompt.startsWith('More work is needed on Report');
    if (!req.isToolResult) log.developer.push({ report: null, repair, hasImage: req.hasImage });
    const [commit, problem, summary] = script.final ?? ['Change', 'Problem.', 'Changed.'];
    if (req.isToolResult) {
      req.reply(finalMessage('done', commit, problem, summary), DEVELOPER_USAGE);
      return true;
    }
    if (repair) {
      req.reply(script.repairTools ?? [tool('bash', { command: 'true' })]);
      return true;
    }
    if (script.question && !all.includes('Developer (question):')) {
      log.asked.push(key);
      req.reply(finalMessage('question', '', problem, script.question), DEVELOPER_USAGE);
      return true;
    }
    // (the turn's use is reported once, with its last message)
    req.reply(script.tools ?? []);
    return true;
  };
}

// ---------------------------------------------------------------------------------------------
// Screenshots and their manifest
// ---------------------------------------------------------------------------------------------

export interface ManifestStep {
  file: string;
  caption: string;
  note?: string;
}
export interface ManifestJourney {
  cuj: number;
  title: string;
  persona: string;
  steps: ManifestStep[];
  reachedForReal: boolean | 'partly';
  missing?: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * One journey of the walkthrough. `shot` writes a PNG when HALLEY_E2E_SHOTS_DIR is set (and does
 * nothing otherwise, so the assertions run either way).
 */
export class Journey {
  private n = 0;
  readonly entry: ManifestJourney;
  constructor(
    private readonly dir: string | null,
    cuj: number,
    title: string,
    persona: string,
  ) {
    this.entry = { cuj, title, persona, steps: [], reachedForReal: true };
  }

  async shot(target: Page | Locator, slug: string, caption: string, opts: { note?: string; fullPage?: boolean } = {}): Promise<void> {
    if (!this.dir) return;
    const file = `cuj${pad(this.entry.cuj)}-${pad(++this.n)}-${slug}.png`;
    const out = path.join(this.dir, file);
    if ('goto' in target) {
      // A whole-page picture starts at the top (a sticky header is drawn where the page is scrolled to)
      // A card pinned to the corner of the window would be drawn in the middle of a whole-page
      // picture, where nobody ever sees it: with the card up, the picture is of the window
      const pinned = await target.getByTestId('improvement-invitation').count();
      const fullPage = (opts.fullPage ?? false) && pinned === 0;
      if (fullPage) await target.evaluate(() => window.scrollTo(0, 0));
      await target.screenshot({ path: out, fullPage, animations: 'disabled' });
    } else await target.screenshot({ path: out, animations: 'disabled' });
    this.entry.steps.push({ file, caption, ...(opts.note ? { note: opts.note } : {}) });
  }

  /** Records what of the journey could not be reached for real, in plain words. */
  partly(missing: string): void {
    this.entry.reachedForReal = 'partly';
    this.entry.missing = this.entry.missing ? `${this.entry.missing} ${missing}` : missing;
  }
}

export class Walkthrough {
  readonly dir: string | null = process.env.HALLEY_E2E_SHOTS_DIR ? path.resolve(process.env.HALLEY_E2E_SHOTS_DIR) : null;
  private readonly journeys: Journey[] = [];

  async init(): Promise<void> {
    if (this.dir) await fs.mkdir(this.dir, { recursive: true });
  }

  journey(cuj: number, title: string, persona: string): Journey {
    const j = new Journey(this.dir, cuj, title, persona);
    this.journeys.push(j);
    return j;
  }

  /**
   * Writes `manifest.json`: the journeys of this run, merged with those an earlier run (another
   * `describe` of the file, or a re-run of one group) left there.
   */
  async save(): Promise<void> {
    if (!this.dir) return;
    const file = path.join(this.dir, 'manifest.json');
    let before: ManifestJourney[] = [];
    try {
      before = JSON.parse(await fs.readFile(file, 'utf8')) as ManifestJourney[];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    // A journey can span two groups (its steps are then shot in two stacks), so a re-run of one
    // group keeps the earlier steps of a journey that it did not shoot again
    const mine = this.journeys
      .map((j) => j.entry)
      .filter((e) => e.steps.length > 0)
      .map((e) => {
        const earlier = before.find((b) => b.cuj === e.cuj)?.steps ?? [];
        const steps = [...earlier.filter((s) => !e.steps.some((m) => m.file === s.file)), ...e.steps];
        return { ...e, steps: steps.sort((a, b) => a.file.localeCompare(b.file)) };
      });
    const kept = before.filter((b) => !mine.some((m) => m.cuj === b.cuj));
    const all = [...kept, ...mine].sort((a, b) => a.cuj - b.cuj);
    await fs.writeFile(file, `${JSON.stringify(all, null, 2)}\n`);
  }
}

// ---------------------------------------------------------------------------------------------
// A person at a browser
// ---------------------------------------------------------------------------------------------

export interface Seat {
  context: BrowserContext;
  page: Page;
  close: () => Promise<void>;
}

/**
 * Opens a browser window signed in as `who` (the sign-in cookie of their API client; nothing
 * else is prepared). `phone`: a 390x844 touch screen. `aheadMs`: the browser's clock is that far
 * ahead, to match a stack whose time was moved forward (`advanceTime`).
 */
export async function sitDown(browser: Browser, who: Client | null, opts: { phone?: boolean; aheadMs?: number } = {}): Promise<Seat> {
  const context = await browser.newContext({
    viewport: opts.phone ? PHONE : DESKTOP,
    deviceScaleFactor: 2,
    ...(opts.phone ? { hasTouch: true, isMobile: true } : {}),
  });
  if (who) await context.addCookies(who.browserCookies());
  const page = await context.newPage();
  if (opts.aheadMs) await page.clock.install({ time: new Date(Date.now() + opts.aheadMs) });
  return { context, page, close: () => context.close() };
}

/** What a person would read on the page right now (for error messages). */
export async function pageWords(page: Page, max = 1500): Promise<string> {
  const text = await page.evaluate(() => document.body.innerText).catch((err: unknown) => `(the page could not be read: ${String(err)})`);
  return `${page.url()}\n${text.replace(/\n{2,}/g, '\n').slice(0, max)}`;
}

/** Runs a step in the browser; a failure says what was on the screen. */
export async function step<T>(page: Page, what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const dir = process.env.HALLEY_E2E_LOG_DIR;
    if (dir) {
      await fs.mkdir(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, `failed-${what.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)}.png`) }).catch((shotErr: unknown) => console.warn('[cuj] no picture of the failed step', shotErr));
    }
    throw new Error(`${what}: ${err instanceof Error ? err.message : String(err)}\n--- on the screen ---\n${await pageWords(page)}`);
  }
}

export async function openHalley(page: Page, stack: HalleyStack, urlPath = '/'): Promise<void> {
  await page.goto(`${stack.baseUrl}${urlPath}`, { waitUntil: 'load' });
  await page.waitForSelector('#root > *', { timeout: 20_000 });
}

/** Opens the account menu (the round button with the person's initial). */
export async function openAccountMenu(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Account menu' }).first().click();
  await page.getByRole('menu').first().waitFor({ timeout: 5000 });
}

export interface DialogInput {
  kind: 'bug' | 'feature';
  title: string;
  body: string;
  /** A picture chosen from the person's files. */
  picture?: Buffer;
  onBehalfOf?: string;
  /** Text of the option to pick under "The email it came in with". */
  emailLabel?: RegExp;
}

/** Fills the report dialog that is open on the page. Does not send it. */
export async function fillReportDialog(page: Page, input: DialogInput): Promise<Locator> {
  const dialog = page.getByTestId('report-dialog');
  await dialog.waitFor({ timeout: 10_000 });
  await dialog.getByText(input.kind === 'bug' ? 'A problem' : 'An idea', { exact: true }).click();
  await dialog.getByLabel('In a few words').fill(input.title);
  await dialog.getByLabel(input.kind === 'bug' ? 'What happened?' : 'What would you like?').fill(input.body);
  if (input.picture) {
    await dialog.getByLabel('Choose a picture to attach').setInputFiles({ name: 'what-i-see.png', mimeType: 'image/png', buffer: input.picture });
    await dialog.getByText('Attach this picture').waitFor({ timeout: 10_000 });
  }
  if (input.onBehalfOf) await dialog.getByLabel('On behalf of (optional)').fill(input.onBehalfOf);
  if (input.emailLabel) {
    const select = dialog.getByLabel('The email it came in with (optional)');
    const option = select.locator('option').filter({ hasText: input.emailLabel }).first();
    await select.selectOption({ value: (await option.getAttribute('value')) ?? '' });
  }
  return dialog;
}

/** Sends the filled dialog and returns the number Halley gave the report. */
export async function sendReportDialog(page: Page): Promise<number> {
  await page.getByTestId('report-dialog').getByRole('button', { name: 'Send report' }).click();
  const filed = page.getByTestId('report-filed');
  await filed.waitFor({ timeout: 20_000 });
  const m = /Report (\d+)/.exec((await filed.textContent()) ?? '');
  if (!m) throw new Error(`the confirmation names no report number: ${await filed.textContent()}`);
  return Number(m[1]);
}

/** Files a report the way a person does: account menu, dialog, send. Leaves the confirmation open. */
export async function fileThroughMenu(page: Page, input: DialogInput): Promise<number> {
  await openAccountMenu(page);
  await page.getByRole('menuitem', { name: /Report a problem or suggest an improvement/ }).click();
  await fillReportDialog(page, input);
  return sendReportDialog(page);
}

// ---------------------------------------------------------------------------------------------
// Emails and pull requests, as simple pages
// ---------------------------------------------------------------------------------------------

export interface Mail {
  from: string;
  to: string;
  subject: string;
  date: string;
  body: string;
  raw: string;
}

export function parseEml(raw: string): Mail {
  const split = raw.search(/\r?\n\r?\n/);
  const head = raw.slice(0, split).replace(/\r?\n[ \t]+/g, ' ');
  const rest = raw.slice(split).trim();
  const header = (name: string) => new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(head)?.[1]?.trim() ?? '';
  const decodeWords = (s: string) =>
    s.replace(/=\?UTF-8\?B\?([^?]*)\?=/gi, (_, b64: string) => Buffer.from(b64, 'base64').toString('utf8'));
  const body = /^Content-Transfer-Encoding:\s*base64/im.test(head) ? Buffer.from(rest.replace(/\s+/g, ''), 'base64').toString('utf8') : rest;
  return { from: decodeWords(header('From')), to: decodeWords(header('To')), subject: decodeWords(header('Subject')), date: header('Date'), body: body.replace(/\r\n/g, '\n'), raw };
}

/** Every email the stack sent so far, oldest first. */
export async function outbox(stack: HalleyStack): Promise<Mail[]> {
  if (!stack.mailDir) return [];
  const dir = path.join(stack.mailDir, 'outbox');
  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith('.eml')).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  return Promise.all(names.map(async (n) => parseEml(await fs.readFile(path.join(dir, n), 'utf8'))));
}

export function waitForMail(stack: HalleyStack, what: string, pred: (m: Mail) => boolean, timeoutMs = 30_000): Promise<Mail> {
  return waitFor(
    `an email: ${what}`,
    async () => (await outbox(stack)).filter(pred).at(-1),
    timeoutMs,
    async () => `emails sent so far:\n${(await outbox(stack)).map((m) => `  to ${m.to}: ${m.subject}`).join('\n')}`,
  );
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const linkify = (s: string) => esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');

const SHEET = `body{margin:0;background:#f5f5f4;font:15px/1.55 system-ui,sans-serif;color:#1c1917}
main{max-width:720px;margin:24px auto;background:#fff;border:1px solid #e7e5e4;border-radius:12px;overflow:hidden}
header{padding:16px 20px;border-bottom:1px solid #e7e5e4;background:#fafaf9}
header h1{margin:0 0 6px;font-size:17px} header p{margin:0;font-size:13px;color:#57534e}
article{padding:18px 20px;white-space:pre-wrap;overflow-wrap:anywhere}
article.md{white-space:normal} article.md h1,article.md h2,article.md h3{margin:18px 0 6px;font-size:16px}
article.md ul{margin:4px 0 10px;padding-left:22px} article.md p{margin:6px 0}
code{background:#f5f5f4;border-radius:4px;padding:1px 4px;font:13px ui-monospace,monospace}
pre{background:#f5f5f4;border-radius:8px;padding:10px;overflow:auto;font:12px ui-monospace,monospace;white-space:pre-wrap}
.tag{display:inline-block;font-size:11px;font-weight:600;border-radius:999px;padding:1px 8px;background:#e7e5e4;color:#44403c;margin-left:6px}
a{color:#1d4ed8}`;

/** The email as its reader sees it: who, subject, the text. A plain page made from the `.eml` on disk. */
export function mailPage(mail: Mail): string {
  return `<!doctype html><meta charset="utf-8"><style>${SHEET}</style><main><header><h1>${esc(mail.subject)}</h1><p>From ${esc(mail.from)}</p><p>To ${esc(
    mail.to,
  )}</p></header><article>${linkify(mail.body)}</article></main>`;
}

function markdown(md: string): string {
  const out: string[] = [];
  let list = false;
  let code = false;
  const inline = (s: string) =>
    esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>');
  for (const line of md.split('\n')) {
    if (line.startsWith('```')) {
      if (list) out.push('</ul>'), (list = false);
      out.push(code ? '</pre>' : '<pre>');
      code = !code;
      continue;
    }
    if (code) {
      out.push(`${esc(line)}\n`);
      continue;
    }
    const item = /^\s*[-*] (.*)$/.exec(line);
    if (item) {
      if (!list) out.push('<ul>'), (list = true);
      out.push(`<li>${inline(item[1]!.replace(/^\[( |x)\] /, (_, c: string) => (c === 'x' ? '☑ ' : '☐ ')))}</li>`);
      continue;
    }
    if (list) out.push('</ul>'), (list = false);
    const h = /^(#{1,4}) (.*)$/.exec(line);
    if (h) out.push(`<h${h[1]!.length}>${inline(h[2]!)}</h${h[1]!.length}>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  if (code) out.push('</pre>');
  return out.join('');
}

/** A pull request as the maintainer reads it on the code host: title, state, the description. */
export function pullRequestPage(pr: { number: number; title: string; body: string; draft: boolean; merged: boolean; headBranch: string }): string {
  const state = pr.merged ? 'Merged' : pr.draft ? 'Draft' : 'Open';
  return `<!doctype html><meta charset="utf-8"><style>${SHEET}</style><main><header><h1>${esc(pr.title)} <span class="tag">#${pr.number}</span><span class="tag">${state}</span></h1><p>${esc(
    pr.headBranch,
  )} into main</p></header><article class="md">${markdown(pr.body)}</article></main>`;
}

/** Shows a page made by `mailPage` or `pullRequestPage` in a window of its own and takes its picture. */
export async function shotOfPage(browser: Browser, journey: Journey, html: string, slug: string, caption: string, note?: string): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 820, height: 240 }, deviceScaleFactor: 2 }); // (short: the whole-page picture is as tall as the letter)
  try {
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await journey.shot(page, slug, caption, { fullPage: true, ...(note ? { note } : {}) });
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------------------------------------
// Seams of the stack (see docs/self-improvement.md, "Test seams")
// ---------------------------------------------------------------------------------------------

/**
 * Moves the time the improvements feature reads forward and runs its periodic pass once
 * (`POST /api/improvements/dev/advance-time`, which exists only with the development sign-in).
 */
export async function advanceTime(admin: Client, hours: number): Promise<void> {
  await admin.post('/api/improvements/dev/advance-time', { hours });
}

/**
 * An email arrives in Halley's mailbox: written into the inbox folder of the mail-on-disk driver,
 * then picked up by the real intake (`POST /api/admin/email/poll`).
 */
export async function deliverEmail(stack: HalleyStack, admin: Client, mail: { from: string; fromName: string; subject: string; body: string }): Promise<void> {
  if (!stack.mailDir) throw new Error('this stack has no mail directory');
  const inbox = path.join(stack.mailDir, 'inbox');
  await fs.mkdir(inbox, { recursive: true });
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const eml = [
    `From: "${mail.fromName}" <${mail.from}>`,
    'To: "Halley" <halley@localhost>',
    `Subject: ${mail.subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${id}@example.org>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    mail.body,
    '',
  ].join('\r\n');
  await fs.writeFile(path.join(inbox, `${id}.eml`), eml);
  // The mailbox is read in trial mode (an ordinary admin setting): what arrives is recorded in
  // the email log and nothing is answered or acted on
  const set = await admin.raw('PUT', '/api/admin/email/settings', { mode: 'dry_run' });
  if (!set.ok) throw new Error(`switching the mailbox to trial mode answered ${set.status}: ${await set.text()}`);
  await admin.post('/api/admin/email/poll');
}

/** A person of the story with an API client that is signed in. */
export async function signedIn(stack: HalleyStack, who: { email: string; name: string }): Promise<Client> {
  const client = new Client(() => stack.baseUrl, who.email, who.name);
  await client.signIn();
  return client;
}

export const emptyLog = (): CujModelLog => ({ triage: 0, developer: [], reviewer: 0, triaged: [], asked: [] });
