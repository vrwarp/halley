import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WorkspaceSide } from '@halley/shared';
import type { Clock } from '../../src/clock.js';
import type { HalleyConfig } from '../../src/config.js';
import { ControlPlaneDb, type SessionRecord } from '../../src/db.js';

const tmpDirs: string[] = [];

/** A fresh database in a temporary directory; call `cleanupTestDbs()` in afterEach. */
export function makeTestDb(clock: Clock): { db: ControlPlaneDb; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halley-safety-test-'));
  tmpDirs.push(dir);
  const config = {
    dataDir: dir,
    adminEmails: [],
    allowedEmails: [],
    allowedDomains: [],
    dailySpendCapUsd: 15,
    browseRetentionDays: 30,
    browseExpiringWarningDays: 10,
    browseEmptyCleanupMinutes: 30,
  } as unknown as HalleyConfig;
  return { db: new ControlPlaneDb(path.join(dir, 'halley.db'), config, { clock }), dir };
}

export function cleanupTestDbs(): void {
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
}

let seq = 0;

export function makeTestSession(
  db: ControlPlaneDb,
  opts: { side?: WorkspaceSide; kind?: 'edit' | 'browse'; ownerEmail?: string } = {},
): SessionRecord {
  const owner = db.upsertUser({ email: opts.ownerEmail ?? 'alice@example.com', name: 'Alice', picture: null });
  const n = ++seq;
  const id = `sess-${n}`;
  return db.createSession({
    id,
    title: `Draft ${n}`,
    slug: `draft-${n}`,
    kind: opts.kind,
    ownerUserId: owner.id,
    repo: 'church/site',
    baseBranch: 'main',
    workingBranch: `halley/draft-${n}`,
    volumeName: `vol-${n}`,
    workspaceTokenHash: `hash-${n}`,
    ...(opts.side ? { side: opts.side } : {}),
  });
}
