import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EditUndoStack, PerFileMutex } from '../src/index.js';

describe('EditUndoStack pairing and concurrency', () => {
  it('record() returns the id undo later reports, and null for an edit that changed nothing', () => {
    const stack = new EditUndoStack();
    expect(stack.record({ relFile: 'src/pages/a.astro', summary: 'noop', beforeSource: 'x', afterSource: 'x' })).toBeNull();
    expect(stack.getStatus().canUndo).toBe(false);
    const id = stack.record({ relFile: 'src/pages/a.astro', summary: 'edit', beforeSource: 'x', afterSource: 'y' });
    expect(id).toMatch(/^edit-/);
    expect(stack.getStatus().undoCount).toBe(1);
  });

  it('overlapping undo requests each take their own entry (no bogus 409 on a quick Ctrl+Z burst)', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-undo-stack-'));
    try {
      const rel = 'src/pages/burst.astro';
      const abs = path.join(tmp, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      const versions = ['<p>0</p>\n', '<p>1</p>\n', '<p>2</p>\n', '<p>3</p>\n'];
      const stack = new EditUndoStack();
      const ids: Array<string | null> = [];
      for (let i = 1; i < versions.length; i++) {
        ids.push(stack.record({ relFile: rel, summary: `edit ${i}`, beforeSource: versions[i - 1]!, afterSource: versions[i]! }));
      }
      await fs.writeFile(abs, versions[3]!);
      const lock = new PerFileMutex();

      const results = await Promise.all([stack.undo(tmp, lock), stack.undo(tmp, lock), stack.undo(tmp, lock)]);
      expect(results.map((r) => r.ok)).toEqual([true, true, true]);
      expect(results.map((r) => (r.ok ? r.id : null))).toEqual([ids[2], ids[1], ids[0]]);
      expect(await fs.readFile(abs, 'utf8')).toBe(versions[0]);

      const redone = await Promise.all([stack.redo(tmp, lock), stack.redo(tmp, lock)]);
      expect(redone.map((r) => r.ok)).toEqual([true, true]);
      expect(await fs.readFile(abs, 'utf8')).toBe(versions[2]);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('coalesces consecutive edits with the same coalesceKey into a single undo step and pops on net no-op', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-undo-coalesce-'));
    try {
      const rel = 'src/pages/style.astro';
      const abs = path.join(tmp, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      const stack = new EditUndoStack();
      const lock = new PerFileMutex();

      const id1 = stack.record({
        relFile: rel,
        summary: 'set font',
        beforeSource: '<p>hi</p>\n',
        afterSource: '<p class="font-serif">hi</p>\n',
        coalesceKey: 'style:1:a',
      });
      const id2 = stack.record({
        relFile: rel,
        summary: 'set size',
        beforeSource: '<p class="font-serif">hi</p>\n',
        afterSource: '<p class="font-serif text-xl">hi</p>\n',
        coalesceKey: 'style:1:a',
      });
      const id3 = stack.record({
        relFile: rel,
        summary: 'set color',
        beforeSource: '<p class="font-serif text-xl">hi</p>\n',
        afterSource: '<p class="font-serif text-xl text-amber-700">hi</p>\n',
        coalesceKey: 'style:1:a',
      });

      expect(id1).toBeTruthy();
      expect(id2).toBe(id1);
      expect(id3).toBe(id1);
      expect(stack.getStatus().undoCount).toBe(1);

      await fs.writeFile(abs, '<p class="font-serif text-xl text-amber-700">hi</p>\n');
      const undone = await stack.undo(tmp, lock);
      expect(undone.ok).toBe(true);
      if (undone.ok) expect(undone.id).toBe(id1);
      expect(await fs.readFile(abs, 'utf8')).toBe('<p>hi</p>\n');
      expect(stack.getStatus().canUndo).toBe(false);

      // Coalescing back to original source pops the entry and returns null
      const id4 = stack.record({
        relFile: rel,
        summary: 'set font',
        beforeSource: '<p>hi</p>\n',
        afterSource: '<p class="font-serif">hi</p>\n',
        coalesceKey: 'style:2:a',
      });
      expect(id4).toBeTruthy();
      expect(stack.getStatus().undoCount).toBe(1);
      const id5 = stack.record({
        relFile: rel,
        summary: 'reset font',
        beforeSource: '<p class="font-serif">hi</p>\n',
        afterSource: '<p>hi</p>\n',
        coalesceKey: 'style:2:a',
      });
      expect(id5).toBeNull();
      expect(stack.getStatus().undoCount).toBe(0);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('refuses to undo a file that changed afterwards, and points to Version history by its name in the app', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-undo-stale-'));
    try {
      const rel = 'src/pages/stale.astro';
      const abs = path.join(tmp, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      const stack = new EditUndoStack();
      stack.record({ relFile: rel, summary: 'edit', beforeSource: '<p>0</p>\n', afterSource: '<p>1</p>\n' });
      await fs.writeFile(abs, '<p>changed by something else</p>\n');

      const undone = await stack.undo(tmp, new PerFileMutex());
      expect(undone.ok).toBe(false);
      if (!undone.ok) {
        expect(undone.code).toBe(409);
        expect(undone.error).toBe('This page changed since this edit. Use Version history to restore an earlier version.');
      }
      expect(await fs.readFile(abs, 'utf8')).toBe('<p>changed by something else</p>\n');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
