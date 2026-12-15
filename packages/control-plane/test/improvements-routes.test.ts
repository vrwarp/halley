import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CANARY_CONTROL_FILE,
  ImprovementChangeListSchema,
  ImprovementInboundEmailListSchema,
  ImprovementReviewSchema,
  ImprovementSettingsSchema,
  ImprovementSpendSchema,
  ImprovementsStatusSchema,
  ImprovementReportDetailSchema,
  ImprovementAuditListSchema,
  ReportResponseSchema,
  type ImprovementsLevel,
} from '@halley/shared';
import { deriveDeveloperToken } from '@halley/shared/auth';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';
import { TEXT } from '../src/improvements/orchestrator.js';
import { FakeCodeHost, FakeDeveloper, okReviewer } from './helpers/improvements-fixture.js';

const tmpDirs: string[] = [];
const planes: Array<ReturnType<typeof createControlPlane>> = [];
const SECRET = 'test-secret-improvements-suite';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

afterEach(async () => {
  for (const cp of planes.splice(0)) {
    await cp.improvements?.orchestrator.idle();
    cp.dispose();
    cp.db.close();
  }
  for (const dir of tmpDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

function mockDriver(): WorkspaceDriver {
  return {
    ensureRunning: async () => ({ runnerUrl: 'http://127.0.0.1:49999', astroUrl: 'http://127.0.0.1:49998', astroBase: '/', baseSha: 'abc1234' }),
    stop: async () => {},
    destroy: async () => {},
    duplicateWorkspace: async () => {},
    pushSessionBranch: async () => {},
    fetchIntoSession: async () => {},
  };
}

async function setup(level: ImprovementsLevel) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-improvements-test-'));
  tmpDirs.push(tmp);
  // A local code repository, so nothing reaches for GitHub
  const origin = path.join(tmp, 'code-origin');
  fsSync.mkdirSync(origin);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: origin, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  git('init', '-q', '-b', 'main');
  fsSync.writeFileSync(path.join(origin, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  const developer = new FakeDeveloper();
  const codeHost = new FakeCodeHost();
  const cfg = {
    ...loadConfig(),
    dataDir: tmp,
    buildsDir: path.join(tmp, 'builds'),
    devLoginEnabled: true,
    adminEmails: ['admin@church.org'],
    allowedEmails: [],
    allowedDomains: ['church.org'],
    sessionSecret: SECRET,
    dbBackupIntervalMs: 0,
    improvementsLevel: level,
    devLocalCodeRepo: origin,
    developerDailyCapUsd: 10,
    // Keys for both providers, and an OpenCode Go address nothing answers: the built-in model list
    anthropicApiKey: 'test-anthropic-key',
    opencodeApiKey: 'test-opencode-key',
    opencodeGoBaseUrl: 'http://127.0.0.1:9',
  };
  const cp = createControlPlane(cfg, mockDriver(), undefined, { improvements: { developer, codeHost, reviewer: okReviewer } });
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
  const editor = await login('edith@church.org', 'Edith');
  const carl = await login('carl@volunteers.org', 'Carl');
  const dora = await login('dora@volunteers.org', 'Dora');

  const call = (cookie: string | null, method: string, url: string, body?: unknown) =>
    app.request(`/api/improvements${url}`, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const file = async (cookie: string, extra: Record<string, unknown> = {}) => {
    const res = await call(cookie, 'POST', '/reports', { kind: 'bug', title: 'The save button does nothing', body: 'It just sits there.', ...extra });
    expect(res.status).toBe(201);
    return ReportResponseSchema.parse(await res.json()).report;
  };
  const developerToken = deriveDeveloperToken(SECRET);
  const event = (body: unknown, token: string | null = developerToken) =>
    app.request('/internal/developer/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  /** Sends an event for the developer's current job and waits for everything it set off. */
  const emit = async (body: Record<string, unknown>) => {
    const res = await event({ ...body, jobId: developer.current });
    expect(res.status).toBe(200);
    await cp.improvements!.orchestrator.idle();
  };
  const done = async () => {
    const id = developer.current!;
    const type = developer.jobs.find((j) => j.id === id)!.type;
    developer.current = null;
    expect((await event({ type: 'job_done', jobId: id, jobType: type })).status).toBe(200);
    await cp.improvements!.orchestrator.idle();
  };
  /** Triage, a change, a build: the report's change is live. Returns the change id. */
  const makeLive = async (reportId: string) => {
    await emit({ type: 'triage_result', outcome: 'ready', message: 'I can fix this.' });
    await done();
    const changeId = cp.improvements!.store.getChangeByReport(reportId)!.id;
    await emit({ type: 'change_built', branch: 'halley-fix/1', headSha: 'a'.repeat(40), summary: 'Make the save button work.', files: [{ path: 'packages/web/src/save.ts', status: 'M' }], slowLane: false });
    await emit({ type: 'build_live', buildId: 'build-1', commit: 'c'.repeat(40), changes: [changeId] });
    await done();
    return changeId;
  };
  return { cp, app, tmp, cfg, developer, codeHost, admin, editor, carl, dora, call, file, event, emit, done, makeLive, developerToken };
}

describe('improvements routes: levels', () => {
  it('off: nothing exists', async () => {
    const t = await setup('off');
    expect(t.cp.improvements).toBeNull();
    for (const [method, url] of [
      ['GET', '/status'],
      ['GET', '/reports'],
      ['POST', '/reports'],
      ['GET', '/changes'],
      ['GET', '/settings'],
      ['GET', '/answer/abc'],
    ] as const) {
      expect((await t.call(t.admin, method, url, method === 'POST' ? {} : undefined)).status, url).toBe(404);
    }
    expect((await t.event({ type: 'progress', jobId: 'x', message: 'hi' })).status).toBe(404);
    // No code repository is served (the path falls through to the web app, as any unknown path does)
    const gitRes = await t.app.request('/git/code.git/info/refs?service=git-upload-pack', { headers: { Authorization: `Bearer ${t.developerToken}` } });
    expect(gitRes.headers.get('content-type') ?? '').not.toContain('git');
    expect(fsSync.existsSync(path.join(t.tmp, 'code-mirror'))).toBe(false);
  });

  it('reports: filing and reading only; no developer, no improved version', async () => {
    const t = await setup('reports');
    const status = ImprovementsStatusSchema.parse(await (await t.call(t.carl, 'GET', '/status')).json());
    expect(status).toMatchObject({ level: 'reports', role: 'contributor', side: 'normal', canary: null, developer: null, invitation: null });
    const report = await t.file(t.carl);
    expect(report).toMatchObject({ number: 1, status: 'filed', mine: true });
    expect(t.developer.jobs).toHaveLength(0);
    expect((await t.call(t.carl, 'GET', `/reports/${report.id}`)).status).toBe(200);
    expect((await t.call(t.editor, 'GET', '/audit')).status).toBe(200);
    for (const [method, url, body] of [
      ['GET', '/changes', undefined],
      ['POST', '/side', { side: 'improved' }],
      ['POST', '/pause', { developerPaused: true }],
      ['GET', '/settings', undefined],
      ['GET', '/review', undefined],
      ['POST', '/review/refresh', {}],
      ['GET', '/spend', undefined],
      ['POST', '/canary/restart', {}],
      ['GET', '/snapshots', undefined],
    ] as const) {
      expect((await t.call(t.admin, method, url, body)).status, url).toBe(404);
    }
    expect((await t.event({ type: 'progress', jobId: 'x', message: 'hi' })).status).toBe(404);
    // The admins would have been emailed; with no outbound email that is written down instead
    await t.cp.improvements!.orchestrator.idle();
    expect(t.cp.improvements!.store.listAudit().map((a) => a.action)).toEqual(expect.arrayContaining(['report.filed', 'email.skipped']));
  });
});

describe('improvements routes: who may do what (full)', () => {
  it('needs a sign-in everywhere except the answer link', async () => {
    const t = await setup('full');
    for (const [method, url] of [
      ['GET', '/status'],
      ['GET', '/reports'],
      ['POST', '/reports'],
      ['GET', '/changes'],
      ['POST', '/pause'],
      ['GET', '/settings'],
      ['GET', '/review'],
      ['GET', '/audit'],
      ['POST', '/canary/rollback'],
    ] as const) {
      expect((await t.call(null, method, url, method === 'POST' ? {} : undefined)).status, url).toBe(401);
    }
    expect((await t.call(null, 'GET', '/answer/not-a-token')).status).toBe(404);
  });

  it('reports: people see their own; editors see all and may file for someone else', async () => {
    const t = await setup('full');
    const mine = await t.file(t.carl);
    expect(t.developer.last()).toMatchObject({ type: 'triage', report: { id: mine.id, number: 1 } });
    expect(mine.status).toBe('triage');
    // Another contributor cannot see it, list it, write on it or close it
    expect((await t.call(t.dora, 'GET', `/reports/${mine.id}`)).status).toBe(404);
    expect((await t.call(t.dora, 'POST', `/reports/${mine.id}/messages`, { body: 'me too' })).status).toBe(404);
    expect((await t.call(t.dora, 'POST', `/reports/${mine.id}/close`, {})).status).toBe(404);
    expect(((await (await t.call(t.dora, 'GET', '/reports?scope=all')).json()) as { reports: unknown[] }).reports).toEqual([]);
    expect(((await (await t.call(t.carl, 'GET', '/reports')).json()) as { reports: unknown[] }).reports).toHaveLength(1);
    // Editors: all with scope=all, their own by default
    expect(((await (await t.call(t.editor, 'GET', '/reports')).json()) as { reports: unknown[] }).reports).toEqual([]);
    expect(((await (await t.call(t.editor, 'GET', '/reports?scope=all')).json()) as { reports: unknown[] }).reports).toHaveLength(1);
    expect((await t.call(t.editor, 'GET', `/reports/${mine.id}`)).status).toBe(200);
    // The editor may not say whether someone else's problem is fixed, but may close the report
    expect((await t.call(t.editor, 'POST', `/reports/${mine.id}/feedback`, { fixed: true })).status).toBe(403);

    expect((await t.call(t.carl, 'POST', '/reports', { kind: 'bug', title: 'For a friend', body: 'x', onBehalfOf: 'Mrs Lee' })).status).toBe(403);
    const forLee = await t.file(t.editor, { onBehalfOf: 'Mrs Lee' });
    expect(forLee).toMatchObject({ onBehalfOf: 'Mrs Lee', filedBy: { email: 'edith@church.org' } });

    // Validation at the boundary
    expect((await t.call(t.carl, 'POST', '/reports', { kind: 'wish', title: 'A title', body: 'x' })).status).toBe(400);
    expect((await t.call(t.carl, 'POST', '/reports', { kind: 'bug', title: 'ab', body: 'x' })).status).toBe(400);
    expect((await t.call(t.carl, 'POST', '/reports', { kind: 'bug', title: 'A title', body: 'x', sessionId: 'no-such-draft' })).status).toBe(400);
    expect((await t.call(t.carl, 'POST', `/reports/${mine.id}/messages`, { body: '   ' })).status).toBe(400);

    expect((await t.call(t.editor, 'POST', `/reports/${mine.id}/close`, {})).status).toBe(200);
    expect(t.developer.cancelled).toHaveLength(1);
  });

  it('a screen capture is stored once, shown to those who may see the report, and never to others', async () => {
    const t = await setup('full');
    const upload = (cookie: string, type: string, bytes: Buffer) =>
      t.app.request('/api/improvements/uploads', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': type }, body: new Uint8Array(bytes) });
    expect((await upload(t.carl, 'application/pdf', PNG)).status).toBe(415);
    expect((await upload(t.carl, 'image/jpeg', PNG)).status).toBe(400);
    const res = await upload(t.carl, 'image/png', PNG);
    expect(res.status).toBe(201);
    const { uploadId } = (await res.json()) as { uploadId: string };
    // Someone else's upload cannot be attached
    expect((await t.call(t.dora, 'POST', '/reports', { kind: 'bug', title: 'Mine now', body: 'x', screenCaptureId: uploadId })).status).toBe(400);
    const report = await t.file(t.carl, { screenCaptureId: uploadId });
    const capture = report.attachments.find((a) => a.kind === 'screen_capture')!;
    expect(capture.url).toBe(`/api/improvements/reports/${report.id}/attachments/${capture.id}`);
    const image = await t.app.request(capture.url!, { headers: { Cookie: t.carl } });
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await image.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await t.app.request(capture.url!, { headers: { Cookie: t.dora } })).status).toBe(404);
    expect((await t.app.request(capture.url!, { headers: { Cookie: t.editor } })).status).toBe(200);
    // Attached once
    expect((await t.call(t.carl, 'POST', '/reports', { kind: 'bug', title: 'Again', body: 'x', screenCaptureId: uploadId })).status).toBe(400);
    // Triage is only told there is a capture
    expect(t.developer.last().type).toBe('triage');
    expect(t.developer.last().thread?.[0]?.body).toContain('screen capture');
    expect(t.developer.last().attachments ?? []).toEqual([]);

    // The job that changes the code names it, and the developer fetches it with its token
    await t.emit({ type: 'triage_result', outcome: 'ready', message: 'I can fix this.' });
    await t.done();
    expect(t.developer.last().type).toBe('work');
    expect(t.developer.last().attachments).toEqual([{ id: uploadId, kind: 'screen_capture', mimeType: 'image/png' }]);
    const forDeveloper = (id: string, token: string | null = t.developerToken) =>
      t.app.request(`/internal/developer/attachments/${id}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const fetched = await forDeveloper(uploadId);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await fetched.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await forDeveloper(uploadId, null)).status).toBe(401);
    expect((await forDeveloper(uploadId, 'wrong')).status).toBe(401);
    expect((await forDeveloper('no-such-upload')).status).toBe(404);
    // An upload that belongs to no report is nobody's business
    const loose = (await (await upload(t.dora, 'image/png', PNG)).json()) as { uploadId: string };
    expect((await forDeveloper(loose.uploadId)).status).toBe(404);
  });

  it('a picture the reporter chose from their files is kept as that, and the developer is told', async () => {
    const t = await setup('full');
    const res = await t.app.request('/api/improvements/uploads', { method: 'POST', headers: { Cookie: t.carl, 'Content-Type': 'image/png' }, body: new Uint8Array(PNG) });
    const { uploadId } = (await res.json()) as { uploadId: string };
    expect((await t.call(t.carl, 'POST', '/reports', { kind: 'bug', title: 'A title', body: 'x', screenCaptureId: uploadId, screenCaptureSource: 'photo' })).status).toBe(400);
    const report = await t.file(t.carl, { screenCaptureId: uploadId, screenCaptureSource: 'file' });
    expect(report.body).toBe('It just sits there.');
    expect(report.attachments).toEqual([expect.objectContaining({ kind: 'screen_capture', source: 'file', label: 'Picture chosen by the reporter' })]);
    await t.emit({ type: 'triage_result', outcome: 'ready', message: 'I can fix this.' });
    await t.done();
    const work = t.developer.last();
    expect(work.type).toBe('work');
    expect(work.attachments).toEqual([{ id: uploadId, kind: 'screen_capture', mimeType: 'image/png' }]);
    expect(work.thread?.[0]).toMatchObject({ author: 'system', body: expect.stringContaining('chosen by the reporter from their own files') });

    // A capture taken by Halley says so, and the developer gets no such line
    const t2 = await setup('full');
    const res2 = await t2.app.request('/api/improvements/uploads', { method: 'POST', headers: { Cookie: t2.carl, 'Content-Type': 'image/png' }, body: new Uint8Array(PNG) });
    const captured = await t2.file(t2.carl, { screenCaptureId: ((await res2.json()) as { uploadId: string }).uploadId });
    expect(captured.attachments).toEqual([expect.objectContaining({ source: 'capture', label: 'Screen capture' })]);
    await t2.emit({ type: 'triage_result', outcome: 'ready', message: 'I can fix this.' });
    await t2.done();
    expect(JSON.stringify(t2.developer.last().thread)).not.toContain('from their own files');
  });

  it('editors get a short list of received emails to attach one to a report for someone else', async () => {
    for (const level of ['reports', 'full'] as const) {
      const t = await setup(level);
      const insert = (id: string, from: string, name: string, subject: string, at: string, purged: string | null = null) =>
        t.cp.db
          .prepared(
            'INSERT INTO inbound_emails (id, from_address, from_name, subject, received_at, content_purged_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(id, from, name, subject, at, purged, at, at);
      insert('mail-1', 'ruth@church.example', 'Pastor Ruth', 'Re: Sunday page', '2026-12-01T09:00:00.000Z');
      insert('mail-2', 'someone@example.org', '', 'Older', '2026-11-01T09:00:00.000Z');
      insert('mail-3', 'gone@example.org', 'Gone', 'Removed', '2026-12-02T09:00:00.000Z', '2026-12-03T09:00:00.000Z');
      expect((await t.call(t.carl, 'GET', '/inbound-emails')).status).toBe(403);
      expect((await t.call('', 'GET', '/inbound-emails')).status).toBe(401);
      const list = ImprovementInboundEmailListSchema.parse(await (await t.call(t.editor, 'GET', '/inbound-emails')).json());
      // Newest first, the sender's name when there is one, nothing of an email whose content was removed
      expect(list.emails).toEqual([
        { id: 'mail-1', from: 'Pastor Ruth', subject: 'Re: Sunday page', receivedAt: '2026-12-01T09:00:00.000Z' },
        { id: 'mail-2', from: 'someone@example.org', subject: 'Older', receivedAt: '2026-11-01T09:00:00.000Z' },
      ]);
      // The editor files for the sender with the email attached; a contributor cannot
      const filed = await t.file(t.editor, { onBehalfOf: 'Pastor Ruth', inboundEmailId: 'mail-1' });
      expect(filed.attachments).toEqual([expect.objectContaining({ kind: 'email', label: 'Re: Sunday page', ref: 'mail-1' })]);
      expect((await t.call(t.carl, 'POST', '/reports', { kind: 'bug', title: 'A title', body: 'x', inboundEmailId: 'mail-1' })).status).toBe(403);
    }
  });

  it('the developer events endpoint takes only the developer, and only events of known jobs', async () => {
    const t = await setup('full');
    await t.file(t.carl);
    const jobId = t.developer.current!;
    expect((await t.event({ type: 'progress', jobId, message: 'hi' }, null)).status).toBe(401);
    expect((await t.event({ type: 'progress', jobId, message: 'hi' }, 'wrong')).status).toBe(401);
    expect((await t.event({ type: 'progress', jobId: 'unknown', message: 'hi' })).status).toBe(404);
    expect((await t.event({ type: 'no_such_event', jobId })).status).toBe(400);
    expect((await t.event({ type: 'progress', jobId, message: 'Reading the report' })).status).toBe(200);
    const mine = (await (await t.call(t.carl, 'GET', '/reports')).json()) as { reports: Array<{ progress: string | null }> };
    expect(mine.reports[0]!.progress).toBe('Reading the report');
    // A signed-in person is not the developer
    const asUser = await t.app.request('/internal/developer/events', {
      method: 'POST',
      headers: { Cookie: t.admin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'progress', jobId, message: 'hi' }),
    });
    expect(asUser.status).toBe(401);
  });

  it('the code repository is served to the developer only', async () => {
    const t = await setup('full');
    const url = '/git/code.git/info/refs?service=git-upload-pack';
    expect((await t.app.request(url)).status).toBe(401);
    expect((await t.app.request(url, { headers: { Authorization: 'Bearer nope' } })).status).toBe(401);
    expect((await t.app.request(url, { headers: { Cookie: t.admin } })).status).toBe(401);
    const res = await t.app.request(url, { headers: { Authorization: `Bearer ${t.developerToken}` } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('refs/heads/main');
  });

  it('lists every change for editors and admins, and only what is on the improved version for everyone else', async () => {
    const t = await setup('full');
    const report = await t.file(t.carl);
    await t.makeLive(report.id);
    // Every change, also the ones that are not on the improved version: editors and admins only
    expect((await t.call(t.dora, 'GET', '/changes?scope=all')).status).toBe(403);
    const second = await t.file(t.dora, { title: 'The list jumps when I scroll' });
    await t.done(); // the checks of the first change, which the developer was on
    await t.emit({ type: 'triage_result', outcome: 'ready', message: 'I can fix this.' });
    await t.done();
    await t.emit({
      type: 'change_built',
      branch: 'halley-fix/2',
      headSha: 'b'.repeat(40),
      summary: 'Keep the list still.',
      files: [{ path: 'packages/control-plane/src/x.ts', status: 'M' }],
      slowLane: false,
      blocked: { rule: 'control_plane', paths: ['packages/control-plane/src/x.ts'] },
    });
    await t.done();
    const everything = ImprovementChangeListSchema.parse(await (await t.call(t.editor, 'GET', '/changes?scope=all')).json());
    expect(everything.changes.map((c) => [c.reportNumber, c.state])).toEqual([
      [second.number, 'blocked'],
      [1, 'checking'],
    ]);
    // The ordinary list is unchanged by it, for an editor too
    expect(ImprovementChangeListSchema.parse(await (await t.call(t.editor, 'GET', '/changes')).json()).changes.map((c) => c.reportNumber)).toEqual([1]);
    expect(ImprovementChangeListSchema.parse(await (await t.call(t.dora, 'GET', '/changes')).json()).changes.map((c) => c.reportNumber)).toEqual([1]);
  });

  it('from a report to a live change: invitation, the changes list, turning it off and on, rework', async () => {
    const t = await setup('full');
    const report = await t.file(t.carl);
    const changeId = await t.makeLive(report.id);

    const status = ImprovementsStatusSchema.parse(await (await t.call(t.carl, 'GET', '/status')).json());
    expect(status).toMatchObject({ level: 'full', side: 'normal', unseenChanges: 1, invitation: { reportId: report.id, changeId, summary: 'Make the save button work.' } });
    expect(status.developer?.state).toBe('working');
    // Dora did not ask for it: no invitation, but the change is on her list as new
    const doraStatus = ImprovementsStatusSchema.parse(await (await t.call(t.dora, 'GET', '/status')).json());
    expect(doraStatus).toMatchObject({ invitation: null, unseenChanges: 1 });
    expect((await t.call(t.dora, 'POST', `/invitations/${status.invitation!.id}/respond`, { accept: true })).status).toBe(404);
    expect(await (await t.call(t.carl, 'POST', `/invitations/${status.invitation!.id}/respond`, { accept: true })).json()).toEqual({ side: 'improved' });
    const after = ImprovementsStatusSchema.parse(await (await t.call(t.carl, 'GET', '/status')).json());
    expect(after).toMatchObject({ side: 'improved', invitation: null });
    expect(await (await t.call(t.carl, 'POST', '/side', { side: 'normal' })).json()).toEqual({ side: 'normal' });
    expect((await t.call(t.carl, 'POST', '/side', { side: 'sideways' })).status).toBe(400);

    const list = ImprovementChangeListSchema.parse(await (await t.call(t.dora, 'GET', '/changes')).json());
    expect(list.changes).toHaveLength(1);
    expect(list.changes[0]).toMatchObject({ id: changeId, reportNumber: 1, enabled: true, askedBy: { email: 'carl@volunteers.org' } });
    expect((await t.call(t.dora, 'POST', '/changes/seen', {})).status).toBe(200);
    expect(ImprovementsStatusSchema.parse(await (await t.call(t.dora, 'GET', '/status')).json()).unseenChanges).toBe(0);

    // Anyone may turn a change off; it is logged with their name. Only editors turn it back on.
    const off = await t.call(t.dora, 'POST', `/changes/${changeId}/off`, {});
    expect(off.status).toBe(200);
    expect(((await off.json()) as { change: { enabled: boolean; disabledBy: { name: string } | null } }).change).toMatchObject({ enabled: false, disabledBy: { name: 'Dora' } });
    expect((await t.call(t.dora, 'POST', `/changes/${changeId}/on`, {})).status).toBe(403);
    expect((await t.call(t.dora, 'POST', `/changes/${changeId}/rework`, { note: 'x' })).status).toBe(403);
    expect((await t.call(t.editor, 'POST', `/changes/${changeId}/on`, {})).status).toBe(200);
    expect((await t.call(t.editor, 'POST', '/changes/nope/on', {})).status).toBe(404);
    const audit = (await (await t.call(t.editor, 'GET', '/audit')).json()) as { rows: Array<{ action: string; summary: string }> };
    expect(audit.rows.find((r) => r.action === 'change.off')?.summary).toBe('Dora turned the change for Report 1 off.');
    expect((await t.call(t.dora, 'GET', '/audit')).status).toBe(403);

    const rework = await t.call(t.editor, 'POST', `/changes/${changeId}/rework`, { note: 'Please also save on Enter.' });
    expect(rework.status).toBe(200);
    expect(((await rework.json()) as { change: { state: string } }).change.state).toBe('reworking');
    expect((await t.call(t.editor, 'POST', `/changes/${changeId}/rework`, {})).status).toBe(400);

    // The reporter says it is fixed
    const fb = await t.call(t.carl, 'POST', `/reports/${report.id}/feedback`, { fixed: true });
    expect(ReportResponseSchema.parse(await fb.json()).report.feedback).toBe('fixed');

    // Review and spend: editors and admins
    expect((await t.call(t.carl, 'GET', '/review')).status).toBe(403);
    expect((await t.call(t.carl, 'GET', '/spend')).status).toBe(403);
    // Looking at GitHub now (instead of at the next five-minute pass) is for editors too
    expect((await t.call(t.carl, 'POST', '/review/refresh', {})).status).toBe(403);
    const refreshed = await t.call(t.editor, 'POST', '/review/refresh', {});
    expect(refreshed.status).toBe(200);
    ImprovementReviewSchema.parse(await refreshed.json());
    const review = ImprovementReviewSchema.parse(await (await t.call(t.editor, 'GET', '/review')).json());
    expect(review.groups.flatMap((g) => g.items.map((i) => i.reportNumber))).toEqual([1]);
    expect(review.groups[0]!.items[0]).toMatchObject({ prNumber: null, paths: ['packages/web/src/save.ts'], state: 'reworking' });
    const spend = ImprovementSpendSchema.parse(await (await t.call(t.editor, 'GET', '/spend?month=nonsense')).json());
    expect(spend.dailyCapUsd).toBe(10);
    // Upstream: admins only, and there is no main repository here
    expect((await t.call(t.editor, 'POST', `/changes/${changeId}/offer-upstream`, {})).status).toBe(403);
    expect((await t.call(t.admin, 'POST', `/changes/${changeId}/offer-upstream`, {})).status).toBe(409);
  });

  it('a question meant for the editors is not put to the reporter', async () => {
    const t = await setup('full');
    const first = await t.file(t.dora);
    await t.makeLive(first.id);
    const report = await t.file(t.carl);
    // (the full checks of the first change are in line before the new report is looked at)
    while (t.developer.jobs.find((j) => j.id === t.developer.current)?.type !== 'triage') await t.done();
    await t.emit({ type: 'triage_result', outcome: 'contradicts', message: 'This undoes report 1.', duplicateOf: first.id });
    await t.done();
    expect(t.cp.improvements!.store.getReport(report.id)).toMatchObject({ status: 'question', question_audience: 'editors' });
    const seenBy = async (cookie: string) => ((await (await t.call(cookie, 'GET', `/reports/${report.id}`)).json()) as { report: { waitingForAnswer: boolean } }).report;
    expect((await seenBy(t.carl)).waitingForAnswer).toBe(false);
    expect((await seenBy(t.editor)).waitingForAnswer).toBe(true);
  });

  it('a question can be answered once from the emailed link, without signing in', async () => {
    const t = await setup('full');
    const report = await t.file(t.carl);
    await t.emit({ type: 'triage_result', outcome: 'cannot_reproduce', message: 'Which page were you on?' });
    await t.done();
    expect(ImprovementsStatusSchema.parse(await (await t.call(t.carl, 'GET', '/status')).json()).openQuestions).toBe(1);
    expect(ImprovementsStatusSchema.parse(await (await t.call(t.dora, 'GET', '/status')).json()).openQuestions).toBe(0);
    const token = t.cp.improvements!.store.createAnswerToken(report.id, 'carl@volunteers.org', 60_000);
    expect(await (await t.call(null, 'GET', `/answer/${token}`)).json()).toEqual({ reportNumber: 1, reportTitle: 'The save button does nothing', question: 'Which page were you on?', open: true });
    expect((await t.call(null, 'POST', `/answer/${token}`, { body: '' })).status).toBe(400);
    expect((await t.call(null, 'POST', `/answer/${token}`, { body: 'The events page.' })).status).toBe(200);
    await t.cp.improvements!.orchestrator.idle();
    expect(t.developer.last().thread?.at(-1)).toMatchObject({ author: 'user:carl@volunteers.org', kind: 'answer', body: 'The events page.' });
    expect((await t.call(null, 'POST', `/answer/${token}`, { body: 'Again.' })).status).toBe(410);
    expect(((await (await t.call(null, 'GET', `/answer/${token}`)).json()) as { open: boolean }).open).toBe(false);
  });

  it('the development seam moves the time forward: an unanswered question is then worked on as a best guess', async () => {
    const t = await setup('full');
    const report = await t.file(t.carl);
    await t.emit({ type: 'triage_result', outcome: 'cannot_reproduce', message: 'Which button do you mean?' });
    await t.done();
    expect(t.cp.improvements!.store.getReport(report.id)!.status).toBe('question');
    // Admins only, and only a sensible amount
    expect((await t.call(t.editor, 'POST', '/dev/advance-time', { hours: 24 })).status).toBe(403);
    expect((await t.call(t.admin, 'POST', '/dev/advance-time', { hours: -1 })).status).toBe(400);
    const before = Date.now();
    const res = await t.call(t.admin, 'POST', '/dev/advance-time', { hours: 24 * 8 });
    expect(res.status).toBe(200);
    expect(Date.parse(((await res.json()) as { now: string }).now)).toBeGreaterThanOrEqual(before + 8 * 24 * 60 * 60_000);
    await t.cp.improvements!.orchestrator.idle();
    const after = t.cp.improvements!.store.getReport(report.id)!;
    expect(after.best_guess).toBe(1);
    expect(t.developer.last().type).toBe('work');
  });

  it('the development seam does not exist without the development sign-in', async () => {
    const t = await setup('full');
    // With it, the route is there and asks for a sign-in
    expect((await t.call(null, 'POST', '/dev/advance-time', { hours: 1 })).status).toBe(401);
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-improvements-test-'));
    tmpDirs.push(dataDir);
    const production = createControlPlane({ ...t.cfg, dataDir, buildsDir: path.join(dataDir, 'builds'), devLoginEnabled: false }, mockDriver(), undefined, {
      improvements: { developer: new FakeDeveloper(), codeHost: new FakeCodeHost(), reviewer: okReviewer },
    });
    planes.push(production);
    const res = await production.app.request('/api/improvements/dev/advance-time', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"hours":1}' });
    expect(res.status).toBe(404);
    await expect(production.improvements!.advanceTimeForTesting(1000)).rejects.toThrow('development seam');
  });

  it('pause is for editors, settings and the improved version are for admins', async () => {
    const t = await setup('full');
    expect((await t.call(t.carl, 'POST', '/pause', { developerPaused: true })).status).toBe(403);
    const paused = await t.call(t.editor, 'POST', '/pause', { developerPaused: true, pausedUntil: '2031-02-03' });
    expect(await paused.json()).toEqual({ developerPaused: true, pausedUntil: '2031-02-03T00:00:00.000Z' });
    expect((await t.call(t.editor, 'POST', '/pause', { pausedUntil: 'someday' })).status).toBe(400);
    await t.file(t.carl);
    expect(t.developer.jobs).toHaveLength(0);
    expect(ImprovementsStatusSchema.parse(await (await t.call(t.carl, 'GET', '/status')).json()).developer).toMatchObject({ state: 'paused', queued: 1 });
    await t.call(t.editor, 'POST', '/pause', { developerPaused: false, pausedUntil: null });
    await t.cp.improvements!.orchestrator.idle();
    expect(t.developer.jobs).toHaveLength(1);

    for (const who of [t.carl, t.editor]) {
      expect((await t.call(who, 'GET', '/settings')).status).toBe(403);
      expect((await t.call(who, 'PUT', '/settings', { dailyCapUsd: 99 })).status).toBe(403);
      expect((await t.call(who, 'POST', '/canary/restart', {})).status).toBe(403);
      expect((await t.call(who, 'POST', '/canary/rollback', {})).status).toBe(403);
      expect((await t.call(who, 'POST', '/canary/everyone-normal', {})).status).toBe(403);
      expect((await t.call(who, 'GET', '/snapshots')).status).toBe(403);
      expect((await t.call(who, 'POST', '/snapshots/b1/restore', { sessionId: 'x' })).status).toBe(403);
    }
    const settings = ImprovementSettingsSchema.parse(await (await t.call(t.admin, 'GET', '/settings')).json());
    expect(settings).toMatchObject({ dailyCapUsd: 10, dailyCapDefaultUsd: 10, developerPaused: false, workingHours: null });
    const put = await t.call(t.admin, 'PUT', '/settings', {
      dailyCapUsd: 3,
      workingHours: { start: '20:00', end: '06:00', timeZone: 'America/Los_Angeles' },
      subscriptionShare: 0.25,
      questionTimeoutDays: 3,
      questionTimeoutAction: 'close',
    });
    expect(ImprovementSettingsSchema.parse(await put.json())).toMatchObject({
      dailyCapUsd: 3,
      workingHours: { start: '20:00', end: '06:00', timeZone: 'America/Los_Angeles' },
      subscriptionShare: 0.25,
      questionTimeoutDays: 3,
      questionTimeoutAction: 'close',
    });
    expect((await t.call(t.admin, 'PUT', '/settings', { workingHours: { start: '20:00', end: '06:00', timeZone: 'Mars/Olympus' } })).status).toBe(400);
    expect((await t.call(t.admin, 'PUT', '/settings', { subscriptionShare: 2 })).status).toBe(400);
    expect(ImprovementSettingsSchema.parse(await (await t.call(t.admin, 'PUT', '/settings', { dailyCapUsd: null, workingHours: null })).json())).toMatchObject({ dailyCapUsd: 10, workingHours: null });

    // The developer's models: the install's default until an admin chooses one in Halley
    const developerDefault = settings.models.developer;
    expect(developerDefault).toMatchObject({ ref: 'opencode-go/glm-5.3', defaultRef: 'opencode-go/glm-5.3', chosen: false, problem: null });
    expect(settings.availableModels.map((m) => m.ref)).toContain('opencode-go/glm-5.3');
    const claude = settings.availableModels.find((m) => m.ref.startsWith('anthropic/'))!.ref;
    const unknown = await t.call(t.admin, 'PUT', '/settings', { developerModel: 'opencode-go/no-such-model' });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: string }).error).toBe('Developer model: opencode-go/no-such-model is not in the list of models Halley can use.');
    const chosen = ImprovementSettingsSchema.parse(await (await t.call(t.admin, 'PUT', '/settings', { developerModel: claude, reviewModel: 'opencode-go/glm-5.3' })).json());
    expect(chosen.models.developer).toMatchObject({ ref: claude, defaultRef: 'opencode-go/glm-5.3', chosen: true, problem: null });
    expect(chosen.models.review).toMatchObject({ ref: 'opencode-go/glm-5.3', chosen: true });
    // Jobs and the model proxy follow the choice at once
    expect(t.cp.improvements!.jobModels()).toMatchObject({ developer: claude.slice('anthropic/'.length), review: 'opencode-go/glm-5.3' });
    expect(t.cp.improvements!.allowedDeveloperModels()).toContain(claude.slice('anthropic/'.length));
    const back = ImprovementSettingsSchema.parse(await (await t.call(t.admin, 'PUT', '/settings', { developerModel: null, reviewModel: null })).json());
    expect(back.models.developer).toMatchObject({ ref: 'opencode-go/glm-5.3', chosen: false });
    expect(back.models.review.chosen).toBe(false);

    // Restart and rollback are requests to the launcher, written where it looks
    expect((await t.call(t.admin, 'POST', '/canary/restart', {})).status).toBe(200);
    const control = JSON.parse(await fs.readFile(path.join(t.cfg.buildsDir, CANARY_CONTROL_FILE), 'utf8')) as { action: string; nonce: string };
    expect(control.action).toBe('restart');
    expect((await t.call(t.admin, 'POST', '/canary/rollback', {})).status).toBe(200);
    expect(JSON.parse(await fs.readFile(path.join(t.cfg.buildsDir, CANARY_CONTROL_FILE), 'utf8'))).toMatchObject({ action: 'rollback' });
    await t.call(t.carl, 'POST', '/side', { side: 'improved' });
    expect(await (await t.call(t.admin, 'POST', '/canary/everyone-normal', {})).json()).toEqual({ ok: true, moved: 1 });
    expect(ImprovementsStatusSchema.parse(await (await t.call(t.carl, 'GET', '/status')).json()).side).toBe('normal');
    const audit = (await (await t.call(t.admin, 'GET', '/audit')).json()) as { rows: Array<{ action: string }> };
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['pause', 'resume', 'pause_until', 'settings', 'canary.restart', 'canary.rollback', 'canary.everyone_normal']));
    expect((await t.call(t.admin, 'POST', '/snapshots/b1/restore', { sessionId: 'no-such-draft' })).status).toBe(404);
  });

  it('an admin switches improvements off: no work, nobody on the improved version, announcements wait until it is on again', async () => {
    const t = await setup('full');
    const report = await t.file(t.carl);
    await t.call(t.carl, 'POST', '/side', { side: 'improved' });
    for (const who of [t.carl, t.editor]) expect((await t.call(who, 'POST', '/switch', { off: true })).status).toBe(403);
    expect((await t.call(t.admin, 'POST', '/switch', {})).status).toBe(400);

    // The developer finished triage and built the change when the admin switched off
    await t.emit({ type: 'triage_result', outcome: 'ready', message: 'I can fix this.' });
    await t.done();
    const changeId = t.cp.improvements!.store.getChangeByReport(report.id)!.id;
    await t.emit({ type: 'change_built', branch: 'halley-fix/1', headSha: 'a'.repeat(40), summary: 'Make the save button work.', files: [{ path: 'packages/web/src/save.ts', status: 'M' }], slowLane: false });
    const off = await t.call(t.admin, 'POST', '/switch', { off: true });
    expect(off.status).toBe(200);
    expect(await off.json()).toMatchObject({ switchedOff: { byName: 'Pastor Mark', draftsLeft: 0 } });
    // The job in progress finishes; nothing more is sent, and nobody is invited
    await t.emit({ type: 'build_live', buildId: 'build-1', commit: 'c'.repeat(40), changes: [changeId] });
    await t.done();
    const jobsWhileOff = t.developer.jobs.length;
    await t.file(t.dora);
    expect(t.developer.jobs).toHaveLength(jobsWhileOff);
    const carl = ImprovementsStatusSchema.parse(await (await t.call(t.carl, 'GET', '/status')).json());
    expect(carl).toMatchObject({ side: 'normal', invitation: null, switchedOff: { byName: 'Pastor Mark' } });
    expect(carl.developer).toMatchObject({ state: 'paused', message: 'Improvements are switched off.' });
    expect(t.cp.improvements!.store.pendingInvitation('carl@volunteers.org')).toBeNull();
    // Nobody can go to the improved version meanwhile
    const side = await t.call(t.carl, 'POST', '/side', { side: 'improved' });
    expect(side.status).toBe(409);
    expect(((await side.json()) as { error: string }).error).toMatch(/switched off/);
    expect(await (await t.call(t.carl, 'POST', '/side', { side: 'normal' })).json()).toEqual({ side: 'normal' });
    // Reports are still taken
    expect((await t.call(t.carl, 'GET', `/reports/${report.id}`)).status).toBe(200);
    // Switching off twice changes nothing
    expect((await t.call(t.admin, 'POST', '/switch', { off: true })).status).toBe(200);

    const on = await t.call(t.admin, 'POST', '/switch', { off: false });
    expect(await on.json()).toEqual({ switchedOff: null });
    await t.cp.improvements!.orchestrator.idle();
    const after = ImprovementsStatusSchema.parse(await (await t.call(t.carl, 'GET', '/status')).json());
    expect(after).toMatchObject({ switchedOff: null, invitation: { reportId: report.id, changeId } });
    // The report filed while it was off is now sent to the developer
    expect(t.developer.jobs.length).toBeGreaterThan(jobsWhileOff);
    const audit = (await (await t.call(t.admin, 'GET', '/audit')).json()) as { rows: Array<{ action: string; summary: string }> };
    expect(audit.rows.find((r) => r.action === 'switch.off')?.summary).toBe(
      'Pastor Mark switched improvements off. 1 person was set to the normal version; 0 drafts are being moved back.',
    );
    expect(audit.rows.filter((r) => r.action === 'switch.off')).toHaveLength(1);
    expect(audit.rows.find((r) => r.action === 'switch.on')?.summary).toBe('Pastor Mark switched improvements on again.');
  });

  it('switched off, the drafts on the improved version are moved back; the ones that cannot go yet are tried again', async () => {
    const t = await setup('full');
    const carl = t.cp.db.getUserByEmail('carl@volunteers.org')!;
    const draft = (id: string, extra: { side?: 'improved' | 'normal'; kind?: 'edit' | 'browse' } = {}) =>
      t.cp.db.createSession({
        id,
        title: id,
        slug: id,
        ownerUserId: carl.id,
        repo: 'church/site',
        baseBranch: 'main',
        workingBranch: `halley/${id}`,
        volumeName: id,
        workspaceTokenHash: 'x',
        side: extra.side ?? 'improved',
        kind: extra.kind,
      });
    draft('busy');
    draft('ready');
    draft('already-normal', { side: 'normal' });
    draft('chat', { kind: 'browse' });
    // The routing driver is not part of this test: stand in for the moves
    const moves = t.cp.moves!;
    Object.defineProperty(moves, 'enabled', { get: () => true });
    let busy = true;
    const moveToNormal = vi.fn(async (s: { id: string }, reason?: string) => {
      expect(reason).toBe('switched_off');
      if (s.id === 'busy' && busy) {
        const { MoveError } = await import('../src/moves.js');
        throw new MoveError('Halley is still working on this draft.', 409);
      }
      t.cp.db.transitionSession(s.id, { patch: { side: 'normal' } });
      return t.cp.db.getSession(s.id)!;
    });
    moves.moveToNormal = moveToNormal as unknown as typeof moves.moveToNormal;

    expect(t.cp.improvements!.switchedOff()).toBeNull();
    // Switching off starts moving the drafts at once (the answer does not wait for the moves)
    expect((await t.call(t.admin, 'POST', '/switch', { off: true })).status).toBe(200);
    await t.cp.improvements!.sweepSwitchedOff();
    expect([...new Set(moveToNormal.mock.calls.map((c) => (c[0] as { id: string }).id))].sort()).toEqual(['busy', 'ready']);
    expect(t.cp.db.getSession('ready')!.side).toBe('normal');
    expect(ImprovementsStatusSchema.parse(await (await t.call(t.carl, 'GET', '/status')).json()).switchedOff?.draftsLeft).toBe(1);

    // The next minute's pass moves the one that was busy
    busy = false;
    await t.cp.improvements!.tick();
    expect(t.cp.db.getSession('busy')!.side).toBe('normal');
    expect(ImprovementsStatusSchema.parse(await (await t.call(t.carl, 'GET', '/status')).json()).switchedOff?.draftsLeft).toBe(0);
    expect(t.cp.db.getSession('chat')!.side).toBe('improved');
    // Once on again, nothing is moved any more
    await t.call(t.admin, 'POST', '/switch', { off: false });
    draft('later');
    moveToNormal.mockClear();
    await t.cp.improvements!.tick();
    expect(moveToNormal).not.toHaveBeenCalled();
  });

  it('a report the developer gave up on: the cause for editors and admins only, and they can try it again', async () => {
    const t = await setup('full');
    const report = await t.file(t.carl);
    const cause = 'Error: Model "opencode-go/glm-5.3" is not in the model catalog.';
    // The developer fails its job twice, sending the technical cause along
    for (let attempt = 0; attempt < 2; attempt++) {
      const jobId = t.developer.current;
      t.developer.current = null;
      expect((await t.event({ type: 'job_failed', jobId, message: 'Something went wrong while working on this. It will be tried again.', detail: cause })).status).toBe(200);
      await t.cp.improvements!.orchestrator.idle();
    }
    const detail = async (who: string) => ImprovementReportDetailSchema.parse(((await (await t.call(who, 'GET', `/reports/${report.id}`)).json()) as { report: unknown }).report);
    const asEditor = await detail(t.editor);
    expect(asEditor.status).toBe('needs_maintainer');
    expect(asEditor.lastProblem?.detail).toBe(cause);
    expect(asEditor.canRetry).toBe(true);
    // The reporter sees the plain sentences only
    const asReporter = await detail(t.carl);
    expect(asReporter.lastProblem).toBeUndefined();
    expect(asReporter.canRetry).toBeUndefined();
    expect(JSON.stringify(asReporter)).not.toContain('model catalog');
    // The activity log carries the cause too
    const audit = ImprovementAuditListSchema.parse(await (await t.call(t.admin, 'GET', '/audit')).json());
    expect(audit.rows.find((r) => r.action === 'job.gave_up')?.technical).toBe(cause);

    expect((await t.call(t.carl, 'POST', `/reports/${report.id}/retry`, {})).status).toBe(403);
    const retried = await t.call(t.editor, 'POST', `/reports/${report.id}/retry`, {});
    expect(retried.status).toBe(200);
    const after = ImprovementReportDetailSchema.parse(((await retried.json()) as { report: unknown }).report);
    expect(after.status).toBe('triage');
    expect(after.canRetry).toBe(false);
    expect(after.thread.map((m) => m.body)).toContain('Edith asked the developer to try this again.');
    expect(t.developer.jobs.at(-1)).toMatchObject({ type: 'triage', report: { id: report.id } });
    // Once it is back in the queue there is nothing to try again
    const twice = await t.call(t.editor, 'POST', `/reports/${report.id}/retry`, {});
    expect(twice.status).toBe(409);
    expect(((await twice.json()) as { error: string }).error).toBe('Only a report the developer could not finish can be tried again.');
  });

  it('an admin downloads the recent log lines of the control plane and the developer', async () => {
    const t = await setup('full');
    t.developer.logLines = ['{"level":"error","svc":"developer","msg":"jobs: failed unexpectedly"}'];
    const download = (cookie: string) => t.app.request('/api/admin/logs', { headers: { Cookie: cookie } });
    expect((await download(t.editor)).status).toBe(403);
    expect((await download(t.carl)).status).toBe(403);
    const res = await download(t.admin);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="halley-logs-[0-9-]+\.txt"$/);
    const text = await res.text();
    expect(text).toContain('Keys and tokens are blanked');
    expect(text).toContain('=== control plane ===');
    expect(text).toContain('=== developer ===\n{"level":"error","svc":"developer","msg":"jobs: failed unexpectedly"}');
    // A developer that does not answer is said so, not left out
    t.developer.reachable = false;
    expect(await (await download(t.admin)).text()).toContain('=== developer ===\n(the developer did not answer)');
  });

  it('a developer model that cannot be used is named on the overview for editors and admins, not for contributors', async () => {
    const t = await setup('full');
    const statusOf = async (who: string) => ImprovementsStatusSchema.parse(await (await t.call(who, 'GET', '/status')).json());
    expect((await statusOf(t.admin)).developer!.modelProblems).toEqual([]);
    // A model that is no longer offered (as the default "opencode-go/glm-5.3" was before text-only models were kept)
    t.cp.improvements!.store.updateSettings({ developerModel: 'opencode-go/gone-model' });
    const problems = ['The developer’s model: opencode-go/gone-model is not in the list of models Halley can use.'];
    expect((await statusOf(t.admin)).developer!.modelProblems).toEqual(problems);
    expect((await statusOf(t.editor)).developer!.modelProblems).toEqual(problems);
    expect((await statusOf(t.carl)).developer!.modelProblems).toBeUndefined();
  });

  it('a held report reads "We will pick this up tomorrow morning."', async () => {
    const t = await setup('full');
    t.cp.improvements!.store.recordSpend({ reportId: null, purpose: 'developer', provider: 'anthropic', model: 'm', costUsd: 10, inputTokens: 0, outputTokens: 0 });
    const report = await t.file(t.carl);
    const detail = ReportResponseSchema.parse(await (await t.call(t.carl, 'GET', `/reports/${report.id}`)).json()).report;
    expect(detail.thread.map((m) => m.body)).toContain(TEXT.tomorrow);
    expect(JSON.stringify(detail)).not.toMatch(/budget|withdrawn|failed checks/i);
    expect(t.developer.jobs).toHaveLength(0);
  });
});
