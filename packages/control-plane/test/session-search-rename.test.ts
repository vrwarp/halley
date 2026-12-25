import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ControlPlaneDb } from '../src/db.js';
import { searchSessions } from '../src/session-search.js';

let cleanup: (() => Promise<void>) | undefined;
afterEach(() => cleanup?.());

describe('session search', () => {
  it('finds a renamed edit by its new title, and no longer by the old one', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-search-'));
    const db = new ControlPlaneDb(path.join(tmp, 'cp.db'), { ...loadConfig(), dataDir: tmp });
    cleanup = async () => {
      db.close();
      await fs.rm(tmp, { recursive: true, force: true });
    };
    const user = db.upsertUser({ email: 'e@x.test', name: 'Editor', picture: null });
    db.createSession({
      id: 'sess-rename',
      title: 'Harvest supper',
      slug: 'harvest-supper',
      ownerUserId: user.id,
      repo: 'o/r',
      baseBranch: 'main',
      workingBranch: 'halley/harvest',
      volumeName: 'v',
      workspaceTokenHash: 'h',
    });
    const found = (q: string) => searchSessions(db, q).map((r) => r.sessionId);
    // the first search is what makes the server remember the title
    expect(found('harvest')).toEqual(['sess-rename']);

    db.updateSession('sess-rename', { title: 'Pumpkin supper', title_source: 'user' });

    expect(found('pumpkin')).toEqual(['sess-rename']);
    expect(found('harvest')).toEqual([]);
  });
});
