import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Hono } from 'hono';
import type { UserDto } from '@halley/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuthService } from '../src/auth/google.js';
import type { ControlPlaneDb, SessionRecord } from '../src/db.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createPreviewProxy, previewWriteRefusal } from '../src/proxy/preview-proxy.js';

/**
 * The preview's inline-edit writes are made by the app at `POST /api/sessions/:id/editor/<action>`
 * with the session cookie, behind the checks the preview's own write routes used to apply. The
 * preview's `/__editor/<write>` routes are gone.
 */
describe('editor writes through the app', () => {
  const user = (id: string, extra: Partial<UserDto> = {}): UserDto => ({
    id,
    email: `${id}@thecrossing.website`,
    name: id,
    picture: null,
    isAdmin: false,
    isStaffEditor: false,
    role: 'editor',
    persona: 'non-technical',
    ...extra,
  });
  const owner = user('owner');
  const otherEditor = user('other');
  const staff = user('staff', { isStaffEditor: true });
  const contributor = user('contrib', { role: 'contributor' });

  let runner: http.Server;
  let runnerUrl = '';
  const runnerCalls: Array<{ method: string; url: string; body: string; contentType: string }> = [];
  beforeAll(async () => {
    runner = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        runnerCalls.push({
          method: req.method ?? '',
          url: req.url ?? '',
          body: Buffer.concat(chunks).toString('utf8'),
          contentType: String(req.headers['content-type'] ?? ''),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, path: req.url }));
      });
    });
    await new Promise<void>((r) => runner.listen(0, '127.0.0.1', () => r()));
    runnerUrl = `http://127.0.0.1:${(runner.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((r) => runner.close(() => r()));
  });
  beforeEach(() => {
    runnerCalls.length = 0;
  });

  function setup(as: UserDto | null, sessionPatch: Partial<SessionRecord> = {}) {
    const session = {
      id: 'sess_1',
      kind: 'edit',
      status: 'running',
      owner_user_id: owner.id,
      original_owner_user_id: null,
      proposal_status: 'none',
      owner_role: 'editor',
      preview_key: 'k'.repeat(22),
      ...sessionPatch,
    } as unknown as SessionRecord;
    const auth = { getUserFromContext: () => as } as unknown as AuthService;
    const db = {
      getSession: (id: string) => (id === session.id ? session : null),
      touchSessionActivity: () => {},
    } as unknown as ControlPlaneDb;
    const driver = {
      ensureRunning: async () => ({ runnerUrl, astroUrl: runnerUrl, astroBase: '/site', baseSha: 'abc' }),
    } as unknown as WorkspaceDriver;
    const proxy = createPreviewProxy(auth, db, driver);
    const app = new Hono();
    app.post('/api/sessions/:id/editor/:action', proxy.handleEditorWrite);
    app.all('/p/:sessionId/*', proxy.handleHttp);
    return { app, session };
  }

  const post = (app: Hono, path: string, body: unknown = { file: 'src/pages/index.astro', loc: '1:1' }) =>
    app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('saves for the owner by proxying to the same runner endpoint, body and all', async () => {
    const { app } = setup(owner);
    for (const action of ['patch', 'mutate', 'undo', 'redo']) {
      const res = await post(app, `/api/sessions/sess_1/editor/${action}`, { action });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, path: `/__editor/${action}` });
    }
    expect(runnerCalls.map((c) => [c.method, c.url, JSON.parse(c.body).action])).toEqual([
      ['POST', '/__editor/patch', 'patch'],
      ['POST', '/__editor/mutate', 'mutate'],
      ['POST', '/__editor/undo', 'undo'],
      ['POST', '/__editor/redo', 'redo'],
    ]);
  });

  it('passes a photo upload through as the same multipart form', async () => {
    const { app } = setup(owner);
    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), 'x.png');
    fd.append('existingSrc', '/images/old.png');
    const res = await app.request('/api/sessions/sess_1/editor/upload-image', { method: 'POST', body: fd });
    expect(res.status).toBe(200);
    expect(runnerCalls).toHaveLength(1);
    expect(runnerCalls[0]!.url).toBe('/__editor/upload-image');
    expect(runnerCalls[0]!.contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(runnerCalls[0]!.body).toContain('/images/old.png');
  });

  it('staff editors may edit someone else’s draft', async () => {
    const { app } = setup(staff);
    expect((await post(app, '/api/sessions/sess_1/editor/patch')).status).toBe(200);
  });

  it('only allows the fixed list of writes', async () => {
    const { app } = setup(owner);
    for (const action of ['inspect', 'health', 'styles', 'routes', 'images', 'restart', 'PATCH', 'patch.json']) {
      const res = await post(app, `/api/sessions/sess_1/editor/${action}`);
      expect(res.status, action).toBe(404);
    }
    expect(runnerCalls).toHaveLength(0);
  });

  const refusals: Array<[string, UserDto | null, Partial<SessionRecord>, number, string]> = [
    ['signed out', null, {}, 401, 'Unauthorized'],
    ['a contributor who cannot see the draft', contributor, {}, 404, 'Not found'],
    ['an editor who does not own the draft', otherEditor, {}, 403, 'Read-only preview'],
    ['a Browse & Ask chat', owner, { kind: 'browse' }, 403, 'Read-only preview'],
    ['a published draft', owner, { status: 'published' }, 403, 'Read-only preview'],
    ['a merged draft', owner, { status: 'merged' }, 403, 'Read-only preview'],
    [
      'a contributor whose proposal is submitted',
      contributor,
      { owner_user_id: contributor.id, owner_role: 'contributor', proposal_status: 'submitted' },
      409,
      'Withdraw your proposal to make more edits.',
    ],
  ];
  for (const [what, as, patch, status, error] of refusals) {
    it(`refuses ${what}`, async () => {
      const { app } = setup(as, patch);
      for (const action of ['patch', 'mutate', 'undo', 'redo', 'upload-image']) {
        const res = await post(app, `/api/sessions/sess_1/editor/${action}`);
        expect(res.status, action).toBe(status);
        expect(await res.json()).toEqual({ error });
      }
      expect(runnerCalls).toHaveLength(0);
    });
  }

  it('refuses a draft that does not exist', async () => {
    const { app } = setup(owner);
    expect((await post(app, '/api/sessions/other/editor/patch')).status).toBe(404);
  });

  it('the preview’s own write routes are gone; its reads still work', async () => {
    const { app } = setup(owner);
    for (const action of ['patch', 'mutate', 'undo', 'redo', 'upload-image']) {
      const res = await post(app, `/p/sess_1~${'k'.repeat(22)}/site/__editor/${action}`);
      expect(res.status, action).toBe(405);
    }
    expect(runnerCalls).toHaveLength(0);
    const inspect = await post(app, `/p/sess_1~${'k'.repeat(22)}/site/__editor/inspect`);
    expect(inspect.status).toBe(200);
    expect(runnerCalls.map((c) => c.url)).toEqual(['/__editor/inspect']);
  });

  it('previewWriteRefusal is the one place the checks live', () => {
    const s = {
      kind: 'edit',
      status: 'running',
      owner_user_id: owner.id,
      original_owner_user_id: null,
      proposal_status: 'none',
      owner_role: 'editor',
    } as const;
    expect(previewWriteRefusal(s, owner)).toBeNull();
    expect(previewWriteRefusal(s, otherEditor)).toEqual({ error: 'Read-only preview', status: 403 });
    expect(previewWriteRefusal({ ...s, status: 'published' }, staff)).toEqual({ error: 'Read-only preview', status: 403 });
  });
});
