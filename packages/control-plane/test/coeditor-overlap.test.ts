import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveWorkspaceToken } from '@halley/shared/auth';
import { createControlPlane } from '../src/index.js';
import { loadConfig } from '../src/config.js';
import { changedFilesPatch, parseChangedFilesJson } from '../src/db.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { hashWorkspaceToken } from '../src/proxy/llm-proxy.js';

function createStubDriver(runnerUrl = 'http://127.0.0.1:49999'): WorkspaceDriver {
  const endpoint = { runnerUrl, astroUrl: 'http://127.0.0.1:49998', astroBase: '/', baseSha: 'abc1234' };
  return {
    ensureRunning: async () => endpoint,
    sleep: async () => {},
    restart: async () => endpoint,
    destroy: async () => {},
    getEndpoint: async () => endpoint,
    duplicateWorkspace: async () => {},
  };
}

describe('co-editor file-overlap detection', () => {
  it('normalizes and patches changedFiles / changedFilesCount cleanly', () => {
    expect(changedFilesPatch({ changedFilesCount: 2, changedFiles: ['b.astro', 'a.astro', 'a.astro', ' '] })).toEqual({
      changed_files_count: 2,
      changed_files_json: '["a.astro","b.astro"]',
    });
    // Rolling-update compatibility: older runner sending count 0 clears cached paths
    expect(changedFilesPatch({ changedFilesCount: 0 })).toEqual({
      changed_files_count: 0,
      changed_files_json: '[]',
    });
    expect(changedFilesPatch({ changedFilesCount: 3 })).toEqual({
      changed_files_count: 3,
    });
    expect(parseChangedFilesJson('not-json')).toEqual([]);
  });

  it('only warns in upstream-status when both unpublished drafts touch overlapping files', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-coeditor-test-'));
    // Fake runner server for /internal/git/changes test
    const fakeRunner = http.createServer((req, res) => {
      if (req.url?.startsWith('/internal/git/changes')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            changes: [{ path: 'src/pages/about.astro', status: 'M' }],
            checkpoints: [],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => fakeRunner.listen(0, '127.0.0.1', () => resolve()));
    const runnerPort = (fakeRunner.address() as { port: number }).port;

    try {
      const cfg = {
        ...loadConfig(),
        dataDir: tmp,
        adminEmails: ['alice@thecrossing.website'],
        allowedDomains: ['thecrossing.website'],
        devLoginEnabled: true,
        githubAppId: '',
        githubPrivateKeyPem: '',
        githubToken: '',
      };
      const cp = createControlPlane(cfg, createStubDriver(`http://127.0.0.1:${runnerPort}`));

      // Log in Alice
      const loginRes = await cp.app.request('/api/auth/dev-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'alice@thecrossing.website', name: 'Alice' }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = loginRes.headers.get('set-cookie')!.split(';')[0]!;

      const alice = cp.db.upsertUser({
        googleSub: 'dev-alice',
        email: 'alice@thecrossing.website',
        name: 'Alice',
        picture: '',
        isAdmin: true,
      });
      const kevin = cp.db.upsertUser({
        googleSub: 'dev-kevin',
        email: 'kevin@thecrossing.website',
        name: 'Kevin Zhang',
        picture: '',
        isAdmin: false,
      });

      const mkSession = (id: string, ownerUserId: string, title: string) =>
        cp.db.createSession({
          id,
          title,
          slug: id,
          ownerUserId,
          repo: 'vrwarp/thecrossing.website',
          baseBranch: 'main',
          workingBranch: `halley/${id}`,
          baseSha: 'abc1234',
          volumeName: `halley-ws-${id}`,
          workspaceTokenHash: hashWorkspaceToken(deriveWorkspaceToken(cfg.sessionSecret, id, 0)),
        });

      mkSession('s-alice', alice.id, 'Update homepage');
      mkSession('s-kevin-disjoint', kevin.id, 'Make a new page about men’s retreat');
      mkSession('s-kevin-overlap', kevin.id, 'Edit about page');
      mkSession('s-kevin-published', kevin.id, 'Old published about edit');

      // Kevin has edits on a disjoint file, an overlapping file, and a published draft on the same file
      cp.db.updateSession('s-kevin-disjoint', {
        changed_files_count: 1,
        changed_files_json: JSON.stringify(['src/pages/mens-retreat.astro']),
      });
      cp.db.updateSession('s-kevin-overlap', {
        changed_files_count: 2,
        changed_files_json: JSON.stringify(['src/pages/about.astro', 'src/data/site.ts']),
      });
      cp.db.updateSession('s-kevin-published', {
        status: 'published',
        changed_files_count: 1,
        changed_files_json: JSON.stringify(['src/pages/about.astro']),
      });

      const fetchUpstream = async (id: string) => {
        const res = await cp.app.request(`/api/sessions/${id}/upstream-status`, {
          headers: { Cookie: cookie },
        });
        expect(res.status).toBe(200);
        return (await res.json()) as {
          coEditors: Array<{
            sessionId: string;
            title: string;
            ownerName: string;
            overlappingFiles: string[];
          }>;
        };
      };

      // 1. Alice hasn't changed any files yet -> no heads-up even though Kevin has unpublished drafts
      expect((await fetchUpstream('s-alice')).coEditors).toEqual([]);

      // 2. Alice edits a file via /internal/session/diverged that doesn't overlap Kevin's drafts
      const aliceToken = deriveWorkspaceToken(cfg.sessionSecret, 's-alice', 0);
      const divRes1 = await cp.app.request('/internal/session/diverged', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          changedFilesCount: 1,
          changedFiles: ['src/pages/index.astro'],
        }),
      });
      expect(divRes1.status).toBe(200);
      expect((await fetchUpstream('s-alice')).coEditors).toEqual([]);

      // 3. Alice edits src/pages/about.astro (via /changes sync) -> now overlaps s-kevin-overlap ONLY
      const changesRes = await cp.app.request('/api/sessions/s-alice/changes', {
        headers: { Cookie: cookie },
      });
      expect(changesRes.status).toBe(200);
      const up = await fetchUpstream('s-alice');
      expect(up.coEditors).toHaveLength(1);
      expect(up.coEditors[0]).toMatchObject({
        sessionId: 's-kevin-overlap',
        title: 'Edit about page',
        ownerName: 'Kevin Zhang',
        overlappingFiles: ['src/pages/about.astro'],
      });

      // 4. Alice reverts all changes (changedFilesCount: 0) -> heads-up clears
      const divRes2 = await cp.app.request('/internal/session/diverged', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ changedFilesCount: 0 }),
      });
      expect(divRes2.status).toBe(200);
      expect((await fetchUpstream('s-alice')).coEditors).toEqual([]);
    } finally {
      fakeRunner.close();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
