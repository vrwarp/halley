import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { scanBareGitRepo } from '../src/astro-optimizer.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE_DIR = path.resolve(__dirname, '../../../example');
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.astro', '.git']);

async function copyStarterTree(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name) || entry.name === 'package-lock.json') continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyStarterTree(srcPath, destPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

describe('example/ starter template', () => {
  it('scores 100/100 with zero optimizer findings in scanBareGitRepo', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-example-starter-'));
    const workDir = path.join(root, 'work');
    const bareDir = path.join(root, 'mirror.git');

    try {
      await copyStarterTree(EXAMPLE_DIR, workDir);
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: workDir });
      await execFileAsync('git', ['config', 'user.name', 'Test Admin'], { cwd: workDir });
      await execFileAsync('git', ['config', 'user.email', 'admin@example.com'], { cwd: workDir });
      await execFileAsync('git', ['add', '-A'], { cwd: workDir });
      await execFileAsync('git', ['commit', '-m', 'Initial commit'], { cwd: workDir });
      await execFileAsync('git', ['clone', '--bare', workDir, bareDir]);

      const { report } = await scanBareGitRepo(bareDir, {
        repoSlug: 'example/starter-site',
        baseBranch: 'main',
      });

      expect(report.findings).toEqual([]);
      expect(report.score).toBe(100);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
