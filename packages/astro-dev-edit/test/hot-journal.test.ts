import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HotJournal, type HotChangeKind } from '../src/hot-journal.js';

describe('HotJournal', () => {
  let dir = '';
  const file = (rel: string) => path.join(dir, rel);
  const newJournal = () => {
    const replayed: Array<[HotChangeKind, string]> = [];
    const journal: HotJournal = new HotJournal(dir, {
      watcherGraceMs: 0,
      replay: (kind, abs) => {
        replayed.push([kind, path.relative(dir, abs)]);
        journal.record(kind, abs); // the integration's own watcher listener
      },
    });
    return { journal, replayed };
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hot-journal-'));
    await fs.mkdir(file('src/pages'), { recursive: true });
    await fs.writeFile(file('src/pages/index.astro'), 'one');
    await fs.writeFile(file('src/pages/gone.astro'), 'gone');
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it('numbers changes and hashes content, and leaves out temporary and generated files', async () => {
    const { journal } = newJournal();
    await journal.start();
    expect(journal.record('change', file('src/pages/index.astro'))).toMatchObject({
      rev: 1,
      file: 'src/pages/index.astro',
      hash: crypto.createHash('sha256').update('one').digest('hex'),
    });
    expect(journal.record('add', file('.astro/types.d.ts'))).toBeNull();
    expect(journal.record('add', file('src/x.halley-tmp-1'))).toBeNull();
    expect(journal.record('add', file('public/dist/app.js'))).toBeNull();
    expect(journal.record('unlink', file('src/pages/gone.astro'))).toMatchObject({ rev: 2, hash: '' });
    expect(journal.snapshot(1).changes.map((c) => c.rev)).toEqual([2]);
    expect(journal.snapshot(2)).toMatchObject({ revision: 2, changes: [], truncated: false });
  });

  it('says so when it no longer reaches back far enough', async () => {
    const { journal } = newJournal();
    for (let i = 0; i < 305; i++) journal.record('change', file('src/pages/index.astro'));
    expect(journal.snapshot(4).truncated).toBe(true);
    expect(journal.snapshot(5).truncated).toBe(false);
  });

  it('replays changes, new files and deletions the watcher missed, once', async () => {
    const { journal, replayed } = newJournal();
    await journal.start();
    expect(await journal.reconcile()).toBe(0);
    await fs.writeFile(file('src/pages/index.astro'), 'two');
    await fs.utimes(file('src/pages/index.astro'), new Date(), new Date(Date.now() + 5_000));
    await fs.writeFile(file('src/pages/new.astro'), 'new');
    await fs.rm(file('src/pages/gone.astro'));
    expect(await journal.reconcile()).toBe(3);
    expect(replayed.sort()).toEqual([
      ['add', 'src/pages/new.astro'],
      ['change', 'src/pages/index.astro'],
      ['unlink', 'src/pages/gone.astro'],
    ]);
    expect(await journal.reconcile()).toBe(0);
    expect(journal.snapshot(0)).toMatchObject({ revision: 3, missedByWatcher: 3 });
  });

  it('replays the data store Astro writes while starting, without blaming the watcher', async () => {
    const { journal, replayed } = newJournal();
    await journal.start();
    await fs.mkdir(file('.astro'), { recursive: true });
    await fs.writeFile(file('.astro/data-store.json'), '[]');
    expect(await journal.reconcile()).toBe(1);
    expect(replayed).toEqual([['add', '.astro/data-store.json']]);
    expect(journal.snapshot(0)).toMatchObject({ revision: 1, missedByWatcher: 0 });
  });

  it('has nothing to refresh for when the data store was written before the first page', async () => {
    const { journal, replayed } = newJournal();
    await journal.start();
    await fs.mkdir(file('.astro'), { recursive: true });
    await fs.writeFile(file('.astro/data-store.json'), '[]');
    journal.serving();
    expect(await journal.reconcile()).toBe(0);
    expect(replayed).toEqual([]);
    // a later one still counts
    await fs.utimes(file('.astro/data-store.json'), new Date(), new Date(Date.now() + 5_000));
    expect(await journal.reconcile()).toBe(1);
  });

  it('does not count a change the watcher did report', async () => {
    const { journal, replayed } = newJournal();
    await journal.start();
    await fs.writeFile(file('src/pages/index.astro'), 'three');
    journal.record('change', file('src/pages/index.astro'));
    expect(await journal.reconcile()).toBe(0);
    expect(replayed).toEqual([]);
  });

  it('never reports a dotfile or a symlinked file as deleted', async () => {
    const { journal, replayed } = newJournal();
    await fs.mkdir(file('public/.well-known'), { recursive: true });
    await fs.mkdir(file('shared'));
    await fs.symlink(file('shared'), file('src/content'), 'dir');
    await journal.start();
    await fs.writeFile(file('public/.well-known/security.txt'), 'x');
    await fs.writeFile(file('shared/a.md'), 'x');
    journal.record('add', file('public/.well-known/security.txt'));
    journal.record('add', file('src/content/a.md'));
    expect(await journal.reconcile()).toBe(0);
    expect(replayed).toEqual([]);
  });

  it('gives the content data store a revision of its own, and finds it when the watcher does not', async () => {
    const { journal, replayed } = newJournal();
    await fs.mkdir(file('.astro'));
    await fs.writeFile(file('.astro/data-store.json'), '[]');
    await journal.start();
    expect(journal.record('change', file('.astro/data-store.json'))).toMatchObject({ rev: 1 });
    await fs.utimes(file('.astro/data-store.json'), new Date(), new Date(Date.now() + 5_000));
    expect(await journal.reconcile()).toBe(1);
    expect(replayed).toEqual([['change', '.astro/data-store.json']]);
  });

  it('does not blame the watcher for files that are still being written', async () => {
    const replayed: string[] = [];
    const journal: HotJournal = new HotJournal(dir, { watcherGraceMs: 400, replay: (_k, abs) => replayed.push(abs) });
    await journal.start();
    let n = 0;
    const writing = setInterval(() => {
      // a new version every 100 ms, reported 150 ms later
      const f = file(`src/pages/w${n++}.astro`);
      void fs.writeFile(f, 'x').then(() => setTimeout(() => journal.record('add', f), 150));
    }, 100);
    try {
      await journal.reconcile();
    } finally {
      clearInterval(writing);
    }
    expect(replayed).toEqual([]);
    await new Promise((r) => setTimeout(r, 250));
  });
});
