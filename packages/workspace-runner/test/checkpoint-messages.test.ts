import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CHECKPOINT_DESCRIPTION_MAX_LENGTH,
  createCheckpoint,
  describeCheckpointChanges,
  listCheckpoints,
} from '../src/checkpoints-and-git.js';
import { AGENT_TURN_CHECKPOINT_FALLBACK } from '../src/pi-runtime.js';

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec('git', args, { cwd })).stdout.trim();
const cleanup: string[] = [];
afterEach(async () => {
  for (const d of cleanup.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

const M = (p: string) => ({ status: 'M', path: p });
const A = (p: string) => ({ status: 'A', path: p });
const D = (p: string) => ({ status: 'D', path: p });

describe('describeCheckpointChanges', () => {
  it('names pages by their address on the site', () => {
    expect(describeCheckpointChanges([M('src/pages/about.astro')])).toBe('Update page /about');
    expect(describeCheckpointChanges([M('src/pages/index.astro')])).toBe('Update page /');
    expect(describeCheckpointChanges([M('src/pages/events/index.astro')])).toBe('Update page /events');
    expect(describeCheckpointChanges([M('src/pages/blog/easter.md')])).toBe('Update page /blog/easter');
    expect(describeCheckpointChanges([M('src/pages/events.astro'), M('src/pages/events/picnic.mdx')])).toBe(
      'Update pages /events, /events/picnic',
    );
  });

  it('says whether things were added, removed or changed', () => {
    expect(describeCheckpointChanges([A('src/pages/picnic.astro')])).toBe('Add page /picnic');
    expect(describeCheckpointChanges([D('src/pages/old.astro'), D('public/old.png')])).toBe(
      'Remove page /old and 1 file',
    );
    expect(describeCheckpointChanges([A('src/pages/picnic.astro'), M('src/pages/index.astro')])).toBe(
      'Update pages /, /picnic',
    );
    expect(describeCheckpointChanges([A('public/logo.png')])).toBe('Add public/logo.png');
  });

  it('counts other files next to pages, and names them when no page changed', () => {
    expect(
      describeCheckpointChanges([M('src/pages/about.astro'), M('src/styles/site.css'), A('public/team.jpg')]),
    ).toBe('Update page /about and 2 files');
    expect(describeCheckpointChanges([M('src/styles/site.css'), M('public/logo.png')])).toBe(
      'Update public/logo.png, src/styles/site.css',
    );
    expect(
      describeCheckpointChanges([M('src/a.css'), M('public/b.png'), M('src/c.ts'), M('src/d.ts')], 45),
    ).toBe('Update public/b.png, src/a.css and 2 more');
  });

  it('is the same text whatever order git lists the changes in', () => {
    const changes = [M('src/pages/b.astro'), A('src/components/Hero.astro'), M('src/pages/a.astro'), D('public/x.png')];
    const expected = 'Update pages /a, /b and 2 files';
    expect(describeCheckpointChanges(changes)).toBe(expected);
    expect(describeCheckpointChanges([...changes].reverse())).toBe(expected);
    expect(describeCheckpointChanges([changes[2]!, changes[0]!, changes[3]!, changes[1]!, changes[0]!])).toBe(expected);
  });

  it('stays within the length limit however much changed', () => {
    const manyPages = Array.from({ length: 40 }, (_, i) => M(`src/pages/ministries/section-${i}/overview.astro`));
    const text = describeCheckpointChanges([...manyPages, M('src/styles/site.css')]);
    expect(text.length).toBeLessThanOrEqual(CHECKPOINT_DESCRIPTION_MAX_LENGTH);
    expect(text).toBe('Update pages /ministries/section-0/overview and 40 more');

    const longName = M(`src/pages/${'very-long-directory-name/'.repeat(6)}page.astro`);
    expect(describeCheckpointChanges([longName])).toBe('Update 1 page');
    expect(describeCheckpointChanges([longName, M('a.css'), M('b.css')])).toBe('Update 1 page and 2 files');
    expect(describeCheckpointChanges([M(`public/${'x'.repeat(100)}.png`), M('a.css')])).toBe('Update a.css and 1 more');
    expect(describeCheckpointChanges([M(`public/${'x'.repeat(100)}.png`), M(`public/${'y'.repeat(100)}.png`)])).toBe(
      'Update 2 files',
    );
    for (const max of [10, 20, 30, 50]) {
      expect(describeCheckpointChanges([...manyPages, M('a.css')], max).length).toBeLessThanOrEqual(max);
    }
  });

  it('never produces text that breaks the one-line message or the checkpoint list format', () => {
    const text = describeCheckpointChanges([M('public/odd|name\n.png'), M('public/tab\tname.png')]);
    expect(text).not.toMatch(/[|\r\n\t]/);
    expect(text.startsWith('Update ')).toBe(true);
    // Prefixes other code reads back from checkpoint messages are never produced
    expect(describeCheckpointChanges([M('src/pages/Undo to abc1234.astro')])).not.toMatch(/^Undo to|^Inline edit in/);
  });

  it('has nothing to say about no changes', () => {
    expect(describeCheckpointChanges([])).toBe('');
    expect(describeCheckpointChanges([M('  ')])).toBe('');
  });
});

describe('createCheckpoint with described changes', () => {
  const identity = { botName: 'Halley', botEmail: 'halley@x.test', editorName: 'Sarah', editorEmail: 'sarah@x.test' };

  async function repo(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-ckpt-msg-'));
    cleanup.push(dir);
    await git(dir, 'init', '-q', '-b', 'main');
    await git(dir, 'config', 'user.name', 'T');
    await git(dir, 'config', 'user.email', 't@x.test');
    await fs.mkdir(path.join(dir, 'src/pages'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src/pages/index.astro'), '<p>Hello</p>\n');
    await fs.writeFile(path.join(dir, 'src/pages/old.astro'), '<p>Old</p>\n');
    await git(dir, 'add', '-A');
    await git(dir, 'commit', '-qm', 'init');
    return dir;
  }

  it('names the agent turn checkpoint after what it changed, keeping the checkpoint prefix and co-author', async () => {
    const dir = await repo();
    const base = await git(dir, 'rev-parse', 'HEAD');
    await fs.writeFile(path.join(dir, 'src/pages/index.astro'), '<p>Hello Easter</p>\n');
    await fs.mkdir(path.join(dir, 'public'), { recursive: true });
    await fs.writeFile(path.join(dir, 'public/lily.png'), 'png');

    const ckpt = await createCheckpoint(dir, AGENT_TURN_CHECKPOINT_FALLBACK, identity, { describeChanges: true });
    expect(ckpt).not.toBeNull();
    expect(ckpt!.message).toBe('halley-checkpoint: Update page / and 1 file');
    expect(await git(dir, 'log', '-1', '--format=%B')).toBe(
      'halley-checkpoint: Update page / and 1 file\n\nCo-authored-by: Sarah <sarah@x.test>',
    );
    expect(await git(dir, 'log', '-1', '--format=%an <%ae>')).toBe('Halley <halley@x.test>');

    // Additions and removals read as such
    await fs.writeFile(path.join(dir, 'src/pages/picnic.astro'), '<p>Picnic</p>\n');
    expect((await createCheckpoint(dir, 'fallback', identity, { describeChanges: true }))!.message).toBe(
      'halley-checkpoint: Add page /picnic',
    );
    await fs.rm(path.join(dir, 'src/pages/old.astro'));
    expect((await createCheckpoint(dir, 'fallback', identity, { describeChanges: true }))!.message).toBe(
      'halley-checkpoint: Remove page /old',
    );

    // The history list still reads every checkpoint
    const listed = await listCheckpoints(dir, base);
    expect(listed.map((c) => c.message)).toEqual([
      'halley-checkpoint: Remove page /old',
      'halley-checkpoint: Add page /picnic',
      'halley-checkpoint: Update page / and 1 file',
    ]);
    expect(listed.every((c) => /^[0-9a-f]{40}$/.test(c.sha))).toBe(true);
  });

  it('a file name with a pipe cannot break the checkpoint list', async () => {
    const dir = await repo();
    const base = await git(dir, 'rev-parse', 'HEAD');
    await fs.writeFile(path.join(dir, 'notes|draft.txt'), 'x');
    const ckpt = await createCheckpoint(dir, 'fallback', identity, { describeChanges: true });
    expect(ckpt!.message).toBe('halley-checkpoint: Add notes draft.txt');
    const listed = await listCheckpoints(dir, base);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.sha).toBe(ckpt!.sha);
  });

  it('callers that pass their own summary keep it (inline edits, undo, syncs)', async () => {
    const dir = await repo();
    await fs.writeFile(path.join(dir, 'src/pages/index.astro'), '<p>Edited inline</p>\n');
    const ckpt = await createCheckpoint(dir, 'Inline edit in src/pages/index.astro', identity);
    expect(ckpt!.message).toBe('halley-checkpoint: Inline edit in src/pages/index.astro');
  });

  it('the fallback for an agent turn is no longer the old fixed text', () => {
    expect(AGENT_TURN_CHECKPOINT_FALLBACK).toBe('Update website');
  });

  it('returns null when there is nothing to commit', async () => {
    const dir = await repo();
    expect(await createCheckpoint(dir, 'fallback', identity, { describeChanges: true })).toBeNull();
  });
});
