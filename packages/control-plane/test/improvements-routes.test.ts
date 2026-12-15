import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ImprovementAuditListSchema,
  ImprovementInboundEmailListSchema,
  ImprovementsStatusSchema,
  ReportResponseSchema,
  type ImprovementsLevel,
} from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';

const tmpDirs: string[] = [];
const planes: Array<ReturnType<typeof createControlPlane>> = [];
const SECRET = 'test-secret-improvements-suite';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

afterEach(async () => {
  for (const cp of planes.splice(0)) {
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
  const cfg = {
    ...loadConfig(),
    dataDir: tmp,
    devLoginEnabled: true,
    adminEmails: ['admin@church.org'],
    allowedEmails: [],
    allowedDomains: ['church.org'],
    sessionSecret: SECRET,
    dbBackupIntervalMs: 0,
    improvementsLevel: level,
  };
  const cp = createControlPlane(cfg, mockDriver());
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
  return { cp, app, tmp, cfg, admin, editor, carl, dora, call, file };
}

describe('improvements routes: levels', () => {
  it('off: nothing exists', async () => {
    const t = await setup('off');
    expect(t.cp.improvements).toBeNull();
    for (const [method, url] of [
      ['GET', '/status'],
      ['GET', '/reports'],
      ['POST', '/reports'],
      ['GET', '/audit'],
    ] as const) {
      expect((await t.call(t.admin, method, url, method === 'POST' ? {} : undefined)).status, url).toBe(404);
    }
  });

  it('reports: filing, reading, the thread and the activity log; nothing of the removed developer or improved version', async () => {
    const t = await setup('reports');
    const status = ImprovementsStatusSchema.parse(await (await t.call(t.carl, 'GET', '/status')).json());
    expect(status).toEqual({ level: 'reports', role: 'contributor' });
    expect(ImprovementsStatusSchema.parse(await (await t.call(t.editor, 'GET', '/status')).json()).role).toBe('editor');
    expect(ImprovementsStatusSchema.parse(await (await t.call(t.admin, 'GET', '/status')).json()).role).toBe('admin');
    const report = await t.file(t.carl);
    expect(report).toMatchObject({ number: 1, status: 'filed', statusLabel: 'Received', mine: true, thread: [] });
    expect((await t.call(t.carl, 'GET', `/reports/${report.id}`)).status).toBe(200);
    for (const [method, url, body] of [
      ['GET', '/changes', undefined],
      ['POST', '/side', { side: 'improved' }],
      ['POST', '/pause', { developerPaused: true }],
      ['GET', '/settings', undefined],
      ['GET', '/review', undefined],
      ['GET', '/spend', undefined],
      ['POST', '/switch', { off: true }],
      ['POST', '/canary/restart', {}],
      ['GET', '/snapshots', undefined],
      ['GET', '/answer/abc', undefined],
      ['POST', `/reports/${report.id}/feedback`, { fixed: true }],
      ['POST', `/reports/${report.id}/retry`, {}],
    ] as const) {
      expect((await t.call(t.admin, method, url, body)).status, url).toBe(404);
    }
    for (const [method, url] of [
      ['POST', '/internal/developer/events'],
      ['GET', '/internal/developer/attachments/x'],
      ['POST', '/api/sessions/x/move'],
    ] as const) {
      expect((await t.app.request(url, { method, headers: { Cookie: t.admin } })).status, url).toBe(404);
    }
    // The admins would have been emailed; with no outbound email that is written down instead
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(t.cp.improvements!.store.listAudit().map((a) => a.action)).toEqual(expect.arrayContaining(['report.filed', 'email.skipped']));
  });
});

describe('improvements routes: who may do what', () => {
  it('needs a sign-in everywhere', async () => {
    const t = await setup('reports');
    for (const [method, url] of [
      ['GET', '/status'],
      ['GET', '/reports'],
      ['POST', '/reports'],
      ['GET', '/audit'],
      ['GET', '/inbound-emails'],
    ] as const) {
      expect((await t.call(null, method, url, method === 'POST' ? {} : undefined)).status, url).toBe(401);
    }
  });

  it('reports: people see their own; editors see all and may file for someone else', async () => {
    const t = await setup('reports');
    const mine = await t.file(t.carl);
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

    expect((await t.call(t.carl, 'POST', '/reports', { kind: 'bug', title: 'For a friend', body: 'x', onBehalfOf: 'Mrs Lee' })).status).toBe(403);
    const forLee = await t.file(t.editor, { onBehalfOf: 'Mrs Lee' });
    expect(forLee).toMatchObject({ onBehalfOf: 'Mrs Lee', filedBy: { email: 'edith@church.org' } });

    // Validation at the boundary
    expect((await t.call(t.carl, 'POST', '/reports', { kind: 'wish', title: 'A title', body: 'x' })).status).toBe(400);
    expect((await t.call(t.carl, 'POST', '/reports', { kind: 'bug', title: 'ab', body: 'x' })).status).toBe(400);
    expect((await t.call(t.carl, 'POST', '/reports', { kind: 'bug', title: 'A title', body: 'x', sessionId: 'no-such-draft' })).status).toBe(400);
    expect((await t.call(t.carl, 'POST', `/reports/${mine.id}/messages`, { body: '   ' })).status).toBe(400);

    // The thread: the reporter writes, an editor answers
    expect((await t.call(t.carl, 'POST', `/reports/${mine.id}/messages`, { body: 'It happens every time.' })).status).toBe(201);
    const answered = ReportResponseSchema.parse(await (await t.call(t.editor, 'POST', `/reports/${mine.id}/messages`, { body: 'Thanks, we will look.' })).json()).report;
    expect(answered.thread.map((m) => [m.authorKind, m.person?.name, m.body])).toEqual([
      ['user', 'Carl', 'It happens every time.'],
      ['user', 'Edith', 'Thanks, we will look.'],
    ]);

    // An editor closes it; the thread and the activity log say so
    const closed = ReportResponseSchema.parse(await (await t.call(t.editor, 'POST', `/reports/${mine.id}/close`, {})).json()).report;
    expect(closed).toMatchObject({ status: 'closed', statusLabel: 'Closed' });
    expect(closed.thread.at(-1)).toMatchObject({ authorKind: 'system', kind: 'status', body: 'Edith closed this report.' });
    expect((await t.call(t.carl, 'POST', `/reports/${forLee.id}/close`, {})).status).toBe(404);
    const audit = ImprovementAuditListSchema.parse(await (await t.call(t.editor, 'GET', '/audit')).json());
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['report.filed', 'report.close']));
    expect((await t.call(t.carl, 'GET', '/audit')).status).toBe(403);
  });

  it('the reporter may close their own report', async () => {
    const t = await setup('reports');
    const mine = await t.file(t.carl);
    const closed = ReportResponseSchema.parse(await (await t.call(t.carl, 'POST', `/reports/${mine.id}/close`, {})).json()).report;
    expect(closed.status).toBe('closed');
  });

  it('a screen capture is stored once, shown to those who may see the report, and never to others', async () => {
    const t = await setup('reports');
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
  });

  it('a picture the reporter chose from their files is kept as that', async () => {
    const t = await setup('reports');
    const uploadOne = async () =>
      ((await (await t.app.request('/api/improvements/uploads', { method: 'POST', headers: { Cookie: t.carl, 'Content-Type': 'image/png' }, body: new Uint8Array(PNG) })).json()) as { uploadId: string }).uploadId;
    const uploadId = await uploadOne();
    expect((await t.call(t.carl, 'POST', '/reports', { kind: 'bug', title: 'A title', body: 'x', screenCaptureId: uploadId, screenCaptureSource: 'photo' })).status).toBe(400);
    const report = await t.file(t.carl, { screenCaptureId: uploadId, screenCaptureSource: 'file' });
    expect(report.body).toBe('It just sits there.');
    expect(report.attachments).toEqual([expect.objectContaining({ kind: 'screen_capture', source: 'file', label: 'Picture chosen by the reporter' })]);
    // A capture taken by Halley says so
    const captured = await t.file(t.carl, { screenCaptureId: await uploadOne() });
    expect(captured.attachments).toEqual([expect.objectContaining({ source: 'capture', label: 'Screen capture' })]);
  });

  it('editors get a short list of received emails to attach one to a report for someone else', async () => {
    {
      const t = await setup('reports');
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


  it('an admin downloads the recent log lines of the control plane', async () => {
    const t = await setup('reports');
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
    expect(text).not.toContain('=== developer ===');
  });
});
