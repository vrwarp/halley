/**
 * Halley Help, walking alongside (slice 3), on the server: the goal card kept on the case and
 * resumed on another device, quiet memory, the known-problems shelf, "Ask Joy now", safe repairs and
 * their rules, try it while I watch, and the agent's boundary and fallbacks.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  HELP_EVENT_SCHEMA_VERSION,
  HelpAgentResponseSchema,
  HelpCaseListSchema,
  HelpCaseResponseSchema,
  HelpKnownSchema,
  HelpMeSchema,
  HelpStatusSchema,
  makeReferenceCode,
  type FrozenCase,
  type HelpAgentRequest,
  type HelpEvent,
  type HelpGoalStateInput,
} from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { HELP_AGENT_READ_TOOLS, HELP_AGENT_SUPPORT_TOOLS, HELP_AGENT_TOOLS, isHelpAgentTool, parseModelAnswer, runHelpAgentTool } from '../src/help/agent.js';
import { resetServiceOutcomes } from '../src/help/outcomes.js';
import { registerRepairHook } from '../src/help/repairs.js';
import { resetWatches } from '../src/help/watch.js';
import { createControlPlane } from '../src/index.js';
import { recentLogLines } from '../src/log.js';

const tmpDirs: string[] = [];
const planes: Array<ReturnType<typeof createControlPlane>> = [];

afterEach(async () => {
  resetServiceOutcomes();
  resetWatches();
  registerRepairHook('retry_github', null);
  for (const cp of planes.splice(0)) {
    cp.dispose();
    cp.db.close();
  }
  for (const dir of tmpDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

function mockDriver(extra: Partial<WorkspaceDriver> = {}): WorkspaceDriver {
  return {
    ensureRunning: async () => ({ runnerUrl: 'http://runner.test', astroUrl: 'http://astro.test', astroBase: '/', baseSha: 'abc1234' }),
    stop: async () => {},
    destroy: async () => {},
    duplicateWorkspace: async () => {},
    pushSessionBranch: async () => {},
    fetchIntoSession: async () => {},
    ...extra,
  };
}

let codeCounter = 100;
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
    events: [ev(t - 1000, 2, { kind: 'request', requestId: 'b-abc123-7', method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502, ms: 40 })],
  };
}

type Answer = { status?: number; blocks: Array<{ type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }> };

/** A Messages answer as a stream, as the real provider and the e2e fake send it. */
function sse(a: Answer): Response {
  const lines: string[] = [];
  const emit = (event: string, data: unknown) => lines.push(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  emit('message_start', { type: 'message_start', message: { usage: { input_tokens: 1000, output_tokens: 1 } } });
  a.blocks.forEach((b, index) => {
    if (b.type === 'text') {
      emit('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: b.text } });
    } else {
      emit('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      const json = JSON.stringify(b.input);
      emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(0, 10) } });
      emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(10) } });
    }
    emit('content_block_stop', { type: 'content_block_stop', index });
  });
  emit('message_delta', { type: 'message_delta', usage: { output_tokens: 80 } });
  return new Response(lines.join(''), { status: a.status ?? 200, headers: { 'content-type': 'text/event-stream' } });
}

interface Fakes {
  ai: Answer[];
  aiCalls: Array<{ tools: Array<{ name: string }>; system: string }>;
  runnerCalls: string[];
  afterRestart: () => void;
}

async function setup(driver: Partial<WorkspaceDriver> = {}, opts: { aiKey?: boolean } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-help-along-'));
  tmpDirs.push(tmp);
  const fakes: Fakes = { ai: [], aiCalls: [], runnerCalls: [], afterRestart: () => {} };
  const fakeFetch: FetchFn = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('http://ai.test/')) {
      if (url.endsWith('/v1/models')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      const body = JSON.parse(String(init?.body)) as { tools: Array<{ name: string }>; system: string };
      fakes.aiCalls.push({ tools: body.tools, system: body.system });
      const next = fakes.ai.shift();
      return next ? sse(next) : new Response('{}', { status: 529 });
    }
    if (url.startsWith('http://runner.test/')) {
      fakes.runnerCalls.push(url.replace('http://runner.test', ''));
      if (url.endsWith('/internal/astro/restart')) fakes.afterRestart();
      return new Response(JSON.stringify({ ok: true, entries: [{ role: 'user', text: 'Please post the Sunday notice' }] }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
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
    anthropicApiKey: opts.aiKey === false ? '' : 'test-key',
    anthropicBaseUrl: 'http://ai.test',
  };
  const cp = createControlPlane(cfg, mockDriver(driver), undefined, { fetch: fakeFetch });
  planes.push(cp);
  const app = cp.app;
  const login = async (email: string, name: string) => {
    const res = await app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name }) });
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') || '').split(';')[0]!;
  };
  const admin = await login('admin@church.org', 'Pastor Mark');
  // Ruth and Tom are contributors (they see only their own cases)
  const allow = await app.request('/api/admin/allowlist', {
    method: 'POST',
    headers: { Cookie: admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'domain', value: 'volunteers.org', role: 'contributor' }),
  });
  expect(allow.status).toBe(201);
  const ruth = await login('ruth@volunteers.org', 'Ruth');
  const ruthPhone = await login('ruth@volunteers.org', 'Ruth');
  const tom = await login('tom@volunteers.org', 'Tom');
  const call = (cookie: string | null, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api/help${url}`, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const file = async (cookie: string, extra: Record<string, unknown> = {}) => {
    const code = newCode();
    const res = await call(cookie, 'POST', '/cases', { code, moment: 'broken', source: 'button', situation: 'general', ...extra });
    expect(res.status).toBe(201);
    return code;
  };
  const draft = async (cookie: string) => {
    const created = await app.request('/api/sessions', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Easter' }) });
    const id = ((await created.json()) as { session: { id: string } }).session.id;
    cp.db.updateSession(id, { status: 'running', runner_url: 'http://runner.test' });
    return id;
  };
  return { cp, app, admin, ruth, ruthPhone, tom, call, file, draft, fakes };
}

const goal = (over: Partial<HelpGoalStateInput> = {}): HelpGoalStateInput => ({
  goalId: 'publish',
  words: "post Sunday's announcement",
  confidence: 'confirmed',
  step: 1,
  steps: 2,
  since: Date.now() - 60_000,
  ...over,
});

describe('Halley Help: the goal card', () => {
  it('fix round 8: a case where nothing failed says no "it stopped", no "couldn\'t <the sitting\'s goal>", and has no replay check', async () => {
    const t = await setup();
    const assistantAt = Date.now() - 30_000;
    // The assistant answered (its request went through); then the preview didn't load, from the menu
    const events = [
      { v: HELP_EVENT_SCHEMA_VERSION, t: assistantAt, seq: 1, kind: 'intent', action: 'assistant.send', ref: 'b-nf01-1' },
      { v: HELP_EVENT_SCHEMA_VERSION, t: assistantAt + 100, seq: 2, kind: 'request', requestId: 'b-nf01-1', method: 'POST', route: '/api/sessions/:x/messages', outcome: 'ok', status: 200, ms: 90 },
    ];
    const code = await t.file(t.ruth, { situation: 'preview_not_loading' });
    expect((await t.call(t.ruth, 'POST', `/cases/${code}/enrich`, { events })).status).toBe(200);
    await t.call(t.ruth, 'PUT', `/cases/${code}/goal`, { state: goal({ goalId: 'ask_assistant', words: 'ask the assistant for a change' }) });
    const receipt = (await (await t.call(t.ruth, 'GET', `/cases/${code}/receipt`)).json()) as { sentence: string; completeness: { items: Array<{ id: string }> } };
    expect(receipt.sentence).not.toContain('it stopped');
    // Fix round 11: no "the step that stopped ✓" where nothing stopped
    expect(receipt.completeness.items.map((i) => i.id)).not.toContain('failing_step');
    expect(receipt.sentence).toContain("The preview didn't load.");
    const card = (await (await t.call(t.admin, 'GET', `/cases/${code}/card`)).json()) as { tenSeconds: string };
    expect(card.tenSeconds).toMatch(/^Ruth[^.]* had trouble: the preview didn't load\./);
    expect(card.tenSeconds).not.toContain("couldn't ask the assistant");
    const dev = (await (await t.call(t.admin, 'GET', `/cases/${code}/developer`)).json()) as { noReplay: string | null; brief: { triage: string } };
    expect(dev.noReplay).toBe('no replay check (nothing failed on this device)');
    expect(dev.brief.triage).not.toContain('pnpm repro');
    // A goal already done doesn't become the "couldn't" line either
    const done = await t.file(t.ruth, { situation: 'general' });
    await t.call(t.ruth, 'PUT', `/cases/${done}/goal`, { state: goal({ achievedAt: new Date().toISOString() }) });
    expect(((await (await t.call(t.admin, 'GET', `/cases/${done}/card`)).json()) as { tenSeconds: string }).tenSeconds).not.toContain("couldn't post Sunday's announcement");
    // Fix round 9: the goal card's own first-person words read as theirs on the helper's line
    const mine = await t.file(t.ruth, { situation: 'general' });
    await t.call(t.ruth, 'PUT', `/cases/${mine}/goal`, { state: goal({ words: 'Publish my changes' }) });
    expect(((await (await t.call(t.admin, 'GET', `/cases/${mine}/card`)).json()) as { tenSeconds: string }).tenSeconds).toMatch(/^Ruth[^.]* couldn't publish their changes\./);
  });

  it('keeps the goal on the case, and (decision 63) never offers it on another device', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    const put = await t.call(t.ruth, 'PUT', `/cases/${code}/goal`, { state: goal({ paused: true }) });
    expect(put.status).toBe(200);
    const detail = HelpCaseResponseSchema.parse(await put.json()).case;
    expect(detail.goalState).toMatchObject({ goalId: 'publish', confidence: 'confirmed', paused: true, step: 1 });
    expect(detail.goal).toMatchObject({ words: "post Sunday's announcement", confirmed: true });
    // Changed by design (decision 63): a goal lasts one sitting; Ruth's phone is not told about it
    const me = HelpMeSchema.parse(await (await t.call(t.ruthPhone, 'GET', '/me')).json());
    expect('activeGoal' in me).toBe(false);
    // Someone else can't change it
    expect((await t.call(t.tom, 'PUT', `/cases/${code}/goal`, { state: goal() })).status).toBe(404);
  });

  it('records the goal’s confidence: guessed or confirmed', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    const d = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'PUT', `/cases/${code}/goal`, { state: goal({ confidence: 'guessed' }) })).json()).case;
    expect(d.goal).toMatchObject({ confirmed: false });
    expect(d.goalState?.confidence).toBe('guessed');
  });

  it('remembers goals and situations quietly: for guessing, never in what the person is shown', async () => {
    const t = await setup();
    for (let i = 0; i < 3; i++) {
      const code = await t.file(t.ruth, { situation: 'upload_failed' });
      await t.call(t.ruth, 'PUT', `/cases/${code}/goal`, { state: goal({ goalId: 'ask_assistant', achievedAt: i === 0 ? null : new Date().toISOString() }) });
    }
    const me = HelpMeSchema.parse(await (await t.call(t.ruth, 'GET', '/me')).json());
    expect(me.memory.goals[0]).toEqual({ goalId: 'ask_assistant', count: 3 });
    expect(me.memory.halfFinished).toContain('ask_assistant');
    expect(me.memory.situations[0]).toEqual({ situation: 'upload_failed', count: 3 });
    // Status (what every screen reads) says nothing about it
    expect(JSON.stringify(await (await t.call(t.ruth, 'GET', '/status')).json())).not.toContain('upload_failed');
  });

  it('helping someone: the goal’s steps as lines to say, ticked from the person’s live events', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    const since = Date.now() - 10_000;
    await t.call(t.ruth, 'PUT', `/cases/${code}/goal`, { state: goal({ step: 0, since }) });
    let steps = (await (await t.call(t.admin, 'GET', `/cases/${code}/steps`)).json()) as { steps: Array<{ say: string; done: boolean }> };
    expect(steps.steps.map((s) => s.done)).toEqual([false, false]);
    expect(steps.steps[0]!.say).toMatch(/^Ask them to tap Publish/);
    await t.call(t.ruth, 'POST', `/cases/${code}/enrich`, { events: [ev(Date.now(), 50, { kind: 'intent', action: 'publish.open' })] });
    steps = (await (await t.call(t.admin, 'GET', `/cases/${code}/steps`)).json()) as typeof steps;
    expect(steps.steps.map((s) => s.done)).toEqual([true, false]);
    // A contributor can't open someone else's case
    expect((await t.call(t.tom, 'GET', `/cases/${code}/steps`)).status).toBe(404);
  });
});

// Decision 57 (descoped): the known-problems shelf / "Here's an easier way" and its test were removed.

describe('Halley Help: a person at every layer', () => {
  it('"Ask … now" hands the case to the configured contact; with none set, "the office"', async () => {
    const t = await setup();
    const first = await t.file(t.ruth);
    // Changed by design (decision 35): the answer carries the contact's hours (none here)
    expect(await (await t.call(t.ruth, 'POST', `/cases/${first}/ask-person`)).json()).toEqual({ name: 'the office', how: '', named: false });
    expect(HelpStatusSchema.parse(await (await t.call(t.ruth, 'GET', '/status')).json()).contactName).toBeNull();

    const put = await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 0.5, developerName: null, contacts: [{ name: 'Joy', how: 'Church office', email: 'joy@church.org' }] });
    expect(put.status).toBe(200);
    expect(HelpStatusSchema.parse(await (await t.call(t.ruth, 'GET', '/status')).json()).contactName).toBe('Joy');
    // Decision 35: her hours go with her name, so the phone can say when she'll see it
    // Decision 51: no hours are kept or sent
    expect(HelpStatusSchema.parse(await (await t.call(t.ruth, 'GET', '/status')).json())).not.toHaveProperty('contactHours');
    // Saving without contacts keeps them (older screens)
    await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 0.6, developerName: null });
    expect(((await (await t.call(t.admin, 'GET', '/settings')).json()) as { contacts: unknown[] }).contacts).toHaveLength(1);

    const older = await t.file(t.tom);
    const second = await t.file(t.ruth);
    // Out of hours too, it goes to Joy (decision 35)
    expect(await (await t.call(t.ruth, 'POST', `/cases/${second}/ask-person`)).json()).toMatchObject({ name: 'Joy', named: true });
    // Asked-for cases come first on the admin list, newest ask first
    const list = HelpCaseListSchema.parse(await (await t.call(t.admin, 'GET', '/cases?scope=all')).json()).cases;
    expect(list.slice(0, 2).map((c) => c.code)).toEqual([second, first]);
    expect(list[0]!.askedPerson?.name).toBe('Joy');
    expect(list.find((c) => c.code === older)!.askedPerson).toBeNull();
    // Joy sees the card Ruth saw
    await t.call(t.ruth, 'POST', `/cases/${second}/enrich`, { card: { id: 'goal_guess', line: 'It looks like you want to publish your changes. Right?', answers: ['Yes'], at: Date.now() } });
    const d = HelpCaseResponseSchema.parse(await (await t.call(t.admin, 'GET', `/cases/${second}`)).json()).case;
    expect(d.lastCard?.line).toMatch(/publish your changes/);
    // Changed by design (decision 75, fix round 5): the card's words, never "Joy has it"
    expect(d.thread.at(-1)?.body).toMatch(/asked for a person\. It's on Joy's Help board\./);
    expect(d.thread.at(-1)?.body).not.toMatch(/has it/);
  });
});

describe('Halley Help: safe repairs that prove themselves', () => {
  it('restart preview: needs the confirm card, probes before and after, runs once per case, and is reported quietly', async () => {
    let ready = false;
    const t = await setup({ isSessionAstroReady: () => ready });
    t.fakes.afterRestart = () => {
      ready = true;
    };
    const sessionId = await t.draft(t.ruth);
    const code = await t.file(t.ruth, { sessionId });
    expect((await t.call(t.ruth, 'POST', `/cases/${code}/repairs/restart_preview`, {})).status).toBe(400);
    const started = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/restart_preview`, { confirmed: true });
    expect(started.status).toBe(202);
    expect(((await started.json()) as { repair: { outcome: string; before: { state: string; code: string } } }).repair).toMatchObject({ outcome: 'running', before: { state: 'degraded', code: 'preview_not_ready' } });
    let rec: { outcome: string; after: { state: string; ms: number } | null; reportQuietly: boolean } | undefined;
    for (let i = 0; i < 50 && rec?.outcome !== 'fixed'; i++) {
      await new Promise((r) => setTimeout(r, 20));
      rec = ((await (await t.call(t.ruth, 'GET', `/cases/${code}/repairs`)).json()) as { repairs: Array<NonNullable<typeof rec>> }).repairs.at(-1);
    }
    expect(rec).toMatchObject({ outcome: 'fixed', after: { state: 'ok' }, reportQuietly: true });
    expect(t.fakes.runnerCalls).toContain('/internal/astro/restart');
    // Once per case
    const again = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/restart_preview`, { confirmed: true });
    expect(((await again.json()) as { repair: { outcome: string } }).repair.outcome).toBe('already_tried');
    expect(t.fakes.runnerCalls.filter((u) => u.endsWith('/astro/restart'))).toHaveLength(1);
    // "Already tried" is on the case, folded quietly for the developer
    const d = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case;
    expect(d.repairs.filter((r) => r.repair === 'restart_preview')).toHaveLength(1);
    // Fix round 12: said once, in What Help noted (the case's repairs); not again as a conversation message
    expect(d.thread.some((m) => m.body.startsWith('Already tried'))).toBe(false);
  });

  it('a part that was already working before the restart is never "fixed it" (fix round 11, Ken)', async () => {
    const t = await setup({ isSessionAstroReady: () => true });
    const sessionId = await t.draft(t.ruth);
    const code = await t.file(t.ruth, { sessionId });
    const started = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/restart_preview`, { confirmed: true });
    expect(((await started.json()) as { repair: { before: { state: string } } }).repair.before.state).toBe('ok');
    let rec: { outcome: string; before: { state: string }; after: { state: string } | null; reportQuietly: boolean } | undefined;
    for (let i = 0; i < 50 && (!rec || rec.outcome === 'running'); i++) {
      await new Promise((r) => setTimeout(r, 20));
      rec = ((await (await t.call(t.ruth, 'GET', `/cases/${code}/repairs`)).json()) as { repairs: Array<NonNullable<typeof rec>> }).repairs.at(-1);
    }
    // The bundle's outcome agrees with its checks: before ok, after ok, not fixed, not reported quietly
    expect(rec).toMatchObject({ outcome: 'not_fixed', before: { state: 'ok' }, after: { state: 'ok' }, reportQuietly: false });
    const d = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case;
    expect(d.thread.some((m) => m.body.startsWith('Already tried'))).toBe(false);
    // Fix round 12: nothing failed and the part was already working, so it blocks nothing (not severity:high)
    const dev12 = (await (await t.call(t.admin, 'GET', `/cases/${code}/developer`)).json()) as { brief: { severity: { level: string; words: string } } };
    expect(dev12.brief.severity).toEqual({ level: 'low', words: 'Blocks nothing now: it was already working.' });
    // A device repair that says "fixed" when its before-check was fine is not fixed either
    const dev = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/clear_cache`, { device: { outcome: 'fixed', before: { state: 'ok', code: 'app_loaded', ms: 0 }, after: { state: 'ok', code: 'app_loaded', ms: 900 } } });
    expect(((await dev.json()) as { repair: { outcome: string; reportQuietly: boolean } }).repair).toMatchObject({ outcome: 'not_fixed', reportQuietly: false });
  });

  it('is skipped when the cause is upstream: the part that runs drafts is not ready', async () => {
    const t = await setup({ getSupervisorReadiness: async () => ({ ok: false }) } as Partial<WorkspaceDriver>);
    const sessionId = await t.draft(t.ruth);
    const code = await t.file(t.ruth, { sessionId });
    const res = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/restart_workspace`, { confirmed: true });
    expect(((await res.json()) as { repair: { outcome: string; note: string } }).repair).toMatchObject({ outcome: 'skipped_upstream', note: 'supervisor_not_ready' });
    expect(t.fakes.runnerCalls).toHaveLength(0);
  });

  it('device repairs are recorded with what the device saw; GitHub resend runs through the outbox', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    expect((await t.call(t.ruth, 'POST', `/cases/${code}/repairs/clear_cache`, {})).status).toBe(400);
    const res = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/clear_cache`, { device: { outcome: 'fixed', before: { state: 'down', code: 'app_crashed', ms: 0 }, after: { state: 'ok', code: 'app_loaded', ms: 900 } } });
    expect(((await res.json()) as { repair: { where: string; reportQuietly: boolean } }).repair).toMatchObject({ where: 'device', reportQuietly: true });
    // Slice 4 wires "Send it to the developer again" to the outbox (it runs; GitHub is fake here)
    const gh = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/retry_github`, {});
    expect(((await gh.json()) as { repair: { outcome: string } }).repair.outcome).toBe('running');
    await new Promise((r) => setTimeout(r, 50));
    registerRepairHook('retry_github', null);
    const off = await t.call(t.ruth, 'POST', `/cases/${await t.file(t.ruth)}/repairs/retry_github`, {});
    expect(((await off.json()) as { repair: { outcome: string } }).repair.outcome).toBe('not_available');
    registerRepairHook('retry_github', async () => ({ ok: true }));
    const code2 = await t.file(t.ruth);
    expect(((await (await t.call(t.ruth, 'POST', `/cases/${code2}/repairs/retry_github`, {})).json()) as { repair: { outcome: string } }).repair.outcome).toBe('running');
  });
});

describe('Halley Help: try it while I watch', () => {
  it('try it while I watch: the device’s request ids are logged at debug level for 2 minutes; admins see them live', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    expect(process.env.HALLEY_LOG_LEVEL ?? 'info').not.toBe('debug');
    const res = await t.call(t.ruth, 'POST', `/cases/${code}/watch`, { state: 'running', prefix: 'b-w4tch1-' });
    expect(HelpCaseResponseSchema.parse(await res.json()).case.watch).toMatchObject({ state: 'running', prefix: 'b-w4tch1-' });
    await t.app.request('/api/health/ready', { headers: { 'X-Request-Id': 'b-w4tch1-3' } });
    await t.app.request('/api/health/ready', { headers: { 'X-Request-Id': 'b-other-3' } });
    const debugLines = recentLogLines().filter((l) => l.includes('"level":"debug"'));
    expect(debugLines.some((l) => l.includes('b-w4tch1-3'))).toBe(true);
    expect(debugLines.some((l) => l.includes('b-other-3'))).toBe(false);
    const live = (await (await t.call(t.admin, 'GET', `/cases/${code}/live`)).json()) as { watching: boolean; lines: Array<{ requestId: string }> };
    expect(live.watching).toBe(true);
    expect(live.lines.map((l) => l.requestId)).toContain('b-w4tch1-3');
    expect((await t.call(t.ruth, 'GET', `/cases/${code}/live`)).status).toBe(403);
    // Saved for later: offered again next visit
    const later = await t.file(t.ruth);
    await t.call(t.ruth, 'POST', `/cases/${later}/watch`, { state: 'later' });
    expect(HelpMeSchema.parse(await (await t.call(t.ruth, 'GET', '/me')).json()).watchLater.map((w) => w.code)).toContain(later);
  });

  it('decision 94: what the strip saw goes into the one "Tried:" record (the helper, the brief)', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    await t.call(t.ruth, 'POST', `/cases/${code}/watch`, { state: 'running', prefix: 'b-w4tch2-' });
    const done = await t.call(t.ruth, 'POST', `/cases/${code}/watch`, { state: 'done', result: 'went_through' });
    expect(HelpCaseResponseSchema.parse(await done.json()).case.watch).toMatchObject({ state: 'done', result: 'went_through' });
    const card = (await (await t.call(t.admin, 'GET', `/cases/${code}/card`)).json()) as { tenSeconds: string };
    expect(card.tenSeconds).toContain('Tried: try it while I watch — it went through.');
    const dev = (await (await t.call(t.admin, 'GET', `/cases/${code}/developer`)).json()) as { brief: { alreadyTried: string[] } };
    expect(dev.brief.alreadyTried).toContain('Tried: try it while I watch — it went through');
    // Fix round 12: a repair after the watch comes after it (Joy read Tomás's tries backwards), and the
    // person's receipt says the watched try too
    t.cp.help.recordRepair(code, { repair: 'restart_preview', at: new Date(Date.now() + 60_000).toISOString(), where: 'server', outcome: 'not_fixed', before: { state: 'ok', code: 'preview_ready', ms: 1 }, after: { state: 'ok', code: 'preview_ready', ms: 1100 }, note: null, reportQuietly: false });
    const after = (await (await t.call(t.admin, 'GET', `/cases/${code}/card`)).json()) as { tenSeconds: string };
    expect(after.tenSeconds).toContain("Tried: try it while I watch — it went through, restart my draft's preview (it was already working).");
    const receipt = (await (await t.call(t.ruth, 'GET', `/cases/${code}/receipt`)).json()) as { sentence: string };
    expect(receipt.sentence).toContain("Help tried: try it while I watch — it went through, restart my draft's preview.");
    // A try that failed again says so
    const other = await t.file(t.ruth);
    await t.call(t.ruth, 'POST', `/cases/${other}/watch`, { state: 'done', result: 'failed' });
    expect(((await (await t.call(t.admin, 'GET', `/cases/${other}/card`)).json()) as { tenSeconds: string }).tenSeconds).toContain('try it while I watch — it failed again');
  });

  // Changed by design (decision 60): "Listen closer" is gone; "Try it while I watch" is the only live view
  it('has no "listen closer": no route, no high-detail switch in the status, no debug lines for a person', async () => {
    const t = await setup();
    expect((await t.call(t.admin, 'POST', '/listen', { kind: 'person', target: 'ruth@volunteers.org', hours: 24 })).status).toBe(404);
    expect('highDetailUntil' in ((await (await t.call(t.ruth, 'GET', '/status')).json()) as Record<string, unknown>)).toBe(false);
    await t.app.request('/api/health/ready', { headers: { Cookie: t.ruth, 'X-Request-Id': 'ruth-listened-1' } });
    expect(recentLogLines().some((l) => l.includes('"level":"debug"') && l.includes('ruth-listened-1'))).toBe(false);
  });
});

describe('Halley Help: the agent', () => {
  const context = (): HelpAgentRequest['context'] => ({
    source: 'button',
    screen: 'editor',
    route: '/?session=:x',
    sessionId: null,
    situation: 'general',
    matchedKnown: false,
    failure: null,
    action: null,
    trail: ['screen:editor', 'intent:publish.open'],
    goalGuesses: ['publish'],
    lights: null,
    taps: 0,
    answers: [],
    tried: [],
  });
  const card = {
    rhythm: 'hoping',
    line: 'It looks like you want to publish your changes. Right?',
    guess: true,
    answers: [{ label: 'Yes', do: { kind: 'goal', goalId: 'publish', words: 'publish your changes' } }],
  };
  const ask = async (t: Awaited<ReturnType<typeof setup>>, code: string) =>
    HelpAgentResponseSchema.parse(await (await t.call(t.ruth, 'POST', '/agent', { code, context: context(), from: 'start' })).json());

  it('its tool list holds only read-only lenses and support actions: nothing that edits', () => {
    const names = HELP_AGENT_TOOLS.map((t) => t.name);
    expect(new Set(names)).toEqual(new Set([...HELP_AGENT_READ_TOOLS, ...HELP_AGENT_SUPPORT_TOOLS]));
    expect(HELP_AGENT_SUPPORT_TOOLS).toEqual(['show_card']);
    for (const n of names) expect(n).not.toMatch(/write|edit|bash|publish|submit|prompt|delete|upload|patch|send|commit|push/);
    for (const forbidden of ['write', 'edit', 'bash', 'submit_input', 'restart_preview', 'publish']) expect(isHelpAgentTool(forbidden)).toBe(false);
  });

  it('answers with a card, after looking through a read-only lens; it runs on Help’s own allowance', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't1', name: 'check_lens', input: { lens: 'health' } }] }, { blocks: [{ type: 'tool_use', id: 't2', name: 'show_card', input: card }] });
    const r = await ask(t, code);
    expect(r).toMatchObject({ ok: true, card: { line: card.line }, tools: ['check_lens', 'show_card'] });
    expect(t.fakes.aiCalls[0]!.tools.map((x) => x.name).sort()).toEqual([...HELP_AGENT_READ_TOOLS, ...HELP_AGENT_SUPPORT_TOOLS].sort());
    const allowance = (await (await t.call(t.ruth, 'GET', '/allowance')).json()) as { help: { spentTodayUsd: number }; assistant: { spentTodayUsd: number } };
    expect(allowance.help.spentTodayUsd).toBeGreaterThan(0);
    expect(allowance.assistant.spentTodayUsd).toBe(0);
  });

  it('refuses any tool that is not on its list, and runs nothing it asked for', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't1', name: 'write', input: { path: 'src/pages/index.astro', content: 'x' } }, { type: 'tool_use', id: 't2', name: 'show_card', input: card }] });
    expect(await ask(t, code)).toEqual({ ok: false, reason: 'refused_tool' });
    await expect(runHelpAgentTool({ ctx: t.cp.ctx, help: t.cp.help }, 'submit_input', {}, { user: t.cp.db.getUserByEmail('ruth@volunteers.org')!, sessionId: null, code, situation: 'general' })).rejects.toThrow('refused_tool');
  });

  it('never prose: a text answer, a malformed card, or a card that says what it remembers falls back to the scripted brain', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    t.fakes.ai.push({ blocks: [{ type: 'text', text: 'Hello! How can I help you today?' }] });
    expect(await ask(t, code)).toEqual({ ok: false, reason: 'not_a_card' });
    t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't', name: 'show_card', input: { ...card, answers: [{ label: 'Edit it', do: { kind: 'edit_file' } }] } }] });
    expect(await ask(t, code)).toEqual({ ok: false, reason: 'not_a_card' });
    t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't', name: 'show_card', input: { ...card, line: 'Last time photos gave you trouble. Is it that?' } }] });
    expect(await ask(t, code)).toEqual({ ok: false, reason: 'not_a_card' });
  });

  it('falls back when the AI is away, the allowance is used, or nobody is signed in', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    expect(await ask(t, code)).toEqual({ ok: false, reason: 'ai_failed' }); // the fake answers 529
    await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 0, developerName: null });
    t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't', name: 'show_card', input: card }] });
    const calls = t.fakes.aiCalls.length;
    expect(await ask(t, code)).toEqual({ ok: false, reason: 'allowance_used' });
    expect(t.fakes.aiCalls.length).toBe(calls);
    expect(HelpAgentResponseSchema.parse(await (await t.call(null, 'POST', '/agent', { code, context: context(), from: 'start' })).json())).toEqual({ ok: false, reason: 'signed_out' });
    const noKey = await setup({}, { aiKey: false });
    const c2 = await noKey.file(noKey.ruth);
    expect(await ask(noKey, c2)).toEqual({ ok: false, reason: 'no_ai' });
  });

  it('is told what Help remembers only to guess better, with the rule never to say it', async () => {
    const t = await setup();
    const code = await t.file(t.ruth, { situation: 'upload_failed' });
    t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't', name: 'show_card', input: card }] });
    await ask(t, code);
    expect(t.fakes.aiCalls[0]!.system).toMatch(/NEVER mention it/);
    expect(t.fakes.aiCalls[0]!.system).toContain('upload_failed');
  });

  it('reads a streamed answer and a plain one alike', () => {
    const plain = parseModelAnswer(JSON.stringify({ content: [{ type: 'tool_use', id: 'x', name: 'show_card', input: { a: 1 } }], usage: { input_tokens: 3 } }), 'application/json');
    expect(plain.content[0]).toMatchObject({ name: 'show_card', input: { a: 1 } });
  });
});
