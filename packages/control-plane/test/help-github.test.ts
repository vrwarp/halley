/**
 * Halley Help, feedback and GitHub (slice 4), on the server: the export gate with seeded fixtures
 * (and a control case that must fail), fingerprints, the outbox's retries, the Help board, ideas,
 * retention, and closing on GitHub closing the case.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  HELP_EVENT_SCHEMA_VERSION,
  HelpBoardSchema,
  HelpDeveloperCaseSchema,
  HelpReceiptSchema,
  HelpCaseResponseSchema,
  makeReferenceCode,
  type FrozenCase,
  type HelpEvent,
} from '@halley/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { caseFingerprint } from '../src/help/fingerprint.js';
import { HelpGitHubError, githubReason } from '../src/help/github-help.js';
import { encodeVlq } from '../src/help/sourcemaps.js';
import { ExportGate, GateRefusal, buildNeedles, findLeak } from '../src/help/gate.js';
import { resetServiceOutcomes } from '../src/help/outcomes.js';
import { registerRepairHook } from '../src/help/repairs.js';
import { createControlPlane } from '../src/index.js';
import { FakeHelpRepo } from './helpers/fake-help-github.js';

const tmpDirs: string[] = [];
const planes: Array<ReturnType<typeof createControlPlane>> = [];
const savedSha = process.env.HALLEY_BUILD_SHA;

beforeEach(() => {
  process.env.HALLEY_BUILD_SHA = 'running0000000000000000000000000000000001';
});

afterEach(async () => {
  resetServiceOutcomes();
  registerRepairHook('retry_github', null);
  if (savedSha === undefined) delete process.env.HALLEY_BUILD_SHA;
  else process.env.HALLEY_BUILD_SHA = savedSha;
  for (const cp of planes.splice(0)) {
    cp.dispose();
    cp.db.close();
  }
  for (const dir of tmpDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

const driver: WorkspaceDriver = {
  ensureRunning: async () => ({ runnerUrl: 'http://runner.test', astroUrl: 'http://astro.test', astroBase: '/', baseSha: 'abc1234' }),
  stop: async () => {},
  destroy: async () => {},
  duplicateWorkspace: async () => {},
  pushSessionBranch: async () => {},
  fetchIntoSession: async () => {},
};

// ---- seeded fixtures: none of these may appear in anything that leaves for GitHub ----
const SEED = {
  member: 'Ruth Ashcombe',
  memberEmail: 'ruth.ashcombe@volunteers.org',
  pageTitle: 'Ashcombe Family Picnic',
  upload: 'ruth-ashcombe-photo.jpg',
  typedName: 'Bartholomew Quince',
  otherEmail: 'quince.family@example.net',
};
const SEEDS = ['ruth ashcombe', 'ashcombe', 'ruth.ashcombe', 'picnic', 'bartholomew', 'quince', 'example.net', 'volunteers.org'];

let codeN = 300;
const newCode = () => makeReferenceCode({ atMs: Date.now(), deviceId: '7K', random: () => ((codeN++ * 37) % 576) / 576 });
const ev = (t: number, seq: number, rest: Record<string, unknown>) => ({ v: HELP_EVENT_SCHEMA_VERSION, t, seq, ...rest }) as HelpEvent;

function frozen(code: string, opts: { requestId?: string; status?: number; route?: string; action?: string; error?: boolean; os?: string; helpFrames?: boolean; noRequest?: boolean } = {}): FrozenCase {
  const t = Date.now();
  const route = opts.route ?? '/api/sessions/:x/publish';
  const requestId = opts.requestId ?? `b-r${codeN}x-7`;
  return {
    v: HELP_EVENT_SCHEMA_VERSION,
    code,
    createdAt: t,
    expiresAt: t + 7 * 86_400_000,
    deviceId: '7K',
    trigger: { kind: 'http_5xx', route, method: 'POST', status: opts.status ?? 502, action: opts.action ?? 'publish.start' },
    events: [
      ev(t - 5000, 1, { kind: 'device', os: opts.os ?? 'ipados', browser: 'safari', deviceClass: 'tablet', screenW: 1024, screenH: 768, dpr: 2, standalone: false, deviceId: '7K', appBuild: 'web-abc123' }),
      ev(t - 4000, 2, { kind: 'screen', screen: 'editor', route: '/?session=:x', inside: { path: `/p/s1/${SEED.pageTitle.toLowerCase().replace(/ /g, '-')}` } }),
      ev(t - 3000, 3, { kind: 'intent', action: opts.action ?? 'publish.start', ref: requestId }),
      ev(t - 2500, 4, { kind: 'tap', role: 'button', label: 'editor.publish' }),
      ...(opts.error
        ? [ev(t - 2300, 7, { kind: 'intent', action: 'assistant.send' }), ev(t - 2200, 5, { kind: 'error', source: 'boundary', name: 'TypeError', frames: opts.helpFrames ? [{ file: 'web/src/help/HelpProvider.tsx', line: 148, col: 40, fn: 'useHelpPlace' }, { file: 'web/src/App.tsx', line: 130, col: 3, fn: 'App' }] : [{ file: 'assets/index-Ab12Cd.js', line: 1, col: 99, fn: 'publishNow' }, { file: 'assets/index-Ab12Cd.js', line: 1, col: 5, fn: 'onClick' }], inside: { message: `Cannot publish "${SEED.pageTitle}" for ${SEED.memberEmail}`, detail: SEED.upload } })]
        : []),
      ...(opts.noRequest ? [] : [ev(t - 2000, 6, { kind: 'request', requestId, method: 'POST', route, outcome: 'http_error', status: opts.status ?? 502, ms: 40, inside: { detail: `upload ${SEED.upload}` } })]),
    ],
  };
}

async function setup(opts: { failGitHub?: Array<{ status: number; message: string }>; webDistDir?: string } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-help-gh-'));
  tmpDirs.push(tmp);
  const gh = new FakeHelpRepo('vrwarp/halley');
  if (opts.failGitHub) gh.failNext.push(...opts.failGitHub);
  const cfg = {
    ...loadConfig(),
    dataDir: tmp,
    logDir: path.join(tmp, 'logs'),
    devLoginEnabled: true,
    adminEmails: ['admin@church.org'],
    allowedEmails: [],
    allowedDomains: ['church.org'],
    sessionSecret: 'test-secret-help-gh',
    dbBackupIntervalMs: 0,
    githubToken: 'tok',
    githubAppId: '',
    githubApiBaseUrl: 'http://gh.test',
    anthropicApiKey: '',
    opencodeApiKey: '',
    repo: 'stmarks/thecrossing.website',
    ...(opts.webDistDir ? { webDistDir: opts.webDistDir } : {}),
  };
  const cp = createControlPlane(cfg, driver, undefined, { fetch: gh.fetch('http://gh.test'), helpLoop: false });
  planes.push(cp);
  const login = async (email: string, name: string) => {
    const res = await cp.app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name }) });
    return (res.headers.get('set-cookie') || '').split(';')[0]!;
  };
  const admin = await login('admin@church.org', 'Pastor Mark');
  await cp.app.request('/api/admin/allowlist', { method: 'POST', headers: { Cookie: admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'domain', value: 'volunteers.org', role: 'contributor' }) });
  await cp.app.request('/api/admin/allowlist', { method: 'POST', headers: { Cookie: admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'domain', value: 'example.net', role: 'contributor' }) });
  const ruth = await login(SEED.memberEmail, SEED.member);
  const tom = await login('tom@volunteers.org', 'Tom Bramble');
  const quince = await login(SEED.otherEmail, SEED.typedName);
  const call = (cookie: string | null, method: string, url: string, body?: unknown) =>
    cp.app.request(`/api/help${url}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const issues = cp.help.issues;
  /** Server lines matching a request id, with free text that must never leave. */
  const serverLine = async (requestId: string, code = 'PUBLISH_FAILED') => {
    const dir = path.join(tmp, 'logs', 'control-plane');
    await fs.mkdir(dir, { recursive: true });
    const line = { ts: new Date().toISOString(), level: 'error', code, msg: `publish failed for ${SEED.member} on "${SEED.pageTitle}"`, requestId, err: { name: 'Error', message: `${SEED.memberEmail} not allowed`, stack: 'Error: x\n    at publish (/app/packages/control-plane/dist/routes/publish.js:10:5)' } };
    await fs.appendFile(path.join(dir, '2026-12-15T09-00-00.000Z-1-1.jsonl'), `${JSON.stringify(line)}\n`);
  };
  const fileBroken = async (cookie: string, o: Parameters<typeof frozen>[1] & { words?: string; typed?: string; send?: boolean; drain?: boolean } = {}) => {
    const code = newCode();
    const fc = frozen(code, o);
    const res = await call(cookie, 'POST', '/cases', {
      code,
      moment: 'broken',
      source: 'error_card',
      situation: 'publish_failed',
      route: '/?session=:x',
      evidence: { frozenCase: fc },
      answers: [{ card: 'happened.publish', answer: 'stopped', label: 'It stopped', at: Date.now(), ...(o.typed ? { typed: o.typed } : {}) }],
      ...(o.words ? { words: o.words } : {}),
    });
    expect(res.status).toBe(201);
    await cp.help.flushEvidence();
    if (o.send !== false) expect((await call(cookie, 'POST', `/cases/${code}/send`, { confirmed: true })).status).toBe(200);
    // The send route drains the outbox once by itself; tests then send what is due
    await new Promise((r) => setTimeout(r, 20));
    if (o.drain !== false) await issues.drainOutbox(true);
    return { code, requestId: (fc.events.find((e) => e.kind === 'request') as { requestId: string } | undefined)?.requestId ?? '' };
  };
  return { cp, gh, admin, ruth, tom, quince, call, issues, serverLine, fileBroken, tmp };
}

const outwardHasNoSeeds = (text: string) => {
  const low = text.toLowerCase();
  return SEEDS.filter((s) => low.includes(s));
};

describe('the export gate', () => {
  it('lets only allowlisted values and the checked summary out; seeded names, emails and page text never leave', async () => {
    const t = await setup();
    await t.serverLine('b-seed01-1');
    const { code } = await t.fileBroken(t.ruth, { requestId: 'b-seed01-1', error: true, words: `It broke on ${SEED.pageTitle} after ${SEED.typedName} sent me ${SEED.upload}`, typed: `${SEED.typedName} told me to` });
    // A second report opens its own issue, and both are read back from GitHub
    await t.serverLine('b-seed02-1');
    await t.fileBroken(t.quince, { requestId: 'b-seed02-1', error: true, os: 'windows', words: `${SEED.member} said the same` });
    await t.issues.drainOutbox(true);
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    expect(t.gh.issues.size).toBe(2);
    // Everything that left for GitHub: titles, bodies, labels, the bundle, the strip and the reproduction steps
    const out = t.gh.outwardText();
    expect(out.length).toBeGreaterThan(2000);
    expect(outwardHasNoSeeds(out)).toEqual([]);
    expect(out).toContain('pnpm repro --case');
    expect(out).toContain('schemaVersion');
    // Changed by design (decision 59): no "Person #N"; the reporter is their role and device only
    expect(out).toContain('**Reporter:** volunteer, iPad');
    expect(out).not.toMatch(/Person #\d/);
    expect(out).toContain('PUBLISH_FAILED');
    expect(out).toContain('TypeError');
    expect(out).toContain('Stitched trace');
    expect(out).toMatch(/control-plane error `PUBLISH_FAILED` \[`b-seed01-1`\]/);
    expect(out).toContain('<typed text');
    // The receipt's "what leaves" shows exactly what went, and it is the same gated text
    const receipt = HelpReceiptSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}/receipt`)).json());
    expect(receipt.outward.state).toBe('sent');
    expect(receipt.outward.line).toContain('Staying in Halley: your words');
    // Fix round 6: the failed step is what they were doing, so the person's meter has no empty goal circle
    expect(receipt.completeness.items.find((i) => i.id === 'goal')?.ok).toBe(true);
    expect(outwardHasNoSeeds(`${receipt.outward.title} ${receipt.outward.body}`)).toEqual([]);
    // Inside the church the words are all there (the person's own receipt, the developer's page)
    expect(receipt.sentence).toContain(SEED.pageTitle);
    const dev = HelpDeveloperCaseSchema.parse(await (await t.call(t.admin, 'GET', `/cases/${code}/developer`)).json());
    expect(dev.trail.join('\n')).toContain(SEED.typedName);
    expect(dev.forCodingAgent).toContain('pnpm repro --case');
    expect(outwardHasNoSeeds(dev.forCodingAgent)).toEqual([]);
  });

  it('a control case must fail: free text with a seeded name or email is refused, and the issue is held, not sent', async () => {
    const people = [{ name: SEED.member, email: SEED.memberEmail }, { name: 'Will Grace', email: 'will@church.org' }];
    const gate = new ExportGate(buildNeedles({ people, setupValues: ['stmarks/thecrossing.website'], insideTexts: [`Our ${SEED.pageTitle} page`], exportTokens: ['TypeError'] }));
    expect(() => gate.summary(`${SEED.member} could not publish`)).toThrow(GateRefusal);
    expect(() => gate.summary(`Publish failed for ${SEED.memberEmail}`)).toThrow(GateRefusal);
    expect(() => gate.summary('The family picnic page failed')).toThrow(GateRefusal);
    expect(() => gate.summary('Will Grace reported it')).toThrow(GateRefusal);
    expect(() => gate.v('label', 'ruth.ashcombe')).toThrow(GateRefusal);
    expect(() => gate.v('route', '/p/ashcombe-family-picnic')).toThrow(GateRefusal);
    expect(() => gate.seal({ body: 'see thecrossing.website' })).toThrow(GateRefusal);
    // Ordinary words that are also names pass when they are not written as names
    expect(gate.summary('The publish request will fail with PUBLISH_FAILED; a TypeError in publishNow follows.')).toContain('PUBLISH_FAILED');
    expect(findLeak('nothing personal here', gate.needles)).toBeNull();

    // End to end: a part of the issue that carries a known name is held back. The issue opens without
    // it and says so by name and reason (fix round 1).
    const t = await setup();
    // Someone whose surname is a word Halley's own text uses (the Reproduce section names Playwright)
    await t.cp.app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'bea@volunteers.org', name: 'Bea Playwright' }) });
    await t.serverLine('b-held01-1');
    const { code } = await t.fileBroken(t.ruth, { requestId: 'b-held01-1' });
    expect(t.gh.issues.size).toBe(1);
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.body).toMatch(/> \*\*Held back by the export gate:\*\* .*\(a name from the people list\)/);
    expect(`${issue.title}\n${issue.body}`.toLowerCase()).not.toContain('playwright');
    for (const seed of SEEDS) expect(`${issue.title}\n${issue.body}`.toLowerCase()).not.toContain(seed);
    // Halley says what was held back and why (the field and the reason, never the words)
    const board = HelpBoardSchema.parse(await (await t.call(t.admin, 'GET', '/board')).json());
    expect(board.outbox.some((o) => o.state === 'held' && o.caseCode === code && /\(a name from the people list\)/.test(o.reason ?? ''))).toBe(true);
    const receipt = HelpReceiptSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}/receipt`)).json());
    expect(receipt.outward.held.length).toBeGreaterThan(0);
    expect(receipt.outward.held.every((h) => h.reason === 'a name from the people list')).toBe(true);
  });

  it('fix round 5: Halley\'s own title words are never held, even when an error message repeats them', () => {
    const gate = new ExportGate(buildNeedles({ people: [], setupValues: [], insideTexts: ['Could not create drafts: constraint failed in stuck queue'] }));
    expect(gate.seal({ title: '[help][broken][drafts] A draft would not open during draft.create' }).title).toContain('[drafts]');
    expect(gate.seal({ title: '[help][stuck][editor] Problem' }).title).toContain('[stuck]');
  });

  it('with the owner\'s "wait for an admin" policy, a distrusted field holds the issue until an admin sends it without it (fix round 1)', async () => {
    const t = await setup();
    t.issues.gateHeldPolicy = 'wait_for_admin';
    await t.cp.app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'bea@volunteers.org', name: 'Bea Playwright' }) });
    await t.serverLine('b-held02-1');
    await t.fileBroken(t.ruth, { requestId: 'b-held02-1' });
    expect(t.gh.issues.size).toBe(0);
    const board = HelpBoardSchema.parse(await (await t.call(t.admin, 'GET', '/board')).json());
    const heldItem = board.outbox.find((o) => o.state === 'held')!;
    expect(heldItem.reason).toMatch(/a name from the people list/);
    // Try now: an admin sends it without the field
    await t.call(t.admin, 'POST', `/outbox/${heldItem.id}/retry`, {});
    expect(t.gh.issues.size).toBe(1);
  });
});

describe('fingerprints and folding', () => {
  it('is code + top 3 Halley frames (no line numbers, hashed paths) + route + step, versioned', () => {
    const base = { trigger: { kind: 'error_boundary' as const, route: '/?session=:x', action: 'publish.start' }, serverErrorCodes: [], situation: 'app_crashed', route: null };
    const frames = (line: number, hash: string) => [ev(1, 1, { kind: 'error', source: 'boundary', name: 'TypeError', frames: [{ file: `assets/index-${hash}.js`, line, col: 3, fn: 'publishNow' }, { file: `assets/index-${hash}.js`, line, col: 9, fn: 'onClick' }, { file: '<external>' }, { file: 'assets/vendor-Zz99Yy.js', line, col: 1, fn: 'run' }] })];
    const a = caseFingerprint({ ...base, events: frames(1, 'Ab12Cd') });
    const b = caseFingerprint({ ...base, events: frames(77, 'Qw34Er') });
    expect(a.hash).toBe(b.hash);
    // Changed by design (fix round 1, v2): minified bundle frames are keyed by file only
    expect(a.v).toBe(3); // changed by design: v3 maps minified frames first (decision 25)
    expect(a.parts.code).toBe('TypeError');
    expect(a.parts.frames).toHaveLength(3);
    expect(a.parts.frames[0]).toMatch(/^[a-f0-9]{8}:$/);
    expect(a.key).not.toContain('index');
    const other = caseFingerprint({ ...base, trigger: { ...base.trigger, action: 'image.upload' }, events: frames(1, 'Ab12Cd') });
    expect(other.hash).not.toBe(a.hash);
    // A server error code is the code (changed by design, decision 61: no root-cause key)
    const srv = caseFingerprint({ ...base, events: [], serverErrorCodes: ['PUBLISH_FAILED'] });
    expect(srv.parts.code).toBe('PUBLISH_FAILED');
    expect('rootKey' in srv).toBe(false);
  });

  // Changed by design (decision 61): grouping is the fingerprint plus outages only; no root-cause grouping
  it('keeps different-looking cases apart even when they share one server error code', async () => {
    const t = await setup();
    await t.serverLine('b-root01-1', 'RUNNER_EXITED_UNEXPECTEDLY');
    await t.fileBroken(t.ruth, { requestId: 'b-root01-1' });
    await t.serverLine('b-root02-1', 'RUNNER_EXITED_UNEXPECTEDLY');
    await t.fileBroken(t.tom, { requestId: 'b-root02-1', route: '/api/sessions/:x/uploads', action: 'image.upload' });
    expect(t.gh.issues.size).toBe(2);
    expect([...t.gh.issues.values()].flatMap((i) => i.comments).some((c) => c.body.includes('grouped by root cause'))).toBe(false);
  });
});

describe('the outbox', () => {
  it('never loses an intent: retries with a visible reason, and "Send it to the developer again" sends it now', async () => {
    const t = await setup({ failGitHub: [{ status: 401, message: 'Bad credentials' }] });
    await t.serverLine('b-out01-1');
    const { code } = await t.fileBroken(t.ruth, { requestId: 'b-out01-1', drain: false });
    expect(t.gh.issues.size).toBe(0);
    const board = HelpBoardSchema.parse(await (await t.call(t.admin, 'GET', '/board')).json());
    expect(board.repo).toBe('vrwarp/halley');
    const item = board.outbox.find((o) => o.kind === 'open_issue')!;
    expect(item).toMatchObject({ state: 'waiting', attempts: 1 });
    expect(item.reason).toBe('Waiting to reach the developer, tried 1 time — GitHub said 401: token expired or not accepted');
    expect(board.cases.find((c) => c.code === code)?.issue).toMatchObject({ number: null, state: 'pending' });
    const mine = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case;
    expect(mine.line).toBe('Waiting to reach the developer. Halley keeps trying; nothing is lost.');
    // Not due yet: nothing is sent until its time comes (or someone asks)
    await t.issues.drainOutbox();
    expect(t.gh.issues.size).toBe(0);
    const res = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/retry_github`, {});
    expect(res.status).toBeLessThan(300);
    await new Promise((r) => setTimeout(r, 100));
    expect(t.gh.issues.size).toBe(1);
    const sent = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case;
    expect(sent.line).toBe('Sent to the developer.');
    expect(sent.issue).toMatchObject({ state: 'open', number: 1 });
    expect(HelpBoardSchema.parse(await (await t.call(t.admin, 'GET', '/board')).json()).outbox).toEqual([]);
  });
});

describe('the Help board, ideas and retention', () => {
  it('editors and admins see the board; only admins check GitHub or change settings', async () => {
    const t = await setup();
    const login = async (email: string) => (await t.cp.app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name: 'Joy' }) })).headers.get('set-cookie')!.split(';')[0]!;
    await t.cp.app.request('/api/admin/allowlist', { method: 'POST', headers: { Cookie: t.admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'email', value: 'joy@example.org', role: 'editor' }) });
    const joy = await login('joy@example.org');
    expect((await t.call(joy, 'GET', '/board')).status).toBe(200);
    expect((await t.call(t.ruth, 'GET', '/board')).status).toBe(403);
    expect((await t.call(joy, 'POST', '/board/check')).status).toBe(200);
    // Fix round 4 (decision 64): the disk cap is an admin setting with the others
    expect((await t.call(joy, 'PUT', '/settings', { helpDailyCapUsd: 1, developerName: null, helpCapMb: 300 })).status).toBe(403);
    expect((await t.call(joy, 'POST', '/sync')).status).toBe(403);
  });

  it('completeness is checked by code per case type, and says why what is missing is missing', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'most_broken', source: 'button', situation: 'server_unreachable', answers: [] });
    const r = HelpReceiptSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}/receipt`)).json());
    expect(r.completeness.items.map((i) => i.id)).toEqual(['device', 'went_dark', 'last_good', 'server_lines']);
    expect(r.completeness.items.find((i) => i.id === 'server_lines')?.why).toBe('Server logs: will be added when Halley is back');
    expect(r.completeness.items.find((i) => i.id === 'went_dark')?.fill).toBe('dark_when');
    expect(r.completeness.line).toMatch(/^What the developer will get: the device ✗/);
  });

  it('ideas become a crisp request on GitHub, with the words kept in Halley', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', {
      code,
      moment: 'idea',
      source: 'button',
      situation: 'idea',
      answers: [
        { card: 'idea.what', answer: 'typed', label: 'Something else', typed: `Let ${SEED.typedName} post the rota`, at: Date.now() },
        { card: 'idea.often', answer: 'weekly', label: 'Every week', at: Date.now() },
      ],
    });
    const r = HelpReceiptSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}/receipt`)).json());
    expect(r.completeness.enough).toBe(true);
    expect(r.sentence).toContain('How often: every week.');
    await t.call(t.ruth, 'POST', `/cases/${code}/send`, { confirmed: true });
    await t.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.labels).toContain('help:idea');
    expect(outwardHasNoSeeds(t.gh.outwardText())).toEqual([]);
  });

  // Changed by design (decision 66): no numbered questions by email; a reply's words go into the case as they are

  // Changed by design (decision 64): one disk cap replaces the ten settings; nothing goes by age
  it('retention is one disk cap: under it nothing goes, however old; over it the oldest case goes unless its issue is open', async () => {
    const t = await setup();
    // Fix round 4 (decision 64): one place for the cap, Admin's Help settings; no /retention route
    expect((await t.call(t.admin, 'PUT', '/retention', { helpCapMb: 100 })).status).toBe(404);
    const put = await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 1, developerName: null, helpCapMb: 100 });
    expect(await put.json()).toMatchObject({ helpCapMb: 100 });
    expect((await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 1, developerName: null, helpCapMb: 5 })).status).toBe(400);
    const old = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code: old, moment: 'stuck', source: 'button', answers: [] });
    // Newest first on the board
    const listed = HelpBoardSchema.parse(await (await t.call(t.admin, 'GET', '/board')).json()).cases.map((c) => c.code);
    expect(listed).toEqual([old]);
    await t.serverLine('b-keep-1');
    const kept = await t.fileBroken(t.ruth, { requestId: 'b-keep-1' });
    const longAgo = new Date(Date.now() - 400 * 86_400_000).toISOString();
    t.cp.db.prepared('UPDATE help_cases SET created_at = ?').run(longAgo);
    expect((await t.cp.help.retention()).deletedCases).toBe(0);
    // Over the cap: the oldest case goes, the one with an open issue stays
    await fs.writeFile(path.join(t.tmp, 'help', 'cases', old, 'filler.bin'), Buffer.alloc(101 * 1024 * 1024, 32));
    const r = await t.cp.help.retention();
    expect(r.deletedCases).toBe(1);
    expect(t.cp.help.store.getCaseByCode(old)).toBeNull();
    expect(t.cp.help.store.getCaseByCode(kept.code)).not.toBeNull();
    expect((await t.cp.help.usage()).capBytes).toBe(100 * 1024 * 1024);
  });
});

describe("Joy's world (fix round 1)", () => {
  it('one sitting, one case: Help opened again adds to the first case as a new moment, and never makes it vaguer', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'button', situation: 'preview_not_loading', answers: [{ card: 'happened.edit', answer: 'preview', label: "The preview didn't load", at: 1 }] });
    // The same sitting: a fresh conversation (general, stuck) joins the first case
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'button', situation: 'general', answers: [{ card: 'hoping', answer: 'not_sure', label: "I'm not sure", at: 2 }] })).status).toBe(201);
    const row = t.cp.help.store.getCaseByCode(code)!;
    expect(row.situation).toBe('preview_not_loading');
    expect(row.moment).toBe('broken');
    expect(JSON.parse(row.answers_json)).toHaveLength(2);
    expect(t.cp.help.store.listCases().filter((r) => r.person_email === row.person_email)).toHaveLength(1);
  });

  it('the helper panel is for helping someone else: the person who had the problem never sees it on their own case', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.admin, 'POST', '/cases', { code, moment: 'broken', source: 'button', situation: 'publish_failed', answers: [] });
    const own = (await (await t.call(t.admin, 'GET', `/cases/${code}`)).json()).case;
    expect(own.ownProblem).toBe(true);
    const other = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code: other, moment: 'broken', source: 'button', situation: 'publish_failed', answers: [] });
    expect((await (await t.call(t.admin, 'GET', `/cases/${other}`)).json()).case.ownProblem).toBe(false);
  });
});

describe("the developer's issue tells the truth (fix round 1)", () => {
  /** A case with a publish 502, the ids given, Help's own steps around it, and server lines as given. */
  async function fileCase(t: Awaited<ReturnType<typeof setup>>, o: { prefix: string; lines?: Array<Record<string, unknown>>; status?: number; route?: string; moment?: 'broken' | 'most_broken'; situation?: string; action?: string }) {
    const code = newCode();
    const now = Date.now();
    const route = o.route ?? '/api/sessions/:x/publish';
    const id = (n: number) => `${o.prefix}-${n}`;
    const fc: FrozenCase = {
      v: HELP_EVENT_SCHEMA_VERSION,
      code,
      createdAt: now,
      expiresAt: now + 86_400_000,
      deviceId: '7K',
      trigger: { kind: 'http_5xx', route, method: route.endsWith('/me') ? 'GET' : 'POST', status: o.status ?? 502, ...(o.action === '' ? {} : { action: o.action ?? 'publish.start' }) },
      events: [
        ev(now - 9000, 1, { kind: 'device', os: 'ipados', browser: 'safari', deviceClass: 'tablet', screenW: 1024, screenH: 768, dpr: 2, standalone: false, deviceId: '7K', appBuild: 'index-Ab12Cd' }),
        ev(now - 8000, 2, { kind: 'screen', screen: 'editor', route: '/?session=:x' }),
        ev(now - 7500, 3, { kind: 'request', requestId: id(3), method: 'GET', route: '/api/sessions', outcome: 'ok', status: 200, ms: 9 }),
        ev(now - 7000, 4, { kind: 'request', requestId: id(2), method: 'GET', route: '/api/help/status', outcome: 'ok', status: 200, ms: 3 }),
        ev(now - 6000, 5, { kind: 'tap', role: 'button', label: 'help-button' }),
        ev(now - 5900, 6, { kind: 'intent', action: 'help.open' }),
        ev(now - 5800, 7, { kind: 'request', requestId: id(4), method: 'POST', route: '/api/help/agent', outcome: 'ok', status: 200, ms: 30 }),
        ev(now - 5700, 8, { kind: 'tap', role: 'button', label: 'help-close' }),
        ...(o.action === '' ? [] : [ev(now - 3000, 9, { kind: 'intent', action: o.action ?? 'publish.start' })]),
        ev(now - 2900, 10, { kind: 'tap', role: 'button', label: 'editor.publish' }),
        ev(now - 2000, 11, { kind: 'request', requestId: id(31), method: route.endsWith('/me') ? 'GET' : 'POST', route, outcome: 'http_error', status: o.status ?? 502, ms: 11 }),
      ],
    };
    if (o.lines) {
      const dir = path.join(t.tmp, 'logs', 'control-plane');
      await fs.mkdir(dir, { recursive: true });
      await fs.appendFile(path.join(dir, '2026-12-15T09-00-00.000Z-1-1.jsonl'), o.lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    }
    const res = await t.call(t.ruth, 'POST', '/cases', { code, moment: o.moment ?? 'broken', source: 'error_card', situation: o.situation ?? 'publish_failed', route: '/?session=:x', evidence: { frozenCase: fc }, answers: [] });
    expect(res.status).toBe(201);
    await t.cp.help.flushEvidence();
    await t.issues.sendCase(code, 'auto');
    await t.issues.drainOutbox(true);
    return { code, id, now };
  }

  const bundleOf = (body: string) => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(body)![1]!) as { evidence: { requests: Array<{ requestId: string }>; serverLines: Array<Record<string, unknown>>; otherTraffic?: unknown[] }; reproduction: { steps: Array<{ do: string; label?: string; action?: string }> } };

  it('every evidence link names the record with the same request id (exact match: -3 is not -31)', async () => {
    const t = await setup();
    const at = new Date().toISOString();
    const { id } = await fileCase(t, { prefix: 'b-exact1', lines: [{ ts: at, level: 'info', code: 'HTTP_REQUEST', msg: 'http request', requestId: 'b-exact1-3', method: 'GET', path: '/api/sessions', status: 200, durationMs: 4 }] });
    const issue = [...t.gh.issues.values()][0]!;
    const bundle = bundleOf(issue.body);
    const links = [...issue.body.matchAll(/\[`(b-[a-z0-9]+-\d+)`\][^\n]*?→ `evidence\.requests\[(\d+)\]`/g)];
    expect(links.length).toBeGreaterThan(0);
    for (const [, rid, n] of links) expect(bundle.evidence.requests[Number(n)]!.requestId).toBe(rid);
    expect(issue.body).toContain(`[\`${id(31)}\`]`);
  });

  it('a proxy 502 with no server line: triage blames what is in front of Halley, the failing request has its own row, polling is a count, durations are words', async () => {
    const t = await setup();
    const base = Date.now() - 4000;
    const lines = [2, 5, 6, 7].map((n, i) => ({ ts: new Date(base + i * 300).toISOString(), level: 'info', code: 'HTTP_REQUEST', msg: 'http request', requestId: `b-proxy1-${n}`, method: 'GET', path: '/api/help/status', status: 200, durationMs: 2 }));
    const { id } = await fileCase(t, { prefix: 'b-proxy1', lines });
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.body).toMatch(/\*\*Triage:\*\* Cause \([a-z ]+\): POST \/api\/sessions\/:x\/publish answered 502 in 11 ms with no server line for its request id: the answer came from in front of Halley/);
    expect(issue.body).not.toMatch(/app error ApiError/);
    expect(issue.body).toContain('`network / proxy in front of control-plane`');
    expect(issue.body).toContain(`**→** \`${id(31)}\``);
    expect(issue.body).toContain('**no server line**');
    // Changed by design (decision 53): Help's own polling folds into the Help count
    expect(issue.body).toMatch(/_\+\d+ Help lines? \(Halley Help's own requests and notes\) not listed/);
    expect(issue.body.split('### JSON bundle')[0]).not.toContain('{"durationMs"');
    expect(issue.body).toContain('after 11 ms');
    // Help's own steps fold into one line in the strip and stay out of the reproduction
    expect(issue.body).toMatch(/\d+\. used Help \(\d+ steps; the replay in Halley shows them\)/);
    expect(issue.body).not.toMatch(/tap button `help-close`/);
    const repro = bundleOf(issue.body).reproduction.steps;
    expect(repro.some((s) => (s.label ?? '').startsWith('help') || (s.action ?? '').startsWith('help.'))).toBe(false);
    // The goal comes from the failing step when nobody confirmed one
    expect(issue.body).toContain('Publish your changes · goal confidence: from the failing step');
    // Fix round 6: nothing to replay, so no Reproduce section, and the case page says the issue's reason
    expect(issue.body).not.toContain('### Reproduce');
    expect(issue.body).toContain('Reproduced: no replay check (in front of Halley)');
    const caseCode = /case `(HLP-[A-Z0-9-]+)`/.exec(issue.body)![1]!;
    const dev = (await (await t.call(t.admin, 'GET', `/cases/${caseCode}/developer`)).json()) as { brief: { triage: string }; noReplay: string | null; forCodingAgent: string; trace: Array<{ text: string }> };
    expect(dev.brief.triage).toContain('Reproduced: no replay check (in front of Halley)');
    expect(dev.brief.triage).not.toContain('not attempted');
    expect(dev.noReplay).toBe('no replay check (in front of Halley)');
    expect(dev.forCodingAgent).not.toContain('not attempted');
    expect(dev.forCodingAgent).not.toContain('### Reproduce');
  });

  it('one 502 on one phone is not "Halley is down": no critical severity, no server-down label', async () => {
    const t = await setup();
    await fileCase(t, { prefix: 'b-blip1', route: '/api/auth/me', moment: 'most_broken', situation: 'server_unreachable', action: '' });
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.labels).not.toContain('severity:critical');
    expect(issue.labels).not.toContain('help:server-down');
    // Fix round 3 (theme E): Halley answered this filing, so it is not "Halley unreachable" at all
    expect(issue.title).not.toContain('[most-broken]');
    expect(issue.title).not.toContain('Halley unreachable');
    expect(issue.title).toMatch(/^\[help\]\[broken\]\[auth\] One request failed while Halley answered/);
    expect(issue.labels).toContain('severity:medium');
    expect(issue.body).toContain('One request on one device failed; Halley answered the rest.');
  });

  it('changed by design (decision 31): matched only by time, every line goes in full, the ones from other sessions labelled "not matched by request id"', async () => {
    const t = await setup();
    const base = Date.now() - 5000;
    const lines = [
      ...[1, 2, 3].map((n) => ({ ts: new Date(base + n * 100).toISOString(), level: 'info', code: 'HTTP_REQUEST', msg: 'http request', requestId: `b-other9-${n}`, method: 'GET', path: '/api/sessions', status: 200, durationMs: 3 })),
      { ts: new Date(base + 900).toISOString(), level: 'error', code: 'PUBLISH_FAILED', msg: 'publish failed', requestId: 'b-other9-4' },
    ];
    // The case's own ids match nothing, so the time window is used
    await fileCase(t, { prefix: 'b-alone1', lines });
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.body).toContain('**not matched by request id**');
    expect(issue.body).toContain('4 from other sessions, each marked `notMatchedById`');
    const bundle = bundleOf(issue.body);
    const out = bundle.evidence.serverLines as Array<{ code?: string; requestId?: string; route?: string; status?: number; notMatchedById?: boolean }>;
    // In full: the other session's lines with their ids, route and status, each labelled
    for (const n of [1, 2, 3, 4]) expect(out.find((l) => l.requestId === `b-other9-${n}`)?.notMatchedById).toBe(true);
    expect(out.find((l) => l.requestId === 'b-other9-1')).toMatchObject({ route: '/api/sessions', status: 200 });
    expect(out.some((l) => l.code === 'PUBLISH_FAILED')).toBe(true);
    expect((bundle.evidence as { otherTraffic?: unknown }).otherTraffic).toBeUndefined();
    expect((bundle.evidence as { linesFromOtherSessions?: number }).linesFromOtherSessions).toBe(4);
    // The stitched trace says so on each such line
    expect(issue.body).toMatch(/_\(not matched by request id\)_ control-plane error `PUBLISH_FAILED`/);
  });
});

describe('the brief tells one consistent truth (fix round 3, theme H)', () => {
  it('a goal Help is fairly sure of is offered for one tap; tried and offered are on the issue; never "confirmed" beside a guessed goal', async () => {
    const t = await setup();
    await t.serverLine('b-brh01-1');
    const { code } = await t.fileBroken(t.ruth, { requestId: 'b-brh01-1', send: false, drain: false });
    // Changed by design (decision 49): pressed Publish in the publish window, the goal is known, so no question is asked
    // She looked at the things to try, and sent it without taking the way round
    expect((await t.call(t.ruth, 'POST', `/cases/${code}/enrich`, { answers: [{ card: 'short.try', answer: 'publish_later', label: 'Publish later', at: Date.now() }] })).status).toBe(200);
    expect((await t.call(t.ruth, 'POST', `/cases/${code}/send`, { confirmed: true })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    await t.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()].at(-1)!;
    expect(issue.body).toContain("- Tried from Help's cards: `publish_later`");
    // Decision 57 (descoped): no workaround lines
    expect(issue.body).not.toMatch(/[Ww]orkaround|Way round/);
    expect(issue.body).not.toContain('Confirmed by the reporter');
    expect(issue.body).toContain('Read and sent by the reporter; the goal was not confirmed');
    // The case page lists the same questions as the issue
    const dev = (await (await t.call(t.admin, 'GET', `/cases/${code}/developer`)).json()) as { brief: { questions: string[]; alreadyTried: string[]; triage: string } };
    expect(dev.brief.questions.some((q) => q.startsWith('what you were hoping to do') || q.toLowerCase().includes('goal'))).toBe(true);
    expect(dev.brief.alreadyTried).toContain('Tried from Help: publish later');
    expect(dev.brief.triage).toContain('Reproduced: not attempted');
  });
});

describe('issue text details (fix round 3, should fix)', () => {
  it('"Seen" is readable, "frames -" is left out when there are none', async () => {
    const { readableIso } = await import('../src/help/brief.js');
    expect(readableIso('2026-12-16T03:23:21.956Z')).toBe('16 Dec 03:23:21 UTC');
    const t = await setup();
    await t.serverLine('b-txt01-1');
    await t.fileBroken(t.ruth, { requestId: 'b-txt01-1' });
    const issue = [...t.gh.issues.values()].at(-1)!;
    expect(issue.body).toMatch(/\*\*Seen:\*\* 1 person, 1 time, first \d{1,2} [A-Z][a-z]{2} \d\d:\d\d:\d\d UTC/);
    expect(issue.body).not.toMatch(/\*\*Seen:\*\* .*\d{4}-\d\d-\d\dT/);
    expect(issue.body).not.toContain('frames -');
  });
});

describe('"Already tried" is truthful (decision 57)', () => {
  it('fix round 5: "Skip this" and the other card controls are never something tried', async () => {
    const { triedFromAnswers } = await import('../src/help/brief.js');
    const a = (answer: string, label: string) => ({ card: 'publish.try', answer, label, at: 1 });
    expect(triedFromAnswers([a('skip_this', 'Skip this'), a('send_now', 'Send it'), a('ask_joy', 'Ask Joy now'), a('reload', 'Reload the page')])).toEqual(['reload the page']);
  });
});

describe('decision 53: Help\'s own lines fold into one count in the evidence table', () => {
  it('lists Halley\'s lines, folds Help\'s info lines into "+N Help lines", and keeps Halley\'s own story and warnings listed', async () => {
    const { evidenceTable } = await import('../src/help/brief.js');
    const gate = new ExportGate(buildNeedles({ people: [], setupValues: [], insideTexts: [], exportTokens: [] }));
    const ts = (n: number) => new Date(Date.UTC(2026, 11, 16, 3, 0, n)).toISOString();
    const lines = [
      { ts: ts(1), component: 'control-plane', level: 'info', code: 'HELP_CASE_FILED', requestId: 'x-1' },
      { ts: ts(2), component: 'control-plane', level: 'info', code: 'HTTP_REQUEST', method: 'POST', route: '/api/help/cases/:x/enrich', status: 200, requestId: 'x-2' },
      { ts: ts(3), component: 'control-plane', level: 'error', code: 'PUBLISH_FAILED', requestId: 'b-a-1' },
      { ts: ts(4), component: 'control-plane', level: 'warn', code: 'HELP_OUTBOX_RETRY', requestId: 'x-3' },
      { ts: ts(5), component: 'control-plane', level: 'info', code: 'CP_START' },
    ];
    const out = evidenceTable({ events: [], server: null } as never, gate, lines).join('\n');
    expect(out).toContain('PUBLISH_FAILED');
    expect(out).toContain('HELP_OUTBOX_RETRY');
    expect(out).toContain('CP_START');
    expect(out).not.toContain('HELP_CASE_FILED');
    expect(out).not.toContain('/api/help/cases/:x/enrich');
    expect(out).toContain('_+2 Help lines');
  });
});

describe('closing on GitHub closes the case', () => {
  it('closed as completed: "This is sorted now", never "fixed", and nothing more on GitHub; reopened, it is open again', async () => {
    const t = await setup();
    const { code } = await t.fileBroken(t.ruth, { requestId: 'b-front1-1' });
    const issue = [...t.gh.issues.values()].at(-1)!;
    const comments = issue.comments.length;
    // The developer closes it on GitHub (a rebuild sorted it)
    issue.state = 'closed';
    issue.state_reason = 'completed';
    await t.issues.syncAll(true);
    const row = t.cp.help.store.getCaseByCode(code)!;
    expect(row.outcome).toBe('closed');
    const closed = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case;
    expect(closed).toMatchObject({ line: 'This is sorted now. Thank you for telling us.', outcome: 'closed', issue: { state: 'closed' } });
    await t.issues.drainOutbox(true);
    expect(issue.comments.length).toBe(comments);
    // Closed issues are not read again; the dot on My help says something is new until the case is read
    expect(HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case.news).toBe(false);
    // Reopened on GitHub: the next read of an open issue opens the case again
    issue.state = 'open';
    issue.state_reason = null;
    await t.issues.syncIssue(t.issues.getIssue(row.issue_id)!);
    expect(t.cp.help.store.getCaseByCode(code)!.outcome).toBeNull();
    expect(t.issues.line(t.cp.help.store.getCaseByCode(code)!)).toBe('Sent to the developer.');
  });

  it('closed as not planned: "This won\'t change soon"', async () => {
    const t = await setup();
    const { code } = await t.fileBroken(t.ruth, { requestId: 'b-front2-1' });
    const issue = [...t.gh.issues.values()].at(-1)!;
    issue.state = 'closed';
    issue.state_reason = 'not_planned';
    await t.issues.syncAll(true);
    const row = t.cp.help.store.getCaseByCode(code)!;
    expect(row.outcome).toBe('wont_fix');
    expect(t.issues.line(row)).toBe("This won't change soon. Thank you for telling us.");
  });
});

describe('Help never breaks the app (fix round 3, theme C)', () => {
  it('when Help\'s own code threw, the issue says Help caused it and files it under area:help', async () => {
    const { gh, ruth, fileBroken } = await setup();
    await fileBroken(ruth, { error: true, helpFrames: true, noRequest: true });
    const issue = [...gh.issues.values()].at(-1)!;
    expect(issue.labels).toContain('area:help');
    expect(issue.title).toMatch(/^\[help\]\[[a-z-]+\]\[help\] /);
    expect(issue.body).toContain('Halley Help itself caused this');
  });
});

describe('source maps kept on the server (decision 25)', () => {
  it('the brief, the triage and the fingerprint use real names; the map is never served to a browser', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-help-maps-'));
    tmpDirs.push(root);
    const dist = path.join(root, 'web', 'dist');
    await fs.mkdir(path.join(dist, 'assets'), { recursive: true });
    await fs.writeFile(path.join(dist, 'index.html'), '<!doctype html><script type="module" src="/assets/index-Ab12Cd.js"></script>');
    await fs.writeFile(path.join(dist, 'assets', 'index-Ab12Cd.js'), 'function Te(){throw new TypeError}function Qa(){Te()}');
    // A map someone left inside the served folder is still never served
    await fs.writeFile(path.join(dist, 'assets', 'index-Ab12Cd.js.map'), '{"version":3}');
    await fs.mkdir(path.join(root, 'web', 'sourcemaps', 'assets'), { recursive: true });
    // col 0 → sheet.tsx 3:0, the call naming publishNow; col 90 → publish.ts 10:2
    const mappings = [encodeVlq([0, 0, 2, 0, 0]), encodeVlq([90, 1, 7, 2])].join(',');
    await fs.writeFile(path.join(root, 'web', 'sourcemaps', 'assets', 'index-Ab12Cd.js.map'), JSON.stringify({ version: 3, sources: ['../../src/help/sheet.tsx', '../../src/help/publish.ts'], names: ['publishNow'], mappings }));
    const t = await setup({ webDistDir: dist });
    // Not served: the map, in either place; the built file has no sourceMappingURL to follow
    expect((await t.cp.app.request('/assets/index-Ab12Cd.js.map')).status).toBe(404);
    expect((await t.cp.app.request('/sourcemaps/assets/index-Ab12Cd.js.map')).headers.get('content-type') ?? '').not.toContain('json');
    expect(await (await t.cp.app.request('/sourcemaps/assets/index-Ab12Cd.js.map')).text()).not.toContain('publishNow');
    expect(await (await t.cp.app.request('/assets/index-Ab12Cd.js')).text()).not.toContain('sourceMappingURL');
    await t.serverLine('b-map01-1');
    const { code } = await t.fileBroken(t.ruth, { requestId: 'b-map01-1', error: true });
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.body).toContain('web/src/help/publish.ts');
    expect(issue.body).toMatch(/frames `[0-9a-f]{8}:publishNow`/);
    expect(issue.body).not.toContain('index-Ab12Cd');
    const dev = HelpDeveloperCaseSchema.parse(await (await t.call(t.admin, 'GET', `/cases/${code}/developer`)).json());
    expect(dev.brief.fingerprint.v).toBe(3);
  });
});

describe('the stitched trace keeps a Help call the server flagged (found in fix round 3)', () => {
  it("a Help request the phone saw answered stays listed when the server logged an error for it (the agent's 529 falls back to cards)", async () => {
    const t = await setup();
    await t.serverLine('b-pub77-1');
    // The agent's own failure line
    await t.serverLine('b-agt77-2', 'HELP_AGENT_AI_FAILED');
    const code = newCode();
    const fc = frozen(code, { requestId: 'b-pub77-1' });
    fc.events.push(ev(Date.now() - 1000, 30, { kind: 'request', requestId: 'b-agt77-2', method: 'POST', route: '/api/help/agent', outcome: 'ok', status: 200, ms: 30 }));
    fc.events.push(ev(Date.now() - 900, 31, { kind: 'request', requestId: 'b-agt77-3', method: 'GET', route: '/api/help/status', outcome: 'ok', status: 200, ms: 5 }));
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'error_card', situation: 'publish_failed', evidence: { frozenCase: fc }, answers: [] })).status).toBe(201);
    await t.cp.help.flushEvidence();
    const dev = HelpDeveloperCaseSchema.parse(await (await t.call(t.admin, 'GET', `/cases/${code}/developer`)).json());
    expect(dev.trace.some((r) => r.side === 'device' && r.requestId === 'b-agt77-2')).toBe(true);
    expect(dev.trace.some((r) => r.side === 'server' && r.requestId === 'b-agt77-2' && r.text.includes('HELP_AGENT_AI_FAILED'))).toBe(true);
    // An ordinary Help call the server had nothing to say about still folds
    expect(dev.trace.some((r) => r.requestId === 'b-agt77-3')).toBe(false);
  });
});

describe('versions in the brief (fix round 1 leftovers)', () => {
  it('the Service Worker the phone ran and the Astro version the site declares, not "unknown"', async () => {
    const t = await setup();
    (t.cp.github as unknown as { readRepoFile: (p: string, ref: string) => Promise<string | null> }).readRepoFile = async (p) => (p === 'package.json' ? JSON.stringify({ dependencies: { astro: '^5.2.0' } }) : null);
    await t.serverLine('b-ver01-1');
    const code = newCode();
    const fc = frozen(code, { requestId: 'b-ver01-1' });
    fc.events.push(ev(Date.now() - 100, 40, { kind: 'service_worker', event: 'controller_change', version: 'sw-3f2a91c0b7de' }));
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'error_card', situation: 'publish_failed', route: '/?session=:x', evidence: { frozenCase: fc }, answers: [] })).status).toBe(201);
    await t.cp.help.flushEvidence();
    expect((await t.call(t.ruth, 'POST', `/cases/${code}/send`, { confirmed: true })).status).toBe(200);
    await t.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()][0]!;
    const bundle = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(issue.body)![1]!) as { versions: Record<string, string | null> };
    expect(bundle.versions.Astro).toBe('^5.2.0');
    expect(bundle.versions['service worker']).toBe('sw-3f2a91c0b7de');
    expect(bundle.versions['event schema']).toBe(String(HELP_EVENT_SCHEMA_VERSION));
  });
});

describe('the outbox’s reason for a GitHub 403', () => {
  it('says GitHub’s own words, and what to do when Halley’s GitHub access does not reach the help repository', () => {
    expect(githubReason(new HelpGitHubError(403, 'Resource not accessible by integration'))).toBe(
      'GitHub said 403: not allowed (“Resource not accessible by integration”): Halley’s GitHub access can’t write issues there. Install Halley’s GitHub App on the help repository, or set HALLEY_HELP_GITHUB_TOKEN',
    );
    expect(githubReason(new HelpGitHubError(403, 'API rate limit exceeded for installation ID 1.'))).toBe('GitHub said 403: not allowed (“API rate limit exceeded for installation ID 1.”)');
    expect(githubReason(new HelpGitHubError(403, ''))).toBe('GitHub said 403: not allowed (rate limit or permissions)');
  });
});
