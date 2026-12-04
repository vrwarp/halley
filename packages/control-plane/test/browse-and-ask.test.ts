import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ControlPlaneDb, canChatSession, canViewSession } from '../src/db.js';
import { runReaperPass } from '../src/reaper.js';
import { register as registerSessionActions } from '../src/routes/session-actions.js';
import type { ControlPlaneContext } from '../src/control-plane-context.js';
import type { HalleyConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';

const tmpDirs: string[] = [];

function makeDb(nowMs: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halley-browse-test-'));
  tmpDirs.push(dir);
  let currentNow = nowMs;
  const dbConfig = {
    dataDir: dir,
    adminEmails: [],
    allowedEmails: [],
    allowedDomains: [],
    dailySpendCapUsd: 15,
    browseRetentionDays: 30,
    browseExpiringWarningDays: 10,
    browseEmptyCleanupMinutes: 30,
  } as unknown as HalleyConfig;
  const db = new ControlPlaneDb(path.join(dir, 'halley.db'), dbConfig, {
    clock: {
      now: () => currentNow,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      timeoutSignal: (ms: number) => AbortSignal.timeout(ms),
    },
  });
  return {
    db,
    setNow: (ms: number) => {
      currentNow = ms;
    },
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Browse & Ask privacy, 30-day expiry warning, and reaper lifecycle', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const T0 = Date.parse('2026-01-01T12:00:00.000Z');

  it('enforces strict owner-only privacy and computes 10-day expiringInDays warning', () => {
    const { db, setNow } = makeDb(T0);
    try {
      const alice = db.upsertUser({ email: 'alice@example.com', name: 'Alice', picture: null, isAdmin: false });
      const admin = db.upsertUser({ email: 'admin@example.com', name: 'Admin', picture: null, isAdmin: true });

      const s = db.createSession({
        id: 'browse-1',
        title: 'Browse & Ask',
        slug: 'browse',
        kind: 'browse',
        ownerUserId: alice.id,
        repo: 'owner/site',
        baseBranch: 'main',
        workingBranch: 'halley/browse-browse',
        volumeName: 'halley-ws-browse-1',
        workspaceTokenHash: 'hash-1',
      });

      // Strict privacy: even an admin cannot view Alice's browse chat
      expect(canViewSession(s, alice)).toBe(true);
      expect(canViewSession(s, admin)).toBe(false);
      expect(db.getVisibleSession(s.id, alice)?.id).toBe(s.id);
      expect(db.getVisibleSession(s.id, admin)).toBeNull();
      expect(canChatSession(s, alice)).toBe(true);
      expect(canChatSession(s, admin)).toBe(false);

      // Day 0: canEdit=false, canChat=true, hasMessages=false, no expiry warning yet
      const dtoDay0 = db.toSessionDto(s, alice, { browseRetentionDays: 30, browseExpiringWarningDays: 10 });
      expect(dtoDay0.canEdit).toBe(false);
      expect(dtoDay0.canChat).toBe(true);
      expect(dtoDay0.canPublish).toBe(false);
      expect(dtoDay0.canTakeOver).toBe(false);
      expect(dtoDay0.hasMessages).toBe(false);
      expect(dtoDay0.expiringInDays).toBeNull();

      // Mark message sent -> hasMessages=true
      db.markSessionHasMessages(s.id);
      const updated = db.getSession(s.id)!;
      expect(db.toSessionDto(updated, alice).hasMessages).toBe(true);

      // Day 22 (8 days left -> within 10-day warning window)
      setNow(T0 + 22 * DAY);
      const dtoDay22 = db.toSessionDto(updated, alice, { browseRetentionDays: 30, browseExpiringWarningDays: 10 });
      expect(dtoDay22.expiringInDays).toBe(8);

      // Day 28 (2 days left)
      setNow(T0 + 28 * DAY);
      const dtoDay28 = db.toSessionDto(updated, alice, { browseRetentionDays: 30, browseExpiringWarningDays: 10 });
      expect(dtoDay28.expiringInDays).toBe(2);
    } finally {
      db.close();
    }
  });

  it('reaper discards empty browse chats after 30m idle and expires inactive chats after 30 days', async () => {
    const { db, setNow } = makeDb(T0);
    try {
      const alice = db.upsertUser({ email: 'alice@example.com', name: 'Alice', picture: null, isAdmin: false });
      const emptyChat = db.createSession({
        id: 'browse-empty',
        title: 'Browse & Ask',
        slug: 'browse',
        kind: 'browse',
        ownerUserId: alice.id,
        repo: 'owner/site',
        baseBranch: 'main',
        workingBranch: 'halley/browse-empty',
        volumeName: 'halley-ws-empty',
        workspaceTokenHash: 'hash-empty',
      });
      const activeChat = db.createSession({
        id: 'browse-active',
        title: 'Service times audit',
        slug: 'browse',
        kind: 'browse',
        ownerUserId: alice.id,
        repo: 'owner/site',
        baseBranch: 'main',
        workingBranch: 'halley/browse-active',
        volumeName: 'halley-ws-active',
        workspaceTokenHash: 'hash-active',
      });
      db.markSessionHasMessages(activeChat.id);

      const destroyed: string[] = [];
      const driver = {
        destroy: vi.fn(async (s: { id: string }) => {
          destroyed.push(s.id);
        }),
        stop: vi.fn(async () => {}),
      } as unknown as WorkspaceDriver;

      const config = {
        nodeModulesPruneDays: 7,
        archiveRetentionDays: 420,
        workspaceIdleTimeoutMs: 20 * 60 * 1000,
        browseRetentionDays: 30,
        browseExpiringWarningDays: 10,
        browseEmptyCleanupMinutes: 30,
      } as HalleyConfig;

      // 45 minutes later: if emptyChat has an active WS connection, it is preserved
      setNow(T0 + 45 * 60 * 1000);
      await runReaperPass(config, db, driver, T0 + 45 * 60 * 1000, {
        hasActiveConnections: (id) => id === emptyChat.id,
      });
      expect(db.getSession(emptyChat.id)).not.toBeNull();
      expect(db.getSession(activeChat.id)).not.toBeNull();

      // Once WS closes, emptyChat is discarded, while activeChat remains
      await runReaperPass(config, db, driver, T0 + 45 * 60 * 1000, {
        hasActiveConnections: () => false,
      });
      expect(db.getSession(emptyChat.id)).toBeNull();
      expect(db.getSession(activeChat.id)).not.toBeNull();
      expect(destroyed).toContain(emptyChat.id);

      // Day 29: activeChat still alive
      setNow(T0 + 29 * DAY);
      await runReaperPass(config, db, driver, T0 + 29 * DAY);
      expect(db.getSession(activeChat.id)).not.toBeNull();

      // Day 31: activeChat auto-expires and is destroyed + deleted
      setNow(T0 + 31 * DAY);
      await runReaperPass(config, db, driver, T0 + 31 * DAY);
      expect(db.getSession(activeChat.id)).toBeNull();
      expect(destroyed).toContain(activeChat.id);
    } finally {
      db.close();
    }
  });

  it('POST /api/sessions/:id/prompt allows Browse & Ask owner (marking has_messages) and hides from other users', async () => {
    const { db } = makeDb(T0);
    try {
      const alice = db.upsertUser({ email: 'alice@example.com', name: 'Alice', picture: null, isAdmin: false });
      const admin = db.upsertUser({ email: 'admin@example.com', name: 'Admin', picture: null, isAdmin: true });
      const s = db.createSession({
        id: 'browse-prompt-1',
        title: 'Browse & Ask',
        slug: 'browse',
        kind: 'browse',
        ownerUserId: alice.id,
        repo: 'owner/site',
        baseBranch: 'main',
        workingBranch: 'halley/browse-prompt-1',
        volumeName: 'halley-ws-browse-prompt-1',
        workspaceTokenHash: 'hash-prompt-1',
      });

      let currentUser = alice;
      const runnerFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
      const app = new Hono();
      registerSessionActions(app as unknown as Parameters<typeof registerSessionActions>[0], {
        clock: {
          now: () => T0,
          timeoutSignal: (ms: number) => AbortSignal.timeout(ms),
        },
        db,
        auth: {
          requireAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
            c.set('user', currentUser);
            await next();
          },
        },
        driver: {
          ensureRunning: vi.fn(async () => ({ runnerUrl: 'http://runner.local' })),
        },
        runnerFetch,
        broadcastToSession: vi.fn(),
        publishService: {},
        requireSessionEdit: vi.fn(),
        requireSessionPublish: vi.fn(),
      } as unknown as ControlPlaneContext);

      // Owner can send a prompt over HTTP fallback and has_messages flips to 1
      expect(db.getSession(s.id)?.has_messages).toBe(0);
      const ownerRes = await app.request(`/api/sessions/${s.id}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'submit_input', text: 'What time is Sunday service?' }),
      });
      expect(ownerRes.status).toBe(200);
      expect(runnerFetch).toHaveBeenCalledTimes(1);
      expect(db.getSession(s.id)?.has_messages).toBe(1);

      // Even an admin cannot send a prompt to Alice's private Browse & Ask chat
      currentUser = admin;
      const adminRes = await app.request(`/api/sessions/${s.id}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'submit_input', text: 'Sneaking in' }),
      });
      expect(adminRes.status).toBe(404);
      expect(runnerFetch).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });
});
