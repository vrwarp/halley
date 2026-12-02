import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';
import { agentMayRenameSession } from '../src/routes/internal.js';

function createMockDriver(tokens: Map<string, string>): WorkspaceDriver & {
  setRawWorkspaceToken: (id: string, token: string) => void;
} {
  return {
    setRawWorkspaceToken: (id, token) => {
      tokens.set(id, token);
    },
    ensureRunning: async () => ({
      runnerUrl: 'http://127.0.0.1:49999',
      astroUrl: 'http://127.0.0.1:49998',
      astroBase: '/thecrossing.website',
      baseSha: 'abc1234',
    }),
    stop: async () => {},
    destroy: async () => {},
    duplicateWorkspace: async () => {},
    pushSessionBranch: async () => {},
    fetchIntoSession: async () => {},
  };
}

describe('agentMayRenameSession', () => {
  it('lets the agent replace automatic and agent titles, but a user title only on request', () => {
    expect(agentMayRenameSession('auto', false)).toBe(true);
    expect(agentMayRenameSession(undefined, false)).toBe(true);
    expect(agentMayRenameSession('agent', false)).toBe(true);
    expect(agentMayRenameSession('user', false)).toBe(false);
    expect(agentMayRenameSession('user', true)).toBe(true);
  });
});

describe('session title: user rename + agent rename', () => {
  it('tracks the title source and guards user-chosen titles from the agent', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-title-test-'));
    const tokens = new Map<string, string>();
    try {
      const cfg = {
        ...loadConfig(),
        dataDir: tmp,
        adminEmails: ['admin@thecrossing.website'],
        allowedDomains: ['thecrossing.website'],
        devLoginEnabled: true,
      };
      const cp = createControlPlane(cfg, createMockDriver(tokens));
      const login = async (email: string, name: string) => {
        const res = await cp.app.request('/api/auth/dev-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, name }),
        });
        expect(res.status).toBe(200);
        return res.headers.get('set-cookie')!.split(';')[0]!;
      };
      const owner = await login('sarah@thecrossing.website', 'Sarah');
      const teammate = await login('tom@thecrossing.website', 'Tom');

      const createRes = await cp.app.request('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: owner },
        body: JSON.stringify({ title: 'Website update' }),
      });
      expect(createRes.status).toBe(201);
      const { session } = (await createRes.json()) as { session: { id: string; titleSource?: string } };
      expect(session.titleSource).toBe('auto');
      const wsToken = tokens.get(session.id)!;
      expect(wsToken).toBeTruthy();

      const agentRename = (body: unknown, token = wsToken) =>
        cp.app.request('/internal/session/title', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        });
      const readTitle = (token = wsToken) =>
        cp.app.request('/internal/session/title', { headers: { Authorization: `Bearer ${token}` } });

      // Auth and validation
      expect((await agentRename({ title: 'x' }, 'bogus')).status).toBe(401);
      expect((await readTitle('bogus')).status).toBe(401);
      expect((await agentRename({ title: '   ' })).status).toBe(400);
      expect((await agentRename({ title: 'x'.repeat(201) })).status).toBe(400);

      // The runner reads the current title
      const read1 = await readTitle();
      expect(read1.status).toBe(200);
      expect(await read1.json()).toEqual({ title: 'Website update', titleSource: 'auto' });

      // The agent may replace an automatic title
      const ok = await agentRename({ title: '  Sunday Worship 12/6 placeholder ' });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({
        ok: true,
        title: 'Sunday Worship 12/6 placeholder',
        previousTitle: 'Website update',
      });
      expect(cp.db.getSession(session.id)).toMatchObject({
        title: 'Sunday Worship 12/6 placeholder',
        title_source: 'agent',
      });

      // A teammate without steering rights cannot rename
      const forbidden = await cp.app.request(`/api/sessions/${session.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: teammate },
        body: JSON.stringify({ title: 'Hijacked' }),
      });
      expect(forbidden.status).toBe(403);

      // The owner renames it: the title becomes user-owned
      const badPatch = await cp.app.request(`/api/sessions/${session.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: owner },
        body: JSON.stringify({ title: '' }),
      });
      expect(badPatch.status).toBe(400);
      const patch = await cp.app.request(`/api/sessions/${session.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: owner },
        body: JSON.stringify({ title: '[The Crossing] Sunday Worship Thread 12/06/26' }),
      });
      expect(patch.status).toBe(200);
      const patched = (await patch.json()) as { session: { title: string; titleSource: string } };
      expect(patched.session).toMatchObject({
        title: '[The Crossing] Sunday Worship Thread 12/06/26',
        titleSource: 'user',
      });
      expect(await (await readTitle()).json()).toEqual({
        title: '[The Crossing] Sunday Worship Thread 12/06/26',
        titleSource: 'user',
      });

      // The agent cannot silently replace a user-chosen title...
      const refused = await agentRename({ title: 'Something else' });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ currentTitle: '[The Crossing] Sunday Worship Thread 12/06/26' });
      expect(cp.db.getSession(session.id)?.title).toBe('[The Crossing] Sunday Worship Thread 12/06/26');

      // ...but may when the user asked for it
      const requested = await agentRename({ title: 'Sunday Worship 12/6', userRequested: true });
      expect(requested.status).toBe(200);
      expect(cp.db.getSession(session.id)).toMatchObject({ title: 'Sunday Worship 12/6', title_source: 'agent' });
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
