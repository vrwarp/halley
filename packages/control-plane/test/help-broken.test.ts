/**
 * Halley Help on broken days (slice 5), on the server: Halley's mark on every answer, the practice
 * switch (each state, admin only, off by itself, labelled), the waiting tray taken once, cases filed
 * under the identity a phone last knew (confirmed later), a full disk, outages folded from the reports
 * people left (one outage issue, the snapshot taken after recovery, one message each, Joy's draft),
 * the reconnect storm (one brief per fold), email covering the app (and the digest linking back), and
 * the standalone help page.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HELP_EVENT_SCHEMA_VERSION, HelpJoyCardSchema, HelpLiteConfigSchema, HelpMeSchema, makeReferenceCode, outageMessage, type CreateHelpCaseRequest } from '@halley/shared';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { realClock, type Clock } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import { readableIso } from '../src/help/brief.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { helpEmailSignal } from '../src/help/email-intake.js';
import { resetServiceOutcomes } from '../src/help/outcomes.js';
import { forgetPracticeHistory, practiceAt, practiceFault, practiceNow, rememberPracticeWindow, setPracticeClock, startPractice, stopPractice } from '../src/help/practice.js';
import { lastRealStop, realStopAvailability, rememberRealStop, setRealStopAnnounceMs, setRealStopHandler, startRealStop, waitOutRealStop, type RealStopNote } from '../src/help/real-stop.js';
import { logger, recentLogLines, startLogFiles, stopLogFiles } from '../src/log.js';
import { registerRepairHook } from '../src/help/repairs.js';
import { createControlPlane } from '../src/index.js';
import { createPreviewProxy } from '../src/proxy/preview-proxy.js';
import { helpPageAssets } from '../src/routes/health.js';
import type { AuthService } from '../src/auth/google.js';
import type { ControlPlaneDb } from '../src/db.js';
import { Hono } from 'hono';
import { FakeHelpRepo } from './helpers/fake-help-github.js';

const tmpDirs: string[] = [];
const planes: Array<ReturnType<typeof createControlPlane>> = [];

afterEach(async () => {
  setRealStopHandler(null);
  delete process.env.HALLEY_HELP_REAL_STOP;
  delete process.env.HALLEY_HELP_PRACTICE_QUICK;
  stopPractice();
  forgetPracticeHistory();
  setPracticeClock(() => Date.now());
  resetServiceOutcomes();
  registerRepairHook('retry_github', null);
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

let n = 100;
const newCode = (dev = '7K') => makeReferenceCode({ atMs: Date.now(), deviceId: dev, random: () => ((n++ * 37) % 576) / 576 });

async function setup(opts: { webDistDir?: string; clock?: Clock } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-help-broken-'));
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
    sessionSecret: 'test-secret-help-broken',
    dbBackupIntervalMs: 0,
    githubToken: 'tok',
    githubAppId: '',
    githubApiBaseUrl: 'http://gh.test',
    anthropicApiKey: '',
    opencodeApiKey: '',
    publicUrl: 'https://halley.church.org',
    ...(opts.webDistDir ? { webDistDir: opts.webDistDir } : {}),
  };
  const cp = createControlPlane(cfg, driver, undefined, { fetch: gh.fetch('http://gh.test'), helpLoop: false, ...(opts.clock ? { clock: opts.clock } : {}) });
  planes.push(cp);
  const login = async (email: string, name: string) => {
    const res = await cp.app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name }) });
    return (res.headers.get('set-cookie') || '').split(';')[0]!;
  };
  const admin = await login('admin@church.org', 'Pastor Mark');
  const ruth = await login('ruth@church.org', 'Ruth');
  const tom = await login('tom@church.org', 'Tom');
  const call = (cookie: string | null, method: string, url: string, body?: unknown) =>
    cp.app.request(url.startsWith('/') && !url.startsWith('/api') && !url.startsWith('/help') ? `/api/help${url}` : url, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  /** A case that waited on a phone while Halley was away (the waiting tray). */
  const queued = (code: string, o: { at: number; verdict?: string; offset?: number } ): CreateHelpCaseRequest => ({
    code,
    moment: 'most_broken',
    source: 'help_page',
    situation: 'server_unreachable',
    evidence: {},
    answers: [],
    sentByPerson: true,
    queued: { at: o.at, sentAt: Date.now(), clockOffsetMs: o.offset ?? 0, verdict: (o.verdict ?? 'halley_not_answering') as 'halley_not_answering' },
  });
  return { cp, gh, admin, ruth, tom, call, queued, tmp };
}

describe("Halley's mark", () => {
  it('is on every answer Halley gives (APIs, errors, the help page), so a NAS error page is recognised', async () => {
    const t = await setup();
    for (const url of ['/api/health', '/api/help/status', '/api/help/ping', '/api/nope', '/help', '/help-lite/config.json']) {
      const res = await t.call(null, 'GET', url);
      expect(res.headers.get('X-Halley'), url).toBe('1');
    }
  });
});

describe('the practice switch', () => {
  it('is admins only, never on by default, labelled while on, and off by itself', async () => {
    const t = await setup();
    let clock = Date.now();
    setPracticeClock(() => clock);
    expect(practiceNow()).toBeNull();
    expect((await t.call(t.ruth, 'PUT', '/practice', { state: 'ai_529', minutes: 5 })).status).toBe(403);
    const on = await (await t.call(t.admin, 'PUT', '/practice', { state: 'ai_529', minutes: 5 })).json();
    expect(on.practice).toMatchObject({ state: 'ai_529', label: 'The AI is overloaded (529)', by: 'Pastor Mark' });
    // Every screen can say it is a rehearsal
    expect((await (await t.call(t.ruth, 'GET', '/status')).json()).practice.state).toBe('ai_529');
    expect(HelpLiteConfigSchema.parse(await (await t.call(null, 'GET', '/help-lite/config.json')).json()).practice?.state).toBe('ai_529');
    clock += 5 * 60_000 + 1;
    expect(practiceNow()).toBeNull();
    expect((await (await t.call(t.ruth, 'GET', '/status')).json()).practice).toBeNull();
  });

  it('server_502: every page and API answers a 502 that is Halley\'s own (decision 77: its mark and the request id); health and the switch itself still answer', async () => {
    const t = await setup();
    startPractice('server_502', 5, 'test');
    for (const url of ['/', '/api/help/status', '/api/help/ping', '/help', '/p/s1/']) {
      const res = await t.call(t.ruth, 'GET', url);
      expect(res.status, url).toBe(502);
      expect(res.headers.get('X-Halley'), url).toBe('1');
      expect(res.headers.get('X-Request-Id'), url).toBeTruthy();
      expect(res.headers.get('X-Halley-Practice')).toBe('server_502');
    }
    expect((await t.call(null, 'GET', '/api/health')).status).toBe(200);
    expect((await t.call(t.admin, 'DELETE', '/practice')).status).toBe(200);
    expect((await t.call(t.ruth, 'GET', '/api/help/ping')).status).toBe(200);
  });

  it('server_hang: requests hang (then a plain 504); turning it off lets them through at once', async () => {
    const t = await setup();
    startPractice('server_hang', 5, 'test');
    let done = false;
    const pending = t.call(t.ruth, 'GET', '/api/help/ping').then((r) => {
      done = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(done).toBe(false);
    // While it hangs, anyone can still ask whether a rehearsal is on (fix round 1: the help page shows
    // the practice banner); no admin's name leaves
    const now = await t.call(null, 'GET', '/api/help/practice/now');
    expect(now.status).toBe(200);
    expect(((await now.json()) as { practice: { state: string; by: string } }).practice).toMatchObject({ state: 'server_hang', by: 'an admin' });
    stopPractice();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Halley')).toBe('1');
    expect(((await (await t.call(null, 'GET', '/api/help/practice/now')).json()) as { practice: unknown }).practice).toBeNull();
  });

  it('email_refused, preview_down and disk_full show in the lights; a full disk keeps the step on the device (507)', async () => {
    const t = await setup();
    startPractice('email_refused', 5, 'test');
    expect(await (await t.call(t.ruth, 'GET', '/lens/email')).json()).toMatchObject({ state: 'down', code: 'email_refused' });
    startPractice('disk_full', 5, 'test');
    expect(await (await t.call(t.ruth, 'GET', '/lens/health')).json()).toMatchObject({ state: 'degraded', code: 'disk_full' });
    const code = newCode();
    const res = await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'button', evidence: {}, answers: [] });
    expect(res.status).toBe(507);
    expect((await res.json()).error).toMatch(/waits on your device/);
    expect(t.cp.help.store.getCaseByCode(code)).toBeNull();
    stopPractice();
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'button', evidence: {}, answers: [] })).status).toBe(201);
    expect(practiceFault('disk_full')).toBe(false);
  });

  it('preview_down: the draft’s preview answers Halley’s own "The preview stopped" page with Get help', async () => {
    const session = { id: 'sess_1', status: 'running', owner_user_id: 'u1' };
    const auth = { getUserFromContext: () => ({ id: 'u1', isAdmin: false }) } as unknown as AuthService;
    const db = { getSession: () => session, touchSessionActivity: () => {} } as unknown as ControlPlaneDb;
    let booted = 0;
    const proxy = createPreviewProxy(auth, db, { ensureRunning: async () => (booted++, { runnerUrl: 'http://127.0.0.1:9', astroUrl: 'http://127.0.0.1:9', astroBase: '/' }) } as unknown as WorkspaceDriver);
    const app = new Hono();
    app.all('/p/:sessionId/*', proxy.handleHttp);
    startPractice('preview_down', 5, 'test');
    const page = await app.request('/p/sess_1/', { headers: { Accept: 'text/html' } });
    expect(page.status).toBe(503);
    const html = await page.text();
    expect(html).toContain("Your draft's preview stopped.");
    // Changed by design (decision 58): Get help opens the one page at /help
    expect(html).toContain('href="/help#preview"');
    expect((await app.request('/p/sess_1/__editor/health', { headers: { Accept: 'application/json' } })).status).toBe(503);
    expect(booted).toBe(0);
  });

  it('github_401: GitHub refuses Halley; the outbox waits and says why, then goes when it is off', async () => {
    const t = await setup();
    const code = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'error_card', situation: 'publish_failed', evidence: {}, answers: [] })).status).toBe(201);
    startPractice('github_401', 5, 'test');
    await t.cp.help.issues.sendCase(code, 'person');
    await t.cp.help.issues.drainOutbox(true);
    expect(t.gh.issues.size).toBe(0);
    const outbox = t.cp.help.issues.outbox().map((o) => t.cp.help.issues.outboxView(o));
    expect(outbox[0]!.reason).toMatch(/GitHub said 401/);
    expect(await (await t.call(t.ruth, 'GET', '/lens/github')).json()).toMatchObject({ state: 'down', code: 'token_rejected' });
    stopPractice();
    await t.cp.help.issues.drainOutbox(true);
    expect(t.gh.issues.size).toBe(1);
  });
});

describe('the waiting tray, on the server', () => {
  // Changed by design (decision 62): the page alone sends the tray, so there is no tray id to take a step once
  it('takes a waiting case with when it happened; a tray id is refused', async () => {
    const t = await setup();
    const code = newCode();
    const body = t.queued(code, { at: Date.now() - 60_000 });
    expect((await t.call(t.ruth, 'POST', '/cases', { ...body, queued: { ...body.queued!, trayId: 'tray-aaaa-1' } })).status).toBe(400);
    expect((await t.call(t.ruth, 'POST', '/cases', body)).status).toBe(201);
    const enrich = { answers: [{ card: 'help_page.doing', answer: 'publishing', label: 'Publishing', at: 1 }] };
    expect((await t.call(t.ruth, 'POST', `/cases/${code}/enrich`, { ...enrich, trayId: 'tray-bbbb-2' })).status).toBe(400);
    await t.call(t.ruth, 'POST', `/cases/${code}/enrich`, enrich);
    expect((await t.cp.help.files.readIntake(code)).map((l) => l.op)).toEqual(['create', 'enrich']);
    const detail = (await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case;
    expect(detail.queued).toMatchObject({ verdict: 'halley_not_answering' });
  });

  // Changed by design (decision 63): no identity claims; a case sent signed out stays signed out
  it('a case the phone sent while signed out stays signed out: no identity, no "Was this you?", no claim', async () => {
    const t = await setup();
    const code = newCode();
    const withIdentity = { ...t.queued(code, { at: Date.now() - 1000 }), queued: { ...t.queued(code, { at: Date.now() - 1000 }).queued!, identity: 'ruth@church.org' } } as unknown as CreateHelpCaseRequest;
    expect((await t.call(null, 'POST', '/cases', withIdentity)).status).toBe(400);
    expect((await t.call(null, 'POST', '/cases', t.queued(code, { at: Date.now() - 1000 }))).status).toBe(201);
    expect('unconfirmed' in ((await (await t.call(t.ruth, 'GET', '/me')).json()) as Record<string, unknown>)).toBe(false);
    expect((await t.call(t.ruth, 'POST', `/cases/${code}/claim`)).status).toBe(404);
    const mine = (await (await t.call(t.ruth, 'GET', '/cases')).json()).cases;
    expect(mine.map((c: { code: string }) => c.code)).not.toContain(code);
  });

  it('logs "help failed at step X" into the case', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'button', evidence: {}, answers: [] });
    await t.call(t.ruth, 'POST', `/cases/${code}/enrich`, { helpFailedAt: 'repair.running' });
    const detail = (await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case;
    expect(detail.helpFailedAt).toBe('repair.running');
    expect(detail.thread.map((m: { body: string }) => m.body).join('\n')).toContain('Help failed at step repair.running');
  });
});

describe('outages, from the reports people left (no watchdog)', () => {
  it('folds queued cases into one outage and one outage issue, with the snapshot taken after recovery; everyone gets one message', async () => {
    const t = await setup();
    const now = Date.now();
    const from = now - 40 * 60_000;
    // Halley restarted 30 minutes ago (the restart counter)
    const restartAt = now - 30 * 60_000;
    await fs.mkdir(path.join(t.tmp, 'logs', 'restarts'), { recursive: true });
    await fs.writeFile(path.join(t.tmp, 'logs', 'restarts', 'control-plane.json'), JSON.stringify({ component: 'control-plane', count: 2, since: new Date(now - 86_400_000).toISOString(), starts: [new Date(now - 86_400_000).toISOString(), new Date(restartAt).toISOString()] }));
    const a = newCode();
    const b = newCode();
    const c = newCode();
    // Ruth's phone was 2 minutes slow: its clock offset corrects the window's start
    expect((await t.call(t.ruth, 'POST', '/cases', t.queued(a, { at: from - 120_000, offset: 120_000 }))).status).toBe(201);
    expect((await t.call(t.tom, 'POST', '/cases', t.queued(b, { at: from + 5 * 60_000 }))).status).toBe(201);
    expect((await t.call(t.ruth, 'POST', '/cases', t.queued(c, { at: from + 10 * 60_000 }))).status).toBe(201);
    // A phone that was offline is not an outage
    const off = newCode();
    expect((await t.call(t.tom, 'POST', '/cases', { ...t.queued(off, { at: from, verdict: 'phone_offline' }), moment: 'broken', situation: 'connection_dropped' })).status).toBe(201);
    const outages = t.cp.help.outages.list();
    expect(outages).toHaveLength(1);
    expect(Math.abs(Date.parse(outages[0]!.from_at) - from)).toBeLessThan(1000);
    expect(outages[0]!.to_at).toBe(new Date(restartAt).toISOString());
    expect(t.cp.help.store.getCaseByCode(off)!.outage_id).toBeNull();

    // The storm: everything is sent at once; one issue opens, the rest fold in as +1s
    await Promise.all([a, b, c].map((code) => t.cp.help.issues.sendCase(code, 'auto')));
    await t.cp.help.issues.drainOutbox(true);
    await t.cp.help.issues.drainOutbox(true);
    expect(t.gh.issues.size).toBe(1);
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.body).toContain('### Outage (known from the reports people left; no watchdog)');
    expect(issue.body).toContain('**Server snapshot taken after recovery**');
    expect(issue.body).toMatch(/Restarts in the window: control-plane 1/);
    expect(issue.comments.filter((x) => x.body.includes('**+1**'))).toHaveLength(2);
    expect(t.cp.help.outages.get(outages[0]!.id)!.issue_id).not.toBeNull();

    // Settled: one message each (Ruth had two cases, she gets it once), and Joy's draft
    expect(t.cp.help.outages.settle(true)).toBe(1);
    const message = outageMessage(outages[0]!.from_at, new Date(restartAt).toISOString());
    // Changed by design (decision 81): the outage's own words, never "fixed"
    expect(message).toMatch(/^Halley was down from \d{1,2}:\d{2} to \d{1,2}:\d{2}\. Halley is working again\. Thank you for telling us\.$/);
    const said = (code: string) => t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(code)!.id).filter((m) => m.body === message).length;
    expect(said(a) + said(c)).toBe(1);
    expect(said(b)).toBe(1);
    const board = (await (await t.call(t.admin, 'GET', '/outages')).json()).outages;
    expect(board[0]).toMatchObject({ cases: 3, people: 2, message, practice: false });
    expect(board[0].toldAt).not.toBeNull();
    // Who it goes to, by name, for Joy (fix round 1), and their trackers moved on: they were told
    expect([...board[0].who].sort()).toEqual(['Ruth', 'Tom']);
    expect(t.cp.help.store.getCaseByCode(b)!.stage).toBe('told');
    // Decision 81: their tracker and My help end on the outage's words, not decision 72's "changed Halley"
    const tracker = (await (await t.call(t.tom, 'GET', `/cases/${b}/tracker`)).json()) as { line: string };
    expect(tracker.line).toBe(message);
    const mine = (await (await t.call(t.tom, 'GET', '/cases')).json()) as { cases: Array<{ code: string; ending: string | null }> };
    expect(mine.cases.find((x) => x.code === b)!.ending).toBe(message);
    // Decision 88: the issue says so and closes by itself, as "answering again" does (not planned)
    await t.cp.help.issues.drainOutbox(true);
    expect(issue.state).toBe('closed');
    expect(issue.state_reason).toBe('not_planned');
    expect(issue.comments.filter((x) => x.body.includes(`Halley answers again. The outage is over (no code fix to replay), so the people were told "${message}" by Halley itself. Closing.`))).toHaveLength(1);
    // Read back, the close tells nobody "This won't change soon": their ending stays the outage's
    await t.cp.help.issues.syncAll(true);
    expect(t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(b)!.id).map((m) => m.body)).not.toContain("This won't change soon. Thank you for telling us.");
    expect(t.cp.help.store.getCaseByCode(b)!.outcome).toBeNull();
    expect(((await (await t.call(t.tom, 'GET', `/cases/${b}/tracker`)).json()) as { line: string }).line).toBe(message);
  });

  it('fix round 7: a real outage just after a real-stop rehearsal blames no restart, lists no rehearsal, says no "proxy", and ends once', async () => {
    const t = await setup();
    const now = Date.now();
    // The rehearsal: a real stop from 5 to 3 minutes ago; Halley restarted inside it
    rememberPracticeWindow('real_stop', now - 5 * 60_000, now - 3 * 60_000, 'Pastor Mark');
    await fs.mkdir(path.join(t.tmp, 'logs', 'restarts'), { recursive: true });
    await fs.writeFile(path.join(t.tmp, 'logs', 'restarts', 'control-plane.json'), JSON.stringify({ component: 'control-plane', count: 2, since: new Date(now - 86_400_000).toISOString(), starts: [new Date(now - 86_400_000).toISOString(), new Date(now - 3 * 60_000 - 5_000).toISOString()] }));
    // The rehearsal's own issue, on GitHub already
    t.cp.db
      .prepared("INSERT INTO help_issues (id, fingerprint, fingerprint_v, number, state, moment, area, severity, title_base, practice, created_at, updated_at) VALUES ('rehearsal', 'x', 3, 1, 'closed', 'most_broken', 'server', 'critical', 'server_unreachable', 1, ?, ?)")
      .run(new Date(now - 4 * 60_000).toISOString(), new Date(now - 4 * 60_000).toISOString());
    // The real outage: Halley stopped answering 2 minutes ago (frozen, not restarted)
    const a = newCode();
    const outageAt = now - 2 * 60_000;
    const failed = { v: HELP_EVENT_SCHEMA_VERSION, t: outageAt, seq: 1, kind: 'request', requestId: 'b-real-1', method: 'GET', route: '/', outcome: 'timeout', ms: 8000 };
    const frozenCase = { v: HELP_EVENT_SCHEMA_VERSION, code: a, createdAt: outageAt + 4_000, expiresAt: outageAt + 86_400_000, deviceId: '7K', trigger: { kind: 'request_hanging', route: '/', method: 'GET', requestId: 'b-real-1' }, events: [failed] };
    expect((await t.call(t.ruth, 'POST', '/cases', { ...t.queued(a, { at: outageAt + 4_000 }), evidence: { frozenCase } })).status).toBe(201);
    const row = t.cp.help.store.getCaseByCode(a)!;
    expect(row.outage_id).not.toBeNull();
    expect(row.practice_json).toBeNull();
    await t.cp.help.collectServerEvidence(a);
    await t.cp.help.issues.sendCase(a, 'auto');
    await t.cp.help.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()][0]!;
    // One restart count, from the outage's own window: the cause and the Outage section agree
    expect(issue.body).toMatch(/Restarts in the window: control-plane 0/);
    expect(issue.body).not.toMatch(/restarted once in the window/);
    expect(issue.body).toContain("Cause (possible): Halley's server stopped answering and nothing restarted in the window");
    // Never a rehearsal's issue as a similar one
    expect(issue.body).toMatch(/### Similar past issues\n_none found_/);
    // Halley wasn't answering: not "in front of Halley", and no proxy to check
    expect(issue.body).toContain("Reproduced: no replay check (an outage: Halley wasn't answering)");
    expect(issue.body).not.toContain('in front of Halley (no server line');
    expect(issue.body).not.toContain('Check the proxy or gateway');
    expect(issue.body).toContain('when the outage is over, Halley tells the people itself and closes this issue.');
    expect(issue.body).not.toContain('an admin tells the people');
    // Fix round 10: nothing to replay, so the bundle carries no command to run, and the brief no "Expected"
    expect(issue.body).not.toContain('"command":"pnpm repro');
    expect((await t.cp.help.issues.developerCase(row)).brief.expected).toBeNull();
    // Fix round 8: no proxy in "What would prove it"; "Seen" is when it happened on the phone, not when it arrived
    expect(issue.body).not.toContain('proxy log');
    const happenedAt = (JSON.parse(row.queued_json!) as { happenedAt: string }).happenedAt;
    const rec = t.cp.db.prepared('SELECT first_at FROM help_issues WHERE id = ?').get(t.cp.help.store.getCaseByCode(a)!.issue_id!) as { first_at: string };
    expect(rec.first_at).toBe(happenedAt);
    // Fix round 9: an office-log call "about 15 minutes ago" joins it, but its estimate never moves "Seen"
    // and, with no trace of its own, never raises the confidence
    const bea = newCode();
    expect((await t.call(t.admin, 'POST', '/cases', { ...t.queued(bea, { at: outageAt - 15 * 60_000 }), source: 'office_log', onBehalfOf: 'Someone who rang' })).status).toBe(201);
    await t.cp.help.issues.sendCase(bea, 'auto');
    await t.cp.help.issues.drainOutbox(true);
    expect(issue.body).toContain(`, first ${readableIso(happenedAt)}, last ${readableIso(happenedAt)}`);
    expect(issue.comments.at(-1)!.body).not.toContain('Confidence raised');
    expect(issue.body).toContain('Cause (possible)');
    // Two more phones: three traces raise it, and every place on the issue says so together
    for (const at of [outageAt + 6_000, outageAt + 9_000]) {
      const c = newCode();
      const ff = { ...frozenCase, code: c, events: [{ ...failed, t: at, requestId: `b-real-${at}` }] };
      expect((await t.call(t.tom, 'POST', '/cases', { ...t.queued(c, { at }), evidence: { frozenCase: ff } })).status).toBe(201);
      await t.cp.help.issues.sendCase(c, 'auto');
      await t.cp.help.issues.drainOutbox(true);
    }
    expect(issue.body).toContain('**Triage:** Cause (near certain)');
    expect(issue.body).toContain('### Cause (near certain)');
    expect(issue.body).toMatch(/^Case \S+ · fingerprint .* · Cause \(near certain\)/m);
    expect(issue.body).toContain('"confidence":"near_certain"');
    expect(issue.body).not.toContain('(possible)');
    expect(issue.comments.at(-1)!.body).toContain('Confidence raised');
    expect(issue.comments.at(-1)!.body).not.toContain('No new evidence');
    // One ending: once closed (say an admin did it), the outage's close adds no second comment
    expect(t.cp.help.outages.settle(true)).toBe(1);
    await t.cp.help.issues.drainOutbox(true);
    expect(issue.state).toBe('closed');
    t.cp.help.issues.outageOver(row.issue_id ?? t.cp.help.store.getCaseByCode(a)!.issue_id!, 'again');
    await t.cp.help.issues.drainOutbox(true);
    expect(issue.comments.filter((x) => x.body.includes('Halley answers again.'))).toHaveLength(1);
    // Fix round 8: "answering again" on the server does nothing more for an outage's (closed) issue
    const issueId = t.cp.help.store.getCaseByCode(a)!.issue_id!;
    expect(await t.cp.help.issues.answeringAgain(issueId, 'admin')).toBe(true);
    await t.cp.help.issues.drainOutbox(true);
    expect(issue.comments.filter((x) => x.body.includes('Halley answers again.'))).toHaveLength(1);
    expect(t.cp.help.store.getCaseByCode(a)!.outcome).not.toBe('answering_again');
    // The helper's suggested reply repeats the ending she was sent, not "you'll see it move"
    const card = HelpJoyCardSchema.parse(await (await t.call(t.admin, 'GET', `/cases/${a}/card`)).json());
    const ending = t.cp.help.endingOf(t.cp.help.store.getCaseByCode(a)!)!;
    expect(ending).toContain('Halley is working again');
    expect(card.replies.email).toContain(ending);
    expect(card.replies.email).not.toContain("you'll see it move");
    // Fix round 9: the helper's line stops at what was tried once she was told the ending
    expect(card.tenSeconds).toMatch(/Tried: nothing yet\.$/);
  });

  it('decision 88 (fix round 9): a real outage ends by its own 10-minute quiet spell, with no admin sync', async () => {
    let shift = 0;
    const t = await setup({ clock: { ...realClock, now: () => Date.now() + shift } });
    const a = newCode();
    const outageAt = Date.now() - 60_000;
    const failed = { v: HELP_EVENT_SCHEMA_VERSION, t: outageAt, seq: 1, kind: 'request', requestId: 'b-quiet-1', method: 'GET', route: '/', outcome: 'timeout', ms: 8000 };
    const frozenCase = { v: HELP_EVENT_SCHEMA_VERSION, code: a, createdAt: outageAt + 4_000, expiresAt: outageAt + 86_400_000, deviceId: '7K', trigger: { kind: 'request_hanging', route: '/', method: 'GET', requestId: 'b-quiet-1' }, events: [failed] };
    expect((await t.call(t.ruth, 'POST', '/cases', { ...t.queued(a, { at: outageAt + 4_000 }), evidence: { frozenCase } })).status).toBe(201);
    await t.cp.help.issues.sendCase(a, 'auto');
    await t.cp.help.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()][0]!;
    // The background pass, not forced: still quiet for less than 10 minutes, so nothing ends yet
    await t.cp.help.issues.tick();
    expect(t.cp.help.outages.list()[0]!.state).toBe('open');
    expect(issue.state).toBe('open');
    // Eleven minutes later, the same pass ends it: the person is told, and the issue closes by itself
    shift = 11 * 60_000;
    await t.cp.help.issues.tick();
    expect(t.cp.help.outages.list()[0]!.state).toBe('told');
    expect(t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(a)!.id).map((m) => m.body).join('\n')).toContain('Halley is working again');
    expect(issue.state).toBe('closed');
    expect(issue.comments.filter((c) => c.body.includes('Halley answers again.'))).toHaveLength(1);
  });

  it('fix round 7: "You tried N times" counts only the person\'s own tries, not Halley\'s background requests or Help\'s checks', async () => {
    const t = await setup();
    const t0 = Date.now() - 60_000;
    const code = newCode();
    const req = (i: number, route: string, method = 'GET') => ({ v: HELP_EVENT_SCHEMA_VERSION, t: t0 + i * 1000, seq: i * 2 + 1, kind: 'request', requestId: `b-try01-${i}`, method, route, outcome: 'http_error', status: 502, ms: 9 });
    const events = [
      { v: HELP_EVENT_SCHEMA_VERSION, t: t0, seq: 0, kind: 'intent', action: 'publish.start', ref: 'b-try01-1' },
      req(1, '/api/sessions/:x/publish', 'POST'),
      { v: HELP_EVENT_SCHEMA_VERSION, t: t0 + 1500, seq: 2, kind: 'intent', action: 'publish.start', ref: 'b-try01-2' },
      req(2, '/api/sessions/:x/publish', 'POST'),
      req(3, '/api/sessions'),
      { v: HELP_EVENT_SCHEMA_VERSION, t: t0 + 3500, seq: 6, kind: 'intent', action: 'help.check', ref: 'b-try01-4' },
      req(4, '/api/help/ping'),
    ];
    const frozenCase = { v: HELP_EVENT_SCHEMA_VERSION, code, createdAt: t0 + 5_000, expiresAt: t0 + 86_400_000, deviceId: '7K', trigger: { kind: 'http_5xx', route: '/api/sessions/:x/publish', method: 'POST', status: 502, requestId: 'b-try01-2' }, events };
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'error_card', situation: 'publish_failed', evidence: { frozenCase }, answers: [] })).status).toBe(201);
    const receipt = (await (await t.call(t.ruth, 'GET', `/cases/${code}/receipt`)).json()) as { sentence: string };
    expect(receipt.sentence).toContain('You tried twice.');
  });

  it('fix round 7: a real stop\'s outage lasts until the stop ended, not until its process started (which then waited the stop out)', async () => {
    const t = await setup();
    const now = Date.now();
    const since = now - 3 * 60_000;
    const back = now - 60_000;
    rememberPracticeWindow('real_stop', since, back, 'Pastor Mark');
    await fs.mkdir(path.join(t.tmp, 'logs', 'restarts'), { recursive: true });
    await fs.writeFile(path.join(t.tmp, 'logs', 'restarts', 'control-plane.json'), JSON.stringify({ component: 'control-plane', count: 2, since: new Date(now - 86_400_000).toISOString(), starts: [new Date(now - 86_400_000).toISOString(), new Date(since + 10_000).toISOString()] }));
    const a = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', t.queued(a, { at: since + 5_000 }))).status).toBe(201);
    const [o] = t.cp.help.outages.list();
    expect(o!.to_at).toBe(new Date(back).toISOString());
  });

  it('decision 77 (fix round 7): a rehearsal\'s 502 with no server line for it is a rehearsed fault, never "in front of Halley"; its close goes in the same pass', async () => {
    const t = await setup();
    // A rehearsal that has ended (the 502 answers every request while it is on)
    rememberPracticeWindow('server_502', Date.now() - 5 * 60_000, Date.now() - 60_000, 'Pastor Mark');
    const t0 = Date.now() - 3 * 60_000;
    const code = newCode();
    const failed = { v: HELP_EVENT_SCHEMA_VERSION, t: t0, seq: 1, kind: 'request', requestId: 'b-p77-1', method: 'GET', route: '/api/auth/me', outcome: 'http_error', status: 502, ms: 9 };
    const frozenCase = { v: HELP_EVENT_SCHEMA_VERSION, code, createdAt: t0 + 1_000, expiresAt: t0 + 86_400_000, deviceId: '7K', trigger: { kind: 'http_5xx', route: '/api/auth/me', method: 'GET', status: 502, requestId: 'b-p77-1' }, events: [failed] };
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'error_card', situation: 'signed_out', evidence: { frozenCase }, answers: [], sentByPerson: true })).status).toBe(201);
    await t.cp.help.issues.sendCase(code, 'auto');
    await t.cp.help.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.title.startsWith('[practice]')).toBe(true);
    expect(issue.body).toContain('GET /api/auth/me answered 502: a rehearsed fault (the practice switch was on)');
    expect(issue.body).not.toContain('in front of Halley (a proxy or gateway)');
    // It is over: one pass closes it (the close no longer waits for the next pass)
    await t.cp.help.issues.tick({ force: true });
    expect(issue.state).toBe('closed');
  });

  it('a most-broken case filed straight away during an open outage joins it: one issue, with "From the phones" at the top (fix round 1)', async () => {
    const t = await setup();
    const a = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', t.queued(a, { at: Date.now() - 5 * 60_000 }))).status).toBe(201);
    // The error card once Halley answered again: not from the tray, most broken
    const live = newCode();
    expect((await t.call(t.tom, 'POST', '/cases', { code: live, moment: 'most_broken', source: 'error_card', situation: 'server_unreachable', evidence: {}, answers: [], sentByPerson: true })).status).toBe(201);
    const outage = t.cp.help.outages.list()[0]!;
    expect(t.cp.help.store.getCaseByCode(live)!.outage_id).toBe(outage.id);
    // An ordinary broken case is not part of it, and a live case never starts an outage by itself
    const other = newCode();
    await t.call(t.tom, 'POST', '/cases', { code: other, moment: 'broken', source: 'error_card', situation: 'publish_failed', evidence: {}, answers: [], sentByPerson: true });
    expect(t.cp.help.store.getCaseByCode(other)!.outage_id).toBeNull();
    // One after the other (the tray's case started the outage): sent at once, either could open the
    // issue first, and only the tray's case has the help page's check (this raced before round 2)
    await t.cp.help.issues.sendCase(a, 'auto');
    await t.cp.help.issues.sendCase(live, 'auto');
    await t.cp.help.issues.drainOutbox(true);
    await t.cp.help.issues.drainOutbox(true);
    const outageIssues = [...t.gh.issues.values()].filter((i) => i.body.includes('### Outage'));
    expect(outageIssues).toHaveLength(1);
    const body = outageIssues[0]!.body;
    expect(body).toContain('### From the phones');
    expect(body.indexOf('### From the phones')).toBeLessThan(body.indexOf('### Steps'));
    expect(body).toContain("The help page's check: `halley_not_answering`");
  });

  it('a short outage is "for about a minute", never "from 23:59 to 23:59" (fix round 1)', () => {
    expect(outageMessage('2026-12-15T23:59:08Z', '2026-12-15T23:59:28Z', 'UTC')).toBe('Halley was down for about a minute around 23:59. Halley is working again. Thank you for telling us.');
    expect(outageMessage('2026-12-15T09:10:00Z', '2026-12-15T09:14:00Z', 'UTC')).toBe('Halley was down for a few minutes around 9:10. Halley is working again. Thank you for telling us.');
    // Fix round 8: the two-minute real stop's window (20:30:04 to 20:32:02) is not "about a minute"
    expect(outageMessage('2026-12-16T20:30:04Z', '2026-12-16T20:32:02Z', 'UTC')).toBe('Halley was down for a few minutes around 20:30. Halley is working again. Thank you for telling us.');
  });
});

describe('a rehearsal is marked as practice everywhere (fix round 1)', () => {
  it('cases from the practice window (by the server switch or the phone mark), the outage, the issue and the message', async () => {
    const t = await setup();
    let clock = Date.now() - 20 * 60_000;
    setPracticeClock(() => clock);
    startPractice('server_502', 15, 'Pastor Mark');
    const during = clock + 60_000;
    clock += 5 * 60_000;
    stopPractice();
    setPracticeClock(() => Date.now());
    const a = newCode();
    const b = newCode();
    // Ruth's case waited on her phone during the rehearsal; Tom's phone says so itself
    expect((await t.call(t.ruth, 'POST', '/cases', t.queued(a, { at: during }))).status).toBe(201);
    expect((await t.call(t.tom, 'POST', '/cases', { ...t.queued(b, { at: during + 30_000 }), practice: { state: 'server_502' } })).status).toBe(201);
    const ruthCase = (await (await t.call(t.ruth, 'GET', `/cases/${a}`)).json()).case;
    expect(ruthCase.practice).toBe(true);
    expect(JSON.parse(t.cp.help.store.getCaseByCode(b)!.practice_json!)).toMatchObject({ state: 'server_502' });
    // Changed by design (decision 46): the rehearsal is over, so its cases have left Joy's board and My help
    // (they stay in Halley's records, and their issues close with a practice comment)
    const board = (await (await t.call(t.admin, 'GET', '/board')).json()).cards;
    expect(board.find((c: { code: string }) => c.code === a)).toBeUndefined();
    const mine = (await (await t.call(t.ruth, 'GET', '/cases')).json()).cases as Array<{ code: string }>;
    expect(mine.some((c) => c.code === a)).toBe(false);
    // Fix round 4: and their news goes with them (no dot pointing at an empty My help)
    t.cp.help.store.updateCase(t.cp.help.store.getCaseByCode(a)!.id, { news_at: new Date().toISOString() });
    expect(t.cp.help.newsFor({ email: 'ruth@church.org' } as never)).toBe(0);
    // The issue: [practice] first, the help:practice label, and the first line says so (no names)
    await Promise.all([a, b].map((code) => t.cp.help.issues.sendCase(code, 'auto')));
    await t.cp.help.issues.drainOutbox(true);
    await t.cp.help.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.title).toMatch(/^\[practice\]\[help\]/);
    expect(issue.labels).toContain('help:practice');
    expect(issue.body).toContain('> **Practice:** This was a practice run of "Halley\'s server answers with an error page (502)", switched on by an admin');
    expect(issue.body).not.toContain('Pastor Mark');
    // Open until the background pass closes it (decision 24); the people get the practice message, never "It's fixed"
    expect(issue.state).toBe('open');
    expect(t.cp.help.outages.settle(true)).toBe(1);
    const outage = (await (await t.call(t.admin, 'GET', '/outages')).json()).outages[0];
    expect(outage).toMatchObject({ practice: true });
    expect(outage.message).toBe('This was a practice run. Nothing was really down. Thank you, your report reached the developer.');
    const thread = t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(a)!.id).map((m) => m.body);
    expect(thread.some((m) => /It's fixed/.test(m))).toBe(false);
    expect(t.cp.help.store.getCaseByCode(a)!.stage).not.toBe('told');
    // Decision 88 is for real outages only: a rehearsal's issue is left for its own close (completed, decision 82)
    await t.cp.help.issues.drainOutbox(true);
    expect(issue.state).toBe('open');
    expect(issue.comments.some((c) => c.body.includes('The outage is over'))).toBe(false);
  });

  it('decision 46: during a rehearsal its cases show on My help and the board; once it ends they disappear', async () => {
    const t = await setup();
    forgetPracticeHistory();
    startPractice('email_refused', 15, 'Pastor Mark');
    const code = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'button', situation: 'email_not_arriving', evidence: {}, answers: [] })).status).toBe(201);
    const mine = async () => ((await (await t.call(t.ruth, 'GET', '/cases')).json()).cases as Array<{ code: string }>).some((c) => c.code === code);
    const onBoard = async () => ((await (await t.call(t.admin, 'GET', '/board')).json()).cards as Array<{ code: string }>).some((c) => c.code === code);
    expect(await mine()).toBe(true);
    expect(await onBoard()).toBe(true);
    stopPractice();
    expect(await mine()).toBe(false);
    expect(await onBoard()).toBe(false);
    // Still in Halley's records
    expect((await t.call(t.ruth, 'GET', `/cases/${code}`)).status).toBe(200);
    // Opened by its address, it ends on its practice sentence, never "You'll see here when it moves" (fix round 6)
    const row = t.cp.help.store.getCaseByCode(code)!;
    const c = t.cp.help.toCase(row, null);
    expect(c.ending).toMatch(/^This was a practice run\. Nothing was really down\./);
    expect(c.line).toBe(c.ending);
    expect(t.cp.help.issues.tracker(row).line).toBe(c.ending);
  });

  it('fix round 3 (theme F): a real case filed a second after the switch went off is real, never folds into the rehearsal\'s issue, and rehearsals never count as others\' trouble', async () => {
    const t = await setup();
    forgetPracticeHistory();
    startPractice('server_502', 15, 'Pastor Mark');
    const during = Date.now();
    await new Promise((r) => setTimeout(r, 5));
    stopPractice();
    // A rehearsal report that waited on a phone during it
    const rehearsal = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', t.queued(rehearsal, { at: during }))).status).toBe(201);
    expect(t.cp.help.store.getCaseByCode(rehearsal)!.practice_json).not.toBeNull();
    // A second later Tom's phone still believes practice is on (its status is a few seconds old): it is real
    const real = newCode();
    const t0 = Date.now() + 1_000;
    const frozenCase = {
      v: HELP_EVENT_SCHEMA_VERSION,
      code: real,
      createdAt: t0,
      expiresAt: t0 + 86_400_000,
      deviceId: '7K',
      trigger: { kind: 'http_5xx', route: '/api/sessions/:x/publish', method: 'POST', status: 502, requestId: 'b-real01-1' },
      events: [{ v: HELP_EVENT_SCHEMA_VERSION, t: t0, seq: 1, kind: 'request', requestId: 'b-real01-1', method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502, ms: 9 }],
    };
    expect((await t.call(t.tom, 'POST', '/cases', { code: real, moment: 'broken', source: 'error_card', situation: 'publish_failed', evidence: { frozenCase }, answers: [], practice: { state: 'server_502' } })).status).toBe(201);
    expect(t.cp.help.store.getCaseByCode(real)!.practice_json).toBeNull();
    // A failure that happened inside the window is still the rehearsal's, even filed just after
    const inside = newCode();
    const t1 = during;
    expect((await t.call(t.ruth, 'POST', '/cases', { code: inside, moment: 'broken', source: 'error_card', situation: 'publish_failed', evidence: { frozenCase: { ...frozenCase, code: inside, createdAt: t1, events: [{ ...frozenCase.events[0]!, t: t1, requestId: 'b-ins01-1' }], trigger: { ...frozenCase.trigger, requestId: 'b-ins01-1' } } }, answers: [] })).status).toBe(201);
    expect(t.cp.help.store.getCaseByCode(inside)!.practice_json).not.toBeNull();
    // Rehearsal reports are not "others had trouble"
    const lens = await t.cp.help.lens('recent-errors', { user: { email: 'nobody@church.org' } as never, sessionId: null });
    expect(lens.facts.cases).toBe(1);
    // The real one and the rehearsal's one never share an issue, even with the same fingerprint
    await t.cp.help.issues.sendCase(inside, 'auto');
    await t.cp.help.issues.sendCase(real, 'auto');
    const insideIssue = t.cp.help.store.getCaseByCode(inside)!.issue_id;
    const realIssue = t.cp.help.store.getCaseByCode(real)!.issue_id;
    expect(insideIssue).toBeTruthy();
    expect(realIssue).toBeTruthy();
    expect(realIssue).not.toBe(insideIssue);
  });

  it('fix round 4: a report is practice only if it happened inside the rehearsal; when it was sent never counts', async () => {
    const t = await setup();
    let clock = Date.now() - 20 * 60_000;
    setPracticeClock(() => clock);
    const before = clock - 15 * 60_000;
    startPractice('server_502', 15, 'an admin');
    clock += 20_000;
    stopPractice();
    const after = clock + 30_000;
    setPracticeClock(() => Date.now());
    // An office-log entry for a call that came in 15 minutes before the switch went on, sent after it
    const office = newCode();
    expect((await t.call(t.admin, 'POST', '/cases', { ...t.queued(office, { at: before }), source: 'office_log', onBehalfOf: 'Someone who rang' })).status).toBe(201);
    // A tray report that happened 30 s after the switch went off, even though the phone still showed the banner
    const tray = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', { ...t.queued(tray, { at: after }), practice: { state: 'server_502' } })).status).toBe(201);
    expect(t.cp.help.store.getCaseByCode(office)!.practice_json).toBeNull();
    expect(t.cp.help.store.getCaseByCode(tray)!.practice_json).toBeNull();
    // Still on the board: real cases don't leave with the rehearsal
    const board = (await (await t.call(t.admin, 'GET', '/board')).json()).cards as Array<{ code: string }>;
    expect(board.some((c) => c.code === office)).toBe(true);
  });

  it('fix round 5: a real report never joins a rehearsal\'s outage: no practice message, not counted in the kit', async () => {
    const t = await setup();
    let clock = Date.now() - 20 * 60_000;
    setPracticeClock(() => clock);
    const before = clock - 15 * 60_000;
    startPractice('server_502', 15, 'an admin');
    const inside = clock + 5_000;
    clock += 20_000;
    stopPractice();
    setPracticeClock(() => Date.now());
    const drill = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', t.queued(drill, { at: inside }))).status).toBe(201);
    const practiceOutage = t.cp.help.store.getCaseByCode(drill)!.outage_id;
    expect(t.cp.help.store.getCaseByCode(drill)!.practice_json).toBeTruthy();
    expect(practiceOutage).toBeTruthy();
    // Margaret's email, logged by the office for 15 minutes before the switch went on
    const office = newCode();
    expect((await t.call(t.admin, 'POST', '/cases', { ...t.queued(office, { at: before }), source: 'office_log', onBehalfOf: 'Margaret' })).status).toBe(201);
    const real = t.cp.help.store.getCaseByCode(office)!;
    expect(real.practice_json).toBeNull();
    expect(real.outage_id).not.toBe(practiceOutage);
    expect(t.cp.help.outages.view(t.cp.help.outages.get(practiceOutage)!).cases).toBe(1);
    t.cp.help.outages.settle(true);
    expect(t.cp.help.store.listMessages(real.id).map((m) => m.body).join('\n')).not.toMatch(/practice/i);
  });

  // The walkthrough's real words for Margaret's email (fix round 10: "Emailed" made Halley's own
  // "(they emailed)" a phrase from inside the church)
  const OFFICE_WORDS = 'How they reached the office: Email\nWhat they were trying to do: Putting up the flower rota\nEmailed at 9:20: Halley would not open on her laptop, just a grey page saying bad gateway.';

  it('fix round 6: an office-log entry joins an outage the phones reported but never starts one; it has no device trail and no practice cause', async () => {
    const t = await setup();
    startLogFiles(path.join(t.tmp, 'logs'));
    onTestFinished(() => stopLogFiles());
    let clock = Date.now() - 20 * 60_000;
    setPracticeClock(() => clock);
    const before = clock - 15 * 60_000;
    startPractice('server_502', 15, 'an admin');
    expect((await t.cp.app.request('/api/help/status', { headers: { 'X-Request-Id': 'b-prac61-1' } })).status).toBe(502);
    clock += 20_000;
    stopPractice();
    setPracticeClock(() => Date.now());
    // Margaret's email, logged by the office after the rehearsal (its lines are in her evidence window)
    void before;
    const office = newCode();
    expect((await t.call(t.admin, 'POST', '/cases', { ...t.queued(office, { at: Date.now() - 2_000 }), source: 'office_log', onBehalfOf: 'Margaret', forPerson: 'ruth@church.org', words: OFFICE_WORDS })).status).toBe(201);
    let row = t.cp.help.store.getCaseByCode(office)!;
    expect(row.outage_id).toBeNull();
    expect(t.cp.help.outages.list()).toHaveLength(0);
    t.cp.help.outages.settle(true);
    expect(t.cp.help.store.listMessages(row.id).map((m) => m.body).join('\n')).not.toMatch(/Halley was down/);
    // Her own phone, signed in later, attaches nothing to it
    const me = await (await t.call(t.ruth, 'GET', '/me')).json();
    expect(me.attachTrail).toBeUndefined();
    // No device items, and what stays is the office's
    const receipt = await t.cp.help.issues.receipt(t.cp.help.store.getCaseByCode(office)!);
    const ids = receipt.completeness.items.map((i: { id: string }) => i.id);
    expect(ids).not.toContain('device');
    expect(ids).not.toContain('last_good');
    expect(receipt.outward.line).toContain('Staying in Halley: what the office wrote, their name.');
    // Fix round 7: no device, so no steps: what goes is what happened and when
    expect(receipt.outward.line).toContain('Going to GitHub: what happened and when, with no name.');
    // Fix round 11: the form's labels are said as sentences; only the office's own notes are quoted
    expect(receipt.sentence).toContain('You emailed the office. What you were trying to do: “Putting up the flower rota”. The office wrote: “Emailed at 9:20: Halley would not open');
    expect(receipt.sentence).not.toContain('How they reached the office');
    // The rehearsal's lines are never its evidence or cause
    await t.cp.help.collectServerEvidence(office);
    row = t.cp.help.store.getCaseByCode(office)!;
    const f = await t.cp.help.issues.caseFile(row);
    expect((f.server?.lines ?? []).some((l) => /^PRACTICE_/.test(l.code ?? ''))).toBe(false);
    const { hypothesis } = await import('../src/help/brief.js');
    expect(hypothesis(f).text).not.toMatch(/PRACTICE_/);
    // Fix round 9: her issue is written for the office log, not for a device that wasn't there
    await t.cp.help.issues.sendCase(office, 'auto');
    await t.cp.help.issues.drainOutbox(true);
    const body = [...t.gh.issues.values()][0]!.body;
    expect(body).toContain('**Reporter:** the office log (they emailed)');
    expect(body).toMatch(/\*\*Seen:\*\* .* \(an estimate\)/);
    // Fix round 10: with the walkthrough's real words, Halley's own office wording is never "inside
    // the church", so the header and the bundle reach GitHub
    expect(body).toContain('**Triage:**');
    expect(body).not.toContain('Held back');
    expect(body).toContain('"schemaVersion"');
    // ...with no device, no empty trace section (its Evidence has the rehearsal's lines), no "evidence: -", no step strip and no
    // "nothing failed on this device" (there was no device)
    for (const gone of ['nothing to stitch', 'evidence: -', 'the step strip', 'on this device', '"command":"pnpm repro']) expect(body, gone).not.toContain(gone);
    expect(body).toContain("Evidence: the office's account");
    // Fix round 11: the Triage line itself says so, never `stepStrip`; the bundle draws no replay strip
    expect(body).toMatch(/\*\*Triage:\*\*[^\n]*Evidence: the office's account/);
    expect(body).not.toContain('stepStrip`');
    expect(body).toContain('"replay":{"strip":false,"inHalley":null}');
    expect(body).toContain('Reproduced: no replay check (no device came with it)');
    for (const inside of ['flower rota', 'laptop', 'grey page', 'bad gateway']) expect(body, inside).not.toContain(inside);
    for (const gone of ['### Replay', '### Steps', 'Device notes', 'This phone', 'will be added when Halley is back', 'the step above', 'help page measured', 'The step completes', 'editor, computer']) expect(body, gone).not.toContain(gone);
    expect(body).toContain("Nothing to replay: the office logged it, so no device evidence came with it.");
    const dev = await t.cp.help.issues.developerCase(t.cp.help.store.getCaseByCode(office)!);
    expect(dev.noReplay).not.toBe('no replay check (in front of Halley)');
    expect(dev.brief.severity.words).toContain("for them, by the office's account; nothing in this case shows Halley was down.");
    // Fix round 10: the brief follows the issue: no "Expected" and no "the step strip" without a step
    expect(dev.brief.expected).toBeNull();
    expect(dev.brief.triage).toContain("Evidence: the office's account");
    // ...and labels the office's words as the office's, line breaks kept
    expect(dev.trail).toContain(`The office wrote: ${OFFICE_WORDS}`);
  });

  it('fix round 10: a lone office-log entry with nothing in Halley\'s logs has no empty Evidence or trace section', async () => {
    const t = await setup();
    const lone = newCode();
    expect((await t.call(t.admin, 'POST', '/cases', { ...t.queued(lone, { at: Date.now() - 2_000 }), source: 'office_log', onBehalfOf: 'Someone who rang', words: OFFICE_WORDS.replace('Email', 'Phone call') })).status).toBe(201);
    await t.cp.help.collectServerEvidence(lone);
    await t.cp.help.issues.sendCase(lone, 'auto');
    await t.cp.help.issues.drainOutbox(true);
    const body = [...t.gh.issues.values()][0]!.body;
    expect(body).toContain('**Reporter:** the office log (they rang)');
    for (const gone of ['### Evidence', '### Stitched trace', 'evidence: -']) expect(body, gone).not.toContain(gone);
    // Fix round 12: the helper's view says who rang, and promises the helper nothing ("You'll see here")
    const receipt = (await (await t.call(t.admin, 'GET', `/cases/${lone}/receipt`)).json()) as { sentence: string };
    expect(receipt.sentence).toContain('Someone rang the office.');
    expect(receipt.sentence).not.toContain('You rang');
    const tracker = (await (await t.call(t.admin, 'GET', `/cases/${lone}/tracker`)).json()) as { stage: string; line: string };
    expect(tracker.stage).toBe('sent');
    expect(tracker.line).toBe('Sent to the developer.');
  });

  it('changed by design (decision 24): a rehearsal\'s issue closes itself when the practice is switched off, saying it was practice; an admin can keep them open', async () => {
    const t = await setup();
    expect(t.cp.help.settings().practiceCloseIssues).toBe(true);
    // Practice is on: the issue opens and stays open while the rehearsal runs
    expect((await t.call(t.admin, 'PUT', '/practice', { state: 'preview_down', minutes: 5 })).status).toBe(200);
    const code = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', { ...t.queued(code, { at: Date.now() - 1000 }), practice: { state: 'preview_down' } })).status).toBe(201);
    await t.cp.help.issues.sendCase(code, 'auto');
    await t.cp.help.issues.tick({ force: true });
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.state).toBe('open');
    // Switched off: closed at once, with the practice comment
    expect((await t.call(t.admin, 'DELETE', '/practice')).status).toBe(200);
    await t.cp.help.issues.tick({ force: true });
    await t.cp.help.issues.drainOutbox(true);
    expect(issue.state).toBe('closed');
    // Decision 82: a rehearsal's issue closes as completed, never as not planned
    expect(issue.state_reason).toBe('completed');
    expect(issue.comments.some((c) => c.body.includes('This was a practice run: an admin was breaking Halley on purpose, and nothing was really down.'))).toBe(true);
    // With the setting off, the next rehearsal's issue stays open
    await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 1, developerName: null, practiceCloseIssues: false });
    expect(t.cp.help.settings().practiceCloseIssues).toBe(false);
    expect((await t.call(t.admin, 'PUT', '/practice', { state: 'preview_down', minutes: 5 })).status).toBe(200);
    const other = newCode();
    expect((await t.call(t.tom, 'POST', '/cases', { ...t.queued(other, { at: Date.now() }), situation: 'server_unreachable', practice: { state: 'preview_down' } })).status).toBe(201);
    await t.cp.help.issues.sendCase(other, 'auto');
    await t.cp.help.issues.tick({ force: true });
    const second = [...t.gh.issues.values()].find((i) => i !== issue);
    expect(second?.state).toBe('open');
  });

  it('a GitHub comment queued before its issue opened no longer blocks the issue (the outbox opens issues first)', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'error_card', situation: 'publish_failed', evidence: {}, answers: [] });
    await t.cp.help.issues.sendCase(code, 'person');
    const issueId = t.cp.help.store.getCaseByCode(code)!.issue_id!;
    // A +1 that arrived while the opening was still being written
    t.cp.db.prepared("UPDATE help_outbox SET created_at = '2000-01-02T00:00:00.000Z' WHERE kind = 'open_issue'").run();
    t.cp.db.prepared("INSERT INTO help_outbox (id, issue_id, case_code, kind, payload_json, state, attempts, next_at, created_at) VALUES ('early', ?, ?, 'comment', '{\"body\":\"+1\"}', 'waiting', 0, '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z')").run(issueId, code);
    await t.cp.help.issues.drainOutbox(true);
    await t.cp.help.issues.drainOutbox(true);
    expect(t.gh.issues.size).toBe(1);
    expect([...t.gh.issues.values()][0]!.comments.map((x) => x.body)).toContain('+1');
  });
});

describe('email covers the app', () => {
  it('knows an email about Halley being broken (and a Copy report) from an editing request', () => {
    expect(helpEmailSignal('Halley is broken', 'It just shows an error page')).toEqual({ code: null });
    expect(helpEmailSignal('Service times', 'Please change Sunday to 10am')).toBeNull();
    // Decision 70: Copy report carries the code (no digest line)
    const reported = newCode();
    const s = helpEmailSignal('fwd', `Halley help report ${reported}\n\nWhen: Mon 15 Dec, 09:14`)!;
    expect(s.code).toBe(reported);
    const read = newCode();
    expect(helpEmailSignal('', `my code was ${read.toLowerCase().replace(/-/g, ' ')}`)!.code).toBe(read);
  });

  it('an email becomes a help case with the server snapshot from that time; the device’s case links up with it later', async () => {
    const t = await setup();
    const code = newCode();
    t.cp.db.prepared("INSERT INTO inbound_emails (id, folder, received_at, from_address, from_name, subject, status, verdict, attempts, trace, moved, courtesy_sent, authenticated, spoof, created_at, updated_at) VALUES ('em1', 'inbox', ?, 'ruth@church.org', 'Ruth', 'Halley', 'received', 'unknown', 0, '', 0, 0, 0, 0, ?, ?)").run(new Date().toISOString(), new Date().toISOString(), new Date().toISOString());
    const made = await t.cp.help.caseFromEmail({ id: 'em1', fromAddress: 'ruth@church.org', fromName: 'Ruth', subject: 'Halley', receivedAt: new Date().toISOString(), user: null }, `Halley help report ${code}`, helpEmailSignal('Halley', `Halley help report ${code}`)!);
    expect(made).toBe(code);
    await t.cp.help.flushEvidence();
    const row = t.cp.help.store.getCaseByCode(code)!;
    expect(row).toMatchObject({ source: 'email', inbound_email_id: 'em1', person_email: null, situation: 'server_unreachable' });
    expect(row.server_json).not.toBeNull();
    // Decision 70: when the email came in (there is no digest time any more)
    expect(Number.isFinite(Date.parse(JSON.parse(row.queued_json!).happenedAt))).toBe(true);
    // The phone's waiting tray arrives: the same code, now Ruth's, with the device's evidence
    expect((await t.call(t.ruth, 'POST', '/cases', t.queued(code, { at: Date.now() - 5 * 60_000 }))).status).toBe(201);
    const linked = t.cp.help.store.getCaseByCode(code)!;
    expect(linked.person_email).toBe('ruth@church.org');
    expect(t.cp.help.store.listMessages(linked.id).map((m) => m.body)).toContain('The full case arrived from the device that made this code.');
  });
});

describe('a never-seen device can still report', () => {
  // Changed by design (decision 58): /help is the one broken-day page, built with the app (help.html);
  // the server-rendered three-step form and its POST /help are gone. The page's case form files through
  // the same route as every report (its test is in the web package's page.dom.test.ts).
  it('serves the built help page at /help, the same page the Service Worker keeps; there is no server-rendered form', async () => {
    const dist = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-help-dist-'));
    tmpDirs.push(dist);
    await fs.mkdir(path.join(dist, '.vite'), { recursive: true });
    await fs.writeFile(path.join(dist, 'help.html'), '<!doctype html><html><head><title>Halley Help</title><script type="module" src="/assets/help-Ab12.js"></script></head><body><div id="halley-help-page"></div></body></html>');
    await fs.writeFile(path.join(dist, 'index.html'), '<!doctype html><div id="root"></div>');
    await fs.writeFile(
      path.join(dist, '.vite', 'manifest.json'),
      JSON.stringify({
        'index.html': { file: 'assets/index-Zz99.js', isEntry: true, imports: ['_tray-Cd34.js'], css: ['assets/index-Ee55.css'] },
        'help.html': { file: 'assets/help-Ab12.js', isEntry: true, imports: ['_tray-Cd34.js'] },
        '_tray-Cd34.js': { file: 'assets/tray-Cd34.js' },
      }),
    );
    const t = await setup({ webDistDir: dist });
    const page = await t.call(null, 'GET', '/help');
    expect(page.status).toBe(200);
    expect(page.headers.get('X-Halley')).toBe('1');
    expect(await page.text()).toContain('<div id="halley-help-page">');
    const form = new URLSearchParams({ doing: 'publishing', happened: 'wont_open' });
    expect((await t.cp.app.request('/help', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString() })).status).toBe(404);
    expect(await helpPageAssets(dist)).toEqual(['/assets/help-Ab12.js', '/assets/tray-Cd34.js']);
    // The Service Worker keeps the page and exactly the built files it loads (not the app's own)
    const sw = await (await t.cp.app.request('/halley-preview-sw.js')).text();
    expect(sw).toContain(`const HELP_ASSETS = ["/assets/help-Ab12.js","/assets/tray-Cd34.js"];`);
    expect(sw).toContain("const OFFLINE_URL = '/help';");
    expect(sw).not.toContain('index-Zz99');
    // The help page's settings carry the contacts (decision 8)
    await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 0.5, developerName: null, contacts: [{ name: 'Joy', how: 'Church office', email: 'office@church.org' }] });
    const cfg = HelpLiteConfigSchema.parse(await (await t.call(null, 'GET', '/help-lite/config.json')).json());
    expect(cfg.contacts[0]).toMatchObject({ name: 'Joy', email: 'office@church.org' });
    expect(cfg.contacts[0]).not.toHaveProperty('phone');
    expect(cfg.contacts[0]).not.toHaveProperty('hours');
    expect(cfg.publicUrl).toBe('https://halley.church.org');
  });

  it('a report from the page with no one signed in is "[most-broken] Halley unreachable" (decision 52)', async () => {
    const t = await setup();
    const code = makeReferenceCode({ atMs: Date.now(), deviceId: 'WP' });
    const res = await t.call(null, 'POST', '/cases', { code, moment: 'most_broken', source: 'help_page', situation: 'server_unreachable', evidence: {}, answers: [], words: 'Name given: Ruth', sentByPerson: true });
    expect(res.status).toBe(201);
    expect(t.cp.help.store.getCaseByCode(code)).toMatchObject({ source: 'help_page', situation: 'server_unreachable', moment: 'most_broken' });
  });

  it("fix round 6: the borrowed phone's issue says what the page measured, and that the typed goal is known but stays in Halley", async () => {
    const t = await setup();
    const code = makeReferenceCode({ atMs: Date.now(), deviceId: 'WR' });
    const res = await t.call(null, 'POST', '/cases', { code, moment: 'most_broken', source: 'help_page', situation: 'server_unreachable', evidence: {}, answers: [{ card: 'help_page.verdict', answer: 'halley_answering', label: 'Halley is answering.', at: Date.now() }], goal: { words: 'Opening Halley on the hall laptop', confirmed: true }, words: 'Name given: Ken Mbatha\nWhat they were trying to do: Opening Halley on the hall laptop', sentByPerson: true });
    expect(res.status).toBe(201);
    await t.cp.help.issues.sendCase(code, 'auto');
    await t.cp.help.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()][0]!;
    expect(issue.title).toContain('Halley unreachable');
    expect(issue.body).toContain("The help page's check: `halley_answering` (Halley answered the page when this was sent).");
    expect(issue.body).toContain('Typed by the person (their words stay in Halley)');
    expect(issue.body).not.toContain('hall laptop');
    expect(issue.body).not.toContain('Ken');
    // Fix round 7: nothing failed on his device, so nothing to replay: no "run pnpm repro", no Reproduce section
    expect(issue.body).toContain('Reproduced: no replay check (nothing failed on this device)');
    expect(issue.body).not.toContain('not attempted');
    expect(issue.body).not.toContain('### Reproduce');
    expect(issue.body).not.toContain('You are fixing a bug');
    // Fix round 10: his phone's notes draw no replay (the case page shows none), so the issue offers none
    expect((await t.call(t.admin, 'POST', `/cases/${code}/replay`, { events: [{ v: HELP_EVENT_SCHEMA_VERSION, t: Date.now(), seq: 1, kind: 'state', screen: 'help', route: '/help', help: { card: 'short' }, controls: [] }] })).status).toBe(200);
    expect(t.cp.help.store.getCaseByCode(code)!.replay_json).toContain('"present"');
    await t.cp.help.issues.drainOutbox(true);
    expect(issue.body).not.toContain('### Replay');
    expect(issue.labels).not.toContain('help:replay-attached');
    // ...and the helper's card uses the name he gave, and quotes the goal he typed
    const card = await t.cp.help.issues.joyCard(t.cp.help.store.getCaseByCode(code)!);
    expect(card.tenSeconds).toMatch(/^Ken couldn't do this: “Opening Halley on the hall laptop”\./);
    expect(card.replies.email.startsWith('Hi Ken,')).toBe(true);
    // Fix round 9: he has no My help to follow it in (signed out, decision 63): the reference only
    expect(card.replies.email).not.toContain('My help');
    expect(card.replies.email).not.toContain('press Help');
    expect(card.replies.email).toContain(`Your reference is ${code}; give it if you ring or email us.`);
    const receipt = (await (await t.call(t.admin, 'GET', `/cases/${code}/receipt`)).json()) as { sentence: string; outward: { line: string } };
    // Fix round 12: the helper's view names him; the form's own lines are never quoted as his words
    expect(receipt.sentence).toContain('What Ken was trying to do: “Opening Halley on the hall laptop”.');
    expect(receipt.sentence).not.toContain('Name given');
    expect(receipt.sentence).not.toContain('In your words');
    expect(receipt.outward.line).not.toContain('replay');
    // His own view (signed out, by the code): "you", and only what he typed in the box is quoted
    await t.cp.help.enrichCase(t.cp.help.store.getCaseByCode(code)!, { words: 'Name given: Ken Mbatha\nWhat they were trying to do: Opening Halley on the hall laptop\nIt will not open on the hall laptop' } as never, null);
    const own = (await (await t.call(null, 'GET', `/cases/${code}/receipt`)).json()) as { sentence: string };
    expect(own.sentence).toContain('What you were trying to do: “Opening Halley on the hall laptop”.');
    expect(own.sentence).toContain('In your words: “It will not open on the hall laptop”');
    expect(own.sentence).not.toMatch(/Name given|What they were trying to do/);
  });

  it('the office card says where its QR points; it keeps no "printed" mark (decision 69)', async () => {
    const t = await setup();
    expect(await (await t.call(t.admin, 'GET', '/office-card')).json()).toEqual({ helpPageUrl: 'https://halley.church.org/help' });
    expect((await t.call(t.admin, 'POST', '/office-card/printed')).status).toBe(404);
  });
});

// Decision 57 (descoped): the known-problems shelf / "Here's an easier way" and its test were removed.

void HELP_EVENT_SCHEMA_VERSION;

describe('practice faults write server log lines (decision 30)', () => {
  const lines = (code: string) => recentLogLines().map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.code === code);

  it('each rehearsed failure logs its practice code, with the request id the phone sent', async () => {
    const t = await setup();
    startPractice('server_502', 5, 'test');
    const res = await t.cp.app.request('/api/help/status', { headers: { 'X-Request-Id': 'b-prac01-1' } });
    expect(res.status).toBe(502);
    const line = lines('PRACTICE_SERVER_502').find((l) => l.requestId === 'b-prac01-1');
    expect(line).toMatchObject({ level: 'error', practice: 'server_502', status: 502, method: 'GET' });
    // The hang logs as it starts holding the request (the phone gives up long before 60 seconds)
    startPractice('server_hang', 5, 'test');
    const hung = t.cp.app.request('/api/help/status', { headers: { 'X-Request-Id': 'b-prac02-1' } });
    await new Promise((r) => setTimeout(r, 20));
    expect(lines('PRACTICE_SERVER_HANG').some((l) => l.requestId === 'b-prac02-1')).toBe(true);
    stopPractice();
    await hung;
    // A full disk: the case step that couldn't be written logs it, under that request
    startPractice('disk_full', 5, 'test');
    const code = newCode();
    const r = await t.cp.app.request('/api/help/cases', { method: 'POST', headers: { Cookie: t.ruth, 'Content-Type': 'application/json', 'X-Request-Id': 'b-prac03-1' }, body: JSON.stringify(t.queued(code, { at: Date.now() })) });
    expect(r.status).toBe(507);
    expect(lines('PRACTICE_DISK_FULL').some((l) => l.requestId === 'b-prac03-1' && l.caseCode === code)).toBe(true);
    // GitHub refusing Halley
    startPractice('github_401', 5, 'test');
    await t.cp.help.issues.gh.listComments(1, null).catch(() => null);
    expect(lines('PRACTICE_GITHUB_401').length).toBeGreaterThan(0);
  });

  it('the evidence for a rehearsal case matches the practice line by its request id', async () => {
    const t = await setup();
    // The control plane's own log files, as when it serves
    startLogFiles(path.join(t.tmp, 'logs'));
    onTestFinished(() => stopLogFiles());
    startPractice('server_502', 5, 'test');
    expect((await t.cp.app.request('/api/help/status', { headers: { 'X-Request-Id': 'b-prac09-1' } })).status).toBe(502);
    // It happened while the rehearsal ran (a real case never takes a practice line, fix round 6)
    const code = newCode();
    const t0 = Date.now();
    stopPractice();
    const frozenCase = {
      v: HELP_EVENT_SCHEMA_VERSION,
      code,
      createdAt: t0,
      expiresAt: t0 + 86_400_000,
      deviceId: '7K',
      trigger: { kind: 'http_5xx', route: '/api/help/status', method: 'GET', status: 502, requestId: 'b-prac09-1' },
      events: [{ v: HELP_EVENT_SCHEMA_VERSION, t: t0 - 100, seq: 1, kind: 'request', requestId: 'b-prac09-1', method: 'GET', route: '/api/help/status', outcome: 'http_error', status: 502, ms: 5 }],
    };
    expect((await t.call(t.ruth, 'POST', '/cases', { ...t.queued(code, { at: t0 }), moment: 'broken', source: 'error_card', situation: 'server_unreachable', evidence: { frozenCase } })).status).toBe(201);
    expect(t.cp.help.store.getCaseByCode(code)!.practice_json).not.toBeNull();
    await t.cp.help.flushEvidence();
    const ev = (await t.cp.help.files.readServerEvidence(code)) as { matchedBy: string; lines: Array<{ code?: string; raw: Record<string, unknown> }> };
    // The board counts the log files per part of Halley (fix round 1 leftover)
    expect((await t.cp.help.usage()).logs.find((l) => l.component === 'control-plane')?.files).toBeGreaterThan(0);
    expect(ev.matchedBy).toBe('ids');
    expect(ev.lines.some((l) => l.raw.code === 'PRACTICE_SERVER_502' && l.raw.requestId === 'b-prac09-1')).toBe(true);
  });
});

describe('the outage window comes from evidence (fix round 4)', () => {
  it("starts at the phones' first failed request; an office-log entry dated 15 minutes earlier joins it but never moves it", async () => {
    const t = await setup();
    const t0 = Date.now() - 60_000;
    const code = newCode();
    const failed = { v: HELP_EVENT_SCHEMA_VERSION, t: t0, seq: 1, kind: 'request', requestId: 'b-win01-1', method: 'GET', route: '/', outcome: 'http_error', status: 502, ms: 9 };
    const frozenCase = { v: HELP_EVENT_SCHEMA_VERSION, code, createdAt: t0 + 4_000, expiresAt: t0 + 86_400_000, deviceId: '7K', trigger: { kind: 'http_5xx', route: '/', method: 'GET', status: 502, requestId: 'b-win01-1' }, events: [failed] };
    // The page opened 4 s after the first failure; its own time is not the start
    expect((await t.call(t.ruth, 'POST', '/cases', { ...t.queued(code, { at: t0 + 4_000 }), evidence: { frozenCase } })).status).toBe(201);
    const [o] = t.cp.help.outages.list();
    expect(o!.from_at).toBe(new Date(t0).toISOString());
    const to = o!.to_at;
    // Joy logs a call "about 15 minutes ago": an estimate, kept with the report, never the window's start
    const office = newCode();
    expect((await t.call(t.admin, 'POST', '/cases', { ...t.queued(office, { at: t0 - 15 * 60_000 }), source: 'office_log', onBehalfOf: 'Someone who rang' })).status).toBe(201);
    const after = t.cp.help.outages.get(o!.id)!;
    expect(t.cp.help.store.getCaseByCode(office)!.outage_id).toBe(o!.id);
    expect(after.from_at).toBe(new Date(t0).toISOString());
    expect(after.to_at).toBe(to);
  });

  it('decision 89: outage times only when Halley saw the outage; an email or an office-log entry alone (a guessed time) never makes one', async () => {
    const t = await setup();
    const t0 = Date.now() - 60_000;
    // Margaret's email and Joy's log of a call, each "about 15 minutes ago", and no phone saw anything
    const email = newCode();
    const office = newCode();
    const at = new Date().toISOString();
    t.cp.db.prepared("INSERT INTO inbound_emails (id, folder, received_at, from_address, from_name, subject, status, verdict, attempts, trace, moved, courtesy_sent, authenticated, spoof, created_at, updated_at) VALUES ('em89', 'inbox', ?, 'margaret@example.org', 'Margaret', 'Halley', 'received', 'unknown', 0, '', 0, 0, 0, 0, ?, ?)").run(at, at, at);
    expect(await t.cp.help.caseFromEmail({ id: 'em89', fromAddress: 'margaret@example.org', fromName: 'Margaret', subject: 'Halley', receivedAt: at, user: null }, `Halley help report ${email}\n\nHalley won't open`, helpEmailSignal('Halley', `Halley help report ${email}`)!)).toBe(email);
    expect((await t.call(t.admin, 'POST', '/cases', { ...t.queued(office, { at: t0 - 15 * 60_000 }), source: 'office_log', onBehalfOf: 'Someone who rang' })).status).toBe(201);
    // Both are reports that Halley was away, so only the guessed time keeps them from making an outage
    const { HelpOutages } = await import('../src/help/outage.js');
    for (const code of [email, office]) expect(HelpOutages.isOutageCase(t.cp.help.store.getCaseByCode(code)!)).toBe(true);
    expect(t.cp.help.outages.list()).toHaveLength(0);
    expect(t.cp.help.outages.settle(true)).toBe(0);
    for (const code of [email, office]) expect(t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(code)!.id).map((m) => m.body).join('\n')).not.toMatch(/Halley was down|Halley is working/);
    // With a phone's failed request, the outage exists and its times are the phone's; the estimate joins, unchanged
    const phone = newCode();
    const failed = { v: HELP_EVENT_SCHEMA_VERSION, t: t0, seq: 1, kind: 'request', requestId: 'b-d89-1', method: 'GET', route: '/', outcome: 'http_error', status: 502, ms: 9 };
    const frozenCase = { v: HELP_EVENT_SCHEMA_VERSION, code: phone, createdAt: t0 + 4_000, expiresAt: t0 + 86_400_000, deviceId: '7K', trigger: { kind: 'http_5xx', route: '/', method: 'GET', status: 502, requestId: 'b-d89-1' }, events: [failed] };
    expect((await t.call(t.ruth, 'POST', '/cases', { ...t.queued(phone, { at: t0 + 4_000 }), evidence: { frozenCase } })).status).toBe(201);
    const late = newCode();
    expect((await t.call(t.admin, 'POST', '/cases', { ...t.queued(late, { at: t0 - 15 * 60_000 }), source: 'office_log', onBehalfOf: 'Someone else who rang' })).status).toBe(201);
    expect(t.cp.help.outages.settle(true)).toBe(1);
    const [o] = t.cp.help.outages.list();
    expect(o!.from_at).toBe(new Date(t0).toISOString());
    expect(t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(late)!.id).map((m) => m.body)).toContain(outageMessage(new Date(t0).toISOString(), o!.to_at!));
  });
});

describe('the outage evidence window (fix round 5)', () => {
  it("starts at the rehearsal's own switch (the real stop's announcement), never a minute earlier; a real outage takes a few seconds either side", async () => {
    const { outageEvidenceWindow } = await import('../src/help/outage.js');
    const from = '2026-12-16T10:39:45.923Z';
    const to = '2026-12-16T10:41:43.631Z';
    const practice = outageEvidenceWindow({ from_at: from, to_at: to, last_case_at: to, practice_json: JSON.stringify({ state: 'real_stop', since: '2026-12-16T10:39:33.200Z' }) });
    expect(new Date(practice.fromMs).toISOString()).toBe('2026-12-16T10:39:32.200Z');
    expect(practice.toMs - Date.parse(to)).toBe(15_000);
    const real = outageEvidenceWindow({ from_at: from, to_at: to, last_case_at: to, practice_json: null });
    expect(Date.parse(from) - real.fromMs).toBe(15_000);
  });
});

describe('the outage case carries the outage (fix round 3, theme D)', () => {
  it("the help page's failed checks are the phone's failed requests; the stop line joins the evidence; when it went dark is known", async () => {
    const t = await setup();
    startLogFiles(path.join(t.tmp, 'logs'));
    onTestFinished(() => stopLogFiles());
    const t0 = Date.now();
    // The server's own story: stopped on purpose, then started again
    logger.error('help: a practice fault (a rehearsal: nothing is really broken)', { code: 'PRACTICE_REAL_STOP', practice: 'real_stop', requestId: 'b-admin1-4' });
    logger.info('control plane started', { code: 'CP_START' });
    const code = newCode();
    const ev = (t: number, seq: number, rest: Record<string, unknown>) => ({ v: HELP_EVENT_SCHEMA_VERSION, t, seq, ...rest });
    // A rehearsal's report (the real stop is always one; a real case never takes a practice line, fix round 6)
    forgetPracticeHistory();
    const body = {
      ...t.queued(code, { at: t0 + 2_000 }),
      practice: { state: 'real_stop' },
      evidence: {
        frozenCase: {
          v: HELP_EVENT_SCHEMA_VERSION,
          code,
          createdAt: t0 + 1_000,
          expiresAt: t0 + 86_400_000,
          deviceId: '7K',
          trigger: { kind: 'network_error', route: '/api/help/ping', method: 'GET', requestId: 'b-ph0ne1-8' },
          events: [
          ev(t0 - 4_000, 1, { kind: 'request', requestId: 'b-ph0ne1-7', method: 'GET', route: '/api/me/email-aliases', outcome: 'ok', status: 200, ms: 9 }),
          // The help page's own checks, with the phone's ids (the ping no longer goes unrecorded)
          ev(t0 + 1_000, 2, { kind: 'request', requestId: 'b-ph0ne1-8', method: 'GET', route: '/api/help/ping', outcome: 'network_error', ms: 3 }),
          ev(t0 + 1_500, 3, { kind: 'request', requestId: 'b-ph0ne1-9', method: 'GET', route: '/', outcome: 'http_error', status: 502, ms: 12 }),
          ],
        },
      },
    };
    expect((await t.call(t.ruth, 'POST', '/cases', body)).status).toBe(201);
    await t.cp.help.flushEvidence();
    const found = (await t.cp.help.files.readServerEvidence(code)) as { lines: Array<{ code?: string; lifecycle?: boolean }> };
    expect(found.lines.some((l) => l.code === 'PRACTICE_REAL_STOP')).toBe(true);
    const dev = (await (await t.call(t.admin, 'GET', `/cases/${code}/developer`)).json()) as { forCodingAgent: string; brief: { triage: string } };
    expect(dev.forCodingAgent).toContain('control-plane was stopped on purpose (PRACTICE_REAL_STOP');
    expect(dev.forCodingAgent).not.toContain('not enough evidence');
    expect(dev.forCodingAgent).not.toContain("so when it stopped isn't known");
    expect(dev.forCodingAgent).not.toContain('When it stopped working');
  });
});

describe('the real stop (decision 29)', () => {
  it('is offered only where something starts Halley again and the serving process can stop itself', async () => {
    const t = await setup();
    expect(realStopAvailability().available).toBe(false);
    const status = await (await t.call(t.admin, 'GET', '/practice/real-stop')).json();
    expect(status).toMatchObject({ available: false });
    expect(status.why).toContain("can't really stop");
    expect((await t.call(t.admin, 'PUT', '/practice/real-stop', { minutes: 2 })).status).toBe(409);
    expect((await t.call(t.ruth, 'PUT', '/practice/real-stop', { minutes: 2 })).status).toBe(403);
    process.env.HALLEY_HELP_REAL_STOP = 'on';
    expect(realStopAvailability().why).toContain("can't stop itself");
  });

  it('writes its note, stops through the serving process, waits out the window at the next start, and the window counts as practice', async () => {
    const t = await setup();
    process.env.HALLEY_HELP_REAL_STOP = 'on';
    const stopped: RealStopNote[] = [];
    setRealStopHandler((note) => stopped.push(note));
    // Decision 47: announced first (shortened here); open phones learn it is practice before Halley goes
    setRealStopAnnounceMs(300);
    onTestFinished(() => setRealStopAnnounceMs(10_000));
    const res = await t.call(t.admin, 'PUT', '/practice/real-stop', { minutes: 2 });
    expect((await (await t.call(null, 'GET', '/practice/now')).json()).practice).toMatchObject({ state: 'real_stop' });
    expect(stopped).toHaveLength(0);
    expect(recentLogLines().some((l) => l.includes('"code":"HELP_REAL_STOP_ANNOUNCED"'))).toBe(true);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stopping: boolean; until: string };
    expect(body.stopping).toBe(true);
    // Seconds are only for the server's own quick rehearsals
    expect(Date.parse(body.until) - Date.now()).toBeGreaterThan(110_000);
    const note = JSON.parse(await fs.readFile(path.join(t.tmp, 'help-practice-stop.json'), 'utf8')) as RealStopNote;
    expect(note).toMatchObject({ by: 'Pastor Mark', until: body.until });
    await new Promise((r) => setTimeout(r, 900));
    expect(stopped).toHaveLength(1);
    expect(recentLogLines().some((l) => l.includes('"code":"PRACTICE_REAL_STOP"'))).toBe(true);
    // The next start waits, without listening, until the window is over (a fake clock here)
    let clock = Date.now();
    const slept: number[] = [];
    const back = await waitOutRealStop(t.tmp, { now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; } });
    expect(slept.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(Date.parse(note.until) - Date.now() - 1000);
    expect(back?.backAt).toBeTruthy();
    await expect(fs.stat(path.join(t.tmp, 'help-practice-stop.json'))).rejects.toThrow();
    // A second start finds no note: it starts at once
    expect(await waitOutRealStop(t.tmp)).toBeNull();
    // Back: the window is practice, so a case left on a phone meanwhile is a rehearsal
    forgetPracticeHistory();
    expect(rememberRealStop(t.tmp, clock)).not.toBeNull();
    expect(practiceAt(Date.parse(note.since) + 30_000)?.state).toBe('real_stop');
    expect(lastRealStop(t.tmp, clock)?.since).toBe(note.since);
    const code = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', t.queued(code, { at: Date.parse(note.since) + 30_000 }))).status).toBe(201);
    expect((await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case.practice).toBe(true);
    const status = await (await t.call(t.admin, 'GET', '/practice/real-stop')).json();
    expect(status.last).toMatchObject({ since: note.since });
  });

  it('a note asking for too long, or a deleted note, never keeps Halley down', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-real-stop-'));
    tmpDirs.push(dir);
    const now = Date.now();
    await fs.writeFile(path.join(dir, 'help-practice-stop.json'), JSON.stringify({ since: new Date(now).toISOString(), until: new Date(now + 3 * 60 * 60_000).toISOString(), by: 'x' }));
    let slept = 0;
    expect(await waitOutRealStop(dir, { sleep: async () => { slept++; } })).not.toBeNull();
    expect(slept).toBe(0);
    await fs.writeFile(path.join(dir, 'help-practice-stop.json'), JSON.stringify({ since: new Date(now).toISOString(), until: new Date(now + 60_000).toISOString(), by: 'x' }));
    const waiting = waitOutRealStop(dir, { sleep: async () => { await fs.rm(path.join(dir, 'help-practice-stop.json'), { force: true }); } });
    expect(await waiting).not.toBeNull();
    // Starting it without a serving process refuses
    process.env.HALLEY_HELP_REAL_STOP = 'on';
    expect(() => startRealStop(dir, 60_000, 'x')).toThrow();
  });
});
