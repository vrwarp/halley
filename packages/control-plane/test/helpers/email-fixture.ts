import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { loadConfig } from '../../src/config.js';
import type { WorkspaceDriver } from '../../src/drivers/workspace-driver.js';
import { FixturesMailDriver } from '../../src/email/drivers.js';
import { createControlPlane } from '../../src/index.js';

export const TENANT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const RUNNER = 'http://runner.test';

function mockDriver(): WorkspaceDriver {
  return {
    ensureRunning: async () => ({ runnerUrl: RUNNER, astroUrl: 'http://astro.test', astroBase: '/', baseSha: 'abc1234' }),
    stop: async () => {},
    destroy: async () => {},
    duplicateWorkspace: async () => {},
    pushSessionBranch: async () => {},
    fetchIntoSession: async () => {},
  };
}

/** A fake workspace runner: records prompts/uploads and answers like an agent that edits a page. */
export function fakeRunner(extra?: (url: string, init?: RequestInit) => Promise<Response | null>) {
  const prompts: Array<{ text: string; attachments: unknown[] }> = [];
  const uploads: string[] = [];
  /** Contents of text uploads (Markdown/plain), in order. */
  const uploadTexts: string[] = [];
  /** Runner endpoints in the order they were called (to check what reached the agent before a prompt). */
  const calls: string[] = [];
  /** Set `noChange` to make the agent answer this and change nothing. */
  const agent: {
    noChange: string | null;
    /** Answers for the next turns, in order: what it says, and whether it changes the website. */
    script: Array<{ says: string; changes?: boolean }>;
    /** The workspace can say what the draft holds (cards, and the content's hash). */
    review: { cards: string[] } | null;
  } = { noChange: null, script: [], review: null };
  const entries: Array<{ id: string; kind: string; role: string; text: string }> = [];
  let head = 1;
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(RUNNER)) return (await extra?.(url, init)) ?? new Response('', { status: 200 });
    const p = new URL(url).pathname;
    calls.push(p);
    if (p === '/internal/uploads/file') {
      const form = init?.body as FormData;
      const file = form.get('file') as File;
      uploads.push(file.name);
      if (file.type.startsWith('text/')) uploadTexts.push(await file.text());
      return Response.json({ attachment: { stagedId: `st-${uploads.length}`, filename: file.name, mimeType: file.type, sizeBytes: file.size } });
    }
    if (p === '/internal/prompt') {
      const body = JSON.parse(String(init?.body)) as { text: string; attachments: unknown[] };
      prompts.push(body);
      entries.push({ id: `u${entries.length}`, kind: 'user', role: 'user', text: body.text });
      const next = agent.script.shift() ?? (agent.noChange === null ? { says: 'Updated the Events page: brunch at 10:30.', changes: true } : { says: agent.noChange });
      if (next.changes) head++;
      entries.push({ id: `a${entries.length}`, kind: 'assistant', role: 'assistant', text: next.says });
      return Response.json({ ok: true });
    }
    if (p === '/internal/transcript') {
      return Response.json({ type: 'transcript_state', entries, live: { busy: false, activeTools: [], queuedCount: 0 }, usageUsd: 0 });
    }
    if (p === '/internal/git/changes') {
      return Response.json({ changes: [{ path: 'src/pages/events.astro', diff: '+<a href="https://give.example.org/x">Give</a>' }], headSha: `h${head}` });
    }
    if (p === '/internal/review' && agent.review) {
      return Response.json({ cards: agent.review.cards.map((title) => ({ title })), treeSha: `t${head}`, baseSha: 'b1', targetRoutes: [] });
    }
    return Response.json({ ok: true });
  };
  return { fetchImpl, prompts, uploads, uploadTexts, calls, agent };
}

export function eml(h: Record<string, string>, body: string, attachments: Array<{ name: string; type: string; data: Buffer }> = []): string {
  const head = Object.entries(h).map(([k, v]) => `${k}: ${v}`);
  if (!attachments.length) return [...head, 'Content-Type: text/plain; charset=utf-8', '', body].join('\r\n');
  const parts = [
    '--BOUND',
    'Content-Type: text/plain; charset=utf-8',
    '',
    body,
    ...attachments.flatMap((a) => [
      '--BOUND',
      `Content-Type: ${a.type}; name="${a.name}"`,
      `Content-Disposition: attachment; filename="${a.name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      a.data.toString('base64'),
    ]),
    '--BOUND--',
    '',
  ];
  return [...head, 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="BOUND"', '', ...parts].join('\r\n');
}

export const internal = { 'X-MS-Exchange-Organization-AuthAs': 'Internal', 'X-MS-Exchange-CrossTenant-Id': TENANT };
export const externalPass = (domain: string) => ({ 'Authentication-Results': `spf=pass; dkim=pass;dmarc=pass action=none header.from=${domain};compauth=pass reason=100` });
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20_000, 1)]);

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

export async function setup(extraFetch?: (url: string, init?: RequestInit) => Promise<Response | null>) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-email-'));
  const mail = new FixturesMailDriver(path.join(tmp, 'mail'));
  await mail.init();
  const runner = fakeRunner(extraFetch);
  const cfg = {
    ...loadConfig(),
    dataDir: path.join(tmp, 'data'),
    publicUrl: 'https://halley.church.org',
    adminEmails: ['it@church.org'],
    allowedDomains: ['church.org'],
    allowedEmails: ['youth@church.org'],
    devLoginEnabled: true,
  };
  const driver = mockDriver();
  const cp = createControlPlane(cfg, driver, undefined, { fetch: runner.fetchImpl as typeof fetch, mailDriver: mail, emailTurnPollMs: 5, emailListQuietMs: 0 });
  cleanups.push(async () => {
    cp.dispose();
    cp.db.close();
    await fs.rm(tmp, { recursive: true, force: true });
  });
  const login = async (email: string, name: string) => {
    const res = await cp.app.request('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, name }),
    });
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const { user } = (await res.json()) as { user: { id: string } };
    return { cookie, id: user.id };
  };
  const it = await login('it@church.org', 'IT Admin');
  const office = await login('office@church.org', 'Linda Office');
  const pastor = await login('pastor@church.org', 'Pastor Dan');
  const youth = await login('youth@church.org', 'Youth Director');
  cp.db.setUserStaffEditor(office.id, true);
  cp.db.setUserStaffEditor(pastor.id, true);
  cp.email.updateSettings({ mode: 'on', mailbox: 'halley@church.org', internalDomains: ['church.org'], tenantId: TENANT, webhookEnabled: false });
  let n = 0;
  const deliver = async (folder: 'inbox' | 'junk', raw: string) => {
    n++;
    await fs.writeFile(path.join(mail.root, folder, `${String(n).padStart(4, '0')}.eml`), raw);
  };
  const run = async () => {
    await cp.email.pollNow();
    await cp.email.idle();
  };
  return { cp, mail, runner, driver, deliver, run, users: { it, office, pastor, youth }, tmp };
}

