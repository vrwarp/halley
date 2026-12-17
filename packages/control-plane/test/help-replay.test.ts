/**
 * Halley Help, replay on the server (slice 6): the medium layers kept apart from the core case, who
 * may watch (the person, Joy, admins; masked on request), the server's lines on the same scrubber,
 * shedding under pressure (A then B; the step strip and logs stay), retention and eviction, the
 * issue's masked strip, admin link and `help:replay-attached`, the reproduction through the gate, and
 * "Replay now passes ✓".
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HELP_EVENT_SCHEMA_VERSION, HelpReplaySchema, HelpReplayUploadResponseSchema, makeReferenceCode, type FrozenCase, type HelpEvent, type HelpReplay } from '@halley/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { parseReplayCheck, parseReplayChecks } from '../src/help/issues.js';
import { startPractice, stopPractice } from '../src/help/practice.js';
import { REPLAY_CASE_MAX_MB, replayKept, takeMediumOut } from '../src/help/replay.js';
import { resetServiceOutcomes } from '../src/help/outcomes.js';
import { createControlPlane } from '../src/index.js';
import { FakeHelpRepo } from './helpers/fake-help-github.js';

const tmpDirs: string[] = [];
const planes: Array<ReturnType<typeof createControlPlane>> = [];
const savedSha = process.env.HALLEY_BUILD_SHA;
const savedLoad = process.env.HALLEY_HELP_REPLAY_LOAD;

beforeEach(() => {
  process.env.HALLEY_BUILD_SHA = 'running0000000000000000000000000000000001';
});

afterEach(async () => {
  stopPractice();
  resetServiceOutcomes();
  if (savedSha === undefined) delete process.env.HALLEY_BUILD_SHA;
  else process.env.HALLEY_BUILD_SHA = savedSha;
  if (savedLoad === undefined) delete process.env.HALLEY_HELP_REPLAY_LOAD;
  else process.env.HALLEY_HELP_REPLAY_LOAD = savedLoad;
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

// Seeded: none of these may leave for GitHub, nor show in a masked replay
const SEED = { member: 'Philippa Thornbury', email: 'philippa.thornbury@volunteers.org', typed: 'Ask Cornelius Wetherby about the Harvest supper', title: 'Thornbury Harvest Supper' };
const SEEDS = ['philippa', 'thornbury', 'cornelius', 'wetherby', 'harvest', 'volunteers.org'];

let codeN = 100;
const newCode = () => makeReferenceCode({ atMs: Date.now(), deviceId: '8R', random: () => ((codeN++ * 41) % 576) / 576 });
let seq = 0;
const ev = (t: number, rest: Record<string, unknown>) => ({ v: HELP_EVENT_SCHEMA_VERSION, t, seq: seq++, ...rest }) as HelpEvent;

function stateEv(t: number, card = 'short'): HelpEvent {
  return ev(t, { kind: 'state', screen: 'editor', route: '/?session=:x', draft: { status: 'running', preview: 'ready', publish: 'building' }, help: { card }, controls: [{ label: 'editor.publish', disabled: false }], inside: { title: SEED.title, turns: [{ who: 'person', text: SEED.typed }] } });
}

function domEv(t: number, extraNodes = 0): HelpEvent {
  const nodes: Array<Record<string, unknown>> = [
    { p: -1, tag: 'body', x: 0, y: 0, w: 1280, h: 800 },
    { p: 0, tag: 'button', x: 10, y: 10, w: 90, h: 30, label: 'editor.publish', role: 'button', text: 7, ti: 0 },
    { p: 0, tag: 'h1', x: 10, y: 60, w: 400, h: 40, text: SEED.title.length, ti: 1 },
    { p: 0, tag: 'iframe', x: 300, y: 120, w: 900, h: 600, frame: 'preview' },
  ];
  for (let i = 0; i < extraNodes; i++) nodes.push({ p: 0, tag: 'div', x: i, y: i, w: 10, h: 10, text: 20, ti: 2 });
  return ev(t, { kind: 'dom', cause: 'tap', vw: 1280, vh: 800, scrollY: 0, nodes, inside: { texts: ['Publish', SEED.title, 'x'.repeat(200)] } });
}

function frozen(code: string, requestId: string, medium: HelpEvent[] = []): FrozenCase {
  const t = Date.now();
  return {
    v: HELP_EVENT_SCHEMA_VERSION,
    code,
    createdAt: t,
    expiresAt: t + 7 * 86_400_000,
    deviceId: '8R',
    trigger: { kind: 'http_5xx', route: '/api/sessions/:x/publish', method: 'POST', status: 502, action: 'publish.start' },
    events: [
      ev(t - 5000, { kind: 'device', os: 'ipados', browser: 'safari', deviceClass: 'tablet', screenW: 1024, screenH: 768, dpr: 2, standalone: false, deviceId: '8R' }),
      ev(t - 4000, { kind: 'screen', screen: 'editor', route: '/?session=:x', inside: { path: '/p/s1/thornbury-harvest' } }),
      ev(t - 3500, { kind: 'intent', action: 'assistant.send' }),
      ev(t - 3000, { kind: 'intent', action: 'publish.start', ref: requestId }),
      ev(t - 2500, { kind: 'tap', role: 'button', label: 'editor.publish' }),
      ev(t - 2000, { kind: 'request', requestId, method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502, ms: 40, clockOffsetMs: 3000, inside: { detail: SEED.title } }),
      ...medium,
    ],
  };
}

async function setup() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-help-replay-'));
  tmpDirs.push(tmp);
  const gh = new FakeHelpRepo('vrwarp/halley');
  const cfg = {
    ...loadConfig(),
    dataDir: tmp,
    logDir: path.join(tmp, 'logs'),
    devLoginEnabled: true,
    adminEmails: ['admin@church.org'],
    allowedEmails: [],
    allowedDomains: ['church.org'],
    sessionSecret: 'test-secret-help-replay',
    dbBackupIntervalMs: 0,
    githubToken: 'tok',
    githubAppId: '',
    githubApiBaseUrl: 'http://gh.test',
    publicUrl: 'https://halley.gracechapel.example',
    anthropicApiKey: '',
    opencodeApiKey: '',
    repo: 'stmarks/thecrossing.website',
  };
  const cp = createControlPlane(cfg, driver, undefined, { fetch: gh.fetch('http://gh.test'), helpLoop: false });
  planes.push(cp);
  const login = async (email: string, name: string) => {
    const res = await cp.app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name }) });
    return (res.headers.get('set-cookie') || '').split(';')[0]!;
  };
  const admin = await login('admin@church.org', 'Pastor Mark');
  await cp.app.request('/api/admin/allowlist', { method: 'POST', headers: { Cookie: admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'domain', value: 'volunteers.org', role: 'contributor' }) });
  await cp.app.request('/api/admin/allowlist', { method: 'POST', headers: { Cookie: admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'email', value: 'joy@church.org', role: 'editor' }) });
  const person = await login(SEED.email, SEED.member);
  const other = await login('tom@volunteers.org', 'Tom Bramble');
  const joy = await login('joy@church.org', 'Joy Office');
  const call = (cookie: string | null, method: string, url: string, body?: unknown) =>
    cp.app.request(`/api/help${url}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const serverLine = async (requestId: string, at: number) => {
    const dir = path.join(tmp, 'logs', 'control-plane');
    await fs.mkdir(dir, { recursive: true });
    const line = { ts: new Date(at).toISOString(), level: 'error', code: 'PUBLISH_FAILED', msg: `publish failed for ${SEED.member}`, requestId, durationMs: 38 };
    await fs.appendFile(path.join(dir, '2026-12-15T09-00-00.000Z-1-1.jsonl'), `${JSON.stringify(line)}\n`);
  };
  const file = async (medium: HelpEvent[] = [], opts: { send?: boolean } = {}) => {
    const code = newCode();
    const requestId = `b-rp${codeN}x-3`;
    await serverLine(requestId, Date.now() - 2000 + 3000 + 20);
    const res = await call(person, 'POST', '/cases', {
      code,
      moment: 'broken',
      source: 'error_card',
      situation: 'publish_failed',
      route: '/?session=:x',
      evidence: { frozenCase: frozen(code, requestId, medium) },
      answers: [{ card: 'hoping', answer: 'typed', label: SEED.typed, typed: SEED.typed, at: Date.now() }],
    });
    expect(res.status).toBe(201);
    await cp.help.flushEvidence();
    // the medium layers are kept in the background
    await new Promise((r) => setTimeout(r, 30));
    if (opts.send) {
      expect((await call(person, 'POST', `/cases/${code}/send`, { confirmed: true })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 20));
      await cp.help.issues.drainOutbox(true);
    }
    return { code, requestId };
  };
  const replayOf = async (cookie: string, code: string, masked = false): Promise<{ status: number; replay: HelpReplay | null }> => {
    const res = await call(cookie, 'GET', `/cases/${code}/replay${masked ? '?masked=1' : ''}`);
    return { status: res.status, replay: res.status === 200 ? (HelpReplaySchema.parse(await res.json()) as HelpReplay) : null };
  };
  return { cp, gh, admin, person, other, joy, call, file, replayOf, tmp, publicUrl: cfg.publicUrl };
}

const seedsIn = (text: string) => SEEDS.filter((s) => text.toLowerCase().includes(s));

describe('replay: kept apart, watched by the right people', () => {
  it('splits the medium layers off the intake into replay files; the core case stays small', async () => {
    const t = await setup();
    const now = Date.now();
    const { code } = await t.file([stateEv(now - 4100), domEv(now - 2600), stateEv(now - 1900, 'publish_failed.found')]);
    const dir = path.join(t.tmp, 'help', 'cases', code);
    const intake = await fs.readFile(path.join(dir, 'intake.jsonl'), 'utf8');
    expect(intake).not.toContain('"kind":"state"');
    expect(intake).not.toContain('"kind":"dom"');
    expect((await fs.readFile(path.join(dir, 'replay-b.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(2);
    expect((await fs.readFile(path.join(dir, 'replay-a.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(1);
    const kept = replayKept(t.cp.help.store.getCaseByCode(code)!);
    expect(kept.b).toMatchObject({ count: 2, state: 'present' });
    expect(kept.a).toMatchObject({ count: 1, state: 'present' });
  });

  it('takes later medium events through its own upload, once each; others cannot add to it', async () => {
    const t = await setup();
    const { code } = await t.file();
    const now = Date.now();
    const medium = [stateEv(now - 100), domEv(now - 50)];
    const first = HelpReplayUploadResponseSchema.parse(await (await t.call(t.person, 'POST', `/cases/${code}/replay`, { events: medium })).json());
    expect(first).toEqual({ kept: { a: 1, b: 1 }, shed: 'none', why: null });
    const again = HelpReplayUploadResponseSchema.parse(await (await t.call(t.person, 'POST', `/cases/${code}/replay`, { events: medium })).json());
    expect(again.kept).toEqual({ a: 1, b: 1 });
    expect((await t.call(t.other, 'POST', `/cases/${code}/replay`, { events: medium })).status).toBe(404);
    // Only medium events are taken; anything else in the upload is ignored
    const core = HelpReplayUploadResponseSchema.parse(await (await t.call(t.person, 'POST', `/cases/${code}/replay`, { events: [ev(now, { kind: 'tap', role: 'button', label: 'x' })] })).json());
    expect(core.kept).toEqual({ a: 1, b: 1 });
  });

  it('a signed-out case takes replays by its code, a few at a time', async () => {
    const t = await setup();
    const code = newCode();
    expect((await t.call(null, 'POST', '/cases', { code, moment: 'most_broken', source: 'error_card', situation: 'server_unreachable', evidence: {}, answers: [] })).status).toBe(201);
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await t.call(null, 'POST', `/cases/${code}/replay`, { events: [stateEv(Date.now() + i)] })).status;
    expect(last).toBe(429);
    expect(replayKept(t.cp.help.store.getCaseByCode(code)!).b.count).toBeGreaterThan(0);
  });

  it('shows the person, Joy and admins the replay with words, on one clock with the server’s lines; nobody else', async () => {
    const t = await setup();
    const now = Date.now();
    const { code, requestId } = await t.file([stateEv(now - 4100), domEv(now - 2600)]);
    for (const who of [t.person, t.joy, t.admin]) {
      const { status, replay } = await t.replayOf(who, code);
      expect(status).toBe(200);
      expect(JSON.stringify(replay)).toContain(SEED.typed);
    }
    expect((await t.replayOf(t.other, code)).status).toBe(404);
    expect((await t.replayOf(null as unknown as string, code)).status).toBe(404);
    const { replay } = await t.replayOf(t.admin, code);
    const r = replay!;
    expect(r.clock).toMatchObject({ offsetMs: 3000, source: 'requests' });
    const post = r.steps.find((s) => s.requestId === requestId)!;
    expect(post.failed).toBe(true);
    expect(r.failure).toBe(post.i);
    expect(post.server.length).toBe(1);
    expect(r.server[post.server[0]!]).toMatchObject({ code: 'PUBLISH_FAILED', requestId, step: post.i });
    // The device step and its server line agree on Halley's clock to within the request's own time
    expect(Math.abs(r.server[post.server[0]!]!.at - post.at)).toBeLessThan(100);
    expect(r.layers.b.state).toBe('present');
    expect(r.layers.a.state).toBe('present');
    expect(r.notes.join(' ')).toContain("can't be recorded");
    // Masked on request: no words anywhere
    const masked = (await t.replayOf(t.person, code, true)).replay!;
    expect(masked.masked).toBe(true);
    expect(seedsIn(JSON.stringify(masked))).toEqual([]);
  });
});

describe('the reproduction types before the tap that used the words (fix round 4)', () => {
  it('a title typed into a text box, then New edit: the replay taps the box, types, then taps New edit', async () => {
    const { reproductionOf } = await import('../src/help/brief.js');
    const { ExportGate, buildNeedles } = await import('../src/help/gate.js');
    const gate = new ExportGate(buildNeedles({ people: [], setupValues: [], insideTexts: [], exportTokens: [] }));
    const events = [
      { kind: 'screen', screen: 'dashboard', route: '/' },
      { kind: 'tap', role: 'textbox', label: 'dashboard.title' },
      { kind: 'tap', role: 'button', label: 'dashboard.new-edit' },
      { kind: 'intent', action: 'draft.create' },
      { kind: 'request', requestId: 'b-ord-1', method: 'POST', route: '/api/sessions', outcome: 'http_error', status: 500 },
    ];
    const f = { row: { code: 'HLP-7K2Q-M4XA' }, events, server: null } as unknown as Parameters<typeof reproductionOf>[0];
    const out = reproductionOf(f, gate, events) as { steps: Array<Record<string, unknown>> };
    expect(out.steps.map((s) => `${String(s.do)} ${String(s.label ?? s.text ?? s.action ?? s.route ?? '')}`)).toEqual([
      'open /',
      'tap dashboard.title',
      'type <typed text 1>',
      'tap dashboard.new-edit',
      'intent draft.create',
      'request /api/sessions',
    ]);
  });
});

describe('replay on GitHub', () => {
  it('the issue gets the masked step strip, the admin link and help:replay-attached; nothing personal; the reproduction has placeholders', async () => {
    const t = await setup();
    const now = Date.now();
    const { code } = await t.file([stateEv(now - 4100), domEv(now - 2600)], { send: true });
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.labels).toContain('help:replay-attached');
    expect(issue.body).toContain("### Steps (masked step strip; Help's own steps folded into one line)");
    expect(issue.body).toContain('tap button `editor.publish`');
    // Owner decision: the full link, with Halley's own address, and only there
    expect(issue.body).toContain(`Admins open it in Halley at ${t.publicUrl}/?view=help&case=${code}#replay (only`);
    expect(issue.body.split(new URL(t.publicUrl).host).length - 1).toBe(2); // the replay line and the bundle's inHalley
    expect(issue.body).toContain(`pnpm repro --case ${code} --report`);
    expect(seedsIn(t.gh.outwardText())).toEqual([]);
    const json = /```json\n([\s\S]+?)\n```/.exec(issue.body)![1]!;
    const bundle = JSON.parse(json) as { evidence: { events: Array<{ kind: string }> }; reproduction: { steps: Array<Record<string, string>>; failing: Record<string, unknown> }; replay: Record<string, unknown> };
    expect(bundle.evidence.events.some((e) => e.kind === 'state' || e.kind === 'dom')).toBe(false);
    // Fix round 8: no counts written at open (the screens often arrive later and nothing rewrote them)
    expect(Object.keys(bundle.replay).sort()).toEqual(['inHalley', 'strip']);
    expect(issue.body).toContain("The full replay stays in Halley: the steps, the screens the device sent and the server's lines on one scrubber.");
    expect(issue.body).not.toMatch(/no rebuilt screens|no masked recording|\d+ rebuilt screens?|\d+ masked frames?/);
    expect(bundle.reproduction.steps).toContainEqual({ do: 'type', text: '<typed text 1>' });
    expect(bundle.reproduction.steps).toContainEqual({ do: 'tap', label: 'editor.publish' });
    expect(bundle.reproduction.failing).toEqual({ method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502 });
    // The admin endpoint gives the same gated bundle; it's for admins only
    const repro = await t.call(t.admin, 'GET', `/cases/${code}/repro`);
    expect(repro.status).toBe(200);
    expect(seedsIn(JSON.stringify(await repro.json()))).toEqual([]);
    expect((await t.call(t.person, 'GET', `/cases/${code}/repro`)).status).toBe(403);
  });

  it('a replay that arrives after the issue opened adds help:replay-attached', async () => {
    const t = await setup();
    const { code } = await t.file([], { send: true });
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.labels).not.toContain('help:replay-attached');
    const now = Date.now();
    expect((await t.call(t.person, 'POST', `/cases/${code}/replay`, { events: [stateEv(now)] })).status).toBe(200);
    await t.cp.help.issues.drainOutbox(true);
    expect(issue.labels).toContain('help:replay-attached');
  });

  it('the replay check from `/replay fails` then `/replay passes` on the issue, said before the ending message is approved', async () => {
    const t = await setup();
    await t.file([stateEv(Date.now())], { send: true });
    const issue = [...t.gh.issues.values()][0]!;
    // Changed by design (fix round 3): the check also says whether the failure came from in front of Halley
    expect(parseReplayCheck('/replay passes abc1234')).toEqual({ state: 'passes', commit: 'abc1234', inFront: false });
    expect(parseReplayCheck('well\n/replay fails')).toEqual({ state: 'fails', commit: null, inFront: false });
    expect(parseReplayCheck('replay passes')).toBeNull();
    expect(parseReplayCheck('/replay fails recorded')).toEqual({ state: 'fails', commit: 'recorded', inFront: false });
    expect(parseReplayCheck('/replay passes abc1234 in-front')).toEqual({ state: 'passes', commit: 'abc1234', inFront: true });
    expect(parseReplayCheck('/replay passes in-front')).toEqual({ state: 'passes', commit: null, inFront: true });
    t.gh.mergePr(t.gh.openPr(issue.number), 'fix0000000000000000000000000000000000000f');
    t.gh.contains.add('fix0000000000000000000000000000000000000f');
    // Changed by design (fix round 1): a pass without a failure first is "couldn't reproduce"
    t.gh.comment(issue.number, '/replay passes abcdef012345');
    await t.cp.help.issues.syncAll(true);
    await t.cp.help.issues.drainOutbox(true);
    const row = t.cp.help.store.listCasesByIssue(t.cp.help.store.getCaseByCode([...t.cp.help.store.listAllCasesOldestFirst()][0]!.code)!.issue_id!)[0]!;
    let view = t.cp.help.issues.issueView(t.cp.help.issues.getIssue(row.issue_id)!);
    expect(view.replayCheck).toMatchObject({ state: 'passes', commit: 'abcdef012345', failedBefore: null });
    expect(issue.comments.some((c) => c.body.includes("Couldn't reproduce: the replay never failed"))).toBe(true);
    // Failing on the reported build first, then passing on the fix: "failed before ✓ · passes after ✓"
    t.gh.comment(issue.number, '/replay fails 0123456789ab');
    await t.cp.help.issues.syncAll(true);
    t.gh.comment(issue.number, '/replay passes fedcba987654');
    await t.cp.help.issues.syncAll(true);
    await t.cp.help.issues.drainOutbox(true);
    view = t.cp.help.issues.issueView(t.cp.help.issues.getIssue(row.issue_id)!);
    expect(view.replayCheck).toMatchObject({ state: 'passes', commit: 'fedcba987654', failedBefore: { commit: '0123456789ab' } });
    expect(view.fixedMessage?.approvedAt ?? null).toBeNull();
    expect(issue.comments.some((c) => c.body.includes('failed before ✓ (on 0123456789ab) · passes after ✓ (on fedcba987654)'))).toBe(true);
    // The drafted message on the issue carries the check too
    expect(issue.comments.some((c) => c.body.includes('fixed-message') && /failed before ✓|Couldn't reproduce/.test(c.body))).toBe(true);
    // Fix round 5: `--report` posts the pair as one comment, read in order
    expect(parseReplayChecks('/replay fails 0123456789ab\n/replay passes fedcba987654').map((c) => c.state)).toEqual(['fails', 'passes']);
    // A fail on a build without the fix is a "before": the person is told nothing
    const stillFail = () => t.cp.help.store.listMessages(row.id).filter((m) => m.body.includes('they still fail')).length;
    const told = stillFail();
    t.gh.contains.clear();
    t.gh.comment(issue.number, '/replay fails 0123456789ab');
    await t.cp.help.issues.syncAll(true);
    expect(stillFail()).toBe(told);
    // Only a fail on a build with the fix is "still fails"
    t.gh.contains.add('fix0000000000000000000000000000000000000f');
    t.gh.comment(issue.number, '/replay fails abcabcabcabc');
    await t.cp.help.issues.syncAll(true);
    expect(stillFail()).toBe(told + 1);
  });
});

describe('shedding under pressure and retention', () => {
  it('a full disk sheds both medium layers; the step strip and logs stay', async () => {
    const t = await setup();
    const { code } = await t.file();
    startPractice('disk_full', 5, 'test');
    const res = HelpReplayUploadResponseSchema.parse(await (await t.call(t.person, 'POST', `/cases/${code}/replay`, { events: [stateEv(Date.now()), domEv(Date.now())] })).json());
    expect(res).toMatchObject({ kept: { a: 0, b: 0 }, shed: 'ab' });
    stopPractice();
    const { replay } = await t.replayOf(t.person, code);
    expect(replay!.layers.a.state).toBe('shed');
    expect(replay!.layers.b.state).toBe('shed');
    expect(replay!.layers.a.why).toContain('out of room');
    expect(replay!.steps.length).toBeGreaterThan(0);
    expect(replay!.server.length).toBeGreaterThan(0);
  });

  it('Help’s cap nearly reached sheds the masked recording first; many replays at once shed it too', async () => {
    const t = await setup();
    const { code } = await t.file();
    // 95 % of a 100 MB cap already used by logs
    await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 1, developerName: null, helpCapMb: 100 });
    await fs.mkdir(path.join(t.tmp, 'logs', 'control-plane'), { recursive: true });
    await fs.writeFile(path.join(t.tmp, 'logs', 'control-plane', '2026-12-15T08-00-00.000Z-1-9.jsonl'), Buffer.alloc(95 * 1024 * 1024, 32));
    t.cp.help.replays.forgetUsage();
    const res = HelpReplayUploadResponseSchema.parse(await (await t.call(t.person, 'POST', `/cases/${code}/replay`, { events: [stateEv(Date.now()), domEv(Date.now())] })).json());
    expect(res).toMatchObject({ kept: { a: 0, b: 1 }, shed: 'a' });
    expect((await t.call(t.admin, 'GET', '/health-board').then((r) => r.json()) as { replayShedding: string }).replayShedding).toBe('a');
    await fs.rm(path.join(t.tmp, 'logs', 'control-plane', '2026-12-15T08-00-00.000Z-1-9.jsonl'));
    t.cp.help.replays.forgetUsage();
    process.env.HALLEY_HELP_REPLAY_LOAD = '2';
    const { code: c2 } = await t.file();
    await t.call(t.person, 'POST', `/cases/${c2}/replay`, { events: [stateEv(Date.now())] });
    const busy = HelpReplayUploadResponseSchema.parse(await (await t.call(t.person, 'POST', `/cases/${c2}/replay`, { events: [domEv(Date.now() + 5)] })).json());
    expect(busy.shed).toBe('a');
    expect(busy.why).toContain('busy');
  });

  // Changed by design (decision 64): the size one case keeps is fixed (REPLAY_CASE_MAX_MB), not a setting
  it('one case keeps at most REPLAY_CASE_MAX_MB: the oldest masked frames go first', async () => {
    const t = await setup();
    expect((await t.call(t.admin, 'PUT', '/retention', { replayCaseMb: 1 })).status).toBe(404);
    const { code } = await t.file();
    const now = Date.now();
    // Enough full frames to pass the fixed cap (each about 40 KB)
    const count = Math.ceil((REPLAY_CASE_MAX_MB * 1024 * 1024) / 38_000) + 10;
    const frames = Array.from({ length: count }, (_, i) => domEv(now + i, 790));
    const res = HelpReplayUploadResponseSchema.parse(await (await t.call(t.person, 'POST', `/cases/${code}/replay`, { events: [stateEv(now), ...frames] })).json());
    expect(res.kept.b).toBe(1);
    expect(res.kept.a).toBeGreaterThan(0);
    expect(res.kept.a).toBeLessThan(count);
    const kept = (await fs.readFile(path.join(t.tmp, 'help', 'cases', code, 'replay-a.jsonl'), 'utf8')).trim().split('\n').map((l) => (JSON.parse(l) as { t: number }).t);
    expect(kept.at(-1)).toBe(now + count - 1);
    expect(replayKept(t.cp.help.store.getCaseByCode(code)!).a.why).toContain('trimmed');
  });

  // Changed by design (decision 64): nothing goes by age; only the one disk cap evicts
  it('retention: an old replay stays under the cap; over it the cap evicts A before B; the replay says why', async () => {
    const t = await setup();
    const now = Date.now();
    const { code } = await t.file([stateEv(now), domEv(now)]);
    const dir = path.join(t.tmp, 'help', 'cases', code);
    // An old masked recording stays while Help is under its cap
    const old = new Date(now - 400 * 86_400_000);
    await fs.utimes(path.join(dir, 'replay-a.jsonl'), old, old);
    await t.cp.help.retention();
    expect((await fs.stat(path.join(dir, 'replay-a.jsonl'))).isFile()).toBe(true);
    let r = (await t.replayOf(t.person, code)).replay!;
    // The cap: everything over it goes, A first, then B (both here), never the intake
    const { code: c2 } = await t.file([stateEv(now), domEv(now)]);
    await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 1, developerName: null, helpCapMb: 100 });
    await fs.mkdir(path.join(t.tmp, 'logs', 'control-plane'), { recursive: true });
    await fs.writeFile(path.join(t.tmp, 'logs', 'control-plane', '2026-12-15T08-00-00.000Z-1-9.jsonl'), Buffer.alloc(101 * 1024 * 1024, 32));
    await t.cp.help.retention();
    r = (await t.replayOf(t.person, c2)).replay!;
    expect(r.layers.a.state).toBe('evicted');
    expect(r.layers.b.state).toBe('evicted');
    expect(r.layers.b.why).toContain('storage limit');
    expect(r.steps.length).toBeGreaterThan(0);
    expect((await fs.stat(path.join(t.tmp, 'help', 'cases', c2, 'intake.jsonl'))).isFile()).toBe(true);
  });

  it('takeMediumOut leaves the core events where they were', () => {
    const now = Date.now();
    const { body, medium } = takeMediumOut({ evidence: { snapshot: { events: [ev(now, { kind: 'tap', role: 'button' }), stateEv(now)] } }, events: [domEv(now)] });
    expect(medium.map((e) => e.kind).sort()).toEqual(['dom', 'state']);
    expect((body.evidence as { snapshot: { events: HelpEvent[] } }).snapshot.events.map((e) => e.kind)).toEqual(['tap']);
    expect(body.events).toEqual([]);
  });
});

describe('pnpm repro', () => {
  it('builds the script only from the gated bundle: checked steps, placeholders, nothing personal', async () => {
    const lib = (await import('../../../repro/lib.mjs')) as typeof import('../../../repro/lib.mjs');
    const t = await setup();
    const { code } = await t.file([stateEv(Date.now()), domEv(Date.now())], { send: true });
    const issue = [...t.gh.issues.values()][0]!;
    expect(lib.issueIsCase(issue.body, code)).toBe(true);
    const bundle = lib.extractBundle(issue.body);
    const read = lib.readBundle(bundle, code);
    expect(read.failing).toEqual({ method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502 });
    expect(read.steps).toContainEqual({ do: 'type', text: '<typed text 1>' });
    const script = lib.generateScript(code, read);
    expect(seedsIn(script)).toEqual([]);
    // The script stands alone and says what it will do
    const file = path.join(t.tmp, `case-${code}.mjs`);
    await fs.writeFile(file, script);
    const mod = (await import(file)) as { CODE: string; STEPS: unknown[]; FAILING: unknown; reproduce: unknown };
    expect(mod.CODE).toBe(code);
    expect(mod.STEPS).toEqual(read.steps);
    expect(typeof mod.reproduce).toBe('function');
    // Anything not of Halley's own shape is left out, never run
    const tampered = { ...bundle, reproduction: { ...bundle.reproduction, steps: [{ do: 'tap', label: 'Philippa Thornbury' }, { do: 'eval', js: 'process.exit()' }, { do: 'type', text: SEED.typed }, { do: 'open', route: '/?view=help' }] } };
    const r2 = lib.readBundle(tampered, code);
    expect(r2.steps).toEqual([{ do: 'open', route: '/?view=help' }]);
    expect(r2.notes).toHaveLength(3);
    expect(() => lib.readBundle(bundle, 'HLP-2222-2222')).toThrow(/not HLP-2222-2222/);
  });

  it('runs from the command line with a bundle file (no browser with --no-run)', async () => {
    const { execFile } = await import('node:child_process');
    const t = await setup();
    const { code } = await t.file([], { send: true });
    const issue = [...t.gh.issues.values()][0]!;
    const bundleFile = path.join(t.tmp, `case-${code}.md`);
    await fs.writeFile(bundleFile, issue.body);
    const out = path.join(t.tmp, 'out');
    const res = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
      execFile(process.execPath, [path.resolve(__dirname, '../../../repro/repro.mjs'), '--case', code, '--bundle', bundleFile, '--out', out, '--no-run'], (err, stdout) => resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout }));
    });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`case-${code}.mjs`);
    expect(seedsIn(await fs.readFile(path.join(out, `case-${code}.mjs`), 'utf8'))).toEqual([]);
  });

  it('says whether the replay still fails, now passes, or never reached the step', async () => {
    const lib = (await import('../../../repro/lib.mjs')) as typeof import('../../../repro/lib.mjs');
    const failing = { method: 'GET', route: '/api/auth/me', outcome: 'http_error', status: 502 };
    expect(lib.verdict(failing, [{ method: 'GET', path: '/api/auth/me', status: 502 }]).state).toBe('reproduced');
    // Fix round 9: one half's line never says "Reproduced" (a flaky pair's before half read as proof)
    expect(lib.verdict(failing, [{ method: 'GET', path: '/api/auth/me', status: 502 }]).line).toBe('Failed here: GET /api/auth/me answered 502, as in the case.');
    const passes = lib.verdict(failing, [{ method: 'GET', path: '/api/auth/me', status: 200 }]);
    // Changed by design (fix round 7): one half's line carries no tick (the pair's verdict does; a flaky pair is not proof)
    expect(passes.line).toBe('Replay passes (GET /api/auth/me answered 200).');
    expect(lib.verdict(failing, [{ method: 'POST', path: '/api/auth/me', status: 502 }]).state).toBe('not_reached');
    expect(lib.verdict({ method: 'POST', route: '/api/sessions/:x/publish', outcome: 'network_error' }, [{ method: 'POST', path: '/api/sessions/abc/publish', status: 0 }]).state).toBe('reproduced');
    expect(lib.verdict(null, []).state).toBe('no_failure');
    expect(lib.reportComment(passes, 'abcdef0123456789')).toBe('/replay passes abcdef012345');
    // Fix round 1: a pass proves the fix only after it failed before; otherwise "couldn't reproduce"
    const failed = lib.verdict(failing, [{ method: 'GET', path: '/api/auth/me', status: 502 }]);
    const missed = lib.verdict(failing, []);
    expect(lib.pairVerdict(failing, failed, passes)).toMatchObject({ state: 'fixed', line: 'failed before ✓ · passes after ✓ (GET /api/auth/me answered 200)' });
    expect(lib.pairVerdict(failing, passes, passes).state).toBe('not_reproduced');
    expect(lib.pairVerdict(failing, passes, passes).line).toMatch(/^Couldn't reproduce: it never failed/);
    expect(lib.pairVerdict(failing, missed, passes).line).toMatch(/^Couldn't reproduce: the steps never reach GET \/api\/auth\/me/);
    expect(lib.pairVerdict(failing, failed, failed).state).toBe('still_fails');
    expect(lib.pairVerdict(failing, failed, passes, { transient: true }).line).toMatch(/came from in front of Halley/);
    // Fix round 3: never "fixed" when the failure came from in front of Halley; reported so Halley knows
    expect(lib.pairVerdict(failing, failed, passes, { transient: true }).state).toBe('not_proof');
    expect(lib.pairVerdict(failing, failed, passes, { transient: true }).line).toMatch(/Not proof:/);
    expect(lib.reportComment(lib.pairVerdict(failing, failed, passes, { transient: true }), 'abcdef0123456789')).toBe('/replay passes abcdef012345 in-front');
    expect(lib.EXIT.not_proof).not.toBe(0);
    expect(lib.EXIT.wrong_commit).not.toBe(0);
    // Fix round 4: the bundle names the reported build; a pass there is not proof (its own exit)
    expect(lib.EXIT.reported_build).not.toBe(0);
    // Decision 86 (fix round 6): an earlier pass on the reported build makes the pair flaky, never exit 0
    expect(lib.EXIT.flaky).not.toBe(0);
    expect(lib.passedOnReported(['/replay passes a1b2c3d4e5f6'], 'a1b2c3d4e5f6abcd')).toBe(true);
    expect(lib.passedOnReported(['/replay passes f1e2d3c4b5a6', '/replay fails a1b2c3d4e5f6'], 'a1b2c3d4e5f6')).toBe(false);
    expect(lib.passedOnReported(['/replay passes a1b2c3d4e5f6 in-front'], 'a1b2c3d4e5f6')).toBe(false);
    expect(lib.readBundle({ schemaVersion: 1, code: 'HLP-7K2Q-M4XA', versions: { 'Halley commit': 'a1b2c3d4e5f6' } }, 'HLP-7K2Q-M4XA').reported).toBe('a1b2c3d4e5f6');
    expect(lib.readBundle({ schemaVersion: 1, code: 'HLP-7K2Q-M4XA', versions: { 'Halley commit': 'not a sha' } }, 'HLP-7K2Q-M4XA').reported).toBeNull();
    expect(lib.sameCommit('abcdef0', 'abcdef0123456789')).toBe(true);
    expect(lib.sameCommit('f1e2d3c4b5a6', 'a1b2c3d4e5f6')).toBe(false);
    expect(lib.EXIT.not_reproduced).not.toBe(0);
    expect(lib.reportComment(failed, 'recorded')).toBe('/replay fails recorded');
    expect(lib.reportComment(lib.pairVerdict(failing, passes, passes), 'abcdef0123456789')).toBeNull();
    expect(lib.reportComment({ state: 'not_reached', line: '' }, null)).toBeNull();
    expect(lib.routeToPath('/?session=:x', 'abc')).toBe('/?session=abc');
    expect(lib.routeToPath('/?session=:x', null)).toBeNull();
    expect(lib.routeMatcher('/api/sessions/:x/publish').test('/api/sessions/s-1/publish')).toBe(true);
    expect(() => lib.parseArgs(['--case', 'nope'])).toThrow();
    expect(lib.parseArgs(['--case', 'hlp-7k2q-m4xa', '--report', '--no-run'])).toMatchObject({ case: 'HLP-7K2Q-M4XA', report: true, run: false });
  });
});
