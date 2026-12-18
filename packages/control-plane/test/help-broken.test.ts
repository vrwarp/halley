/**
 * Halley Help's practice switch on the server (each state, admin only, off by itself, labelled), a
 * rehearsal marked as practice everywhere, a full disk, email covering the app, and the real stop.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HELP_EVENT_SCHEMA_VERSION, makeReferenceCode, type CreateHelpCaseRequest } from '@halley/shared';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { realClock, type Clock } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { helpEmailSignal } from '../src/help/email-intake.js';
import { resetServiceOutcomes } from '../src/help/outcomes.js';
import { forgetPracticeHistory, practiceAt, practiceFault, practiceNow, setPracticeClock, startPractice, stopPractice } from '../src/help/practice.js';
import { lastRealStop, realStopAvailability, rememberRealStop, setRealStopAnnounceMs, setRealStopHandler, startRealStop, waitOutRealStop, type RealStopNote } from '../src/help/real-stop.js';
import { logger, recentLogLines, startLogFiles, stopLogFiles } from '../src/log.js';
import { registerRepairHook } from '../src/help/repairs.js';
import { createControlPlane } from '../src/index.js';
import { createPreviewProxy } from '../src/proxy/preview-proxy.js';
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
  /** A report that Halley wasn't answering, filed from the app. */
  const unreachable = (code: string): CreateHelpCaseRequest => ({
    code,
    moment: 'most_broken',
    source: 'error_card',
    situation: 'server_unreachable',
    evidence: {},
    answers: [],
    sentByPerson: true,
  });
  /** A report whose failed request happened at `at` (the device's frozen case). */
  const failedAt = (code: string, at: number, requestId: string): CreateHelpCaseRequest => ({
    code,
    moment: 'broken',
    source: 'error_card',
    situation: 'publish_failed',
    answers: [],
    sentByPerson: true,
    evidence: {
      frozenCase: {
        v: HELP_EVENT_SCHEMA_VERSION,
        code,
        createdAt: at,
        expiresAt: at + 86_400_000,
        deviceId: '7K',
        trigger: { kind: 'http_5xx', route: '/api/sessions/:x/publish', method: 'POST', status: 502, requestId },
        events: [{ v: HELP_EVENT_SCHEMA_VERSION, t: at, seq: 1, kind: 'request', requestId, method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502, ms: 9 }],
      },
    } as CreateHelpCaseRequest['evidence'],
  });
  return { cp, gh, admin, ruth, tom, call, unreachable, failedAt, tmp };
}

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
    clock += 5 * 60_000 + 1;
    expect(practiceNow()).toBeNull();
    expect((await (await t.call(t.ruth, 'GET', '/status')).json()).practice).toBeNull();
  });

  it('server_502: every page and API answers a 502 that is Halley\'s own (decision 77: the request id); health and the switch itself still answer', async () => {
    const t = await setup();
    startPractice('server_502', 5, 'test');
    for (const url of ['/', '/api/help/status', '/p/s1/']) {
      const res = await t.call(t.ruth, 'GET', url);
      expect(res.status, url).toBe(502);
      expect(res.headers.get('X-Request-Id'), url).toBeTruthy();
      expect(res.headers.get('X-Halley-Practice')).toBe('server_502');
    }
    expect((await t.call(null, 'GET', '/api/health')).status).toBe(200);
    expect((await t.call(t.admin, 'DELETE', '/practice')).status).toBe(200);
    expect((await t.call(t.ruth, 'GET', '/api/help/status')).status).toBe(200);
  });

  it('server_hang: requests hang (then a plain 504); turning it off lets them through at once', async () => {
    const t = await setup();
    startPractice('server_hang', 5, 'test');
    let done = false;
    const pending = t.call(t.ruth, 'GET', '/api/help/status').then((r) => {
      done = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(done).toBe(false);
    // While it hangs, anyone can still ask whether a rehearsal is on (fix round 1: every screen shows
    // the practice banner); no admin's name leaves
    const now = await t.call(null, 'GET', '/api/help/practice/now');
    expect(now.status).toBe(200);
    expect(((await now.json()) as { practice: { state: string; by: string } }).practice).toMatchObject({ state: 'server_hang', by: 'an admin' });
    stopPractice();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(((await (await t.call(null, 'GET', '/api/help/practice/now')).json()) as { practice: unknown }).practice).toBeNull();
  });

  it('email_refused, preview_down and disk_full show in the lights; a full disk refuses the step (507)', async () => {
    const t = await setup();
    startPractice('email_refused', 5, 'test');
    expect(await (await t.call(t.ruth, 'GET', '/lens/email')).json()).toMatchObject({ state: 'down', code: 'email_refused' });
    startPractice('disk_full', 5, 'test');
    expect(await (await t.call(t.ruth, 'GET', '/lens/health')).json()).toMatchObject({ state: 'degraded', code: 'disk_full' });
    const code = newCode();
    const res = await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'button', evidence: {}, answers: [] });
    expect(res.status).toBe(507);
    expect((await res.json()).error).toMatch(/out of room/);
    expect(t.cp.help.store.getCaseByCode(code)).toBeNull();
    stopPractice();
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'button', evidence: {}, answers: [] })).status).toBe(201);
    expect(practiceFault('disk_full')).toBe(false);
  });

  it('preview_down: the draft’s preview answers Halley’s own "The preview stopped" page', async () => {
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
    expect(html).not.toContain('/help');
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

describe('a rehearsal is marked as practice everywhere (fix round 1)', () => {
  it('cases from the practice window (by when their failure happened), the issue and the message', async () => {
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
    // Ruth's and Tom's failures happened during the rehearsal; they reported them just after
    expect((await t.call(t.ruth, 'POST', '/cases', t.failedAt(a, during, 'b-prac1a-1'))).status).toBe(201);
    expect((await t.call(t.tom, 'POST', '/cases', { ...t.failedAt(b, during + 30_000, 'b-prac1b-1'), practice: { state: 'server_502' } })).status).toBe(201);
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
    expect(t.cp.help.toCase(t.cp.help.store.getCaseByCode(a)!, null).ending).toBe('This was a practice run. Nothing was really down. Thank you, your report reached the developer.');
    const thread = t.cp.help.store.listMessages(t.cp.help.store.getCaseByCode(a)!.id).map((m) => m.body);
    expect(thread.some((m) => /It's fixed/.test(m))).toBe(false);
    expect(t.cp.help.store.getCaseByCode(a)!.stage).not.toBe('told');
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

  it('changed by design (decision 24): a rehearsal\'s issue closes itself when the practice is switched off, saying it was practice; an admin can keep them open', async () => {
    const t = await setup();
    expect(t.cp.help.settings().practiceCloseIssues).toBe(true);
    // Practice is on: the issue opens and stays open while the rehearsal runs
    expect((await t.call(t.admin, 'PUT', '/practice', { state: 'preview_down', minutes: 5 })).status).toBe(200);
    const code = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', { ...t.unreachable(code), practice: { state: 'preview_down' } })).status).toBe(201);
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
    expect((await t.call(t.tom, 'POST', '/cases', { ...t.unreachable(other), practice: { state: 'preview_down' } })).status).toBe(201);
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
  it('knows an email about Halley being broken (or carrying a code) from an editing request', () => {
    expect(helpEmailSignal('Halley is broken', 'It just shows an error page')).toEqual({ code: null });
    expect(helpEmailSignal('Service times', 'Please change Sunday to 10am')).toBeNull();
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
    // The phone files its case later: the same code, now Ruth's, with the device's evidence
    expect((await t.call(t.ruth, 'POST', '/cases', t.unreachable(code))).status).toBe(201);
    const linked = t.cp.help.store.getCaseByCode(code)!;
    expect(linked.person_email).toBe('ruth@church.org');
    expect(t.cp.help.store.listMessages(linked.id).map((m) => m.body)).toContain('The full case arrived from the device that made this code.');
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
    const r = await t.cp.app.request('/api/help/cases', { method: 'POST', headers: { Cookie: t.ruth, 'Content-Type': 'application/json', 'X-Request-Id': 'b-prac03-1' }, body: JSON.stringify(t.unreachable(code)) });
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
    expect((await t.call(t.ruth, 'POST', '/cases', { ...t.unreachable(code), moment: 'broken', evidence: { frozenCase } })).status).toBe(201);
    expect(t.cp.help.store.getCaseByCode(code)!.practice_json).not.toBeNull();
    await t.cp.help.flushEvidence();
    const ev = (await t.cp.help.files.readServerEvidence(code)) as { matchedBy: string; lines: Array<{ code?: string; raw: Record<string, unknown> }> };
    // The board counts the log files per part of Halley (fix round 1 leftover)
    expect((await t.cp.help.usage()).logs.find((l) => l.component === 'control-plane')?.files).toBeGreaterThan(0);
    expect(ev.matchedBy).toBe('ids');
    expect(ev.lines.some((l) => l.raw.code === 'PRACTICE_SERVER_502' && l.raw.requestId === 'b-prac09-1')).toBe(true);
  });
});

describe('a case from when Halley stopped carries the stop (fix round 3, theme D)', () => {
  it("the phone's failed requests; the stop line joins the evidence; when it went dark is known", async () => {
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
      ...t.unreachable(code),
      practice: { state: 'real_stop' },
      evidence: {
        frozenCase: {
          v: HELP_EVENT_SCHEMA_VERSION,
          code,
          createdAt: t0 + 1_000,
          expiresAt: t0 + 86_400_000,
          deviceId: '7K',
          trigger: { kind: 'network_error', route: '/api/sessions', method: 'GET', requestId: 'b-ph0ne1-8' },
          events: [
          ev(t0 - 4_000, 1, { kind: 'request', requestId: 'b-ph0ne1-7', method: 'GET', route: '/api/me/email-aliases', outcome: 'ok', status: 200, ms: 9 }),
          ev(t0 + 1_000, 2, { kind: 'request', requestId: 'b-ph0ne1-8', method: 'GET', route: '/api/sessions', outcome: 'network_error', ms: 3 }),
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
    // Back: the window is practice, so a failure from then is a rehearsal
    forgetPracticeHistory();
    expect(rememberRealStop(t.tmp, clock)).not.toBeNull();
    expect(practiceAt(Date.parse(note.since) + 30_000)?.state).toBe('real_stop');
    expect(lastRealStop(t.tmp, clock)?.since).toBe(note.since);
    const code = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', t.failedAt(code, Date.parse(note.since) + 30_000, 'b-stop01-1'))).status).toBe(201);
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
