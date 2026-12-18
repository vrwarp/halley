/**
 * Halley Help on a broken day: the outbox's order, email covering the app, and a case from when
 * Halley stopped.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HELP_EVENT_SCHEMA_VERSION, makeReferenceCode, type CreateHelpCaseRequest } from '@halley/shared';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import type { Clock } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { helpEmailSignal } from '../src/help/email-intake.js';
import { resetServiceOutcomes } from '../src/help/outcomes.js';
import { logger, startLogFiles, stopLogFiles } from '../src/log.js';
import { registerRepairHook } from '../src/help/repairs.js';
import { createControlPlane } from '../src/index.js';
import { FakeHelpRepo } from './helpers/fake-help-github.js';

const tmpDirs: string[] = [];
const planes: Array<ReturnType<typeof createControlPlane>> = [];

afterEach(async () => {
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
  return { cp, gh, admin, ruth, tom, call, unreachable, tmp };
}

describe('the outbox', () => {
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
  });
});

// Decision 57 (descoped): the known-problems shelf / "Here's an easier way" and its test were removed.

void HELP_EVENT_SCHEMA_VERSION;

describe('a case from when Halley stopped carries the stop (fix round 3, theme D)', () => {
  it("the phone's failed requests; the stop line joins the evidence; when it went dark is known", async () => {
    const t = await setup();
    startLogFiles(path.join(t.tmp, 'logs'));
    onTestFinished(() => stopLogFiles());
    const t0 = Date.now();
    // The server's own story: started again
    logger.info('control plane started', { code: 'CP_START' });
    const code = newCode();
    const ev = (t: number, seq: number, rest: Record<string, unknown>) => ({ v: HELP_EVENT_SCHEMA_VERSION, t, seq, ...rest });
    const body = {
      ...t.unreachable(code),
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
    expect(found.lines.some((l) => l.code === 'CP_START')).toBe(true);
    const dev = (await (await t.call(t.admin, 'GET', `/cases/${code}/developer`)).json()) as { forCodingAgent: string; brief: { triage: string } };
    expect(dev.forCodingAgent).not.toContain("so when it stopped isn't known");
    expect(dev.forCodingAgent).not.toContain('When it stopped working');
  });
});
