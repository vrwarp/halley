/**
 * Halley Help, feedback and GitHub (slice 4), on the server: the export gate with seeded fixtures
 * (and a control case that must fail), fingerprints and folding, the tracker's triggers (including
 * "the running build contains the fix"), the outbox's retries, the ending message, stuck
 * moments that stay in Halley, ideas, clarifying by email and retention.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  HELP_EVENT_SCHEMA_VERSION,
  HelpBoardSchema,
  HelpJoyCardSchema,
  HelpDeveloperCaseSchema,
  HelpHealthBoardSchema,
  HelpReceiptSchema,
  HelpTrackerSchema,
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
import { foundWhen, goalForSituation, parseFixedMessageOk, stageFor } from '../src/help/issues.js';
import { inFrontOfHalley, replayCheckLine, replayCheckNotProof, replayCheckProvesFix } from '@halley/shared';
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
    // A second report folds in as a +1, the fix goes live and the message is approved (changed by design, decision 66: no /ask)
    await t.serverLine('b-seed02-1');
    await t.fileBroken(t.quince, { requestId: 'b-seed02-1', error: true, os: 'windows', words: `${SEED.member} said the same` });
    const issue = [...t.gh.issues.values()][0]!;
    await t.issues.drainOutbox(true);
    const pr = t.gh.openPr(issue.number);
    t.gh.mergePr(pr, 'fix0000000000000000000000000000000000000a');
    t.gh.contains.add('fix0000000000000000000000000000000000000a');
    await t.issues.syncAll(true);
    t.gh.comment(issue.number, '/fixed-message ok anyway');
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    // Everything that left for GitHub: titles, bodies, labels, +1 comments, the bundle, the strip,
    // the reproduction steps and the fixed-message comments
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

    // End to end: a seeded name in a gated field is held back. Changed by design (fix round 1): the
    // gate leaves that field out and opens the issue without it, saying so by name and reason.
    // Changed by design (decision 83): there is no technical summary any more, so the field is the
    // office's reason for sending a stuck case on (decision 45), the other short sentence that leaves
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'button', situation: 'general', answers: [] });
    expect((await t.call(t.admin, 'POST', `/cases/${code}/send-to-developer`, { reason: `${SEED.member} pressed publish` })).status).toBe(200);
    await t.issues.drainOutbox(true);
    expect(t.gh.issues.size).toBe(1);
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.body).toContain('> **Held back by the export gate:** office reason (a name from the people list).');
    for (const seed of SEEDS) expect(`${issue.title}\n${issue.body}`.toLowerCase()).not.toContain(seed);
    // Halley says what was held back and why (the field and the reason, never the words)
    const board = HelpHealthBoardSchema.parse(await (await t.call(t.admin, 'GET', '/health-board')).json());
    expect(board.outbox.some((o) => o.state === 'held' && o.caseCode === code && /office reason \(a name from the people list\)/.test(o.reason ?? ''))).toBe(true);
    const receipt = HelpReceiptSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}/receipt`)).json());
    expect(receipt.outward.held).toEqual([{ field: 'office reason', reason: 'a name from the people list' }]);
  });

  it('fix round 5: Halley\'s own title words are never held, even when an error message repeats them', () => {
    const gate = new ExportGate(buildNeedles({ people: [], setupValues: [], insideTexts: ['Could not create drafts: constraint failed in stuck queue'] }));
    expect(gate.seal({ title: '[help][broken][drafts] A draft would not open during draft.create' }).title).toContain('[drafts]');
    expect(gate.seal({ title: '[help][stuck][editor] Problem' }).title).toContain('[stuck]');
  });

  it('with the owner\'s "wait for an admin" policy, a distrusted field holds the issue until an admin sends it without it (fix round 1)', async () => {
    const t = await setup();
    t.issues.gateHeldPolicy = 'wait_for_admin';
    // Changed by design (decision 83): the distrusted field is the office's reason, not a technical summary
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'button', situation: 'general', answers: [] });
    await t.call(t.admin, 'POST', `/cases/${code}/send-to-developer`, { reason: `${SEED.member} pressed publish` });
    await t.issues.drainOutbox(true);
    expect(t.gh.issues.size).toBe(0);
    const board = HelpHealthBoardSchema.parse(await (await t.call(t.admin, 'GET', '/health-board')).json());
    const heldItem = board.outbox.find((o) => o.state === 'held')!;
    expect(heldItem.reason).toMatch(/office reason/);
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

  it('repeats fold into one issue as +1 comments with new evidence only, a counter in the title, people and times', async () => {
    const t = await setup();
    await t.serverLine('b-fold01-1');
    await t.fileBroken(t.ruth, { requestId: 'b-fold01-1' });
    await t.serverLine('b-fold02-1');
    await t.fileBroken(t.tom, { requestId: 'b-fold02-1', os: 'windows' });
    await t.serverLine('b-fold03-1');
    await t.fileBroken(t.ruth, { requestId: 'b-fold03-1' });
    expect(t.gh.issues.size).toBe(1);
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.title).toMatch(/^\[help\]\[broken\]\[publish\] Publish does not finish during publish\.start \(x3\)$/);
    expect(issue.labels).toEqual(expect.arrayContaining(['help', 'help:broken', 'area:publish', 'severity:high']));
    expect(issue.body).toMatch(/\*\*Fingerprint:\*\* `[a-f0-9]{12}` \(v3\)/);
    // Decision 41: Help's ticket stub with the reference code, as a small text block at the top
    const stub = /```text\n(╭[^\n]*\n│ Halley Help │  │ (HLP-[A-Z0-9-]+) │\n╰[^\n]*)\n```/.exec(issue.body);
    expect(stub).not.toBeNull();
    expect(issue.body.indexOf('```text')).toBeLessThan(issue.body.indexOf('**Triage:**'));
    const folds = issue.comments.filter((c) => c.body.includes('**+1**'));
    expect(folds).toHaveLength(2);
    expect(folds[0]!.body).toContain('2 people, 2 times');
    expect(folds[0]!.body).toContain('`b-fold02-1`');
    expect(folds[0]!.body).not.toContain('b-fold01-1');
    expect(folds[0]!.body).toContain('New kind of device: `windows/safari/tablet`');
    expect(folds[1]!.body).toContain('2 people, 3 times');
    expect(folds[1]!.body).not.toContain('New kind of device');
    // Confidence rises as traces share the cause
    expect(folds[1]!.body).toMatch(/Confidence raised:\*\* likely → near certain/);
    const view = t.issues.issueView(t.issues.listIssues()[0]!);
    expect(view).toMatchObject({ people: 2, times: 3 });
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

describe('the tracker', () => {
  it('stages follow their triggers', () => {
    const o = { likely: false, triaged: false, issueOpen: false, prLinked: false, prMerged: false, buildContainsFix: false, told: false };
    expect(stageFor(o)).toBe('received');
    expect(stageFor({ ...o, likely: true })).toBe('understood');
    expect(stageFor({ ...o, triaged: true })).toBe('understood');
    expect(stageFor({ ...o, issueOpen: true })).toBe('sent');
    expect(stageFor({ ...o, issueOpen: true, prLinked: true })).toBe('working');
    expect(stageFor({ ...o, issueOpen: true, prLinked: true, prMerged: true })).toBe('fixed');
    expect(stageFor({ ...o, issueOpen: true, prMerged: true, buildContainsFix: true })).toBe('fixed_live');
    expect(stageFor({ ...o, told: true })).toBe('told');
    // Decision 23: `/fixed-message ok` waits for the replay check; `ok anyway` is the one-tap override
    expect(parseFixedMessageOk('/fixed-message ok')).toEqual({ anyway: false });
    expect(parseFixedMessageOk('/fixed-message ok anyway')).toEqual({ anyway: true });
    expect(parseFixedMessageOk('/fixed-message anyway')).toEqual({ anyway: true });
    expect(parseFixedMessageOk('please run /fixed-message ok')).toBeNull();
    // Changed by design (fix round 7): one command; the `/message ok` alias went
    expect(parseFixedMessageOk('/message ok')).toBeNull();
  });

  it('sent → working → fixed (waiting) → fixed, try again only once the running build contains the fix → told after approval', async () => {
    const t = await setup();
    await t.serverLine('b-trk01-1');
    const { code } = await t.fileBroken(t.ruth, { requestId: 'b-trk01-1' });
    const stage = async () => HelpTrackerSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}/tracker`)).json());
    expect((await stage()).stage).toBe('sent');
    expect((await stage()).line).toBe("Sent to the developer. You'll see here when it moves.");
    const n = [...t.gh.issues.keys()][0]!;
    const pr = t.gh.openPr(n);
    await t.issues.syncAll(true);
    expect((await stage()).stage).toBe('working');
    t.gh.mergePr(pr, 'fixabc0000000000000000000000000000000000b');
    await t.issues.syncAll(true);
    expect((await stage()).stage).toBe('fixed');
    expect(t.issues.listIssues()[0]!.fixed_message_json).toBeNull();
    // The update hasn't reached Halley: no ending message, no Try again
    await t.issues.syncAll(true);
    expect((await stage()).stage).toBe('fixed');
    t.gh.contains.add('fixabc0000000000000000000000000000000000b');
    await t.issues.syncAll(true);
    const live = await stage();
    expect(live.stage).toBe('fixed_live');
    expect(live.fixed).toBeNull();
    const view = t.issues.issueView(t.issues.listIssues()[0]!);
    // Decision 72: one neutral ending for every case, never "fixed"
    expect(view.fixedMessage?.text).toBe('The developer changed Halley because of what you told us. Please try it again.');
    // Decision 85: the reporter counts, so one person's report "helped 1 person"
    expect(view.fixedMessage?.thanks).toBe('Your report helped 1 person.');
    expect(view.fixedMessage?.tryAgain).not.toBeNull();
    expect(view.fixedMessage?.approvedAt).toBeNull();
    // Fix round 11: no "Sam is checking the message to send you." in the conversation (the tracker says the stage)
    const thread = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case.thread.map((m) => m.body);
    expect(thread.join('\n')).not.toMatch(/is checking the message/);
    // Joy sees the draft at the same moment
    const board = HelpBoardSchema.parse(await (await t.call(t.admin, 'GET', '/board')).json());
    expect(board.cards.find((c) => c.code === code)?.fixed?.text).toBe(view.fixedMessage?.text);
    // Changed by design (decision 23): Approve and send waits for "failed before ✓ · passes after ✓"
    const waits = await t.call(t.admin, 'POST', `/issues/${view.id}/fixed-message/approve`);
    expect(waits.status).toBe(409);
    expect(((await waits.json()) as { waits: boolean }).waits).toBe(true);
    expect(t.issues.issueView(t.issues.listIssues()[0]!).fixedMessage?.approvedAt).toBeNull();
    const n0 = [...t.gh.issues.keys()][0]!;
    t.gh.comment(n0, '/replay passes fixabc0'); // a pass with no failure before proves nothing
    await t.issues.syncAll(true);
    expect((await t.call(t.admin, 'POST', `/issues/${view.id}/fixed-message/approve`)).status).toBe(409);
    t.gh.comment(n0, '/replay fails recorded');
    t.gh.comment(n0, '/replay passes fixabc0'); // not a commit: it can't show it ran on the fix (fix round 3)
    await t.issues.syncAll(true);
    expect((await t.call(t.admin, 'POST', `/issues/${view.id}/fixed-message/approve`)).status).toBe(409);
    // Changed by design (fix round 3): "passes after" counts only on a build with the fix (here the fix's own
    // commit; the fake's fix id isn't hex, so the pass names it as `pnpm repro` would read it from that Halley)
    await t.issues.recordReplayCheck(t.issues.listIssues()[0]!, { state: 'passes', commit: 'fixabc0000000000000000000000000000000000b' }, 'test');
    // The developer approves with one tap in Halley
    expect((await t.call(t.admin, 'POST', `/issues/${view.id}/fixed-message/approve`)).status).toBe(200);
    const told = await stage();
    expect(told.stage).toBe('told');
    expect(told.fixed?.thanks).toBe('Your report helped 1 person.');
    // Decision 91: no sentence of what changed was written, so none is shown
    expect(told.fixed?.changed).toBeNull();
    expect(told.fixed?.tryAgain).toMatchObject({ route: '/?session=:x' });
    // Try again points at the step that failed (publishing: Tap Publish), even with no goal pinned
    expect(told.fixed?.tryAgain).toMatchObject({ goalId: 'publish', step: 0 });
    await t.issues.drainOutbox(true);
    expect([...t.gh.issues.values()][0]!.comments.some((c) => c.body.includes('went out to 1 person'))).toBe(true);
    // The fix is live and people were told: Halley says so on the issue and closes it (fix round 1; changed by design in fix round 8: "Change live")
    expect([...t.gh.issues.values()][0]!.comments.some((c) => c.body.includes('Change live in `fixabc000000`, people told.'))).toBe(true);
    expect([...t.gh.issues.values()][0]!.state).toBe('closed');
  });

  it('/fixed-message ok on GitHub approves; a fingerprint that returns after the fix reopens the issue', async () => {
    const t = await setup();
    await t.serverLine('b-ret01-1');
    await t.fileBroken(t.ruth, { requestId: 'b-ret01-1' });
    const n = [...t.gh.issues.keys()][0]!;
    t.gh.mergePr(t.gh.openPr(n), 'fixret0000000000000000000000000000000000c');
    t.gh.contains.add('fixret0000000000000000000000000000000000c');
    t.gh.close(n, 'completed');
    await t.issues.syncAll(true);
    // Changed by design (decision 23): `/fixed-message ok` follows the same rule as Halley: it waits
    t.gh.comment(n, '/fixed-message ok');
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    expect(t.issues.issueView(t.issues.listIssues()[0]!).fixedMessage?.approvedAt).toBeNull();
    expect(t.gh.issues.get(n)!.comments.some((c) => c.body.includes('Not sent yet: the message to the people waits for the replay check'))).toBe(true);
    // "Can't be replayed, send anyway" from GitHub: sent, with who and why on the issue and in Halley
    t.gh.comment(n, '/fixed-message ok anyway');
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    const sent = t.issues.issueView(t.issues.listIssues()[0]!).fixedMessage!;
    expect(sent.approvedBy).toContain('GitHub');
    expect(sent.sentAnyway).toMatchObject({ reason: "Can't be replayed" });
    expect(sent.sentAnyway?.by).toContain('GitHub');
    expect(t.gh.issues.get(n)!.comments.some((c) => c.body.includes('**Sent without a replay check.**') && c.body.includes(`"Can't be replayed, send anyway"`))).toBe(true);
    await t.serverLine('b-ret02-1');
    await t.fileBroken(t.tom, { requestId: 'b-ret02-1' });
    expect(t.gh.issues.get(n)!.state).toBe('open');
    expect(t.gh.issues.get(n)!.comments.some((c) => c.body.includes('came back after the fix reached Halley'))).toBe(true);
  });

  // Changed by design (decision 61): a duplicate closed by hand no longer moves cases (no merging)
  it('won’t fix: "Not planned", said plainly (decision 57: no "easier way"); a duplicate closed by hand moves nothing', async () => {
    const t = await setup();
    await t.serverLine('b-wf01-1', 'PUBLISH_FAILED');
    const a = await t.fileBroken(t.ruth, { requestId: 'b-wf01-1' });
    await t.serverLine('b-wf02-1', 'SESSION_START_FAILED');
    const b = await t.fileBroken(t.tom, { requestId: 'b-wf02-1', route: '/api/sessions/:x/wake', action: 'draft.wake' });
    expect(t.gh.issues.size).toBe(2);
    t.gh.close(2, 'duplicate');
    t.gh.comment(2, 'Duplicate of #1');
    await t.issues.syncAll(true);
    const first = t.issues.listIssues().find((i) => i.number === 1)!;
    expect(t.cp.help.store.listCasesByIssue(first.id).map((r) => r.code)).toEqual([a.code]);
    expect(t.cp.help.store.getCaseByCode(b.code)!.issue_id).not.toBe(first.id);
    t.gh.close(1, 'not_planned');
    await t.issues.syncAll(true);
    const tr = HelpTrackerSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${a.code}/tracker`)).json());
    expect(tr.outcome).toBe('wont_fix');
    expect(tr.outcomeLabel).toBe('Not planned');
    expect(tr.line).toBe("This won't change soon. Thank you for telling us.");
  });

  // Changed by design (decision 59): no "Still happening?", no heartbeat, no 👍/👎 brief examples, no "confirmed fixed"
  it('a week later asks nothing, sends no heartbeat, keeps no brief examples and writes no "confirmed fixed"', async () => {
    const t = await setup();
    await t.serverLine('b-still-1');
    const { code } = await t.fileBroken(t.ruth, { requestId: 'b-still-1' });
    const row = t.cp.help.store.getCaseByCode(code)!;
    const weekAgo = new Date(Date.now() - 8 * 86_400_000).toISOString();
    t.cp.help.store.updateCase(row.id, { sent_at: weekAgo });
    t.cp.db.prepared('UPDATE help_issues SET last_moved_at = ?, created_at = ?').run(weekAgo, weekAgo);
    await t.issues.tick({ force: true });
    const tr = (await (await t.call(t.ruth, 'GET', `/cases/${code}/tracker`)).json()) as Record<string, unknown>;
    expect('stillHappening' in tr).toBe(false);
    expect(t.cp.help.store.listMessages(row.id).some((m) => /Still on/.test(m.body))).toBe(false);
    expect((await t.call(t.ruth, 'POST', `/cases/${code}/still`, { still: true })).status).toBe(404);
    t.gh.addLabel(1, 'brief:useful');
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    for (const table of ['help_brief_examples', 'help_pseudonyms']) expect(t.cp.db.prepared("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)).toBeUndefined();
    const comments = [...t.gh.issues.values()][0]!.comments.map((c) => c.body).join('\n');
    expect(comments).not.toMatch(/still happening|Confirmed fixed/i);
    expect([...t.gh.issues.values()][0]!.body).not.toContain('brief:useful');
  });
});

describe('the outbox', () => {
  it('fix round 3: a +1 queued behind an issue that had not opened goes with it, and a waiting row says why it waits', async () => {
    const t = await setup({ failGitHub: [{ status: 401, message: 'Bad credentials' }] });
    await t.serverLine('b-ofl01-1');
    await t.fileBroken(t.ruth, { requestId: 'b-ofl01-1', drain: false });
    await t.serverLine('b-ofl02-1');
    await t.fileBroken(t.tom, { requestId: 'b-ofl02-1', drain: false });
    const board = HelpHealthBoardSchema.parse(await (await t.call(t.admin, 'GET', '/health-board')).json());
    const behind = board.outbox.filter((o) => o.kind !== 'open_issue' && o.state === 'waiting');
    expect(behind.length).toBeGreaterThan(0);
    for (const o of behind) expect(o.reason).toBe('Waiting for its issue to open on GitHub first');
    // Fix round 10: every row names its case
    for (const o of board.outbox) expect(o.caseCode, o.kind).not.toBeNull();
    // One drain: the issue opens, and what waited behind it goes too
    await t.issues.drainOutbox(true);
    const after = HelpHealthBoardSchema.parse(await (await t.call(t.admin, 'GET', '/health-board')).json());
    expect(after.outbox.filter((o) => o.state === 'waiting')).toEqual([]);
  });

  it('never loses an intent: retries with a visible reason, and "Send it to the developer again" sends it now', async () => {
    const t = await setup({ failGitHub: [{ status: 401, message: 'Bad credentials' }] });
    await t.serverLine('b-out01-1');
    const { code } = await t.fileBroken(t.ruth, { requestId: 'b-out01-1', drain: false });
    expect(t.gh.issues.size).toBe(0);
    const board = HelpHealthBoardSchema.parse(await (await t.call(t.admin, 'GET', '/health-board')).json());
    expect(board.repo).toBe('vrwarp/halley');
    const item = board.outbox.find((o) => o.kind === 'open_issue')!;
    expect(item).toMatchObject({ state: 'waiting', attempts: 1 });
    expect(item.reason).toBe('Waiting to reach the developer, tried 1 time — GitHub said 401: token expired or not accepted');
    const tr = HelpTrackerSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}/tracker`)).json());
    expect(tr.line).toBe('Waiting to reach the developer. Halley keeps trying; nothing is lost.');
    // Not due yet: nothing is sent until its time comes (or someone asks)
    await t.issues.drainOutbox();
    expect(t.gh.issues.size).toBe(0);
    const res = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/retry_github`, {});
    expect(res.status).toBeLessThan(300);
    await new Promise((r) => setTimeout(r, 100));
    expect(t.gh.issues.size).toBe(1);
    expect(HelpTrackerSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}/tracker`)).json()).stage).toBe('sent');
  });
});

describe('stuck moments, ideas, email and retention', () => {
  it('stuck moments never open issues: a "hard to find" note and a gap note against the help document', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'button', situation: 'general', answers: [] });
    await t.call(t.ruth, 'PUT', `/cases/${code}/goal`, { state: { goalId: 'publish', words: 'publish', confidence: 'confirmed', step: 0, steps: 2, since: Date.now() } });
    const res = await t.call(t.ruth, 'POST', `/cases/${code}/send`, { confirmed: true });
    expect(((await res.json()) as { result: string }).result).toBe('stuck_note');
    await t.issues.drainOutbox(true);
    expect(t.gh.calls).toHaveLength(0);
    const notes = t.cp.help.stuckNotes();
    expect(notes.some((n) => n.kind === 'hard_to_find' && n.helpId === 'doc.publishing')).toBe(true);
    const receipt = HelpReceiptSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}/receipt`)).json());
    expect(receipt.outward).toMatchObject({ state: 'not_sent', line: 'Nothing goes to GitHub: this stays in Halley.' });
    expect(receipt.completeness).toMatchObject({ kind: 'stuck' });
    // Decision 32: an editor or admin may send it by hand (the person can't, and it never goes by itself)
    expect((await t.call(t.ruth, 'POST', `/cases/${code}/send-to-developer`)).status).toBe(403);
    await t.issues.tick({ force: true });
    expect(t.gh.issues.size).toBe(0);
    const sent = await t.call(t.admin, 'POST', `/cases/${code}/send-to-developer`);
    expect(sent.status).toBe(200);
    expect(((await sent.json()) as { result: string }).result).toBe('sent');
    await t.issues.drainOutbox(true);
    expect(t.gh.issues.size).toBe(1);
    expect([...t.gh.issues.values()][0]!.labels).toContain('help');
    expect(t.cp.help.store.getCaseByCode(code)!.issue_id).not.toBeNull();
  });

  it('fix round 3 (theme I): a stuck case Joy sends by hand carries the goal Bea confirmed, in its title and its text; no "code held back" when there is no code', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'button', situation: 'general', answers: [{ card: 'goal_grid', answer: 'goal.start_draft', label: 'Start a new draft', at: Date.now() }], goal: { words: 'start a new draft', confirmed: true } });
    expect((await t.call(t.admin, 'POST', `/cases/${code}/send-to-developer`)).status).toBe(200);
    await t.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.title).toBe('[help][stuck][app] Start a new draft');
    expect(issue.title).not.toContain('Problem');
    expect(issue.body).toContain('Start a new draft · goal confidence: confirmed by the reporter');
    expect(issue.body).not.toContain('Not known · goal confidence: confirmed');
    expect(issue.body).toContain('Stuck while trying to: Start a new draft. Nothing failed that Halley could see.');
    expect(issue.body).toContain('Slows down: Start a new draft.');
    // No error code: the situation names it (a hole that reads "held back" made the gate look guilty)
    expect(issue.body).toMatch(/\*\*Fingerprint:\*\* `[0-9a-f]+` \(v\d\) · code `situation:general` ·/);
    expect(issue.body).not.toContain('code `held back`');
    // Fix round 5 (decision 71): the triage, the paste block and the footer agree: nothing to replay
    expect(issue.body).toContain('Reproduced: no replay check (nothing broke)');
    expect(issue.body).toContain('Nothing broke: someone could not find how to do something.');
    // (the JSON bundle still carries its reproduction data; no line tells anyone to run it)
    expect(issue.body.split('\n').filter((l) => l.includes('pnpm repro') && !l.startsWith('{'))).toEqual([]);
    expect(issue.body).not.toContain('failed before ✓');
  });

  it('decision 45: Joy\'s short reason goes to GitHub through the export gate, and is held back when it names someone', async () => {
    const send = async (reason: string, goal: 'publish' | 'start_draft') => {
      // Each in its own Halley (stuck cases with no error share a fingerprint and would fold together)
      const t = await setup();
      const code = newCode();
      const title = goal === 'publish' ? 'Publish your changes' : 'Start a new draft';
      await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'button', situation: 'general', answers: [{ card: 'goal_grid', answer: `goal.${goal}`, label: title, at: Date.now() }], goal: { words: title, confirmed: true } });
      expect((await t.call(t.admin, 'POST', `/cases/${code}/send-to-developer`, { reason })).status).toBe(200);
      await t.issues.drainOutbox(true);
      return [...t.gh.issues.values()].find((i) => i.body.includes(code))!;
    };
    const ok = await send('Three people asked me this week; the publish button is hard to find', 'publish');
    expect(ok.body).toContain('### Why the office sent it');
    expect(ok.body).toContain('Three people asked me this week; the publish button is hard to find');
    const named = await send(`${SEED.member} asked me about it twice`, 'start_draft');
    expect(named.body).not.toContain('asked me about it twice');
    expect(outwardHasNoSeeds(named.body)).toEqual([]);
    expect(named.body).toMatch(/held back[^\n]*office reason|office reason[^\n]*held back/i);
  });

  it('fix round 4: a name in the reason holds back only the reason on a stuck case with no goal picked; the rest of the issue opens, and Joy is told', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'button', situation: 'general', answers: [{ card: 'areas', answer: 'something_else', label: 'Something else', at: Date.now() }] });
    const res = await t.call(t.admin, 'POST', `/cases/${code}/send-to-developer`, { reason: `${SEED.member} is the third person this month who could not find where to start a new draft` });
    expect(res.status).toBe(200);
    // Joy is told what went: sent, with her reason held back (her page never says only "Sent")
    expect(await res.json()).toMatchObject({ result: 'sent', held: [{ field: 'office reason', reason: 'a name from the people list' }] });
    await t.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()].find((i) => i.body.includes(code));
    expect(issue).toBeTruthy();
    expect(outwardHasNoSeeds(issue!.body)).toEqual([]);
    expect(issue!.body).toMatch(/held back[^\n]*office reason/i);
    expect(t.issues.outbox().filter((o) => o.kind === 'open_issue' && o.state === 'held')).toEqual([]);
    // Once sent on, the case no longer says nothing goes to GitHub
    expect((await t.issues.outward(t.cp.help.store.getCaseByCode(code)!)).line).not.toContain('Nothing goes to GitHub');
  });

  it('decisions 71 and 72: a stuck case skips the replay check and gets the one neutral ending, with no Try again', async () => {
    process.env.HALLEY_BUILD_SHA = 'abcd123400000000000000000000000000000001';
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'button', situation: 'general', answers: [{ card: 'goal_grid', answer: 'goal.start_draft', label: 'Start a new draft', at: Date.now() }], goal: { words: 'Start a new draft', confirmed: true } });
    expect((await t.call(t.admin, 'POST', `/cases/${code}/send-to-developer`)).status).toBe(200);
    await t.issues.drainOutbox(true);
    const n = [...t.gh.issues.keys()][0]!;
    t.gh.mergePr(t.gh.openPr(n), 'fee1dead00000000000000000000000000000002');
    t.gh.contains.add('fee1dead00000000000000000000000000000002');
    await t.issues.syncAll(true);
    await t.issues.syncAll(true);
    const view = t.issues.issueView(t.issues.listIssues()[0]!);
    expect(view.fixedMessage).toMatchObject({ text: 'The developer changed Halley because of what you told us. Please try it again.', tryAgain: null });
    // Decision 91: Sam adds one plain sentence of what changed (kept to one line)
    expect((await t.call(t.admin, 'POST', `/issues/${view.id}/fixed-message/approve`, { changed: '  The New draft button\n is easier to find.  ' })).status).toBe(200);
    await t.issues.drainOutbox(true);
    const changed = 'The New draft button is easier to find.';
    const tracker = (await (await t.call(t.ruth, 'GET', `/cases/${code}/tracker`)).json()) as { fixed: { text: string; changed: string | null } };
    expect(tracker.fixed.changed).toBe(changed);
    const mine = (await (await t.call(t.ruth, 'GET', '/cases')).json()) as { cases: Array<{ code: string; changed: string | null }> };
    expect(mine.cases.find((c) => c.code === code)!.changed).toBe(changed);
    expect(t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(code)!.id).map((m) => m.body)).toContain(`${tracker.fixed.text} ${changed} Your report helped 1 person.`);
    // It stays in Halley: the GitHub comment only says the message went out
    const issue = t.gh.issues.get(n)!;
    expect(issue.comments.some((c) => c.body.includes(changed))).toBe(false);
    expect(issue.comments.some((c) => c.body.includes('Sent without a replay check'))).toBe(false);
    expect(issue.comments.some((c) => c.body.includes('A stuck case: nothing broke, so there is no replay check'))).toBe(true);
    expect(t.issues.issueView(t.issues.listIssues()[0]!).fixedMessage?.sentAnyway).toBeNull();
  });

  it('decision 48: a report that waited on the phone while Halley was failing goes to the developer, whatever chip was picked', async () => {
    const t = await setup();
    const code = newCode();
    const at = Date.now() - 60_000;
    expect((await t.call(t.tom, 'POST', '/cases', { code, moment: 'stuck', source: 'button', situation: 'general', evidence: {}, answers: [{ card: 'areas', answer: 'something_else', label: 'Something else', at }], sentByPerson: true, queued: { at, sentAt: Date.now(), clockOffsetMs: 0 } })).status).toBe(201);
    const res = await t.call(t.tom, 'POST', `/cases/${code}/send`, { confirmed: true });
    expect(((await res.json()) as { result: string }).result).not.toBe('stuck_note');
    await t.issues.drainOutbox(true);
    expect(t.cp.help.store.getCaseByCode(code)!.issue_id).not.toBeNull();
    expect(t.cp.help.store.getCaseByCode(code)!.moment).toBe('broken');
  });

  it('decision 33: everyone on the Help board sees the developer and admin sections; only admins change them', async () => {
    const t = await setup();
    const login = async (email: string) => (await t.cp.app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name: 'Joy' }) })).headers.get('set-cookie')!.split(';')[0]!;
    await t.cp.app.request('/api/admin/allowlist', { method: 'POST', headers: { Cookie: t.admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'email', value: 'joy@example.org', role: 'editor' }) });
    const joy = await login('joy@example.org');
    expect((await t.call(joy, 'GET', '/health-board')).status).toBe(200);
    expect((await t.call(t.ruth, 'GET', '/health-board')).status).toBe(403);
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
  it('a reply by email goes into the case in the person\'s words, with no numbered answers', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.admin, 'POST', '/cases', { code, moment: 'broken', source: 'on_behalf', onBehalfOf: 'Mrs Example', answers: [] });
    t.cp.help.emailReply(code, '2\n1', 'someone@example.org');
    const row = t.cp.help.store.getCaseByCode(code)!;
    expect(JSON.parse(row.answers_json)).toEqual([]);
    expect(t.cp.help.store.listMessages(row.id).map((m) => m.body)).toContain('By email: 2\n1');
  });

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
    const board = HelpHealthBoardSchema.parse(await (await t.call(t.admin, 'GET', '/health-board')).json());
    expect(board.usage.cases).toBe(1);
    // Fix round 5: the cap is a plain setting; the board shows it as usage's cap
    expect(board.usage.capBytes).toBe(100 * 1024 * 1024);
  });
});

describe('the ending message says when, the way people do (fix round 1)', () => {
  it('earlier today, yesterday, on a weekday this week, else the date', () => {
    const now = new Date(2026, 11, 15, 21, 0).getTime();
    expect(foundWhen(new Date(2026, 11, 15, 9, 0).getTime(), now)).toBe('earlier today');
    expect(foundWhen(new Date(2026, 11, 14, 23, 0).getTime(), now)).toBe('yesterday');
    expect(foundWhen(new Date(2026, 11, 11, 10, 0).getTime(), now)).toBe('on Friday');
    expect(foundWhen(new Date(2026, 11, 1, 10, 0).getTime(), now)).toBe('on 1 December');
    expect(goalForSituation('publish_failed')).toEqual({ goalId: 'publish', step: 0 });
    expect(goalForSituation('upload_failed')).toBeNull();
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
    // Fix round 10: opened again once more, the line isn't said twice in a row
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'button', situation: 'general', answers: [] })).status).toBe(201);
    expect(t.cp.help.store.listMessages(row.id).filter((m) => m.body === 'Opened Help again in the same sitting.')).toHaveLength(1);
    expect(t.cp.help.store.listCases().filter((r) => r.person_email === row.person_email)).toHaveLength(1);
  });

  it("Joy's card says what was tried and with what result, and the workaround offered; her board uses her words", async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', {
      code,
      moment: 'broken',
      source: 'button',
      situation: 'preview_not_loading',
      answers: [{ card: 'preview_not_loading.try', answer: 'reload_preview', label: 'Reload the preview', at: 1 }],
    });
    t.cp.help.recordRepair(code, { repair: 'restart_preview', at: new Date().toISOString(), where: 'server', outcome: 'fixed', before: null, after: null, note: null, reportQuietly: true });
    const card = HelpJoyCardSchema.parse(await (await t.call(t.admin, 'GET', `/cases/${code}/card`)).json());
    expect(card.tenSeconds).toContain("Tried: reload the preview, restart my draft's preview (it worked).");
    // Decision 57 (descoped): no workaround line on Joy's card
    expect(card.tenSeconds).not.toMatch(/[Ww]orkaround/);
    expect(card.stageLabel).toBe('Received');
    // A stuck moment that went nowhere counts under "Where people get stuck", not in Received
    const stuck = newCode();
    await t.call(t.tom, 'POST', '/cases', { code: stuck, moment: 'stuck', source: 'button', situation: 'general', route: '/?session=:x', answers: [] });
    const board = HelpBoardSchema.parse(await (await t.call(t.admin, 'GET', '/board')).json());
    expect(board.cards.find((c) => c.code === stuck)?.stuckOnly).toBe(true);
    expect(board.cards.find((c) => c.code === code)?.stuckOnly).toBe(false);
    expect(t.cp.help.stuckNotes().some((n) => n.route === '/?session=:x' && n.count >= 1)).toBe(true);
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

describe('the export gate on a broken day (fix round 1)', () => {
  it("Joy's ordinary office-log words never hold back a whole issue", async () => {
    const t = await setup();
    await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 1, developerName: 'Sam', contacts: [{ name: 'Joy', how: 'Church office', email: null }, { name: 'Sam', how: 'Looks after Halley', email: null }] });
    // An earlier outage, already told, then Joy's log of a call arrives
    const first = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code: first, moment: 'most_broken', source: 'help_page', situation: 'server_unreachable', evidence: {}, answers: [], sentByPerson: true, queued: { at: Date.now() - 3 * 3600_000, sentAt: Date.now() - 3 * 3600_000 + 60_000, clockOffsetMs: 0, verdict: 'halley_not_answering' } });
    t.cp.help.outages.settle(true);
    const code = newCode();
    const res = await t.call(t.admin, 'POST', '/cases', {
      code,
      moment: 'most_broken',
      source: 'office_log',
      situation: 'server_unreachable',
      evidence: {},
      answers: [],
      onBehalfOf: 'Margaret Ellison',
      words: 'How they reached the office: Phone call\nHalley would not open on her laptop, just a grey page saying bad gateway',
      sentByPerson: true,
      queued: { at: Date.now() - 60_000, sentAt: Date.now(), clockOffsetMs: 0 },
    });
    expect(res.status).toBe(201);
    // Halley's own log line about the outage (its wording repeats in the outage issue's template)
    const dir = path.join(t.tmp, 'logs', 'control-plane');
    await fs.mkdir(dir, { recursive: true });
    await fs.appendFile(path.join(dir, '2026-12-15T09-00-00.000Z-1-1.jsonl'), `${JSON.stringify({ ts: new Date(Date.now() - 30_000).toISOString(), level: 'info', code: 'HELP_OUTAGE_OPENED', msg: 'help: an outage is known from the reports people left' })}\n`);
    await t.cp.help.collectServerEvidence(code);
    // The cause was Halley's own log wording counted as inside words: it no longer holds anything back
    expect((await t.issues.sendCase(code, 'auto')).state).toBe('sent');
    await t.issues.drainOutbox(true);
    expect(t.gh.issues.size).toBe(1);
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

  it('"Seen" moves with every +1, with plurals right', async () => {
    const t = await setup();
    await fileCase(t, { prefix: 'b-seen1' });
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.body).toMatch(/\*\*Seen:\*\* 1 person, 1 time,/);
    const second = newCode();
    const fc = frozen(second, { requestId: 'b-seen2-31' });
    await t.call(t.tom, 'POST', '/cases', { code: second, moment: 'broken', source: 'error_card', situation: 'publish_failed', route: '/?session=:x', evidence: { frozenCase: fc }, answers: [] });
    await t.issues.sendCase(second, 'auto');
    await t.issues.drainOutbox(true);
    expect(issue.body).toMatch(/\*\*Seen:\*\* 2 people, 2 times,/);
    expect(issue.title).toMatch(/\(x2\)$/);
    // Halley names the issue as GitHub does
    const view = t.issues.issueView(t.issues.listIssues()[0]!);
    expect(view.title).toBe(issue.title);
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

describe('the replay check tells the truth (fix round 3, theme G)', () => {
  // Real commits are hex: the reported build, and the fix
  const REPORTED = 'abcd123400000000000000000000000000000001';
  const FIX = 'fee1dead00000000000000000000000000000002';
  const setUpFixed = async (requestId: string) => {
    process.env.HALLEY_BUILD_SHA = REPORTED;
    const t = await setup();
    await t.serverLine(requestId);
    const { code } = await t.fileBroken(t.ruth, { requestId });
    const n = [...t.gh.issues.keys()][0]!;
    t.gh.mergePr(t.gh.openPr(n), FIX);
    t.gh.contains.add(FIX);
    await t.issues.syncAll(true);
    await t.issues.syncAll(true);
    const view = t.issues.issueView(t.issues.listIssues()[0]!);
    expect(view.fixedMessage?.approvedAt).toBeNull();
    return { ...t, code, n, view };
  };
  const approve = (t: Awaited<ReturnType<typeof setUpFixed>>) => t.call(t.admin, 'POST', `/issues/${t.view.id}/fixed-message/approve`);

  it('a pass on the reported build proves nothing: Approve and send waits, and the issue says where each half ran', async () => {
    const t = await setUpFixed('b-trg01-1');
    t.gh.comment(t.n, '/replay fails recorded');
    // The reported build is the one the issue opened on (HALLEY_BUILD_SHA here)
    t.gh.comment(t.n, '/replay passes abcd12340000');
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    const check = t.issues.issueView(t.issues.listIssues()[0]!).replayCheck!;
    // Fix round 4: the pass on the reported build clears the simulated "failed before"
    expect(check).toMatchObject({ state: 'passes', onFix: false, reported: REPORTED, failedBefore: null, passedOnReported: true });
    expect(replayCheckProvesFix(check)).toBe(false);
    expect((await approve(t)).status).toBe(409);
    const comments = t.gh.issues.get(t.n)!.comments.map((c) => c.body).join('\n');
    expect(comments).toContain("Couldn't reproduce on the reported build (on abcd12340000): the replay passes there too, so it doesn't catch this failure.");
    expect(comments).toContain('After: passed on `abcd12340000` (not the fix).');
    // Replaying the recorded failure is never "Replay still fails"
    expect(comments).not.toContain('Replay still fails');
    expect(comments).not.toContain('failed on the reported build and passes on the fix');
  });

  it('a failure from in front of Halley never proves a code fix; "send anyway" is the honest way, said with a capital letter', async () => {
    const t = await setUpFixed('b-trg02-1');
    t.gh.comment(t.n, '/replay fails recorded');
    t.gh.comment(t.n, '/replay passes fee1dead0000 in-front');
    await t.issues.syncAll(true);
    const check = t.issues.issueView(t.issues.listIssues()[0]!).replayCheck!;
    expect(check).toMatchObject({ inFront: true, onFix: true });
    expect(replayCheckNotProof(check)).toContain('in front of Halley');
    expect(replayCheckLine(check, t.code)).toContain("Not proof: it came from in front of Halley, so this can't show a code fix.");
    expect((await approve(t)).status).toBe(409);
    expect((await t.call(t.admin, 'POST', `/issues/${t.view.id}/fixed-message/approve`, { anyway: true })).status).toBe(200);
    await t.issues.drainOutbox(true);
    // Changed by design (fix round 7): a check ran but wasn't proof, so it is not "without a replay check"
    expect(t.gh.issues.get(t.n)!.comments.some((c) => c.body.includes('**Sent without proof from the replay check.** An admin in Halley chose'))).toBe(true);
  });

  it('decision 96: a broken case where nothing failed keeps its reason but uses the normal gate ("Can\'t be replayed, send anyway")', async () => {
    process.env.HALLEY_BUILD_SHA = REPORTED;
    const t = await setup();
    const code = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'button', situation: 'preview_not_loading', evidence: {}, answers: [] })).status).toBe(201);
    expect((await t.call(t.ruth, 'POST', `/cases/${code}/send`, { confirmed: true })).status).toBe(200);
    await t.issues.drainOutbox(true);
    const n = [...t.gh.issues.keys()][0]!;
    const body = t.gh.issues.get(n)!.body;
    expect(body).toContain('Reproduced: no replay check (nothing failed on this device)');
    expect(body).not.toContain('### Reproduce');
    // Fix round 11: the footer gives the reason, not "see Reproduced above"
    expect(body).toContain('No replay check (nothing failed on this device). Once the change is in Halley, Halley drafts the message to the people. Reply `/fixed-message ok anyway` to send it.');
    expect(body).not.toContain('see Reproduced above');
    t.gh.mergePr(t.gh.openPr(n), FIX);
    t.gh.contains.add(FIX);
    await t.issues.syncAll(true);
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    expect(t.gh.issues.get(n)!.comments.some((c) => c.body.includes('Nothing failed on the device, so there is no replay check'))).toBe(false);
    // Fix round 10: the gate gives the case's reason, never an instruction to run a replay there isn't
    expect(body).not.toContain('once the replay check reads');
    const drafted = t.gh.issues.get(n)!.comments.find((c) => c.body.includes('fixed-message -->'))!.body;
    expect(drafted).toContain('No replay check (nothing failed on this device).');
    expect(drafted).not.toContain('pnpm repro');
    // Fix round 12: one wording for the way through, never "if it can't be replayed" where that is known
    expect(drafted).toContain('No replay check (nothing failed on this device).\n\nReply `/fixed-message ok anyway` to send it.');
    expect(drafted).not.toContain("if it can't be replayed");
    // Fix round 11: "/fixed-message ok" without anyway answers with the reason, never "waits for the replay check"
    t.gh.comment(n, '/fixed-message ok');
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    const waits = t.gh.issues.get(n)!.comments.find((c) => c.body.includes('fixed-waits -->'))!.body;
    expect(waits).toContain('Not sent yet. No replay check (nothing failed on this device). Reply `/fixed-message ok anyway` to send it.');
    expect(waits).not.toContain('waits for the replay check');
    const view = t.issues.issueView(t.issues.listIssues()[0]!);
    expect((await t.call(t.admin, 'POST', `/issues/${view.id}/fixed-message/approve`)).status).toBe(409);
    expect((await t.call(t.admin, 'POST', `/issues/${view.id}/fixed-message/approve`, { anyway: true })).status).toBe(200);
    await t.issues.drainOutbox(true);
    const anyway = t.gh.issues.get(n)!.comments.find((c) => c.body.includes('sent-anyway -->'))!.body;
    expect(anyway).toContain('The replay check read: No replay check (nothing failed on this device).');
  });

  it('fix round 12: a case that went through while Help watched, or was already working, blocks nothing (never severity:high)', async () => {
    const t = await setup();
    const watched = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', { code: watched, moment: 'broken', source: 'button', situation: 'preview_not_loading', evidence: {}, answers: [] })).status).toBe(201);
    // The sync it was doing answered 200: nothing failed, so no step is named as if it stopped (Ken)
    const now = Date.now();
    expect((await t.call(t.ruth, 'POST', `/cases/${watched}/enrich`, { events: [ev(now - 3000, 1, { kind: 'intent', action: 'draft.sync', ref: 'b-sev12-1' }), ev(now - 2900, 2, { kind: 'request', requestId: 'b-sev12-1', method: 'POST', route: '/api/sessions/:x/sync', outcome: 'ok', status: 200, ms: 229 })] })).status).toBe(200);
    await t.call(t.ruth, 'POST', `/cases/${watched}/watch`, { state: 'running', prefix: 'b-sev12-' });
    expect((await t.call(t.ruth, 'POST', `/cases/${watched}/watch`, { state: 'done', result: 'went_through' })).status).toBe(200);
    expect((await t.call(t.ruth, 'POST', `/cases/${watched}/send`, { confirmed: true })).status).toBe(200);
    await t.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.labels).toContain('severity:low');
    expect(issue.labels).not.toContain('severity:high');
    expect(issue.body).toContain('### Severity\nBlocks nothing now: it went through while Help watched.');
    expect(issue.body).not.toMatch(/### Severity\nBlocks: /);
    expect(issue.title).not.toContain('draft.sync');
    expect(issue.body).not.toContain('`draft.sync` completes.');
  });

  it('decision 42: a simulated "failed before" counts only for a failure in Halley\'s own code', async () => {
    // Halley's own code failed (a server error line): the recorded failure replayed, then a pass on the fix, proves it
    const own = await setUpFixed('b-trg04-1');
    own.gh.comment(own.n, '/replay fails recorded');
    own.gh.comment(own.n, '/replay passes fee1dead0000');
    await own.issues.syncAll(true);
    const ok = own.issues.issueView(own.issues.listIssues()[0]!).replayCheck!;
    expect(ok).toMatchObject({ ownCode: true, onFix: true });
    expect(replayCheckProvesFix(ok)).toBe(true);
  });

  it('decision 42: with no server line and no stack frame, a simulated "failed before" never counts', async () => {
    process.env.HALLEY_BUILD_SHA = 'abcd123400000000000000000000000000000001';
    const t = await setup();
    await t.fileBroken(t.ruth, { requestId: 'b-trg05-1' });
    const n = [...t.gh.issues.keys()][0]!;
    t.gh.mergePr(t.gh.openPr(n), 'fee1dead00000000000000000000000000000002');
    t.gh.contains.add('fee1dead00000000000000000000000000000002');
    await t.issues.syncAll(true);
    t.gh.comment(n, '/replay fails recorded');
    t.gh.comment(n, '/replay passes fee1dead0000');
    await t.issues.syncAll(true);
    const check = t.issues.issueView(t.issues.listIssues()[0]!).replayCheck!;
    expect(check).toMatchObject({ ownCode: false, onFix: true });
    expect(replayCheckProvesFix(check)).toBe(false);
    expect(replayCheckNotProof(check)).toContain("wasn't in Halley's own code");
  });

  it('fix round 4: after a pass on the reported build, a simulated "before" and a pass on the fix still prove nothing; nor does a real failure there (decision 86: flaky)', async () => {
    const t = await setUpFixed('b-trg06-1');
    for (const c of ['/replay fails recorded', '/replay passes abcd12340000', '/replay fails recorded', '/replay passes fee1dead0000']) t.gh.comment(t.n, c);
    await t.issues.syncAll(true);
    const check = t.issues.issueView(t.issues.listIssues()[0]!).replayCheck!;
    expect(check).toMatchObject({ onFix: true, ownCode: true, passedOnReported: true, failedBefore: { commit: 'recorded' } });
    expect(replayCheckProvesFix(check)).toBe(false);
    expect(replayCheckNotProof(check)).toContain('also passed on the reported build');
    expect((await approve(t)).status).toBe(409);
    expect(t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(t.code)!.id).some((m) => /replayed your steps/.test(m.body))).toBe(false);
    // Changed by design (decision 86): a run that really fails on the reported build, after it passed
    // there, makes that build flaky: no "failed before" from it, so a pass on the fix proves nothing
    t.gh.comment(t.n, '/replay fails abcd12340000');
    t.gh.comment(t.n, '/replay passes fee1dead0000');
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    const flaky = t.issues.issueView(t.issues.listIssues()[0]!).replayCheck!;
    expect(flaky).toMatchObject({ flaky: true, failedBefore: null, onFix: true });
    expect(replayCheckProvesFix(flaky)).toBe(false);
    expect(replayCheckLine(flaky, t.code)).toBe("Passes (on fee1dead0000). Not proof: the replay both failed and passed on the reported build (flaky), so it doesn't show a fix.");
    expect(t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(t.code)!.id).some((m) => /replayed your steps/.test(m.body))).toBe(false);
    expect((await approve(t)).status).toBe(409);
    // Sam can still send anyway, and it is recorded on the issue
    expect((await t.call(t.admin, 'POST', `/issues/${t.view.id}/fixed-message/approve`, { anyway: true })).status).toBe(200);
    await t.issues.drainOutbox(true);
    // Changed by design (fix round 7): a check ran but wasn't proof, so it is not "without a replay check"
    expect(t.gh.issues.get(t.n)!.comments.some((c) => c.body.includes('**Sent without proof from the replay check.** An admin in Halley chose'))).toBe(true);
  });

  it('decision 86: a reported build that fails, then passes, then a pass on the fix: flaky, never "failed before"', async () => {
    const t = await setUpFixed('b-trg09-1');
    for (const c of ['/replay fails abcd12340000', '/replay passes abcd12340000', '/replay passes fee1dead0000']) t.gh.comment(t.n, c);
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    const check = t.issues.issueView(t.issues.listIssues()[0]!).replayCheck!;
    expect(check).toMatchObject({ flaky: true, failedBefore: null, onFix: true });
    expect(replayCheckProvesFix(check)).toBe(false);
    const checks = t.gh.issues.get(t.n)!.comments.map((c) => c.body).filter((b) => b.includes('replay-check'));
    expect(checks.at(-1)).toContain('Not proof: the replay both failed and passed on the reported build (flaky)');
    expect(checks.join('\n')).not.toContain('failed before ✓');
    // Fix round 6: the triage and the paste block say flaky, never "passed on <the fix> without failing first"
    const body = t.gh.issues.get(t.n)!.body;
    expect(body).toMatch(/\*\*Triage:\*\* .* · Reproduced: flaky on the reported build \(`abcd12340000`\): it both failed and passed; not proof$/m);
    expect(body).toMatch(/^Case \S+ · fingerprint .* · Reproduced: flaky on the reported build/m);
    expect(body).not.toContain('without failing first');
    // Another failure on the reported build stays flaky: still no "before" from it
    t.gh.comment(t.n, '/replay fails abcd12340000');
    t.gh.comment(t.n, '/replay passes fee1dead0000');
    await t.issues.syncAll(true);
    expect(replayCheckProvesFix(t.issues.issueView(t.issues.listIssues()[0]!).replayCheck)).toBe(false);
    expect((await approve(t)).status).toBe(409);
  });

  it("fix round 4: \"own code\" is the failure the replay checks: a stack frame elsewhere on the case doesn't count for a request with no server line", async () => {
    process.env.HALLEY_BUILD_SHA = REPORTED;
    const t = await setup();
    // A TypeError with frames on the case, but the replayed failure is a request Halley's server never logged
    const { code } = await t.fileBroken(t.ruth, { requestId: 'b-trg07-1', error: true });
    const n = [...t.gh.issues.keys()][0]!;
    t.gh.mergePr(t.gh.openPr(n), FIX);
    t.gh.contains.add(FIX);
    await t.issues.syncAll(true);
    t.gh.comment(n, '/replay fails recorded');
    t.gh.comment(n, '/replay passes fee1dead0000');
    await t.issues.syncAll(true);
    const check = t.issues.issueView(t.issues.listIssues()[0]!).replayCheck!;
    expect(check).toMatchObject({ ownCode: false, onFix: true });
    expect(replayCheckProvesFix(check)).toBe(false);
    expect(code).toBeTruthy();
  });

  it('a simulated "before" that proves a fix in Halley\'s own code tells the person only that their steps work now', async () => {
    const t = await setUpFixed('b-trg08-1');
    t.gh.comment(t.n, '/replay fails recorded');
    t.gh.comment(t.n, '/replay passes fee1dead0000');
    await t.issues.syncAll(true);
    const said = t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(t.code)!.id).map((m) => m.body);
    expect(said).toContain('The developer replayed your steps: they work now.');
    expect(said.some((m) => /failed before/.test(m))).toBe(false);
  });

  it('decision 1: "replayed your steps" names the developer as the admin set it (fix round 7)', async () => {
    const t = await setUpFixed('b-trg09-1');
    t.cp.help.store.setSetting('developer_name', 'Sam');
    t.gh.comment(t.n, '/replay fails recorded');
    t.gh.comment(t.n, '/replay passes fee1dead0000');
    await t.issues.syncAll(true);
    const said = t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(t.code)!.id).map((m) => m.body);
    expect(said).toContain('Sam replayed your steps: they work now.');
    expect(said.some((m) => /The developer replayed/.test(m))).toBe(false);
  });

  it('failed before and passes on the fix: proof, and Approve and send goes', async () => {
    const t = await setUpFixed('b-trg03-1');
    t.gh.comment(t.n, '/replay fails abcd12340000');
    t.gh.comment(t.n, '/replay passes fee1dead0000');
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    const check = t.issues.issueView(t.issues.listIssues()[0]!).replayCheck!;
    expect(check).toMatchObject({ onFix: true, inFront: false });
    expect(replayCheckProvesFix(check)).toBe(true);
    const comments = t.gh.issues.get(t.n)!.comments.map((c) => c.body).join('\n');
    expect(comments).toContain('Before: failed on `abcd12340000` (the reported build). After: passed on `fee1dead0000` (contains the fix).');
    expect((await approve(t)).status).toBe(200);
  });

  it('fix round 7: one `--report` comment with the pair gets one replay-check comment from Halley, with both halves gets one replay-check comment from Halley, with both halves', async () => {
    const t = await setUpFixed('b-trg10-1');
    const before = t.gh.issues.get(t.n)!.comments.filter((c) => c.body.includes('replay-check -->')).length;
    t.gh.comment(t.n, '/replay fails abcd12340000\n/replay passes fee1dead0000');
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    const checks = t.gh.issues.get(t.n)!.comments.filter((c) => c.body.includes('replay-check -->'));
    expect(checks.length - before).toBe(1);
    expect(checks.at(-1)!.body).toContain('Before: failed on `abcd12340000` (the reported build). After: passed on `fee1dead0000` (contains the fix).');
    expect(replayCheckProvesFix(t.issues.issueView(t.issues.listIssues()[0]!).replayCheck!)).toBe(true);
  });
});

describe('the brief tells one consistent truth (fix round 3, theme H)', () => {
  it('a goal Help is fairly sure of is offered for one tap; tried and offered are on the issue; never "confirmed" beside a guessed goal; Reproduced moves', async () => {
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
    // After a replay check, "Reproduced" moves, on the case page and in the issue body
    t.gh.comment(issue.number, '/replay fails recorded');
    await t.issues.syncAll(true);
    await t.issues.drainOutbox(true);
    expect(issue.body).toMatch(/\*\*Triage:\*\* .* · Reproduced: the recorded failure was replayed \(simulated\)$/m);
    const dev2 = (await (await t.call(t.admin, 'GET', `/cases/${code}/developer`)).json()) as { brief: { triage: string } };
    expect(dev2.brief.triage).toContain('Reproduced: the recorded failure was replayed (simulated)');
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
  it('lists Halley\'s lines, folds Help\'s info lines into "+N Help lines", and keeps a rehearsal\'s story and warnings listed', async () => {
    const { evidenceTable } = await import('../src/help/brief.js');
    const gate = new ExportGate(buildNeedles({ people: [], setupValues: [], insideTexts: [], exportTokens: [] }));
    const ts = (n: number) => new Date(Date.UTC(2026, 11, 16, 3, 0, n)).toISOString();
    const lines = [
      { ts: ts(1), component: 'control-plane', level: 'info', code: 'HELP_CASE_FILED', requestId: 'x-1' },
      { ts: ts(2), component: 'control-plane', level: 'info', code: 'HTTP_REQUEST', method: 'POST', route: '/api/help/cases/:x/enrich', status: 200, requestId: 'x-2' },
      { ts: ts(3), component: 'control-plane', level: 'error', code: 'PUBLISH_FAILED', requestId: 'b-a-1' },
      { ts: ts(4), component: 'control-plane', level: 'warn', code: 'HELP_OUTBOX_RETRY', requestId: 'x-3' },
      { ts: ts(5), component: 'control-plane', level: 'info', code: 'HELP_REAL_STOP_BACK' },
    ];
    const out = evidenceTable({ events: [], server: null } as never, gate, lines).join('\n');
    expect(out).toContain('PUBLISH_FAILED');
    expect(out).toContain('HELP_OUTBOX_RETRY');
    expect(out).toContain('HELP_REAL_STOP_BACK');
    expect(out).not.toContain('HELP_CASE_FILED');
    expect(out).not.toContain('/api/help/cases/:x/enrich');
    expect(out).toContain('_+2 Help lines');
  });
});

describe('closing on GitHub closes the case', () => {
  it('closed as completed with no fix: "This is sorted now", never "fixed", and nothing more on GitHub', async () => {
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
    expect(row.stage).not.toBe('told');
    expect(t.issues.tracker(row).line).toBe('This is sorted now. Thank you for telling us.');
    const thread = t.cp.help.store.listMessages(row.id).map((m) => m.body);
    expect(thread.filter((m) => m === 'This is sorted now. Thank you for telling us.')).toHaveLength(1);
    expect(thread.some((m) => /fixed|won't change/i.test(m))).toBe(false);
    // Said once: reading it back again adds nothing
    await t.issues.syncAll(true);
    expect(t.cp.help.store.listMessages(row.id).filter((m) => m.body.startsWith('This is sorted now'))).toHaveLength(1);
    await t.issues.drainOutbox(true);
    expect(issue.comments.length).toBe(comments);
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
    expect(t.issues.tracker(row).line).toBe("This won't change soon. Thank you for telling us.");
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
    // The agent's own failure line (a real case never takes a practice line, fix round 6)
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
