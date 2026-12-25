import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveEditorRelFile } from '../src/index.js';

describe('resolveEditorRelFile with a site behind a symlink', () => {
  let tmp: string;
  let real: string;
  let link: string;

  beforeEach(async () => {
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'halley-symlinked-root-')));
    real = path.join(tmp, 'real-site');
    link = path.join(tmp, 'linked-site');
    await fs.mkdir(path.join(real, 'src/pages'), { recursive: true });
    await fs.writeFile(path.join(real, 'src/pages/index.astro'), '<p>Hi</p>');
    await fs.writeFile(path.join(tmp, 'outside.astro'), '<p>Outside</p>');
    await fs.symlink(real, link);
  });
  afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

  it('finds the file whichever of the two spellings the root and the file use', () => {
    for (const root of [real, link]) {
      for (const file of [path.join(real, 'src/pages/index.astro'), path.join(link, 'src/pages/index.astro'), 'src/pages/index.astro']) {
        expect(resolveEditorRelFile(root, file)).toBe('src/pages/index.astro');
      }
    }
  });

  it('still reports a file outside the site as outside, whether or not it exists', () => {
    for (const root of [real, link]) {
      for (const file of [path.join(tmp, 'outside.astro'), path.join(tmp, 'missing.astro'), '../outside.astro']) {
        expect(resolveEditorRelFile(root, file)).toMatch(/^\.\.\//);
      }
    }
  });
});
