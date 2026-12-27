import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ControlPlaneDb, MIGRATIONS } from '../src/db.js';
import { runReaperPass, type SaveDraftChat } from '../src/reaper.js';
import { createDraftChatSaver } from '../src/draft-expiry.js';
import { DraftExpiredError, type WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { WorkspaceHostDriver } from '../src/drivers/workspace-host-driver.js';
import { createControlPlane } from '../src/index.js';

const DAY = 24 * 60 * 60 * 1000;

/** Issue #153: an expired draft lost its chat, then reopened as a blank workspace. */
describe('expired drafts', () => {
  let tmp: string;
  let cfg: ReturnType<typeof loadConfig>;
  let calls: string[];
  let driver: WorkspaceDriver;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-expired-'));
    cfg = { ...loadConfig(), dataDir: tmp, archiveRetentionDays: 7, devLoginEnabled: true };
    calls = [];
    driver = {
      ensureRunning: async (s) => {
        calls.push(`wake:${s.id}`);
        return { runnerUrl: 'http://runner.test', astroUrl: '', astroBase: '/', baseSha: 'abc' };
      },
      stop: async (s) => void calls.push(`stop:${s.id}`),
      destroy: async (s) => void calls.push(`destroy:${s.id}`),
      duplicateWorkspace: async (_s, _t, mode) => void calls.push(`duplicate:${mode}`),
      pushSessionBranch: async () => {},
      fetchIntoSession: async () => {},
    } as WorkspaceDriver;
  });
  afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

  function setup() {
    const cp = createControlPlane(cfg, driver);
    const user = cp.db.upsertUser({ email: 'editor@thecrossing.website', name: 'Editor', picture: null });
    const mk = (id: string, patch: Record<string, unknown>) => {
      cp.db.createSession({
        id,
        title: 'Christmas Theme',
        slug: id,
        ownerUserId: user.id,
        repo: cfg.repo,
        baseBranch: 'main',
        workingBranch: `halley/${id}`,
        volumeName: `v-${id}`,
        workspaceTokenHash: `h-${id}`,
      });
      cp.db.updateSession(id, patch);
      return cp.db.getSession(id)!;
    };
    const login = async () => {
      const res = await cp.app.request('/api/auth/dev-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'editor@thecrossing.website', name: 'Editor' }),
      });
      return res.headers.get('set-cookie')!.split(';')[0]!;
    };
    return { cp, mk, login };
  }
  const idle = (now: number) => ({ status: 'sleeping', last_active_at: new Date(now - 8 * DAY).toISOString() });

  it('keeps files for 420 days unless the server says otherwise', () => {
    vi.stubEnv('ARCHIVE_RETENTION_DAYS', undefined);
    expect(loadConfig().archiveRetentionDays).toBe(420);
    vi.stubEnv('ARCHIVE_RETENTION_DAYS', '7');
    expect(loadConfig().archiveRetentionDays).toBe(7);
    vi.unstubAllEnvs();
  });

  describe('cleanup', () => {
    it('saves the chat before it deletes the files', async () => {
      const { cp, mk } = setup();
      const now = Date.now();
      mk('d1', idle(now));
      const save: SaveDraftChat = async (s) => {
        calls.push(`save:${s.id}`);
        return true;
      };
      await runReaperPass(cfg, cp.db, driver, now, { saveDraftChat: save });
      expect(calls.filter((c) => /^(save|destroy)/.test(c))).toEqual(['save:d1', 'destroy:d1']);
      expect(cp.db.getSession('d1')!.volume_expired_at).toBeTruthy();
      expect(cp.db.getSession('d1')!.status).toBe('sleeping');
    });

    it('keeps the files when the chat could not be saved, or nothing can save it', async () => {
      const { cp, mk } = setup();
      const now = Date.now();
      mk('d1', idle(now));
      await runReaperPass(cfg, cp.db, driver, now, { saveDraftChat: async () => false });
      await runReaperPass(cfg, cp.db, driver, now);
      expect(calls).not.toContain('destroy:d1');
      expect(cp.db.getSession('d1')!.volume_expired_at).toBeNull();
    });

    it('a draft that cannot be saved does not keep the others from expiring', async () => {
      const { cp, mk } = setup();
      const now = Date.now();
      for (const id of ['stuck', 'd1', 'd2']) mk(id, idle(now));
      const save: SaveDraftChat = async (s) => (s.id === 'stuck' ? 'skipped' : true);
      for (let pass = 0; pass < 4; pass++) await runReaperPass(cfg, cp.db, driver, now, { saveDraftChat: save });
      expect(calls.filter((c) => c.startsWith('destroy')).sort()).toEqual(['destroy:d1', 'destroy:d2']);
    });

    it('keeps the draft when someone opens it while its chat is being saved', async () => {
      const { cp, mk } = setup();
      const now = Date.now();
      mk('d1', idle(now));
      let open = false;
      await runReaperPass(cfg, cp.db, driver, now, {
        hasActiveConnections: () => open,
        saveDraftChat: async () => (open = true),
      });
      expect(calls).not.toContain('destroy:d1');
      expect(cp.db.getSession('d1')!.volume_expired_at).toBeNull();
    });
  });

  describe('createDraftChatSaver', () => {
    const chat = JSON.stringify({ entries: [{ id: 'e1', role: 'user', text: 'Make it Christmassy' }], usageUsd: 0 });

    it('stores the chat, and waking the draft for it does not count as activity', async () => {
      const { cp, mk } = setup();
      const s = mk('d1', idle(Date.now()));
      const wake = driver.ensureRunning.bind(driver);
      driver.ensureRunning = async (x) => {
        cp.db.updateSession(x.id, { status: 'running', last_active_at: new Date().toISOString() });
        return wake(x);
      };
      const save = createDraftChatSaver({ db: cp.db, driver, runnerFetch: async () => new Response(chat) });
      expect(await save(s)).toBe(true);
      expect(cp.db.getSessionArchive('d1')!.transcriptJson).toContain('Make it Christmassy');
      expect(cp.db.getSession('d1')!.last_active_at).toBe(s.last_active_at);
    });

    it('reports failure, puts the draft back to sleep, and waits before it tries again', async () => {
      const { cp, mk } = setup();
      const s = mk('d1', idle(Date.now()));
      let now = 1_000_000;
      const clock = { now: () => now, timeoutSignal: () => new AbortController().signal };
      const save = createDraftChatSaver({
        db: cp.db,
        driver,
        clock,
        runnerFetch: async () => new Response('no', { status: 503 }),
      });
      expect(await save(s)).toBe(false);
      expect(await save(s)).toBe('skipped');
      expect(calls).toEqual(['wake:d1', 'stop:d1']);
      expect(cp.db.getSessionArchive('d1')).toBeNull();
      now += 7 * 60 * 60 * 1000;
      await save(s);
      expect(calls.filter((c) => c === 'wake:d1')).toHaveLength(2);
    });

    it('does not count a person\'s activity during the save as idle time', async () => {
      const { cp, mk } = setup();
      const s = mk('d1', idle(Date.now()));
      const touched = new Date(Date.now() + 5_000).toISOString();
      const save = createDraftChatSaver({
        db: cp.db,
        driver,
        runnerFetch: async () => {
          cp.db.updateSession('d1', { last_active_at: touched });
          return new Response(chat);
        },
      });
      expect(await save(s)).toBe(false);
      expect(cp.db.getSession('d1')!.last_active_at).toBe(touched);
    });
  });

  describe('opening one', () => {
    const expired = { status: 'sleeping', volume_expired_at: new Date().toISOString() };

    it('does not start a blank workspace, and the draft is read-only', async () => {
      const { cp, mk, login } = setup();
      mk('d1', expired);
      const headers = { Cookie: await login() };
      for (const action of ['wake', 'restart']) {
        const res = await cp.app.request(`/api/sessions/d1/${action}`, { method: 'POST', headers });
        expect(res.status).toBe(409);
      }
      expect(calls).toEqual([]);
      expect(cp.db.getSession('d1')!.status).toBe('sleeping');
      const { session } = (await (await cp.app.request('/api/sessions/d1', { headers })).json()) as {
        session: Record<string, unknown>;
      };
      expect(session).toMatchObject({ volumeExpired: true, canEdit: false, canChat: false, canPublish: false });
    });

    it('the real driver refuses every way of starting it, without calling the supervisor', async () => {
      const { cp, mk } = setup();
      const s = mk('d1', expired);
      const requests: string[] = [];
      const real = new WorkspaceHostDriver({ ...cfg, workspaceHostUrl: 'http://supervisor.test' }, cp.db, {} as never, {
        fetch: (async (url: unknown) => {
          requests.push(String(url));
          return Response.json({});
        }) as typeof fetch,
      });
      await expect(real.ensureRunning(s)).rejects.toBeInstanceOf(DraftExpiredError);
      await expect(real.restart(s)).rejects.toBeInstanceOf(DraftExpiredError);
      expect(requests).toEqual([]);
      expect(cp.db.getSession('d1')!.status).toBe('sleeping');
    });

    it('continues from the live site instead of copying files that are gone', async () => {
      const { cp, mk, login } = setup();
      mk('d1', expired);
      const res = await cp.app.request('/api/sessions/d1/duplicate', {
        method: 'POST',
        headers: { Cookie: await login() },
      });
      expect(res.status).toBe(201);
      const { session } = (await res.json()) as { session: { kind: string; parentSessionId: string; title: string } };
      expect(session).toMatchObject({ kind: 'continuation', parentSessionId: 'd1', title: 'Continued: Christmas Theme' });
      expect(calls).toContain('duplicate:fresh-from-main');
      expect(calls).not.toContain('wake:d1');
    });
  });

  it('a draft that was already reopened after it expired is a normal draft again', () => {
    const { cp, mk } = setup();
    mk('reopened', { status: 'sleeping', volume_expired_at: '2026-12-20T00:00:00.000Z', last_active_at: '2026-12-27T00:00:00.000Z' });
    mk('untouched', { status: 'sleeping', volume_expired_at: '2026-12-20T00:00:00.000Z', last_active_at: '2026-12-01T00:00:00.000Z' });
    mk('published', { status: 'published', volume_expired_at: '2026-12-20T00:00:00.000Z', last_active_at: '2026-12-27T00:00:00.000Z' });
    MIGRATIONS.find((m) => m.name.startsWith('expired drafts'))!.up(cp.db as ControlPlaneDb);
    expect(cp.db.getSession('reopened')!.volume_expired_at).toBeNull();
    expect(cp.db.getSession('untouched')!.volume_expired_at).toBeTruthy();
    expect(cp.db.getSession('published')!.volume_expired_at).toBeTruthy();
  });
});
