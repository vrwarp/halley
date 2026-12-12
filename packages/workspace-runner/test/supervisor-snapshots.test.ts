import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listSnapshots, restoreSnapshot, snapshotsDirOf } from '../src/supervisor/snapshots.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-snapshots-'));
  dirs.push(root);
  const sessionsRoot = path.join(root, 'sessions');
  const snapshotsDir = snapshotsDirOf(sessionsRoot, {});
  const write = async (file: string, text: string) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  };
  await write(path.join(sessionsRoot, 's1', 'state', 'pi.sqlite'), 'current');
  await write(path.join(sessionsRoot, 's1', 'state', 'pi.sqlite-wal'), 'current-wal');
  await write(path.join(snapshotsDir, 'build-a', 'snapshot.json'), JSON.stringify({ buildId: 'build-a', createdAt: '2026-01-01T00:00:00.000Z', sessions: ['s1'] }));
  await write(path.join(snapshotsDir, 'build-a', 's1', 'pi.sqlite'), 'before build a');
  await write(path.join(snapshotsDir, 'build-b', 'snapshot.json'), JSON.stringify({ buildId: 'build-b', createdAt: '2026-01-02T00:00:00.000Z', sessions: ['s1', 's2'] }));
  await write(path.join(snapshotsDir, 'build-b', 's2', 'notes.txt'), 'no store here');
  await write(path.join(snapshotsDir, 'broken', 'snapshot.json'), '{not json');
  return { root, sessionsRoot, snapshotsDir };
}

describe('conversation snapshots', () => {
  it('lists snapshots newest first and skips unreadable folders', async () => {
    const t = await setup();
    expect(snapshotsDirOf(t.sessionsRoot, {})).toBe(path.join(t.root, 'snapshots'));
    expect(snapshotsDirOf(t.sessionsRoot, { HALLEY_CANARY_SNAPSHOTS_DIR: '/elsewhere' })).toBe('/elsewhere');
    expect(await listSnapshots(t.snapshotsDir)).toEqual([
      { id: 'build-b', createdAt: '2026-01-02T00:00:00.000Z', sessions: ['s1', 's2'] },
      { id: 'build-a', createdAt: '2026-01-01T00:00:00.000Z', sessions: ['s1'] },
    ]);
    expect(await listSnapshots(path.join(t.root, 'nothing'))).toEqual([]);
  });

  it("puts a draft's conversation back and keeps what was there", async () => {
    const t = await setup();
    const base = { snapshotsDir: t.snapshotsDir, sessionsRoot: t.sessionsRoot, isRunning: () => false, now: new Date('2026-02-03T04:05:06.000Z') };
    const result = await restoreSnapshot({ ...base, snapshotId: 'build-a', sessionId: 's1' });
    expect(result).toEqual({ restoredFiles: ['pi.sqlite'], keptAs: 'pi.sqlite.before-restore-2026-02-03T04-05-06-000Z' });
    const state = path.join(t.sessionsRoot, 's1', 'state');
    expect(await fs.readFile(path.join(state, 'pi.sqlite'), 'utf8')).toBe('before build a');
    expect(await fs.readFile(path.join(state, result.keptAs!), 'utf8')).toBe('current');
    // The write-ahead log of the replaced store does not stay next to the restored one
    expect((await fs.readdir(state)).sort()).toEqual(['pi.sqlite', 'pi.sqlite-wal.before-restore-2026-02-03T04-05-06-000Z', result.keptAs!].sort());
  });

  it('refuses a running draft, unknown ids and anything that is not a plain id', async () => {
    const t = await setup();
    const base = { snapshotsDir: t.snapshotsDir, sessionsRoot: t.sessionsRoot, isRunning: () => false };
    await expect(restoreSnapshot({ ...base, snapshotId: 'build-a', sessionId: 's1', isRunning: () => true })).rejects.toMatchObject({ status: 409 });
    await expect(restoreSnapshot({ ...base, snapshotId: 'build-zzz', sessionId: 's1' })).rejects.toMatchObject({ status: 404 });
    await expect(restoreSnapshot({ ...base, snapshotId: 'build-b', sessionId: 's2' })).rejects.toMatchObject({ status: 404 });
    // A snapshot folder without a store leaves the draft's own store where it is
    await fs.mkdir(path.join(t.sessionsRoot, 's2', 'state'), { recursive: true });
    await fs.writeFile(path.join(t.sessionsRoot, 's2', 'state', 'pi.sqlite'), 'mine');
    await expect(restoreSnapshot({ ...base, snapshotId: 'build-b', sessionId: 's2' })).rejects.toMatchObject({ status: 404 });
    expect(await fs.readdir(path.join(t.sessionsRoot, 's2', 'state'))).toEqual(['pi.sqlite']);
    await expect(restoreSnapshot({ ...base, snapshotId: '../sessions', sessionId: 's1' })).rejects.toMatchObject({ status: 400 });
    await expect(restoreSnapshot({ ...base, snapshotId: 'build-a', sessionId: '../../etc' })).rejects.toMatchObject({ status: 400 });
    expect(await fs.readFile(path.join(t.sessionsRoot, 's1', 'state', 'pi.sqlite'), 'utf8')).toBe('current');
  });
});
