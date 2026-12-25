import { execFile, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { AstroDevManager } from '../src/astro-manager.js';
import { ManualClock } from '../src/clock.js';
import {
  createCheckpoint,
  hasProtectedPathChanges,
  commitVirtualMergeResolution,
  listCheckpoints,
  sanitizeProtectedPaths,
  startRevertCommits,
  undoToCheckpoint,
  virtualMergeWithBase,
} from '../src/checkpoints-and-git.js';
import { UploadManager } from '../src/uploads.js';
import { runAllVerificationChecks, runAstroHygieneGuard } from '../src/verify.js';

const execFileAsync = promisify(execFile);

const identity = {
  botName: 'Halley Bot',
  botEmail: 'halley-bot@users.noreply.github.com',
  editorName: 'Sarah',
  editorEmail: 'sarah@thecrossing.website',
};

/** Event-loop turns until `cond` holds (no timed sleeps). */
async function until(cond: () => boolean, maxTurns = 50_000): Promise<void> {
  for (let i = 0; i < maxTurns; i++) {
    if (cond()) return;
    await new Promise<void>((r) => setImmediate(r));
  }
  throw new Error('condition never became true');
}

describe('workspace-runner git, protection & hygiene', () => {
  it('protects .github/** from rogue edits, creates checkpoints with Co-authored-by, and supports undo', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-ws-test-'));
    try {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: tmp });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: tmp });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmp });

      await fs.mkdir(path.join(tmp, '.github/workflows'), { recursive: true });
      await fs.writeFile(path.join(tmp, '.github/workflows/ci.yml'), 'name: CI\n');
      await fs.mkdir(path.join(tmp, 'src/pages'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'src/pages/index.astro'), '<p>Initial</p>\n');
      await execFileAsync('git', ['add', '-A'], { cwd: tmp });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: tmp });

      const { stdout: baseShaRaw } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: tmp });
      const baseSha = baseShaRaw.trim();

      // Simulate rogue bash edit to .github/workflows/ci.yml + legitimate page edit
      await fs.writeFile(path.join(tmp, '.github/workflows/ci.yml'), 'name: HACKED\n');
      await fs.writeFile(path.join(tmp, 'src/pages/index.astro'), '<p>Updated</p>\n');

      const ckpt1 = await createCheckpoint(tmp, 'Update homepage', identity);
      expect(ckpt1).not.toBeNull();

      // Verify .github/workflows/ci.yml was automatically restored
      const ciContent = await fs.readFile(path.join(tmp, '.github/workflows/ci.yml'), 'utf8');
      expect(ciContent).toBe('name: CI\n');
      expect(await hasProtectedPathChanges(tmp, baseSha)).toEqual([]);

      // Verify Co-authored-by trailer
      const { stdout: commitBody } = await execFileAsync('git', ['log', '-1', '--format=%B'], { cwd: tmp });
      expect(commitBody).toContain('Co-authored-by: Sarah <sarah@thecrossing.website>');

      // Second edit & undo back to baseSha
      await fs.writeFile(path.join(tmp, 'src/pages/index.astro'), '<p>Updated 2</p>\n');
      await createCheckpoint(tmp, 'Second update', identity);

      const history = await listCheckpoints(tmp, baseSha);
      expect(history.length).toBe(2);

      await undoToCheckpoint(tmp, baseSha, identity);
      const restored = await fs.readFile(path.join(tmp, 'src/pages/index.astro'), 'utf8');
      expect(restored).toBe('<p>Initial</p>\n');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('hygiene guard catches hardcoded root-relative links and missing public assets (images & PDFs)', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-hygiene-test-'));
    try {
      await fs.mkdir(path.join(tmp, 'src/pages'), { recursive: true });
      await fs.mkdir(path.join(tmp, 'public/images'), { recursive: true });
      await fs.writeFile(
        path.join(tmp, 'src/pages/index.astro'),
        [
          `<a href="/im-new">Visit</a>`,
          `<a href={url('/im-new')}>Safe route</a>`,
          `<img src={url('/images/missing.webp')} />`,
          `<a href={url('/docs/bulletin.pdf')}>Bulletin</a>`,
        ].join('\n'),
      );

      const res = await runAstroHygieneGuard(tmp, '/thecrossing.website');
      expect(res.passed).toBe(false);
      expect(res.output).toContain('hardcoded root-relative path');
      expect(res.output).toContain('missing public asset /images/missing.webp');
      expect(res.output).toContain('missing public asset /docs/bulletin.pdf');
      expect(res.output).not.toContain('missing public asset /im-new');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('merges cleanly, resolves multi-checkpoint conflicts once, rejects leftover markers, and preserves live updates on post-sync undo', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-merge-test-'));
    try {
      const bare = path.join(tmp, 'remote.git');
      const wsA = path.join(tmp, 'wsA');
      const wsB = path.join(tmp, 'wsB');

      await execFileAsync('git', ['init', '--bare', '-b', 'main', bare]);
      await execFileAsync('git', ['clone', bare, wsA]);
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: wsA });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsA });
      await fs.writeFile(path.join(wsA, 'page.txt'), 'line 1\n');
      await fs.writeFile(path.join(wsA, 'other.txt'), 'other initial\n');
      await execFileAsync('git', ['add', '-A'], { cwd: wsA });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: wsA });
      await execFileAsync('git', ['push', 'origin', 'main'], { cwd: wsA });

      // Clone wsB on a feature branch and make TWO checkpoints touching page.txt
      await execFileAsync('git', ['clone', bare, wsB]);
      await execFileAsync('git', ['checkout', '-b', 'halley/edit-1'], { cwd: wsB });
      await fs.writeFile(path.join(wsB, 'page.txt'), 'line 1 (editor B v1)\n');
      const ckptB1 = await createCheckpoint(wsB, 'Edit B v1', identity);
      expect(ckptB1).not.toBeNull();

      await fs.writeFile(path.join(wsB, 'page.txt'), 'line 1 (editor B v2)\n');
      await createCheckpoint(wsB, 'Edit B v2', identity);

      // Advance main in wsA: modify both page.txt (conflicts) and other.txt (non-conflicting)
      await fs.writeFile(path.join(wsA, 'page.txt'), 'line 1 (editor A)\n');
      await fs.writeFile(path.join(wsA, 'other.txt'), 'other updated by Grace\n');
      await execFileAsync('git', ['add', '-A'], { cwd: wsA });
      await execFileAsync('git', ['commit', '-m', 'Grace live update'], { cwd: wsA });
      await execFileAsync('git', ['push', 'origin', 'main'], { cwd: wsA });

      // The legacy working-tree-marker merge (`mergeWithBase` + agent resolver holding the repo
      // lock) was removed; the virtual merge reports conflicts without touching the tree.
      const vres = await virtualMergeWithBase(wsB, { baseBranch: 'main', identity });
      expect(vres.status).toBe('conflict');
      expect(vres.conflictedFiles).toEqual(['page.txt']);
      expect(await fs.readFile(path.join(wsB, 'page.txt'), 'utf8')).toBe('line 1 (editor B v2)\n');

      // 1. A resolution that still carries conflict markers is rejected; nothing is applied
      const bad = await commitVirtualMergeResolution(wsB, {
        virtualTreeSha: vres.virtualTreeSha,
        preSyncSha: vres.preSyncSha,
        newBaseSha: vres.newBaseSha,
        resolvedFiles: [{ path: 'page.txt', content: '<<<<<<< HEAD\nbad\n=======\nstill bad\n>>>>>>> main\n' }],
        identity,
      });
      expect(bad.ok).toBe(false);
      const mergeHeadExists = await fs
        .access(path.join(wsB, '.git', 'MERGE_HEAD'))
        .then(() => true)
        .catch(() => false);
      expect(mergeHeadExists).toBe(false);
      expect(await fs.readFile(path.join(wsB, 'page.txt'), 'utf8')).toBe('line 1 (editor B v2)\n');

      // 2. Resolved ONCE (not once per checkpoint) and committed as a 2-parent merge
      const committed = await commitVirtualMergeResolution(wsB, {
        virtualTreeSha: vres.virtualTreeSha,
        preSyncSha: vres.preSyncSha,
        newBaseSha: vres.newBaseSha,
        resolvedFiles: [{ path: 'page.txt', content: 'line 1 (A + B v2)\n' }],
        identity,
      });
      expect(committed.ok).toBe(true);
      const outcome = { newBaseSha: vres.newBaseSha };
      expect(outcome.newBaseSha).toBeTruthy();
      expect(await fs.readFile(path.join(wsB, 'page.txt'), 'utf8')).toBe('line 1 (A + B v2)\n');
      expect(await fs.readFile(path.join(wsB, 'other.txt'), 'utf8')).toBe('other updated by Grace\n');

      // 3. listCheckpoints with newBaseSha uses --first-parent: excludes Grace's upstream commit and marks sync boundary
      const ckpts = await listCheckpoints(wsB, outcome.newBaseSha!);
      expect(ckpts.some((c) => c.message.includes('Grace live update'))).toBe(false);
      expect(ckpts[0]?.isSyncBoundary).toBe(true);
      expect(ckpts.some((c) => c.summary === 'Edit B v1')).toBe(true);

      // 4. Undo to pre-sync checkpoint ckptB1 must PRESERVE Grace's live update to other.txt!
      await undoToCheckpoint(wsB, ckptB1!.sha, identity);
      expect(await fs.readFile(path.join(wsB, 'other.txt'), 'utf8')).toBe('other updated by Grace\n');
      expect(await sanitizeProtectedPaths(wsB)).toBe(false);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('strips EXIF/GPS metadata at upload time while applying EXIF orientation', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-upload-test-'));
    try {
      // Create a 40x20 JPEG with EXIF Orientation=6 (90deg CW -> upright 20x40) and GPS/EXIF tags
      const rawWithExif = await sharp({
        create: { width: 40, height: 20, channels: 3, background: { r: 200, g: 120, b: 60 } },
      })
        .jpeg()
        .withMetadata({
          orientation: 6,
          exif: {
            IFD0: { Make: 'TestPhone', ImageDescription: 'Secret GPS Location' },
          },
        })
        .toBuffer();

      const beforeMeta = await sharp(rawWithExif).metadata();
      expect(beforeMeta.exif).toBeDefined();
      expect(beforeMeta.orientation).toBe(6);

      const manager = new UploadManager(tmp);
      const staged = await manager.stageImage('portrait.jpg', 'image/jpeg', rawWithExif);
      const resolved = await manager.resolveStagedFile(staged.stagedId);
      expect(resolved).not.toBeNull();

      const afterMeta = await sharp(resolved!.bytes).metadata();
      // EXIF stripped completely, and pixel dimensions rotated upright (20x40)
      expect(afterMeta.exif).toBeUndefined();
      expect(afterMeta.width).toBe(20);
      expect(afterMeta.height).toBe(40);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('strips ANSI codes and compacts passing run_checks output while preserving full failing output', async () => {
    const { formatCompactCheckSummary, stripAnsi } = await import('../src/verify.js');
    expect(stripAnsi('\u001b[32m✓ Completed\u001b[39m')).toBe('✓ Completed');

    const summary = formatCompactCheckSummary([
      {
        name: 'Production build',
        command: 'npm run build',
        passed: true,
        durationMs: 9500,
        output: [
          '\u001b[2m08:50:01\u001b[22m ▶ src/pages/poetry.astro',
          '\u001b[2m08:50:01\u001b[22m   └─ /poetry/index.html (+5ms)',
          '08:50:02 [build] 95 page(s) built in 6.21s',
          '  Indexed 89 pages',
        ].join('\n'),
      },
      {
        name: 'Verify (seo)',
        command: 'npm run verify:seo',
        passed: false,
        durationMs: 400,
        output: '\u001b[31mMissing meta description on /poetry\u001b[39m\nLine 2 detail',
      },
    ]);

    expect(summary).toContain('[PASS] Production build (9500ms) — 08:50:02 [build] 95 page(s) built in 6.21s · Indexed 89 pages');
    expect(summary).not.toContain('/poetry/index.html');
    expect(summary).toContain('[FAIL] Verify (seo) (400ms)\nMissing meta description on /poetry\nLine 2 detail');
  });

  it('serializes concurrent runAllVerificationChecks invocations via single-flight lock', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-verify-lock-'));
    try {
      const logFile = path.join(tmp, 'events.log');
      await fs.writeFile(
        path.join(tmp, '.halley.json'),
        JSON.stringify({
          checks: [
            {
              name: 'Overlap detector',
              command: `echo start >> ${logFile}; sleep 0.08; echo end >> ${logFile}`,
            },
          ],
        }),
      );
      const [r1, r2] = await Promise.all([
        runAllVerificationChecks(tmp),
        runAllVerificationChecks(tmp),
      ]);
      expect(r1.allPassed).toBe(true);
      expect(r2.allPassed).toBe(true);
      const lines = (await fs.readFile(logFile, 'utf8')).trim().split(/\r?\n/);
      expect(lines).toEqual(['start', 'end', 'start', 'end']);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('auto-restarts AstroDevManager on unexpected exit, pauses/resumes cleanly, and marks crashed after budget exhausted', async () => {
    const procs: Array<EventEmitter & { exitCode: number | null; kill: () => boolean }> = [];
    const clock = new ManualClock();
    const mgr = new AstroDevManager({
      clock,
      repoRoot: '/tmp',
      sessionId: 'test-astro',
      astroPort: 4321,
      runnerPort: 4100,
      isReadOnly: () => false,
      onPatched: () => {},
      restartDelaysMs: [20, 20],
      crashWindowMs: 60_000,
      spawnAstro: () => {
        const fake = Object.assign(new EventEmitter(), {
          exitCode: null as number | null,
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          kill: () => {
            if (fake.exitCode === null) {
              fake.exitCode = 0;
              fake.emit('exit', 0, 'SIGTERM');
            }
            return true;
          },
        });
        procs.push(fake);
        return fake as unknown as ChildProcess;
      },
      probeReady: async () => true,
    });

    await mgr.start();
    expect(mgr.getStatus().ready).toBe(true);
    expect(mgr.getStatus().state).toBe('ready');
    expect(procs.length).toBe(1);

    await mgr.pause();
    expect(mgr.getStatus().state).toBe('paused');
    expect(mgr.getStatus().crashCount).toBe(0);
    await mgr.resume();
    expect(mgr.getStatus().state).toBe('ready');
    expect(procs.length).toBe(2);

    procs[1]!.exitCode = 137;
    procs[1]!.emit('exit', 137, 'SIGKILL');
    clock.advance(19);
    expect(procs.length).toBe(2); // restart backoff runs on the injected clock
    clock.advance(1);
    await until(() => procs.length === 3 && mgr.getStatus().state === 'ready');

    procs[2]!.exitCode = 137;
    procs[2]!.emit('exit', 137, 'SIGKILL');
    clock.advance(20);
    await until(() => procs.length === 4 && mgr.getStatus().state === 'ready');

    procs[3]!.exitCode = 137;
    procs[3]!.emit('exit', 137, 'SIGKILL');
    expect(mgr.getStatus().state).toBe('crashed'); // budget exhausted: decided synchronously
    clock.advance(60_000);
    expect(procs.length).toBe(4);

    await mgr.stop();
  });

  it('configures claude-haiku-5-5 compaction below its 100K 5x tariff cliff and compacts in Pi Durable before crossing 100K', async () => {
    const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context');
    const { createModels } = await import('@earendil-works/pi-ai/models');
    const { anthropicProvider } = await import('@earendil-works/pi-ai/providers/anthropic');
    const { fauxAssistantMessage, fauxProvider } = await import('@earendil-works/pi-ai/providers/faux');
    const { CompactionEntry, createRegistry, Harness, MemoryStorage } = await import('@earendil-works/pi-durable');
    const { buildCompactionSettings } = await import('../src/pi-runtime.js');

    // 1. Validate thresholds against the real pi-ai Anthropic catalog
    const realCatalog = anthropicProvider().getModels();
    const settings = buildCompactionSettings(realCatalog);

    expect(settings.enabled).toBe(true);
    expect(settings.reserveTokens).toBe(20_000);
    expect(settings.keepRecentTokens).toBe(20_000);
    expect(settings.backgroundTokens).toBe(32_768);

    // claude-haiku-5-5 (1M window, 5x cliff > 100K): block at 80K, background at 64K, keep 16K
    const haiku55 = realCatalog.find((m) => m.id === 'claude-haiku-5-5')!;
    expect(haiku55.contextWindow).toBe(1_000_000);
    const haikuOverride = settings.modelOverrides['anthropic/claude-haiku-5-5']!;
    expect(haikuOverride).toEqual({
      reserveTokens: 920_000,
      keepRecentTokens: 16_000,
      backgroundTokens: 16_000,
    });
    const haikuBlocking = haiku55.contextWindow - haikuOverride.reserveTokens!;
    const haikuBackground = haikuBlocking - haikuOverride.backgroundTokens!;
    expect(haikuBlocking).toBe(80_000);
    expect(haikuBackground).toBe(64_000);

    // 1M flat-priced models (sonnet-5-5, opus-5-5): block at 800K, background at 700K, keep 60K
    expect(settings.modelOverrides['anthropic/claude-sonnet-5-5']).toEqual({
      reserveTokens: 200_000,
      keepRecentTokens: 60_000,
      backgroundTokens: 100_000,
    });
    expect(settings.modelOverrides['anthropic/claude-opus-5-5']).toEqual({
      reserveTokens: 200_000,
      keepRecentTokens: 60_000,
      backgroundTokens: 100_000,
    });

    // 200K models inherit base policy
    expect(settings.modelOverrides['anthropic/claude-haiku-4-5']).toBeUndefined();

    // 2. End-to-end Pi Durable Harness check: a 1M claude-haiku-5-5 session compacts above 80K (well below 100K & 1M)
    const faux = fauxProvider({
      provider: 'anthropic',
      models: [{ id: 'claude-haiku-5-5', contextWindow: 1_000_000, maxTokens: 128_000 }],
    });
    const models = createModels();
    models.setProvider(faux.provider);

    let maxObservedPromptTokens = 0;
    faux.setResponses([
      () => fauxAssistantMessage('Turn 1 complete.'),
      () => fauxAssistantMessage('Turn 2 complete.'),
      // Summarization call triggered before Turn 3 runs (~85K > 80K blocking threshold)
      () =>
        fauxAssistantMessage(
          '## Goal\nEdit site\n\n## Constraints & Preferences\n- (none)\n\n## Progress\n### Done\n- [x] Turns 1-2\n\n### In Progress\n- [ ] Turn 3\n\n### Blocked\n- (none)\n\n## Key Decisions\n- None\n\n## Next Steps\n1. Finish Turn 3\n\n## Critical Context\n- (none)',
        ),
      (ctx) => {
        const approxPromptChars = ctx.messages
          .map((m) => JSON.stringify(m.content).length)
          .reduce((a, b) => a + b, 0);
        maxObservedPromptTokens = Math.max(maxObservedPromptTokens, Math.ceil(approxPromptChars / 4));
        return fauxAssistantMessage('Turn 3 complete after compaction.');
      },
    ]);

    const harness = await Harness.open(
      new MemoryStorage(),
      {
        models,
        registry: createRegistry(),
        settings: {
          compaction: buildCompactionSettings(faux.models),
        },
      },
      BACKGROUND_CONTEXT,
    );

    try {
      const root = await harness.root(BACKGROUND_CONTEXT, {
        agent: {
          model: { provider: 'anthropic', modelId: 'claude-haiku-5-5' },
        },
      });
      harness.resume();

      // ~30K tokens each (105,000 chars / 3.5 estimate ~= 30K; / 4 faux ~= 26.25K)
      const chunk = 'a'.repeat(112_000);
      const sub1 = await root.submit({ type: 'input', requestId: 't1', content: chunk }, BACKGROUND_CONTEXT);
      expect((await sub1.wait(BACKGROUND_CONTEXT)).status).toBe('done');

      const sub2 = await root.submit({ type: 'input', requestId: 't2', content: chunk }, BACKGROUND_CONTEXT);
      expect((await sub2.wait(BACKGROUND_CONTEXT)).status).toBe('done');

      const sub3 = await root.submit({ type: 'input', requestId: 't3', content: chunk }, BACKGROUND_CONTEXT);
      expect((await sub3.wait(BACKGROUND_CONTEXT)).status).toBe('done');

      const watch = await root.watch(BACKGROUND_CONTEXT);
      const compactions = watch.value.entries.filter((e) => CompactionEntry.is(e));
      await watch.stop();

      expect(compactions.length).toBeGreaterThanOrEqual(1);
      // Turn 3 prompt after compaction must stay well under the 100,000-token tariff cliff
      expect(maxObservedPromptTokens).toBeGreaterThan(0);
      expect(maxObservedPromptTokens).toBeLessThan(100_000);
    } finally {
      await harness.close(BACKGROUND_CONTEXT);
    }
  });

  it('enforces shared-container bash guardrails without blocking normal repo commands', async () => {
    const { checkSharedContainerBashCommand, isDependencyMutationCommand } = await import(
      '../src/bash-guard.js'
    );
    const root = '/workspaces/sessions/abc/workspace';

    expect(checkSharedContainerBashCommand('pkill -f astro', root).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('kill -9 1234', root).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('fuser -k 4321/tcp', root).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('npx astro dev', root).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('npm run build', root).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('astro check', root).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('ls ../state', root).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('cat /workspaces/sessions/other/workspace/package.json', root).allowed).toBe(false);

    // Normal repo commands & git ranges must be allowed
    expect(checkSharedContainerBashCommand('rg "Sunday" src/', root).allowed).toBe(true);
    expect(checkSharedContainerBashCommand('git diff main..HEAD', root).allowed).toBe(true);
    expect(checkSharedContainerBashCommand('node -e "console.log(1)"', root).allowed).toBe(true);

    expect(isDependencyMutationCommand('npm install lodash')).toBe(true);
    expect(isDependencyMutationCommand('pnpm add date-fns')).toBe(true);
    expect(isDependencyMutationCommand('rg install src/')).toBe(false);
  });

  it('serializes builds in FIFO order, reports queue positions, and releases locks on session exit or timeout', async () => {
    const { BuildQueueTimeoutError, FifoBuildQueue } = await import('../src/build-queue.js');
    const q = new FifoBuildQueue(5_000);

    const l1 = await q.acquire('s1');
    expect(q.getStatus().activeSessionId).toBe('s1');

    const positionsS2: number[] = [];
    const positionsS3: number[] = [];
    const p2 = q.acquire('s2', { onQueued: (p) => positionsS2.push(p) });
    const p3 = q.acquire('s3', { onQueued: (p) => positionsS3.push(p) });

    expect(positionsS2).toEqual([1]);
    expect(positionsS3).toEqual([2]);
    expect(q.getStatus().queueLength).toBe(2);

    // Releasing s1 advances s2 and updates s3's position to 1
    l1.release();
    const l2 = await p2;
    expect(q.getStatus().activeSessionId).toBe('s2');
    expect(positionsS3).toEqual([2, 1]);

    // Simulating crash of s2 releases s2's lock and advances s3
    q.releaseBySession('s2');
    const l3 = await p3;
    expect(q.getStatus().activeSessionId).toBe('s3');

    // Timeout while s3 holds lock
    await expect(q.acquire('s4', { timeoutMs: 40 })).rejects.toBeInstanceOf(BuildQueueTimeoutError);
    l3.release();
    expect(q.getStatus().activeSessionId).toBeNull();
    void l2;
  });

  it('detaches hardlinked node_modules on copy-on-change before package manager mutations', async () => {
    const { detachHardlinkedNodeModules, readNodeModulesMeta, writeNodeModulesMeta } = await import(
      '../src/nm-cache.js'
    );
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-nm-detach-'));
    try {
      const wsDir = path.join(tmp, 'workspace');
      const stateDir = path.join(tmp, 'state');
      await fs.mkdir(path.join(wsDir, 'node_modules/pkg'), { recursive: true });
      await fs.writeFile(path.join(wsDir, 'package.json'), '{"name":"t"}');
      await fs.writeFile(path.join(wsDir, 'node_modules/pkg/index.js'), 'export default 1;');
      await writeNodeModulesMeta(stateDir, { mode: 'hardlinked', hash: 'abc123' });

      const inoBefore = (await fs.stat(path.join(wsDir, 'node_modules/pkg/index.js'))).ino;
      const detached = await detachHardlinkedNodeModules(wsDir, stateDir);
      expect(detached).toBe(true);
      // W1: detach is copy-on-write — node_modules stays usable (private copies), it is never deleted
      expect(await fs.readFile(path.join(wsDir, 'node_modules/pkg/index.js'), 'utf8')).toBe('export default 1;');
      expect((await fs.stat(path.join(wsDir, 'node_modules/pkg/index.js'))).ino).not.toBe(inoBefore);
      expect((await readNodeModulesMeta(stateDir))?.mode).toBe('detached');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('self-heals an incomplete/empty node_modules directory instead of skipping installation', async () => {
    const { NodeModulesCacheManager } = await import('../src/nm-cache.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-nm-heal-'));
    try {
      const wsDir = path.join(tmp, 'workspace');
      const stateDir = path.join(tmp, 'state');
      const devRepo = path.join(tmp, 'dev-repo');
      await fs.mkdir(path.join(wsDir, 'node_modules'), { recursive: true }); // empty broken dir!
      await fs.mkdir(path.join(devRepo, 'node_modules/astro'), { recursive: true });
      await fs.writeFile(path.join(devRepo, 'node_modules/astro/package.json'), '{"name":"astro"}');
      await fs.writeFile(
        path.join(wsDir, 'package.json'),
        JSON.stringify({ name: 't', dependencies: { astro: '^5.0.0' } }),
      );

      const mgr = new NodeModulesCacheManager(path.join(tmp, 'nm-cache'), path.join(tmp, 'pkg-cache'), 2);
      await mgr.ensureSessionNodeModules({ workspaceDir: wsDir, stateDir, devLocalRepo: devRepo });

      const astroPkg = await fs
        .access(path.join(wsDir, 'node_modules/astro/package.json'))
        .then(() => true)
        .catch(() => false);
      expect(astroPkg).toBe(true);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('survives a session child-process spawn error without crashing the supervisor', async () => {
    const { createWorkspaceSupervisor } = await import('../src/supervisor.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-sup-spawn-err-'));
    try {
      const sessionId = 'spawn-err-session';
      const wsDir = path.join(tmp, 'sessions', sessionId, 'workspace');
      await fs.mkdir(path.join(wsDir, '.git'), { recursive: true });
      await fs.writeFile(path.join(wsDir, 'package.json'), JSON.stringify({ name: 't' }));

      const sup = createWorkspaceSupervisor({
        workspacesDir: tmp,
        controlPlaneInternalUrl: 'http://127.0.0.1:1',
        repo: 'test/site',
        baseBranch: 'main',
        modelId: 'haiku-latest',
        thinkingLevel: 'off',
        gitBotName: 'Bot',
        gitBotEmail: 'bot@example.com',
        warmPoolSize: 0,
        maxActiveWorkspaces: 5,
        runnerEntry: path.join(tmp, 'nonexistent-runner.js'),
        bindHost: '127.0.0.1',
      });

      // Remove workspaceDir right before spawn or pass bad runnerEntry: process exits non-zero,
      // and supervisor must return 500 cleanly and keep serving /health
      const startRes = await sup.app.request(`/api/sessions/${sessionId}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseBranch: 'main',
          workingBranch: 'halley/test',
          baseSha: 'abc1234',
          workspaceToken: 'tok',
        }),
      });
      expect(startRes.status).toBe(500);

      const healthRes = await sup.app.request('/health');
      expect(healthRes.status).toBe(200);
      await sup.stopAll();
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('runShell kills entire process group on timeout and resolves promptly even when grandchildren hold stdout open', async () => {
    const { runShell } = await import('../src/verify.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-runshell-'));
    try {
      const t0 = Date.now();
      // Spawn a background grandchild that inherits stdout and sleeps 30s, then wait
      const res = await runShell(tmp, 'sleep 30 & wait', 400);
      const elapsed = Date.now() - t0;
      expect(res.passed).toBe(false);
      expect(res.output).toContain('[Timed out');
      // Must resolve within a few seconds rather than hanging 30s waiting on the grandchild
      expect(elapsed).toBeLessThan(5_000);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('AstroDevManager stops the dev server before the compiler processes it started', async () => {
    const order: string[] = [];
    const fake = Object.assign(new EventEmitter(), {
      pid: 2 ** 30, // no such process
      exitCode: null as number | null,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: () => {
        if (fake.exitCode !== null) return true;
        order.push('server');
        setTimeout(() => {
          fake.exitCode = 0;
          order.push('server exited');
          fake.emit('exit', 0);
        }, 20);
        return true;
      },
    });
    const groupKill = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === -fake.pid) order.push('group');
      return true;
    });
    try {
      const mgr = new AstroDevManager({
        repoRoot: '/tmp',
        sessionId: 'test-astro-stop-order',
        astroPort: 4331,
        runnerPort: 4111,
        isReadOnly: () => false,
        onPatched: () => {},
        spawnAstro: () => fake as never,
        probeReady: async () => true,
      });
      await mgr.start();
      await mgr.stop();
      expect(order).toEqual(['server', 'server exited', 'group']);
    } finally {
      groupKill.mockRestore();
    }
  });

  it("runShell uses the runner's own PATH: a login profile cannot swap in another toolchain", async () => {
    const { runShell } = await import('../src/verify.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-runshell-path-'));
    const saved = { HOME: process.env.HOME, PATH: process.env.PATH };
    try {
      // What a machine's login files do: put their own toolchain ahead of the inherited one
      await fs.writeFile(path.join(tmp, '.bash_profile'), `export PATH="${tmp}/profile:$PATH"\n`);
      process.env.HOME = tmp;
      process.env.PATH = `${tmp}/runner:${saved.PATH}`;

      const res = await runShell(tmp, 'printf %s "${PATH%%:*}"', 30_000);
      expect(res.output).toBe(`${tmp}/runner`);
    } finally {
      Object.assign(process.env, saved);
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it('AstroDevManager.start resolves immediately once stdout reports Local ready without waiting on slow HTTP probe', async () => {
    let probeCalls = 0;
    const mgr = new AstroDevManager({
      repoRoot: '/tmp',
      sessionId: 'test-astro-stdout-ready',
      astroPort: 4329,
      runnerPort: 4109,
      isReadOnly: () => false,
      onPatched: () => {},
      spawnAstro: () => {
        const fake = Object.assign(new EventEmitter(), {
          exitCode: null as number | null,
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          kill: () => {
            if (fake.exitCode === null) {
              fake.exitCode = 0;
              fake.emit('exit', 0, 'SIGTERM');
            }
            return true;
          },
        });
        setImmediate(() => {
          fake.stdout.emit('data', Buffer.from('  ┃ Local    http://localhost:4329/\n'));
        });
        return fake as unknown as ChildProcess;
      },
      // the HTTP probe never succeeds and its retry sleep is on a manual clock nobody advances:
      // only the stdout line can make start() resolve
      probeReady: async () => {
        probeCalls += 1;
        return false;
      },
      clock: new ManualClock(),
    });

    const t0 = Date.now();
    await mgr.start();
    const elapsed = Date.now() - t0;
    expect(mgr.getStatus().ready).toBe(true);
    expect(mgr.getStatus().state).toBe('ready');
    expect(elapsed).toBeLessThan(2_000);
    expect(probeCalls).toBeLessThanOrEqual(1);
    await mgr.stop();
  });

  it('supervisor fails fast with Astro logs when runner /health reports astroState=crashed', async () => {
    const { createWorkspaceSupervisor } = await import('../src/supervisor.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-sup-astro-crash-'));
    try {
      const sessionId = 'astro-crash-session';
      const wsDir = path.join(tmp, 'sessions', sessionId, 'workspace');
      await fs.mkdir(path.join(wsDir, '.git'), { recursive: true });
      await fs.writeFile(path.join(wsDir, 'package.json'), JSON.stringify({ name: 't' }));

      const fakeRunner = path.join(tmp, 'fake-runner.mjs');
      await fs.writeFile(
        fakeRunner,
        `import http from 'node:http';
const port = Number(process.env.RUNNER_PORT);
const srv = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    ok: true,
    protocolVersion: 2,
    astroReady: false,
    astroState: 'crashed',
    astroLogs: ['Error: simulated Astro config failure'],
    originalBase: '/',
  }));
});
srv.listen(port, '127.0.0.1');
process.on('SIGTERM', () => srv.close(() => process.exit(0)));
`,
        'utf8',
      );

      const sup = createWorkspaceSupervisor({
        workspacesDir: tmp,
        controlPlaneInternalUrl: 'http://127.0.0.1:1',
        repo: 'test/site',
        baseBranch: 'main',
        modelId: 'haiku-latest',
        thinkingLevel: 'off',
        gitBotName: 'Bot',
        gitBotEmail: 'bot@example.com',
        warmPoolSize: 0,
        maxActiveWorkspaces: 5,
        runnerEntry: fakeRunner,
        bindHost: '127.0.0.1',
      });

      const t0 = Date.now();
      const startRes = await sup.app.request(`/api/sessions/${sessionId}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseBranch: 'main',
          workingBranch: 'halley/test',
          baseSha: 'abc1234',
          workspaceToken: 'tok',
        }),
      });
      const elapsed = Date.now() - t0;
      expect(startRes.status).toBe(500);
      const body = (await startRes.json()) as { error?: string };
      expect(body.error).toContain('Workspace preview server crashed during startup');
      expect(body.error).toContain('simulated Astro config failure');
      expect(elapsed).toBeLessThan(10_000);
      await sup.stopAll();
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('startRevertCommits returns revertCheckpointSha and per-file commit stats for reverted commits', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-revert-meta-'));
    try {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: tmp });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: tmp });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmp });

      await fs.mkdir(path.join(tmp, 'src/pages/events'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'src/pages/index.astro'), '<p>Home</p>\n');
      await fs.writeFile(path.join(tmp, 'src/pages/events/index.astro'), '<p>Events</p>\n');
      await execFileAsync('git', ['add', '-A'], { cwd: tmp });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: tmp });

      await fs.writeFile(
        path.join(tmp, 'src/pages/index.astro'),
        '<p>Home</p>\n<p>Joint Service</p>\n',
      );
      await fs.writeFile(
        path.join(tmp, 'src/pages/events/index.astro'),
        '<p>Events</p>\n<p>Brunch</p>\n<p>Christmas</p>\n<p>Joint Service</p>\n',
      );
      await execFileAsync('git', ['add', '-A'], { cwd: tmp });
      await execFileAsync('git', ['commit', '-m', 'test10'], { cwd: tmp });

      const { stdout: targetShaRaw } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: tmp });
      const targetSha = targetShaRaw.trim();

      const res = await startRevertCommits(tmp, [targetSha], identity);
      expect(res.status).toBe('clean');
      expect(res.revertCheckpointSha).toBeTruthy();
      expect(res.revertedCommits).toHaveLength(1);
      expect(res.revertedCommits[0]?.shortSha).toBe(targetSha.slice(0, 7));
      expect(res.revertedCommits[0]?.subject).toBe('test10');
      expect(res.revertedCommits[0]?.files).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: 'src/pages/index.astro',
            status: 'modified',
            additions: 1,
            deletions: 0,
          }),
          expect.objectContaining({
            path: 'src/pages/events/index.astro',
            status: 'modified',
            additions: 3,
            deletions: 0,
          }),
        ]),
      );

      // Working tree should have the commit cleanly reverted
      const eventsContent = await fs.readFile(path.join(tmp, 'src/pages/events/index.astro'), 'utf8');
      expect(eventsContent).toBe('<p>Events</p>\n');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});


