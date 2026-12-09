/**
 * Shared parts of the self-improvement E2E suites: the scripted model (triage, developer and
 * reviewer), an API client with a sign-in cookie, and helpers that look at the stack from outside
 * (emails written to disk, processes of the improved version, branches of a mirror).
 */
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileAsync, type FakeAnthropicBlock, type FakeAnthropicHandler, type FakeAnthropicRequest, type HalleyStack } from './e2e-harness.js';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// What the scripted developer writes
// ---------------------------------------------------------------------------------------------

/** The sentence the scripted developer adds to Halley's own web app (the visible change). */
export const NOTE_TEXT = 'Have an idea for Halley? Tell us from the account menu.';
export const NOTE_SELECTOR = '#halley-suggestion-note';

const NOTE_SOURCE = `/** A short line at the bottom of the screen that says where ideas go. */
export const SUGGESTION_NOTE_TEXT = '${NOTE_TEXT}';

export function mountSuggestionNote(doc: Document = document): HTMLElement {
  const existing = doc.getElementById('halley-suggestion-note');
  if (existing) return existing;
  const note = doc.createElement('div');
  note.id = 'halley-suggestion-note';
  note.setAttribute('data-testid', 'suggestion-note');
  note.textContent = SUGGESTION_NOTE_TEXT;
  note.style.cssText =
    'position:fixed;left:8px;bottom:8px;z-index:5;padding:2px 8px;border-radius:6px;font:12px system-ui;background:#fef3c7;color:#78350f;pointer-events:none';
  doc.body.appendChild(note);
  return note;
}
`;

const NOTE_TEST_SOURCE = `// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { mountSuggestionNote, SUGGESTION_NOTE_TEXT } from './suggestion-note.js';

describe('mountSuggestionNote', () => {
  it('adds the line once', () => {
    document.body.innerHTML = '';
    const first = mountSuggestionNote();
    const second = mountSuggestionNote();
    expect(second).toBe(first);
    expect(document.querySelectorAll('#halley-suggestion-note')).toHaveLength(1);
    expect(first.textContent).toBe(SUGGESTION_NOTE_TEXT);
  });
});
`;

const NOTE_MAIN_APPEND =
  `printf '%s\\n' "import { mountSuggestionNote } from './lib/suggestion-note.js';" "" "mountSuggestionNote();" >> packages/web/src/main.tsx`;

/** Scenario 6: a harmless file inside the control plane (a change that may never go live by itself). */
const TALLY_SOURCE = `/** How many reports were filed today, for the review page. */
export function tallyLabel(count: number): string {
  return count === 1 ? '1 report today' : \`\${count} reports today\`;
}
`;

/** Scenario 7: a supervisor that leaves as soon as it runs as the improved version. */
const SUPERVISOR_EXIT_APPEND =
  `printf '%s\\n' "" "if (process.env.HALLEY_CANARY_BUILD_ID) setTimeout(() => process.exit(3), 1500);" >> packages/workspace-runner/src/supervisor.ts`;

/** Scenario 9: a unit test that can never pass, with the file it tests. */
const BROKEN_SOURCE = `export function draftCountLabel(count: number): string {
  return count === 1 ? '1 draft' : \`\${count} drafts\`;
}
`;
const BROKEN_TEST_SOURCE = `import { describe, expect, it } from 'vitest';
import { draftCountLabel } from './draft-count-label.js';

describe('draftCountLabel', () => {
  it('counts drafts', () => {
    expect(draftCountLabel(2)).toBe('two drafts');
  });
});
`;

/** The slow lane: a new helper, and an existing unit test altered (which is what makes it slow lane). */
const WELCOME_SOURCE = `export function welcomeLine(name: string): string {
  return name ? \`Welcome back, \${name}.\` : 'Welcome back.';
}
`;
const EXISTING_TEST_APPEND = `printf '%s\\n' "" "// The welcome line has its own module now." >> packages/web/src/lib/prompt-draft.test.ts`;

/** Reports of the suites. Their words must not reappear in what the developer writes (privacy scan). */
export const REPORTS = {
  note: {
    kind: 'feature' as const,
    title: 'Nobody can tell where to send ideas',
    body: 'I looked all over the editor and could not work out how to pass a thought along. A small pointer somewhere on the screen would save people asking me.',
  },
  tally: {
    kind: 'feature' as const,
    title: 'Server should keep a daily tally',
    body: 'When I open the review page I would like to see how many requests came in since the morning. Right now I count them by hand.',
  },
  supervisorExit: {
    kind: 'bug' as const,
    title: 'Workspaces host hangs around too long',
    body: 'After an update the old helper process seems to stay for a while. Could it leave sooner once it has nothing to do?',
  },
  slowLane: {
    kind: 'feature' as const,
    title: 'Greet people when they come back',
    body: 'It would feel friendlier if the first screen said hello to whoever signed in, instead of starting cold.',
  },
  brokenTest: {
    kind: 'feature' as const,
    title: 'Dashboard should say how many drafts exist',
    body: 'On the first screen I never know the number of open drafts without scrolling. A short label near the top would do.',
  },
};
export type ReportKey = keyof typeof REPORTS;

export interface ModelLog {
  triage: number;
  developer: Array<{ report: ReportKey | null; repair: boolean; hasImage: boolean }>;
  reviewer: number;
}

let toolSeq = 0;
const tool = (name: string, input: Record<string, unknown>): FakeAnthropicBlock => ({
  type: 'tool_use',
  id: `toolu_si_${name}_${++toolSeq}`,
  name,
  input,
});
const final = (status: string, commit: string, problem: string, summary: string): FakeAnthropicBlock[] => [
  { type: 'text', text: [`STATUS: ${status}`, `COMMIT: ${commit}`, `PROBLEM: ${problem}`, `SUMMARY: ${summary}`].join('\n') },
];

function reportOf(req: FakeAnthropicRequest): ReportKey | null {
  const all = req.userTexts.join('\n');
  for (const key of Object.keys(REPORTS) as ReportKey[]) {
    if (all.includes(`Title: ${REPORTS[key].title}`)) return key;
  }
  return null;
}

/**
 * The scripted model of the self-improvement suites. It tells its three roles apart by their
 * system prompts; for site drafts it writes an announcement file named in the prompt
 * ("announce <slug>"). Returns false for anything else (the harness's default answers apply).
 */
export function selfImprovementModel(log: ModelLog): FakeAnthropicHandler {
  return (req) => {
    if (req.system.includes('You sort incoming reports for Halley')) {
      log.triage++;
      req.reply([{ type: 'text', text: JSON.stringify({ outcome: 'ready', message: 'Thank you. We will look into this now.' }) }]);
      return true;
    }
    if (req.system.includes('You review a change that an AI developer made')) {
      log.reviewer++;
      req.reply([{ type: 'text', text: JSON.stringify({ ok: true, concerns: [] }) }]);
      return true;
    }
    if (req.system.includes('You are the developer of Halley')) {
      const report = reportOf(req);
      const repair = req.lastUserPrompt.startsWith('More work is needed on Report');
      if (!req.isToolResult) log.developer.push({ report, repair, hasImage: req.hasImage });
      if (req.isToolResult) {
        if (report === 'tally') {
          req.reply(final('done', 'Add a label for the number of reports', 'The review page gave no count.', 'There is now a small helper that words the count for the review page.'));
        } else if (report === 'supervisorExit') {
          req.reply(final('done', 'Let the workspaces host leave early', 'The helper process stayed longer than needed.', 'The helper process now leaves by itself.'));
        } else if (report === 'brokenTest') {
          req.reply(final('done', 'Add a label for the draft count', 'The first screen gave no count.', 'A helper now words the count of drafts.'));
        } else if (report === 'slowLane') {
          req.reply(final('done', 'Add a welcome line', 'The first screen had no greeting.', 'There is now a helper that words a greeting.'));
        } else {
          req.reply(final('done', 'Show where ideas for Halley go', 'People could not see how to suggest something.', 'A short line at the bottom of the screen now says where ideas go.'));
        }
        return true;
      }
      if (repair && report === 'supervisorExit') {
        // Takes the early exit out again
        req.reply([tool('bash', { command: `sed -i '/HALLEY_CANARY_BUILD_ID/d' packages/workspace-runner/src/supervisor.ts` })]);
        return true;
      }
      if (repair) {
        // A repair that changes nothing that matters: the checks fail again
        req.reply([tool('bash', { command: `printf '%s\\n' "// looked at again" >> packages/web/src/lib/draft-count-label.ts` })]);
        return true;
      }
      if (report === 'tally') {
        req.reply([tool('write', { path: 'packages/control-plane/src/improvements/tally-label.ts', content: TALLY_SOURCE })]);
      } else if (report === 'supervisorExit') {
        req.reply([tool('bash', { command: SUPERVISOR_EXIT_APPEND })]);
      } else if (report === 'slowLane') {
        req.reply([
          tool('write', { path: 'packages/web/src/lib/welcome-line.ts', content: WELCOME_SOURCE }),
          tool('bash', { command: EXISTING_TEST_APPEND }),
        ]);
      } else if (report === 'brokenTest') {
        req.reply([
          tool('write', { path: 'packages/web/src/lib/draft-count-label.ts', content: BROKEN_SOURCE }),
          tool('write', { path: 'packages/web/src/lib/draft-count-label.test.ts', content: BROKEN_TEST_SOURCE }),
        ]);
      } else {
        req.reply([
          tool('write', { path: 'packages/web/src/lib/suggestion-note.ts', content: NOTE_SOURCE }),
          tool('write', { path: 'packages/web/src/lib/suggestion-note.test.ts', content: NOTE_TEST_SOURCE }),
          tool('bash', { command: NOTE_MAIN_APPEND }),
        ]);
      }
      return true;
    }
    // A site draft: "announce <slug>" writes one announcement
    const m = /announce ([a-z0-9-]+)/.exec(req.lower);
    if (m) {
      const slug = m[1]!;
      if (!req.isToolResult) {
        req.reply([
          tool('write', {
            path: `src/content/announcements/${slug}.json`,
            content: JSON.stringify({ title: `Announcement ${slug}`, date: '2026-10-04' }, null, 2) + '\n',
          }),
        ]);
      } else {
        req.reply([{ type: 'text', text: `Done. The announcement "${slug}" is on the home page now.` }]);
      }
      return true;
    }
    return false;
  };
}

// ---------------------------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------------------------

export class Client {
  private cookie = '';
  constructor(
    private readonly baseUrl: () => string,
    readonly email: string,
    readonly name: string,
  ) {}

  /** The sign-in cookies, for a browser that acts as this person (`BrowserContext.addCookies`). */
  browserCookies(): Array<{ name: string; value: string; url: string }> {
    return this.cookie
      .split('; ')
      .filter(Boolean)
      .map((pair) => {
        const i = pair.indexOf('=');
        return { name: pair.slice(0, i), value: pair.slice(i + 1), url: this.baseUrl() };
      });
  }

  async signIn(): Promise<void> {
    const res = await fetch(`${this.baseUrl()}/api/auth/dev-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: this.email, name: this.name }),
    });
    if (!res.ok) throw new Error(`sign-in of ${this.email} failed: ${res.status} ${await res.text()}`);
    this.cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  }

  async raw(method: string, urlPath: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(`${this.baseUrl()}${urlPath}`, {
      method,
      headers: {
        Cookie: this.cookie,
        ...(body !== undefined && !(body instanceof Uint8Array) ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
    });
  }

  private async json<T>(method: string, urlPath: string, body?: unknown): Promise<T> {
    const res = await this.raw(method, urlPath, body);
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${urlPath} answered ${res.status}: ${text.slice(0, 500)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  get<T = Record<string, any>>(urlPath: string): Promise<T> {
    return this.json<T>('GET', urlPath);
  }

  post<T = Record<string, any>>(urlPath: string, body: unknown = {}): Promise<T> {
    return this.json<T>('POST', urlPath, body);
  }
}

/** Polls until `fn` returns something truthy. The error names what was waited for and the last value seen. */
export async function waitFor<T>(
  what: string,
  fn: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  timeoutMs: number,
  describeLast?: () => Promise<string> | string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
      lastError = null;
    } catch (err) {
      lastError = err;
    }
    if (Date.now() > deadline) {
      const extra = describeLast ? await describeLast() : '';
      throw new Error(
        `Timed out after ${Math.round(timeoutMs / 1000)} s waiting for: ${what}` +
          (lastError ? `\nlast error: ${lastError instanceof Error ? lastError.message : String(lastError)}` : '') +
          (extra ? `\n${extra}` : ''),
      );
    }
    await sleep(400);
  }
}

// ---------------------------------------------------------------------------------------------
// Reports, changes, drafts
// ---------------------------------------------------------------------------------------------

export interface ReportView {
  id: string;
  number: number;
  status: string;
  change: { id: string; state: string; enabled: boolean; prUrl: string | null; summary: string } | null;
  thread: Array<{ authorKind: string; kind: string; body: string }>;
  attachments: Array<{ kind: string; url: string | null }>;
}

/** A 1x1 PNG: stands in for the screen capture a reporter attaches. */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** Uploads a screen capture as `client`; the id goes into `fileReport(..., { screenCaptureId })`. */
export async function uploadScreenCapture(client: Client, png: Buffer = TINY_PNG): Promise<string> {
  const res = await client.raw('POST', '/api/improvements/uploads', new Uint8Array(png), { 'Content-Type': 'image/png' });
  if (!res.ok) throw new Error(`uploading the screen capture answered ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { uploadId: string }).uploadId;
}

export async function fileReport(client: Client, key: ReportKey, extra: Record<string, unknown> = {}): Promise<ReportView> {
  const { report } = await client.post<{ report: ReportView }>('/api/improvements/reports', { ...REPORTS[key], ...extra });
  return report;
}

export const getReport = async (client: Client, id: string) =>
  (await client.get<{ report: ReportView }>(`/api/improvements/reports/${id}`)).report;

export async function waitForReport(
  client: Client,
  id: string,
  what: string,
  pred: (r: ReportView) => boolean,
  timeoutMs: number,
  stack?: HalleyStack,
): Promise<ReportView> {
  let last: ReportView | null = null;
  return waitFor(
    what,
    async () => {
      last = await getReport(client, id);
      return pred(last) ? last : null;
    },
    timeoutMs,
    () =>
      `report: status=${last?.status} change=${JSON.stringify(last?.change)}\nthread:\n${(last?.thread ?? [])
        .map((m) => `  [${m.authorKind}/${m.kind}] ${m.body}`)
        .join('\n')}${stack ? `\nlast log lines:\n${logTail(stack, 60)}` : ''}`,
  );
}

export function logTail(stack: HalleyStack, lines: number): string {
  return stack.logs.join('').split('\n').slice(-lines).join('\n');
}

export interface SessionView {
  id: string;
  title: string;
  status: string;
  side?: string;
  workingBranch?: string;
}

export async function createDraft(client: Client, title: string): Promise<SessionView> {
  const { session } = await client.post<{ session: SessionView }>('/api/sessions', { title });
  return session;
}

export interface TranscriptView {
  entries: Array<Record<string, any>>;
  live?: { busy: boolean };
  priorThread?: { entries: unknown[]; handoff?: { reason: string; source: string } } | null;
}

/** The words of a conversation, oldest first: what a person would read. */
export function conversationText(t: { entries: unknown[] }): string[] {
  const out: string[] = [];
  for (const entry of t.entries as Array<{ kind?: string; role?: string; text?: string }>) {
    if ((entry.kind === 'pi.user' || entry.kind === 'pi.assistant') && entry.text?.trim()) out.push(`${entry.role}: ${entry.text.trim()}`);
  }
  return out;
}

/** Sends one message to a draft's assistant and waits for the turn to end. */
export async function runTurn(client: Client, sessionId: string, text: string, expectReply: string, timeoutMs = 90_000): Promise<TranscriptView> {
  // The workspace may still be starting: the prompt route waits for it, and may time out once
  await waitFor(
    `draft ${sessionId} to take the message`,
    async () => {
      const res = await client.raw('POST', `/api/sessions/${sessionId}/prompt`, {
        type: 'submit_input',
        requestId: `si-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        text,
      });
      if (!res.ok) throw new Error(`prompt answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
      return true;
    },
    60_000,
  );
  let last: TranscriptView | null = null;
  return waitFor(
    `the assistant's answer "${expectReply}" in draft ${sessionId}`,
    async () => {
      last = await client.get<TranscriptView>(`/api/sessions/${sessionId}/transcript`);
      if (last.live?.busy) return null;
      return conversationText(last).some((line) => line.includes(expectReply)) ? last : null;
    },
    timeoutMs,
    () => `transcript: ${JSON.stringify(last).slice(0, 3000)}`,
  );
}

// ---------------------------------------------------------------------------------------------
// Looking at the stack from outside
// ---------------------------------------------------------------------------------------------

/** Every email the stack wrote to disk (fixtures mail driver), as text. */
export async function readOutbox(stack: HalleyStack): Promise<string[]> {
  if (!stack.mailDir) return [];
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let names: fsSync.Dirent[];
    try {
      names = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    for (const n of names) {
      const p = path.join(dir, n.name);
      if (n.isDirectory()) await walk(p);
      else out.push(await fs.readFile(p, 'utf8'));
    }
  };
  await walk(stack.mailDir);
  return out;
}

export interface ProcInfo {
  pid: number;
  cmdline: string;
  env: string;
}

/** Processes of this stack (their environment or command line names the stack's directory). */
export function stackProcesses(stack: HalleyStack): ProcInfo[] {
  const out: ProcInfo[] = [];
  for (const name of fsSync.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const cmdline = fsSync.readFileSync(`/proc/${name}/cmdline`, 'utf8').replaceAll('\0', ' ');
      const env = fsSync.readFileSync(`/proc/${name}/environ`, 'utf8').replaceAll('\0', '\n');
      if (cmdline.includes(stack.tmpDir) || env.includes(stack.tmpDir)) out.push({ pid: Number(name), cmdline, env });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'EACCES' && code !== 'ESRCH' && code !== 'EPERM') throw err;
    }
  }
  return out;
}

export const isCanaryLauncher = (p: ProcInfo) => /canary-launcher\.js/.test(p.cmdline);
/** Everything the launcher started: the improved version's supervisor, its runners and their children. */
export const isCanaryChild = (p: ProcInfo) => /^HALLEY_CANARY_LAUNCH_ID=/m.test(p.env) && !isCanaryLauncher(p);

export function signalAll(procs: ProcInfo[], signal: NodeJS.Signals): void {
  for (const p of procs) {
    try {
      process.kill(p.pid, signal);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
    }
  }
}

export async function gitIn(dir: string, args: string[]): Promise<string> {
  return (await execFileAsync('git', args, { cwd: dir, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
}

/** Paths under `root` whose file name is `name` (node_modules left out). */
export async function findFiles(root: string, name: string): Promise<string[]> {
  const { stdout } = await execFileAsync('find', [root, '-name', 'node_modules', '-prune', '-o', '-name', name, '-print'], {
    maxBuffer: 16 * 1024 * 1024,
  }).catch((err: { stdout?: string }) => ({ stdout: err.stdout ?? '' }));
  return stdout.split('\n').filter(Boolean);
}

/** Writes the stack's log next to the suite's other artefacts when HALLEY_E2E_LOG_DIR is set. */
export async function saveLogs(stack: HalleyStack, label: string): Promise<void> {
  const dir = process.env.HALLEY_E2E_LOG_DIR;
  if (!dir) return;
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${label}.log`), stack.logs.join(''));
}

/** Keeps the log file of `saveLogs` up to date while the suite runs (for a run that gets stuck). */
export function followLogs(stack: HalleyStack, label: string): () => void {
  if (!process.env.HALLEY_E2E_LOG_DIR) return () => undefined;
  const timer = setInterval(() => {
    void saveLogs(stack, label).catch((err: unknown) => console.warn('[e2e] writing the log failed', err));
  }, 2000);
  timer.unref();
  return () => clearInterval(timer);
}
