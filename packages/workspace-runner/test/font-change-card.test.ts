import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { countChanges } from '@halley/shared';
import { buildChangeCards } from '../src/visual-diff.js';

it('shows an installed font as one change, by name', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-font-card-'));
  try {
    await fs.mkdir(path.join(root, 'src/fonts/noto-serif-tc'), { recursive: true });
    await fs.writeFile(path.join(root, 'src/fonts/noto-serif-tc/noto-serif-tc.css'), '@font-face {\n  font-family: "Noto Serif TC";\n}\n');
    const file = (p: string) => ({ path: p, status: 'added' as const, additions: 1, deletions: 0, diff: '' });
    const changes = [file('src/pages/zh.astro'), file('src/fonts/noto-serif-tc/noto-serif-tc.css'), ...Array.from({ length: 108 }, (_, i) => file(`src/fonts/noto-serif-tc/part-${i}.woff2`))];
    expect(countChanges(changes)).toBe(2);
    const cards = await buildChangeCards(root, changes, { baseRef: 'origin/main', editorName: 'Ann' });
    expect(cards).toHaveLength(2);
    expect(cards[1]).toMatchObject({ title: 'Font: Noto Serif TC', summary: 'Added (109 files)', grouped: true });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
