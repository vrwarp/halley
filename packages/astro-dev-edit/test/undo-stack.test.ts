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
});
