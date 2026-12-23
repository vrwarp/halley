import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  HELP_EVENT_SCHEMA_VERSION,
  HelpBoardSchema,
  HelpCaseListSchema,
  HelpCaseResponseSchema,
  HelpLensResultSchema,
  HelpStatusSchema,
  makeReferenceCode,
  type FrozenCase,
  type HelpEvent,
} from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { INTAKE_FILE } from '../src/help/case-files.js';
import { noteServiceOutcome, resetServiceOutcomes } from '../src/help/outcomes.js';
import { HelpService, nextUtcMidnightIso } from '../src/help/service.js';
import { createControlPlane } from '../src/index.js';
import { ANONYMOUS_INTAKE_LIMIT } from '../src/routes/help.js';

const tmpDirs: string[] = [];
const planes: Array<ReturnType<typeof createControlPlane>> = [];

afterEach(async () => {
  resetServiceOutcomes();
  for (const cp of planes.splice(0)) {
    cp.dispose();
    cp.db.close();
  }
  for (const dir of tmpDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

function mockDriver(extra: Partial<WorkspaceDriver> = {}): WorkspaceDriver {
  return {
    ensureRunning: async () => ({ runnerUrl: 'http://127.0.0.1:49999', astroUrl: 'http://127.0.0.1:49998', astroBase: '/', baseSha: 'abc1234' }),
    stop: async () => {},
    destroy: async () => {},
    duplicateWorkspace: async () => {},
    pushSessionBranch: async () => {},
    fetchIntoSession: async () => {},
    ...extra,
  };
}

let codeCounter = 0;
const newCode = () => makeReferenceCode({ atMs: Date.now(), deviceId: '7K', random: () => ((codeCounter++ * 37) % 576) / 576 });

function ev(t: number, seq: number, rest: Record<string, unknown>): HelpEvent {
  return { v: HELP_EVENT_SCHEMA_VERSION, t, seq, ...rest } as HelpEvent;
}

function frozenCase(code: string): FrozenCase {
  const t = Date.now();
  return {
    v: HELP_EVENT_SCHEMA_VERSION,
    code,
    createdAt: t,
    expiresAt: t + 7 * 86_400_000,
    deviceId: '7K',
    trigger: { kind: 'http_5xx', route: '/api/sessions/:x/publish', method: 'POST', status: 502, action: 'publish.start' },
    events: [
      ev(t - 2000, 1, { kind: 'screen', screen: 'editor', route: '/?session=:x' }),
      ev(t - 1000, 2, { kind: 'request', requestId: 'b-abc123-7', method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502, ms: 40 }),
    ],
  };
}

async function setup(driver: Partial<WorkspaceDriver> = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-help-test-'));
  tmpDirs.push(tmp);
  const cfg = {
    ...loadConfig(),
    dataDir: tmp,
    logDir: path.join(tmp, 'logs'),
    devLoginEnabled: true,
    adminEmails: ['admin@church.org'],
    allowedEmails: [],
    allowedDomains: ['church.org'],
    sessionSecret: 'test-secret-help-suite',
    dbBackupIntervalMs: 0,
  };
  const cp = createControlPlane(cfg, mockDriver(driver));
  planes.push(cp);
  const app = cp.app;
  const login = async (email: string, name: string) => {
    const res = await app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name }) });
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') || '').split(';')[0]!;
  };
  const admin = await login('admin@church.org', 'Pastor Mark');
  const allow = await app.request('/api/admin/allowlist', {
    method: 'POST',
    headers: { Cookie: admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'domain', value: 'volunteers.org', role: 'contributor' }),
  });
  expect(allow.status).toBe(201);
  const ruth = await login('ruth@volunteers.org', 'Ruth');
  const tom = await login('tom@volunteers.org', 'Tom');
  const call = (cookie: string | null, method: string, url: string, body?: unknown) =>
    app.request(`/api/help${url}`, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  return { cp, app, tmp, cfg, admin, ruth, tom, call };
}

describe('Halley Help: case intake', () => {
  it('files a case from an error: the intake file is written before the database, with the device evidence', async () => {
    const t = await setup();
    const code = newCode();
    const res = await t.call(t.ruth, 'POST', '/cases', {
      code,
      moment: 'broken',
      source: 'error_card',
      situation: 'publish_failed',
      evidence: { frozenCase: frozenCase(code) },
    });
    expect(res.status).toBe(201);
    const { case: c } = HelpCaseResponseSchema.parse(await res.json());
    expect(c).toMatchObject({ code, moment: 'broken', line: 'Received. Help has it.', issue: null, summary: "Publishing didn't finish", mine: true });
    expect(c.person?.email).toBe('ruth@volunteers.org');
    expect(c.device).toMatchObject({ events: 2, trigger: 'http_5xx' });

    const lines = (await fs.readFile(path.join(t.tmp, 'help', 'cases', code, INTAKE_FILE), 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ v: 1, seq: 1, op: 'create', by: 'ruth@volunteers.org' });
    expect(t.cp.db.prepared('SELECT intake_seq FROM help_cases WHERE code = ?').get(code)).toEqual({ intake_seq: 1 });
  });

  it('refuses evidence that does not match the shared event schema', async () => {
    const t = await setup();
    const code = newCode();
    const bad = frozenCase(code);
    (bad.events[0] as unknown as Record<string, unknown>).screen = 'Ruth’s secret page';
    const res = await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'error_card', evidence: { frozenCase: bad } });
    expect(res.status).toBe(400);
    const good = newCode();
    const misread = good.slice(0, -1) + (good.endsWith('2') ? '3' : '2');
    const badCode = await t.call(t.ruth, 'POST', '/cases', { code: misread, moment: 'stuck', source: 'menu' });
    expect(badCode.status).toBe(400);
  });

  it('enriches a case with answers and more events; filing the same code again adds to it', async () => {
    const t = await setup();
    const code = newCode();
    expect((await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'menu' })).status).toBe(201);
    const enrich = await t.call(t.ruth, 'POST', `/cases/${code}/enrich`, {
      situation: 'upload_failed',
      answers: [{ card: 'happened', answer: 'upload', label: 'A picture didn’t upload', at: 1 }],
      sentByPerson: true,
    });
    expect(enrich.status).toBe(200);
    const again = await t.call(t.ruth, 'POST', '/cases', {
      code,
      moment: 'broken',
      source: 'menu',
      answers: [{ card: 'try', answer: 'retry', label: 'Try again', at: 2 }],
    });
    expect(again.status).toBe(201);
    const { case: c } = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json());
    expect(c.answers.map((a) => a.answer)).toEqual(['upload', 'retry']);
    expect(c).toMatchObject({ moment: 'broken', situation: 'upload_failed', sentByPerson: true, summary: "A picture didn't upload" });
    const lines = (await fs.readFile(path.join(t.tmp, 'help', 'cases', code, INTAKE_FILE), 'utf8')).trim().split('\n');
    expect(lines.map((l) => JSON.parse(l).seq)).toEqual([1, 2, 3]);
  });

  it('a report from the menu is titled with the first words typed into Help, not "A problem with Halley"', async () => {
    const t = await setup();
    const code = newCode();
    expect(
      (
        await t.call(t.ruth, 'POST', '/cases', {
          code,
          moment: 'broken',
          source: 'menu',
          situation: 'general',
          answers: [
            { card: 'ai.1', answer: 'next', label: 'It happened again', at: 1 },
            { card: 'ai.2', answer: 'typed', label: 'Type it instead', typed: 'My draft for the Christmas page would not open\nIt just spins', at: 2 },
          ],
        })
      ).status,
    ).toBe(201);
    const { case: c } = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json());
    expect(c.summary).toBe('My draft for the Christmas page would not open');
    // With nothing typed, the plain title
    const other = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code: other, moment: 'broken', source: 'menu', situation: 'general' });
    expect(HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${other}`)).json()).case.summary).toBe('A problem with Halley');
  });

  it('another person cannot take over or read a case by its code', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'menu' });
    expect((await t.call(t.tom, 'POST', '/cases', { code, moment: 'stuck', source: 'menu' })).status).toBe(409);
    expect((await t.call(t.tom, 'POST', `/cases/${code}/enrich`, { words: 'x' })).status).toBe(404);
    expect((await t.call(t.tom, 'GET', `/cases/${code}`)).status).toBe(404);
    // An admin sees everything inside the church
    expect((await t.call(t.admin, 'GET', `/cases/${code}`)).status).toBe(200);
  });

  it('lists mine, and everyone’s on the Help board for editors and admins only', async () => {
    const t = await setup();
    await t.call(t.ruth, 'POST', '/cases', { code: newCode(), moment: 'stuck', source: 'menu', words: 'Where is the calendar?' });
    await t.call(t.tom, 'POST', '/cases', { code: newCode(), moment: 'idea', source: 'menu', situation: 'idea' });
    const mine = HelpCaseListSchema.parse(await (await t.call(t.ruth, 'GET', '/cases')).json()).cases;
    expect(mine.map((c) => c.summary)).toEqual(['Where is the calendar?']);
    expect((await t.call(t.ruth, 'GET', '/board')).status).toBe(403);
    const all = HelpBoardSchema.parse(await (await t.call(t.admin, 'GET', '/board')).json()).cases;
    expect(all).toHaveLength(2);
  });

  it('people who are not signed in can file (limited), and add to their case by its code', async () => {
    const t = await setup();
    const code = newCode();
    const res = await t.call(null, 'POST', '/cases', { code, moment: 'stuck', source: 'menu', situation: 'cannot_sign_in' });
    expect(res.status).toBe(201);
    const { case: c } = HelpCaseResponseSchema.parse(await res.json());
    expect(c.person).toBeNull();
    expect((await t.call(null, 'POST', `/cases/${code}/enrich`, { words: 'The link never came' })).status).toBe(200);
    expect((await t.call(null, 'GET', '/cases')).status).toBe(401);
    for (let i = 2; i < ANONYMOUS_INTAKE_LIMIT; i++) {
      expect((await t.call(null, 'POST', `/cases/${code}/enrich`, { words: `step ${i}` })).status).toBe(200);
    }
    expect((await t.call(null, 'POST', '/cases', { code: newCode(), moment: 'stuck', source: 'menu' })).status).toBe(429);
    // Signed-in people are not limited
    expect((await t.call(t.ruth, 'POST', '/cases', { code: newCode(), moment: 'stuck', source: 'menu' })).status).toBe(201);
  });

  it('editors file for someone who emailed in (email intake becomes a help case)', async () => {
    const t = await setup();
    t.cp.db
      .prepared("INSERT INTO inbound_emails (id, from_address, from_name, subject, received_at, status, created_at, updated_at) VALUES ('mail-1', 'ken@church.org', 'Ken', 'Halley is broken', '2026-12-15T09:00:00Z', 'held', '2026-12-15T09:00:00Z', '2026-12-15T09:00:00Z')")
      .run();
    expect((await t.call(t.ruth, 'POST', '/cases', { code: newCode(), moment: 'broken', source: 'email', inboundEmailId: 'mail-1' })).status).toBe(403);
    const res = await t.call(t.admin, 'POST', '/cases', { code: newCode(), moment: 'broken', source: 'email', inboundEmailId: 'mail-1', onBehalfOf: 'Ken', words: 'Halley is broken' });
    expect(res.status).toBe(201);
    const { case: c } = HelpCaseResponseSchema.parse(await res.json());
    expect(c).toMatchObject({ source: 'email', onBehalfOf: 'Ken', person: null });
    expect(c.filedBy?.email).toBe('admin@church.org');
  });

  it('recovers intake steps the database never saw (written to the file, then a crash)', async () => {
    const t = await setup();
    const code = newCode();
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'stuck', source: 'menu' });
    const help = t.cp.help;
    // As if the process died right after the file write of a second step
    await help.files.append(code, { op: 'enrich', at: new Date().toISOString(), by: 'ruth@volunteers.org', body: { words: 'Added after the crash' } });
    const lost = newCode();
    await help.files.append(lost, { op: 'create', at: new Date().toISOString(), by: 'ruth@volunteers.org', body: { code: lost, moment: 'broken', source: 'error_card', evidence: {}, answers: [] } });
    // A torn last line is skipped
    await fs.appendFile(path.join(t.tmp, 'help', 'cases', lost, INTAKE_FILE), '{"v":1,"seq":2,"op":"enr');
    const fresh = new HelpService(help['ctx']);
    expect(await fresh.recover()).toBe(2);
    expect(help.store.getCaseByCode(code)?.words).toBe('Added after the crash');
    expect(help.store.getCaseByCode(lost)).toMatchObject({ moment: 'broken', person_email: 'ruth@volunteers.org', intake_seq: 1 });
    expect(await fresh.recover()).toBe(0);
    // The next step after a torn line starts on a fresh line and takes the torn step's number
    await help.files.append(lost, { op: 'enrich', at: new Date().toISOString(), by: null, body: { words: 'next' } });
    expect((await help.files.readIntake(lost)).map((l) => l.seq)).toEqual([1, 2]);
  });

  it('collects the server evidence for the case by its request ids', async () => {
    const t = await setup();
    const code = newCode();
    const logDir = path.join(t.tmp, 'logs', 'control-plane');
    await fs.mkdir(logDir, { recursive: true });
    const now = new Date().toISOString();
    await fs.writeFile(
      path.join(logDir, `${now.replace(/[:.]/g, '-')}-1-0.jsonl`),
      `${JSON.stringify({ ts: now, level: 'error', code: 'PUBLISH_FAILED', msg: 'publish failed for Ruth', requestId: 'b-abc123-7' })}\n` +
        `${JSON.stringify({ ts: now, level: 'info', msg: 'unrelated', requestId: 'b-zzz-1' })}\n`,
    );
    await t.call(t.ruth, 'POST', '/cases', { code, moment: 'broken', source: 'error_card', evidence: { frozenCase: frozenCase(code) } });
    const summary = await t.cp.help.collectServerEvidence(code);
    expect(summary).toMatchObject({ matchedBy: 'ids', lines: 1, errorCodes: ['PUBLISH_FAILED'] });
    const { case: c } = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json());
    expect(c.server).toMatchObject({ matchedBy: 'ids', lines: 1 });
    // The full evidence stays in the case's folder
    const full = JSON.parse(await fs.readFile(path.join(t.tmp, 'help', 'cases', code, 'server-evidence.json'), 'utf8'));
    expect(full.lines).toHaveLength(1);
  });

});

describe('Halley Help: status, settings and allowances', () => {

  it('says who you are to Help, and names the developer as the admin chose', async () => {
    const t = await setup();
    expect(HelpStatusSchema.parse(await (await t.call(null, 'GET', '/status')).json())).toEqual({ signedIn: false, role: null, developerName: 'the developer', news: 0, build: null });
    expect((await t.call(t.ruth, 'PUT', '/settings', { helpDailyCapUsd: 1, developerName: 'Sam' })).status).toBe(403);
    const put = await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 1, developerName: 'Sam' });
    expect(await put.json()).toMatchObject({ helpDailyCapUsd: 1, developerName: 'Sam', model: null });
    expect(HelpStatusSchema.parse(await (await t.call(t.ruth, 'GET', '/status')).json())).toEqual({ signedIn: true, role: 'contributor', developerName: 'Sam', news: 0, build: null });
  });

  // Changed by design (decision 65): no recorder off-switch; the recorder is always on
  it('has no recorder switch in the Help settings or in what devices are told', async () => {
    const t = await setup();
    const me = (await (await t.app.request('/api/auth/me', { headers: { Cookie: t.ruth } })).json()) as Record<string, unknown>;
    expect('helpRecorder' in me).toBe(false);
    const put = await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 1, developerName: null, recorder: false });
    expect(put.status).toBe(200);
    expect(t.cp.help.store.getSetting('recorder_off')).toBeNull();
    const settings = (await (await t.call(t.admin, 'GET', '/settings')).json()) as Record<string, unknown>;
    expect('recorder' in settings).toBe(false);
    expect('recorderServerOff' in settings).toBe(false);
  });

  it('Help has its own daily AI allowance, separate from editing', async () => {
    const t = await setup();
    const help = t.cp.help;
    expect(help.settings().helpDailyCapUsd).toBe(0.5);
    expect(help.canSpendHelpAllowance(0.4)).toBe(true);
    help.recordHelpSpend(0.45);
    expect(help.canSpendHelpAllowance(0.1)).toBe(false);
    help.recordHelpSpend(0.1);
    expect(help.canSpendHelpAllowance(0)).toBe(false);
    // Editing's allowance is untouched
    const user = t.cp.db.getUserByEmail('ruth@volunteers.org')!;
    expect(t.cp.db.getSpendStatus(user.id)).toMatchObject({ capped: false, spentTodayUsd: 0 });
    // There is no allowance route for devices: the agent checks it on the server
    expect((await t.call(t.ruth, 'GET', '/allowance')).status).toBe(404);
  });

  it('nextUtcMidnightIso is the next day at 00:00 UTC', () => {
    expect(nextUtcMidnightIso(Date.parse('2026-12-15T23:59:00Z'))).toBe('2026-12-16T00:00:00.000Z');
    expect(nextUtcMidnightIso(Date.parse('2026-12-31T00:00:00Z'))).toBe('2027-01-01T00:00:00.000Z');
  });
});

/** A lens as the agent's check_lens tool and the board read it (there is no lens route for devices). */
async function lens(t: Awaited<ReturnType<typeof setup>>, name: Parameters<HelpService['lens']>[0], email: string | null, sessionId: string | null = null) {
  return HelpLensResultSchema.parse(await t.cp.help.lens(name, { user: email ? t.cp.db.getUserByEmail(email) : null, sessionId }));
}

describe('Halley Help: lenses', () => {
  it('health answers from the database and the supervisor', async () => {
    const t = await setup({ getSupervisorReadiness: async () => ({ ok: false, error: 'down' }) });
    expect(await lens(t, 'health', null)).toMatchObject({ lens: 'health', state: 'degraded', code: 'supervisor_not_ready' });
    expect((await t.call(null, 'GET', '/lens/health')).status).toBe(404);
  });

  it('a source that takes longer than 2 seconds is "no answer", not down', async () => {
    const t = await setup({ getSupervisorReadiness: () => new Promise((r) => setTimeout(() => r({ ok: true }), 5_000)) });
    const started = Date.now();
    expect(await lens(t, 'health', null)).toMatchObject({ state: 'no_answer', code: 'no_answer_in_time' });
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it('draft and preview are not applicable without a draft, and read the driver for one', async () => {
    const t = await setup({ isSessionAstroReady: () => false });
    expect(await lens(t, 'preview', 'ruth@volunteers.org')).toMatchObject({ state: 'not_applicable' });
    const created = await t.app.request('/api/sessions', {
      method: 'POST',
      headers: { Cookie: t.admin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Easter' }),
    });
    const sessionId = ((await created.json()) as { session: { id: string } }).session.id;
    t.cp.db.updateSession(sessionId, { status: 'running' });
    expect(await lens(t, 'preview', 'admin@church.org', sessionId)).toMatchObject({ state: 'degraded', code: 'preview_not_ready' });
    // Someone who cannot see the draft learns nothing about it
    expect(await lens(t, 'draft', 'ruth@volunteers.org', sessionId)).toMatchObject({ state: 'unknown', code: 'draft_not_found' });
  });

  it('assistant shows the allowance used up, and the provider failing', async () => {
    const t = await setup();
    const user = t.cp.db.getUserByEmail('ruth@volunteers.org')!;
    t.cp.db.recordSpend(user.id, 1000, 1, 1);
    const capped = await lens(t, 'assistant', 'ruth@volunteers.org');
    expect(capped).toMatchObject({ state: 'degraded', code: 'allowance_used' });
    expect(capped.facts.resetsAt).toBe(nextUtcMidnightIso(Date.now()));
    noteServiceOutcome('ai', 529);
    noteServiceOutcome('ai', 529);
    expect(await lens(t, 'assistant', 'tom@volunteers.org')).toMatchObject({ state: 'down', code: 'ai_failing' });
    // a refusal does not come right by itself: down at once
    noteServiceOutcome('ai', 200);
    noteServiceOutcome('ai', 401, Date.now() + 1);
    expect(await lens(t, 'assistant', 'tom@volunteers.org')).toMatchObject({ state: 'down', code: 'ai_refused' });
  });

  it('github reads the client’s last answer; email is not applicable when not set up', async () => {
    const t = await setup();
    expect(await lens(t, 'github', 'ruth@volunteers.org')).toMatchObject({ state: 'unknown', code: 'no_calls_yet' });
    noteServiceOutcome('github', 401);
    expect(await lens(t, 'github', 'ruth@volunteers.org')).toMatchObject({ state: 'down', code: 'token_rejected' });
    noteServiceOutcome('github', 200);
    expect(await lens(t, 'github', 'ruth@volunteers.org')).toMatchObject({ state: 'ok' });
    expect(await lens(t, 'email', 'ruth@volunteers.org')).toMatchObject({ state: 'not_applicable', code: 'email_not_set_up' });
  });

  it('recent errors counts other people’s cases in the last hour', async () => {
    const t = await setup();
    await t.call(t.tom, 'POST', '/cases', { code: newCode(), moment: 'broken', source: 'error_card', situation: 'preview_not_loading' });
    await t.call(t.admin, 'POST', '/cases', { code: newCode(), moment: 'broken', source: 'error_card', situation: 'preview_not_loading' });
    await t.call(t.ruth, 'POST', '/cases', { code: newCode(), moment: 'broken', source: 'error_card', situation: 'preview_not_loading' });
    const recent = await lens(t, 'recent-errors', 'ruth@volunteers.org');
    expect(recent).toMatchObject({ state: 'degraded', code: 'others_had_trouble' });
    expect(recent.facts).toMatchObject({ otherPeople: 2, 'situation.preview_not_loading': 2 });
  });

});
