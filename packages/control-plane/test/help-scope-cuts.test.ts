/**
 * The owner's scope cuts (decisions 58 to 70, and 83): what was removed stays removed, and what was kept
 * still works. Each test names its decision.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as shared from '@halley/shared';
import { makeReferenceCode } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';
import { FakeHelpRepo } from './helpers/fake-help-github.js';

const tmpDirs: string[] = [];
const planes: Array<ReturnType<typeof createControlPlane>> = [];

afterEach(async () => {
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

let n = 300;
const newCode = () => makeReferenceCode({ atMs: Date.now(), deviceId: '9C', random: () => ((n++ * 37) % 576) / 576 });

async function setup() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-help-cuts-'));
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
    sessionSecret: 'test-secret-help-cuts',
    dbBackupIntervalMs: 0,
    githubToken: 'tok',
    githubAppId: '',
    githubApiBaseUrl: 'http://gh.test',
    anthropicApiKey: '',
    opencodeApiKey: '',
    publicUrl: 'https://halley.church.org',
  };
  const cp = createControlPlane(cfg, driver, undefined, { fetch: gh.fetch('http://gh.test'), helpLoop: false });
  planes.push(cp);
  const login = async (email: string, name: string) => {
    const res = await cp.app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name }) });
    return (res.headers.get('set-cookie') || '').split(';')[0]!;
  };
  const admin = await login('admin@church.org', 'Pastor Mark');
  const ruth = await login('ruth@church.org', 'Ruth');
  const call = (cookie: string | null, method: string, url: string, body?: unknown) =>
    cp.app.request(url.startsWith('/') && !url.startsWith('/api') && !url.startsWith('/help') ? `/api/help${url}` : url, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const newCase = async (cookie = ruth) => {
    const code = newCode();
    expect((await call(cookie, 'POST', '/cases', { code, moment: 'broken', source: 'button', situation: 'general', evidence: {}, answers: [] })).status).toBe(201);
    return code;
  };
  return { cp, gh, admin, ruth, call, newCase, tmp };
}

describe('no broken-day page: no /help, no waiting tray, no outages, no office log or card', () => {
  it('serves no help page or its settings, has no outage, ping or office routes, and the Service Worker keeps no help copy', async () => {
    const t = await setup();
    expect((await t.cp.app.request('/help-lite/config.json')).headers.get('content-type') ?? '').not.toContain('json');
    for (const url of ['/outages', '/office-card', '/ping', '/board/people']) expect((await t.call(t.admin, 'GET', url)).status, url).toBe(404);
    const sw = await (await t.cp.app.request('/halley-preview-sw.js')).text();
    expect(sw).not.toMatch(/HELP_CACHE|OFFLINE_URL|help-lite|\/help#|halley-reason/);
    // Kept: every Halley answer echoes the request id and the time
    const status = await t.cp.app.request('/api/help/status', { headers: { 'X-Request-Id': 'b-abc123-7' } });
    expect(status.headers.get('X-Request-Id')).toBe('b-abc123-7');
    expect(Number(status.headers.get('X-Halley-Time'))).toBeGreaterThan(0);
    // A case can no longer say it waited on the device
    expect((await t.call(t.ruth, 'POST', '/cases', { code: newCode(), moment: 'broken', source: 'button', evidence: {}, answers: [], queued: { at: Date.now(), sentAt: Date.now() } })).status).toBe(400);
  });
});

describe('decision 67: voice notes are gone, screenshots stay', () => {
  it('refuses an audio attachment and keeps a screenshot, with no transcript anywhere', async () => {
    const t = await setup();
    const code = await t.newCase();
    const audio = await t.call(t.ruth, 'POST', `/cases/${code}/attachments`, { kind: 'voice', mime: 'audio/webm', data: Buffer.from('ogg').toString('base64'), transcript: 'it broke' });
    expect(audio.status).toBe(400);
    const png = await t.call(t.ruth, 'POST', `/cases/${code}/attachments`, { kind: 'screenshot', mime: 'image/png', data: Buffer.from('png').toString('base64') });
    expect(png.status).toBe(201);
    const { attachment } = (await png.json()) as { attachment: Record<string, unknown> };
    expect(attachment.kind).toBe('screenshot');
    expect('transcript' in attachment).toBe(false);
  });
});

describe('decision 66: no /ask and no numbered email questions', () => {
  it('has no route to answer a question, no table for them, and nothing about them on the case', async () => {
    const t = await setup();
    const code = await t.newCase();
    expect((await t.call(t.ruth, 'POST', '/asks/a1/answer', { choice: 'yes' })).status).toBe(404);
    expect(t.cp.db.prepared("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'help_asks'").get()).toBeUndefined();
    const detail = (await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()) as { case: Record<string, unknown> };
    expect('ask' in detail.case).toBe(false);
  });
});

describe('decision 61: no root-cause grouping', () => {
  it('has no "This is the same as…" route, and no root-cause or duplicate columns', async () => {
    const t = await setup();
    const a = await t.newCase(t.admin);
    const b = await t.newCase(t.admin);
    expect((await t.call(t.admin, 'POST', `/cases/${a}/same-as`, { code: b })).status).toBe(404);
    expect(t.cp.db.tableColumns('help_issues').has('root_key')).toBe(false);
    expect(t.cp.db.tableColumns('help_issues').has('duplicate_of')).toBe(false);
    expect(t.cp.db.tableColumns('help_cases').has('same_as')).toBe(false);
  });
});

describe('decisions 68 and 69: no board route to file for someone; no call sheet, no printed mark', () => {
  it("has no board route to file for someone or look up a person's failures, and no office-card printed route", async () => {
    const t = await setup();
    expect((await t.call(t.admin, 'POST', '/board/new-case', { name: 'Margaret' })).status).toBe(404);
    expect((await t.call(t.admin, 'GET', '/board/person?email=ruth@church.org')).status).toBe(404);
    expect((await t.call(t.admin, 'POST', '/office-card/printed')).status).toBe(404);
    // Nothing lists inbound emails for filing any more (the board's box went; email intake still joins cases by code)
    expect((await t.call(t.admin, 'GET', '/inbound-emails')).status).toBe(404);
  });
});

describe('decision 70: no HLPD1 digest', () => {
  it('Halley has no digest to write or read; an email carries only the code', async () => {
    expect(Object.keys(shared)).not.toEqual(expect.arrayContaining(['encodeHelpDigest']));
    expect('parseHelpDigest' in shared).toBe(false);
    expect('HELP_DIGEST_PREFIX' in shared).toBe(false);
    const { helpEmailSignal } = await import('../src/help/email-intake.js');
    const code = newCode();
    expect(helpEmailSignal('fwd', `HLPD1 ${code} 20261215T0914Z server_unreachable halley_not_answering - phone`)).toEqual({ code });
  });
});

describe('decision 83: no automatically written technical summary', () => {
  it('an issue opens with no technical summary and no AI call, even with Help\'s model there; nothing marks one written', async () => {
    const t = await setup();
    t.cp.help.helpModel = () => ({ provider: 'anthropic' as const, modelId: 'x' });
    const spent = t.cp.help.recordHelpSpend.bind(t.cp.help);
    let calls = 0;
    t.cp.help.recordHelpSpend = (usd: number) => {
      calls++;
      spent(usd);
    };
    const code = await t.newCase();
    await t.cp.help.issues.sendCase(code, 'auto');
    await t.cp.help.issues.drainOutbox(true);
    const issue = [...t.gh.issues.values()].find((i) => i.body.includes(code))!;
    expect(issue.body).not.toMatch(/technical summary|written after recovery/i);
    expect(issue.labels).not.toContain('brief:written-after-recovery');
    expect(calls).toBe(0);
    expect('writeSummary' in t.cp.help.issues).toBe(false);
    expect(t.cp.db.tableColumns('help_issues').has('summary_written')).toBe(false);
    // Decision 83's leftover (fix round 6, migration 28): the after-recovery flag only repeated `brain`
    expect(t.cp.db.tableColumns('help_cases').has('after_recovery')).toBe(false);
  });
});

describe('migration 25', () => {
  it('drops the cut tables, columns and settings from a database made before the cuts', async () => {
    const t = await setup();
    const d = t.cp.db;
    d.db.exec('CREATE TABLE help_asks (id TEXT PRIMARY KEY); CREATE TABLE help_pseudonyms (hash TEXT PRIMARY KEY, n INTEGER)');
    d.db.exec('ALTER TABLE help_issues ADD COLUMN root_key TEXT; CREATE INDEX idx_help_issues_root ON help_issues(root_key)');
    d.db.exec("INSERT INTO settings (key, value) VALUES ('help.listen', '[]')");
    const { MIGRATIONS } = await import('../src/db.js');
    MIGRATIONS.find((m) => m.version === 25)!.up(d);
    expect(d.prepared("SELECT name FROM sqlite_master WHERE name IN ('help_asks', 'help_pseudonyms', 'idx_help_issues_root')").all()).toEqual([]);
    expect(d.tableColumns('help_issues').has('root_key')).toBe(false);
    expect(d.prepared("SELECT key FROM settings WHERE key = 'help.listen'").get()).toBeUndefined();
  });
});

describe('no practice switch, progress steps, fixed message, person to ask, conversation or stuck notes', () => {
  it('has none of their routes, and the case and status say nothing about them', async () => {
    const t = await setup();
    const code = await t.newCase();
    for (const [method, url] of [
      ['GET', '/practice'],
      ['GET', '/practice/now'],
      ['GET', '/practice/real-stop'],
      ['GET', `/cases/${code}/tracker`],
      ['GET', `/cases/${code}/card`],
      ['POST', `/cases/${code}/ask-person`],
      ['POST', `/cases/${code}/messages`],
      ['POST', `/cases/${code}/forward`],
      ['POST', `/cases/${code}/send-to-developer`],
      ['POST', `/cases/${code}/sorted`],
      ['POST', '/board/reply'],
      ['GET', '/health-board'],
      ['POST', '/issues/x/fixed-message/approve'],
      ['GET', '/notes'],
      ['POST', '/notes'],
    ] as const) {
      expect((await t.call(t.admin, method, url, method === 'POST' ? {} : undefined)).status, `${method} ${url}`).toBe(404);
    }
    const detail = ((await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()) as { case: Record<string, unknown> }).case;
    for (const k of ['stage', 'stageLabel', 'practice', 'askedPerson', 'thread', 'changed', 'ending']) expect(k in detail, k).toBe(false);
    const status = (await (await t.call(t.ruth, 'GET', '/status')).json()) as Record<string, unknown>;
    expect('practice' in status).toBe(false);
    expect('contactName' in status).toBe(false);
  });
});
