import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { PerFileMutex } from '@halley/astro-dev-edit';
import { AstroDevManager } from '../src/astro-manager.js';
import { checkSharedContainerBashCommand, isDependencyMutationCommand } from '../src/bash-guard.js';
import { ManualClock } from '../src/clock.js';
import {
  HalleyPiRuntime,
  isLikelyReadOnlyBash,
  isStrictReadOnlyBash,
  stripNoopCdPrefix,
} from '../src/pi-runtime.js';
import { UploadManager } from '../src/uploads.js';

const exec = promisify(execFile);
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function tmpDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function until(cond: () => boolean, maxTurns = 5000): Promise<void> {
  for (let i = 0; i < maxTurns; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 1));
  }
  expect(cond()).toBe(true);
}

function buildAnthropicSse(opts: {
  model?: string;
  text?: string;
  toolCalls?: Array<{ id: string; name: string; input: Record<string, unknown> }>;
}): string {
  const model = opts.model ?? 'claude-haiku-4-5';
  const lines: string[] = [];
  const emit = (event: string, data: unknown) => {
    lines.push(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  emit('message_start', {
    type: 'message_start',
    message: {
      id: `msg_${Math.random().toString(36).slice(2, 10)}`,
      type: 'message',
      role: 'assistant',
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1 },
    },
  });

  let idx = 0;
  if (opts.text) {
    emit('content_block_start', {
      type: 'content_block_start',
      index: idx,
      content_block: { type: 'text', text: '' },
    });
    emit('content_block_delta', {
      type: 'content_block_delta',
      index: idx,
      delta: { type: 'text_delta', text: opts.text },
    });
    emit('content_block_stop', { type: 'content_block_stop', index: idx });
    idx += 1;
  }

  for (const tc of opts.toolCalls ?? []) {
    emit('content_block_start', {
      type: 'content_block_start',
      index: idx,
      content_block: { type: 'tool_use', id: tc.id, name: tc.name, input: {} },
    });
    emit('content_block_delta', {
      type: 'content_block_delta',
      index: idx,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(tc.input) },
    });
    emit('content_block_stop', { type: 'content_block_stop', index: idx });
    idx += 1;
  }

  const stopReason = (opts.toolCalls?.length ?? 0) > 0 ? 'tool_use' : 'end_turn';
  emit('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: { output_tokens: 25 },
  });
  emit('message_stop', { type: 'message_stop' });
  return lines.join('');
}

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('trace regressions: bash-guard, read-only bash classification, process_image crop, restart_preview & content settle', () => {
  it('allows repository-relative src/data/* paths and URLs in bash-guard while blocking /data/*, /workspaces/* escapes, and astro sync', () => {
    const repoRoot = '/workspaces/sessions/s1/workspace';

    // Allowed: relative paths containing `/data/`, `/workspaces/`, URLs, and absolute paths inside repoRoot
    expect(checkSharedContainerBashCommand("cd . ; sed -n '1,120p' src/data/site.ts", repoRoot)).toEqual({
      allowed: true,
    });
    expect(checkSharedContainerBashCommand('cat ./data/events.json public/workspaces/hero.webp', repoRoot)).toEqual({
      allowed: true,
    });
    expect(checkSharedContainerBashCommand('curl -s https://example.com/data/feed.json', repoRoot)).toEqual({
      allowed: true,
    });
    expect(checkSharedContainerBashCommand('curl -s https://data/feed.json', repoRoot)).toEqual({
      allowed: true,
    });
    expect(
      checkSharedContainerBashCommand('cat /workspaces/sessions/s1/workspace/src/data/site.ts', repoRoot),
    ).toEqual({
      allowed: true,
    });

    // Blocked: genuine outside-workspace absolute paths
    const b1 = checkSharedContainerBashCommand('cat /data/site.ts', repoRoot);
    expect(b1.allowed).toBe(false);
    expect(checkSharedContainerBashCommand('cat //data/site.ts', repoRoot).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('rg --pre-glob=/data/secret foo', repoRoot).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('PATH=/usr/bin:/data/bin env', repoRoot).allowed).toBe(false);
    expect(
      checkSharedContainerBashCommand('cat "/workspaces/sessions/s2/workspace/src/pages/index.astro"', repoRoot)
        .allowed,
    ).toBe(false);
    expect(
      checkSharedContainerBashCommand("python3 -c \"open('/halley-volume/state.json').read()\"", repoRoot).allowed,
    ).toBe(false);

    // Blocked: astro sync directs agent to restart_preview
    const syncBlock = checkSharedContainerBashCommand('cd . ; npx astro sync 2>&1', repoRoot);
    expect(syncBlock.allowed).toBe(false);
    if (!syncBlock.allowed) {
      expect(syncBlock.reason).toContain('restart_preview');
    }

    // Allowed: quoted literals containing `; kill`, `\nvite`, `; npm install`, git ranges, and sed substitutions
    expect(checkSharedContainerBashCommand('rg "foo; kill bar" src/', repoRoot).allowed).toBe(true);
    expect(checkSharedContainerBashCommand("python3 -c \"s = '''\\nvite dev\\n'''\"", repoRoot).allowed).toBe(true);
    expect(checkSharedContainerBashCommand('git diff main..HEAD', repoRoot).allowed).toBe(true);
    expect(checkSharedContainerBashCommand('cat src/../package.json', repoRoot).allowed).toBe(true);
    expect(
      checkSharedContainerBashCommand("sed -n 's|../lib/url|../../lib/url|p' src/pages/index.astro", repoRoot).allowed,
    ).toBe(true);
    expect(isDependencyMutationCommand('echo "step 1; npm install foo"')).toBe(false);
    expect(isDependencyMutationCommand('cd . ; pnpm add lucide-astro')).toBe(true);

    // Blocked: shell -c wrappers and nested `./../` or `src/../../` parent-directory escapes
    expect(checkSharedContainerBashCommand('bash -c "kill -9 1234"', repoRoot).allowed).toBe(false);
    expect(checkSharedContainerBashCommand("sh -lc 'npm run build'", repoRoot).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('cat ./../state/sync.json', repoRoot).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('cat "./../state/sync.json"', repoRoot).allowed).toBe(false);
    expect(checkSharedContainerBashCommand('ls src/../../state', repoRoot).allowed).toBe(false);

    // Allowed ONLY for session's own uploadDir when passed via allowedReadDirs; other state files stay blocked
    const uploadDir = '/workspaces/sessions/s1/state/uploads';
    expect(
      checkSharedContainerBashCommand(`cat "${uploadDir}/converted.html"`, repoRoot, {
        allowedReadDirs: [uploadDir],
      }).allowed,
    ).toBe(true);
    expect(
      checkSharedContainerBashCommand('cat /workspaces/sessions/s1/state/pi.sqlite', repoRoot, {
        allowedReadDirs: [uploadDir],
      }).allowed,
    ).toBe(false);
  });

  it('strips cd . ; / cd . 2>/dev/null; prefixes and classifies compound read-only inspection pipelines without loosening Browse & Ask strictness', () => {
    expect(stripNoopCdPrefix('cd . ; rg -n "Kingdom" src/')).toBe('rg -n "Kingdom" src/');
    expect(stripNoopCdPrefix('cd . 2>/dev/null; ls -la')).toBe('ls -la');
    expect(stripNoopCdPrefix('cd "." ; cd ./ && git status')).toBe('git status');
    expect(stripNoopCdPrefix('cd .')).toBe('');
    expect(stripNoopCdPrefix('cd .. ; ls')).toBe('cd .. ; ls');
    expect(stripNoopCdPrefix('cd .hidden ; ls')).toBe('cd .hidden ; ls');

    // Browse & Ask strict guard: allows `cd . ; <single pipeline>` and quoted `&`, still blocks compound lists, background `&`, & redirections
    expect(isStrictReadOnlyBash('cd . ; rg "9:30 AM" src/ | head -n 10')).toBe(true);
    expect(isStrictReadOnlyBash('rg "Kids & Parents" src/')).toBe(true);
    expect(isStrictReadOnlyBash('cd . ; rg "a" src/ ; git status')).toBe(false);
    expect(isStrictReadOnlyBash('rg "a" src/ & rm -rf src/')).toBe(false);
    expect(isStrictReadOnlyBash('cd . ; rg "a" src/ 2>/dev/null')).toBe(false);

    // Edit-mode read-only classifier: recognizes real trace inspection calls as read-only
    expect(isLikelyReadOnlyBash('cd . ; ls -la')).toBe(true);
    expect(isLikelyReadOnlyBash('cd . ; rg -n "12/6|Dec 6|livestream" src/')).toBe(true);
    expect(isLikelyReadOnlyBash("cd . ; sed -n '1,120p' src/data/site.ts")).toBe(true);
    expect(
      isLikelyReadOnlyBash('cd . ; rg -n "upcoming" src/ 2>/dev/null || echo "No \'upcoming\' field found"'),
    ).toBe(true);
    expect(isLikelyReadOnlyBash('cd . ; ls -la dist/ 2>&1 | head -20 ; git status --short')).toBe(true);
    expect(isLikelyReadOnlyBash('find src -name "*.astro" -o -name "*.json" | sort')).toBe(true);

    // Rejects mutating commands, scripts, file redirections, subshells, and output flags
    expect(isLikelyReadOnlyBash("sed 's/a/b/' src/data/site.ts")).toBe(false);
    expect(isLikelyReadOnlyBash("sed -ni '1,5p' src/data/site.ts")).toBe(false);
    expect(isLikelyReadOnlyBash('cd . ; python3 -c "print(1)"')).toBe(false);
    expect(isLikelyReadOnlyBash('cd . ; node -e "console.log(1)"')).toBe(false);
    expect(isLikelyReadOnlyBash('cd . ; rm -f .astro/data-store.json')).toBe(false);
    expect(isLikelyReadOnlyBash('cd . ; git checkout .astro/data-store.json')).toBe(false);
    expect(isLikelyReadOnlyBash('echo "hi" > src/foo.txt')).toBe(false);
    expect(isLikelyReadOnlyBash('sort -o src/foo.txt src/foo.txt')).toBe(false);
    expect(isLikelyReadOnlyBash('git diff --output=patch.diff')).toBe(false);
    expect(isLikelyReadOnlyBash('echo "$(touch pwned)"')).toBe(false);
    expect(isLikelyReadOnlyBash('ls &')).toBe(false);
  });

  it('supports process_image cropping, restart_preview, clean bash summaries without false mutation events, and 800ms content-store settle before screenshot_page', async () => {
    const base = await tmpDir('halley-trace-reg-');
    const repoRoot = path.join(base, 'repo');
    const stateDir = path.join(base, 'state');
    await fs.mkdir(path.join(repoRoot, 'src/pages'), { recursive: true });
    await fs.mkdir(path.join(repoRoot, 'src/content/sermons'), { recursive: true });
    await fs.mkdir(stateDir, { recursive: true });
    await fs.writeFile(path.join(repoRoot, 'src/pages/index.astro'), '<h1>Hello</h1>\n', 'utf8');
    await fs.writeFile(path.join(repoRoot, 'src/content/sermons/s1.json'), '{"title":"V1"}\n', 'utf8');
    await exec('git', ['init', '-q'], { cwd: repoRoot });
    await exec('git', ['config', 'user.name', 'Test'], { cwd: repoRoot });
    await exec('git', ['config', 'user.email', 'test@example.com'], { cwd: repoRoot });
    await exec('git', ['add', '-A'], { cwd: repoRoot });
    await exec('git', ['commit', '-qm', 'init'], { cwd: repoRoot });

    const uploadManager = new UploadManager(path.join(stateDir, 'uploads'));
    // Stage a real 200x120 solid PNG image + a staged HTML attachment in state/uploads
    const sourcePng = await sharp({
      create: { width: 200, height: 120, channels: 3, background: { r: 20, g: 60, b: 140 } },
    })
      .png()
      .toBuffer();
    const staged = await uploadManager.stageImage('stream-placeholder.png', 'image/png', sourcePng);
    expect(staged.width).toBe(200);
    expect(staged.height).toBe(120);

    const stagedDoc = await uploadManager.stageFile(
      'bulletin.html',
      'text/html',
      Buffer.from('<h1>Full Bulletin Content</h1>\n', 'utf8'),
    );
    const stagedDocPath = (await uploadManager.resolveStagedPath(stagedDoc.stagedId))!;
    const secretStateFile = path.join(stateDir, 'secret.txt');
    await fs.writeFile(secretStateFile, 'DO_NOT_READ\n', 'utf8');

    let llmCall = 0;
    const screenshotTimestamps: number[] = [];
    const clock = new ManualClock(Date.parse('2026-12-09T01:00:00Z'));

    const cpServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (req.url === '/internal/session/title') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ title: 'Sunday Worship 12/13', titleSource: 'user' }));
          return;
        }
        if (req.url === '/internal/screenshot') {
          screenshotTimestamps.push(clock.now());
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'X-Screenshot-Width': '1280',
            'X-Screenshot-Height': '800',
            'X-Screenshot-Reduced-Motion': 'reduce',
          });
          res.end(TINY_PNG);
          return;
        }
        if (req.url?.startsWith('/internal/llm/anthropic/v1/messages')) {
          llmCall += 1;
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          if (llmCall === 1) {
            // Turn 1: compound read-only bash + reading session's own staged upload + blocked read of ../state/secret.txt
            res.end(
              buildAnthropicSse({
                toolCalls: [
                  {
                    id: 'tc_ro_bash',
                    name: 'bash',
                    input: {
                      command:
                        "cd . ; sed -n '1,5p' src/pages/index.astro 2>/dev/null ; rg -n 'Hello' src/ || echo 'none'",
                    },
                  },
                  {
                    id: 'tc_read_upload',
                    name: 'read',
                    input: { path: stagedDocPath },
                  },
                  {
                    id: 'tc_read_outside',
                    name: 'read',
                    input: { path: secretStateFile },
                  },
                ],
              }),
            );
            return;
          }
          if (llmCall === 2) {
            res.end(buildAnthropicSse({ text: 'Read-only inspection complete.' }));
            return;
          }
          if (llmCall === 3) {
            // Turn 2: out-of-bounds crop, valid pixel crop, valid percentage crop, blocked outside write, and restart_preview
            res.end(
              buildAnthropicSse({
                toolCalls: [
                  {
                    id: 'tc_crop_bad',
                    name: 'process_image',
                    input: {
                      stagedId: staged.stagedId,
                      destPath: 'public/images/sermons/bad.webp',
                      crop: { left: 150, top: 0, width: 100, height: 60 },
                    },
                  },
                  {
                    id: 'tc_crop_ok',
                    name: 'process_image',
                    input: {
                      stagedId: staged.stagedId,
                      destPath: 'public/images/sermons/cropped.webp',
                      crop: { left: 20, top: 15, width: 100, height: 60 },
                    },
                  },
                  {
                    id: 'tc_crop_pct',
                    name: 'process_image',
                    input: {
                      stagedId: staged.stagedId,
                      destPath: 'public/images/sermons/cropped-pct.webp',
                      crop: { left: 10, top: 25, width: 50, height: 50, unit: 'percent' },
                    },
                  },
                  {
                    id: 'tc_write_outside',
                    name: 'write',
                    input: {
                      path: stagedDocPath,
                      content: 'overwrite attempt',
                    },
                  },
                  {
                    id: 'tc_restart',
                    name: 'restart_preview',
                    input: {},
                  },
                ],
              }),
            );
            return;
          }
          if (llmCall === 4) {
            res.end(buildAnthropicSse({ text: 'Cropped image and restarted preview.' }));
            return;
          }
          if (llmCall === 5) {
            // Turn 3: edit content JSON and immediately call screenshot_page in the next round
            res.end(
              buildAnthropicSse({
                toolCalls: [
                  {
                    id: 'tc_content_write',
                    name: 'write',
                    input: {
                      path: 'src/content/sermons/s1.json',
                      content: '{"title":"V2","upcoming":true}\n',
                    },
                  },
                ],
              }),
            );
            return;
          }
          if (llmCall === 6) {
            res.end(
              buildAnthropicSse({
                toolCalls: [
                  {
                    id: 'tc_content_shot',
                    name: 'screenshot_page',
                    input: { route: '/sermons/s1', viewport: 'desktop' },
                  },
                ],
              }),
            );
            return;
          }
          res.end(buildAnthropicSse({ text: 'Verified content screenshot.' }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) => cpServer.listen(0, '127.0.0.1', resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          cpServer.closeAllConnections();
          cpServer.close(() => resolve());
        }),
    );
    const cpUrl = `http://127.0.0.1:${(cpServer.address() as AddressInfo).port}`;

    let mutatedCalls = 0;
    const lockEvents: Array<{ locked: boolean; file?: string }> = [];
    const checkpoints: string[] = [];
    let restartPreviewCalls = 0;

    const runtime = new HalleyPiRuntime({
      clock,
      repoRoot,
      stateDir,
      sessionId: 'sess-trace-reg',
      previewBase: '/p/sess-trace-reg/',
      astroPort: 4321,
      controlPlaneInternalUrl: cpUrl,
      workspaceToken: 'tok',
      modelId: 'haiku-latest',
      thinkingLevel: 'off',
      fileLock: new PerFileMutex(),
      uploadManager,
      onWorkspaceMutated: () => {
        mutatedCalls += 1;
      },
      onLockChange: (locked, file) => {
        lockEvents.push({ locked, file });
      },
      onRunFinishedWithEdits: async (summary) => {
        checkpoints.push(summary);
      },
      restartAstroPreview: async () => {
        restartPreviewCalls += 1;
      },
      onTranscriptUpdate: () => {},
    });
    await runtime.start();
    cleanups.push(() => runtime.stop());

    // Turn 1: compound read-only bash + staged upload read + blocked outside read (with attached image carrying width/height)
    await runtime.submitUserInput({
      requestId: 'r-1',
      text: 'Inspect index',
      attachments: [staged],
    });
    await until(() => !runtime.isBusy(), 20_000);
    expect(mutatedCalls).toBe(0);
    expect(lockEvents).toEqual([]);
    expect(checkpoints).toEqual([]);

    // Turn 2: out-of-bounds crop + valid px crop + valid percent crop + blocked outside write + restart_preview
    await runtime.submitUserInput({ requestId: 'r-2', text: 'Crop and restart' });
    await until(() => !runtime.isBusy(), 20_000);
    expect(restartPreviewCalls).toBe(1);
    expect(checkpoints).toHaveLength(1);

    const croppedMeta = await sharp(path.join(repoRoot, 'public/images/sermons/cropped.webp')).metadata();
    expect(croppedMeta.format).toBe('webp');
    expect(croppedMeta.width).toBe(100);
    expect(croppedMeta.height).toBe(60);

    const pctMeta = await sharp(path.join(repoRoot, 'public/images/sermons/cropped-pct.webp')).metadata();
    expect(pctMeta.width).toBe(100); // 50% of 200
    expect(pctMeta.height).toBe(60); // 50% of 120

    // Turn 3: content JSON write -> screenshot_page must wait 800ms (not 200ms) for MutableDataStore flush
    const turn3Start = clock.now();
    await runtime.submitUserInput({ requestId: 'r-3', text: 'Update content and screenshot' });
    // Wait until llmCall === 6 has issued screenshot_page and is waiting on the 800ms content settle timer
    await until(() => llmCall === 6, 20_000);
    await new Promise((r) => setTimeout(r, 40));

    // Advancing 300ms (> 200ms CSS settle, < 800ms content settle) must NOT fire screenshot yet!
    clock.advance(300);
    await new Promise((r) => setTimeout(r, 30));
    expect(screenshotTimestamps).toEqual([]);

    // Advancing the remaining 500ms reaches 800ms -> screenshot fires and turn finishes!
    clock.advance(500);
    await until(() => screenshotTimestamps.length === 1 && !runtime.isBusy(), 20_000);
    expect(screenshotTimestamps[0]! - turn3Start).toBeGreaterThanOrEqual(800);

    const trace = await runtime.getDebugTrace();
    const firstUserEntry = trace.entries.find((e) => e.role === 'user');
    expect(firstUserEntry?.text).toContain('width=200 height=120');

    const uploadReadEntry = trace.entries.find((e) => e.role === 'tool' && e.toolCallId === 'tc_read_upload');
    expect(uploadReadEntry?.isError).toBe(false);
    expect(uploadReadEntry?.toolOutput).toContain('Full Bulletin Content');

    const outsideReadEntry = trace.entries.find((e) => e.role === 'tool' && e.toolCallId === 'tc_read_outside');
    expect(outsideReadEntry?.isError).toBe(true);
    expect(outsideReadEntry?.toolOutput).not.toContain('DO_NOT_READ');

    const outsideWriteEntry = trace.entries.find((e) => e.role === 'tool' && e.toolCallId === 'tc_write_outside');
    expect(outsideWriteEntry?.isError).toBe(true);
    expect(await fs.readFile(stagedDocPath, 'utf8')).toContain('Full Bulletin Content');

    const badCropEntry = trace.entries.find((e) => e.role === 'tool' && e.toolCallId === 'tc_crop_bad');
    expect(badCropEntry?.isError).toBe(true);
    expect(badCropEntry?.toolOutput).toContain('200x120');

    const okCropEntry = trace.entries.find((e) => e.role === 'tool' && e.toolCallId === 'tc_crop_ok');
    expect(okCropEntry?.isError).toBe(false);
    expect(okCropEntry?.toolOutput).toContain('100x60');

    const bashStartEvent = trace.flightRecorder?.find(
      (e) => e.kind === 'tool_start' && e.toolName === 'bash',
    );
    expect(bashStartEvent && 'target' in bashStartEvent ? bashStartEvent.target : '').toMatch(
      /^sed -n '1,5p'/,
    );

    expect(trace.systemPrompt.sessionTitle).toContain('Sunday Worship 12/13');
    expect(trace.systemPrompt.halleyRole).toContain('restart_preview');
    expect(trace.systemPrompt.halleyRole).toContain('crop');
  });

  it('clears poisoned .astro/data-store.json on explicit AstroDevManager.restart() while keeping it warm on pause/resume', async () => {
    const repoRoot = await tmpDir('halley-astro-mgr-');
    await fs.mkdir(path.join(repoRoot, '.astro'), { recursive: true });
    await fs.writeFile(path.join(repoRoot, 'astro.config.mts'), 'export default {};\n', 'utf8');
    const dataStorePath = path.join(repoRoot, '.astro', 'data-store.json');
    await fs.writeFile(dataStorePath, '{"poisoned":true}\n', 'utf8');

    const { spawn } = await import('node:child_process');
    const mgr = new AstroDevManager({
      repoRoot,
      sessionId: 's-mgr',
      astroPort: 4399,
      probeReady: async () => true,
      spawnAstro: () => spawn(process.execPath, ['-e', 'setInterval(()=>{}, 10000)'], { detached: true }),
    });
    cleanups.push(() => mgr.stop());

    await mgr.start();
    // pause + resume preserves warm .astro/data-store.json
    await mgr.pause();
    await mgr.resume();
    expect(await fs.readFile(dataStorePath, 'utf8')).toContain('poisoned');

    // explicit restart() wipes .astro/data-store.json before respawning so glob-loader rebuilds cleanly
    await mgr.restart();
    await expect(fs.stat(dataStorePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
