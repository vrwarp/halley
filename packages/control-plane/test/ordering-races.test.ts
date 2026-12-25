/**
 * Order and races that only show when things happen in the same millisecond, or while an earlier
 * step is still waiting. Every test pins the tie or the interleaving, so none depends on luck.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ControlPlaneDb } from '../src/db.js';
import { FixturesMailDriver } from '../src/email/drivers.js';
import { eml, internal, setup } from './helpers/email-fixture.js';
import { FakeClock } from './helpers/fake-clock.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()!();
});

async function tmpDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-order-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

describe('newest first, when two things happened in the same millisecond', () => {
  async function openDb() {
    const db = new ControlPlaneDb(path.join(await tmpDir(), 'cp.sqlite'), loadConfig(), { clock: new FakeClock(), randomUUID: crypto.randomUUID });
    cleanups.push(() => db.close());
    const user = db.upsertUser({ email: 'a@church.org', name: 'A', picture: '', role: 'admin' });
    for (const id of ['s-first', 's-second', 's-third']) {
      db.createSession({ id, title: id, slug: id, ownerUserId: user.id, repo: 'o/r', baseBranch: 'main', workingBranch: `halley/${id}`, volumeName: id, workspaceTokenHash: id });
      db.updateSession(id, { pr_number: 1 });
    }
    return { db, user };
  }

  it('drafts', async () => {
    const { db, user } = await openDb();
    const newestFirst = ['s-third', 's-second', 's-first'];
    expect(db.listSessions().map((s) => s.id)).toEqual(newestFirst);
    expect(db.listSessionsByOwner(user.id).map((s) => s.id)).toEqual(newestFirst);
    expect(db.listSessionsWithUnmergedPr().map((s) => s.id)).toEqual(newestFirst);
  });

  it('emails that arrived', async () => {
    const { cp, deliver, run } = await setup();
    for (const n of [1, 2, 3]) {
      await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: `mail ${n}`, 'Message-ID': `<tie${n}@church.org>`, ...internal }, `Change ${n}`));
    }
    await run();
    cp.db.prepared('UPDATE inbound_emails SET received_at = ?, created_at = ?').run('2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    expect(cp.email.store.listInbound().map((r) => r.subject)).toEqual(['mail 3', 'mail 2', 'mail 1']);
  });
});

describe('the fixtures mailbox', () => {
  it('lists what was sent in the order it was sent, also within one millisecond', async () => {
    const mail = new FixturesMailDriver(await tmpDir());
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const subjects = Array.from({ length: 12 }, (_, i) => `mail ${i}`);
    for (const s of subjects) await mail.sendRaw(eml({ From: 'halley@church.org', To: 'a@church.org', Subject: s }, 'x'));
    expect((await mail.sent()).map((m) => m.subject)).toEqual(subjects);
  });
});
