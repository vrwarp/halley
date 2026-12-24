import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerFileMutex } from '@halley/astro-dev-edit';
import { ManualClock } from '../src/clock.js';
import { TraceImageCollector } from '../src/trace-archive.js';
import {
  HalleyPiRuntime,
  TurnLoopGuard,
  isStrictReadOnlyBash,
  resolveBashTimeoutSeconds,
  stripNoopCdPrefix,
} from '../src/pi-runtime.js';
import { AI_KEY_REJECTED_TEXT } from '@halley/shared';
import { logger, runWithRequestContext } from '../src/log.js';
import { UploadManager } from '../src/uploads.js';

const exec = promisify(execFile);
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) {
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

/** Formats a complete Anthropic Messages SSE payload for text and/or tool_use blocks. */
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

// Tiny valid 1x1 white PNG for screenshot responses
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('bash prefix normalization & context-aware timeout clamping', () => {
  it('strips leading no-op cd ./ prefixes without stripping parent traversals', () => {
    expect(stripNoopCdPrefix('cd . && rg "snow" src/')).toBe('rg "snow" src/');
    expect(stripNoopCdPrefix('cd ./ && cd "." && git status')).toBe('git status');
    expect(stripNoopCdPrefix('cd .. && ls')).toBe('cd .. && ls');
    expect(stripNoopCdPrefix('cd src && ls')).toBe('cd src && ls');
  });

  it('recognizes read-only bash commands even with a leading cd . && prefix', () => {
    expect(isStrictReadOnlyBash('cd . && rg "hero" src/ | head -n 20')).toBe(true);
    expect(isStrictReadOnlyBash('cd "." && git diff HEAD~1')).toBe(true);
    expect(isStrictReadOnlyBash('cd . && sed -i "s/a/b/" foo.txt')).toBe(false);
    expect(isStrictReadOnlyBash('cd .. && ls')).toBe(false);
  });

  it('clamps normal commands to [5s, 60s] (default 20s) and package-manager commands to [30s, 300s] (default 180s)', () => {
    expect(resolveBashTimeoutSeconds('rg "snow" src/')).toBe(20);
    expect(resolveBashTimeoutSeconds('rg "snow" src/', 1)).toBe(5);
    expect(resolveBashTimeoutSeconds('python3 -c "print(1)"', 600)).toBe(60);
    expect(resolveBashTimeoutSeconds('python3 -c "print(1)"', 35)).toBe(35);

    expect(resolveBashTimeoutSeconds('npm install canvas-confetti')).toBe(180);
    expect(resolveBashTimeoutSeconds('cd . && pnpm add lucide-astro', 10)).toBe(30);
    expect(resolveBashTimeoutSeconds('yarn add three', 999)).toBe(300);
  });
});

describe('TurnLoopGuard two-stage wind-down & deterministic loop detectors', () => {
  it('counts parallel tool calls in a single assistant message as 1 round, warns at round 18, and blocks at round 25', () => {
    const guard = new TurnLoopGuard();
    guard.onUserEntrySeen(10);

    // 17 rounds of 3 parallel calls each = 51 calls, still round 17 (no warning yet)
    for (let r = 1; r <= 17; r++) {
      // Mid-turn compaction leaves latest genuine UserEntry ID unchanged (or null if compacted out): must NOT reset!
      guard.onUserEntrySeen(r === 10 ? null : 10);
      expect(guard.onAssistantRoundStart(true)).toBe(r);
      for (let i = 0; i < 3; i++) {
        const call = { name: 'read', arguments: { path: `src/file-${r}-${i}.astro` } };
        expect(guard.beforeToolCall(call, { enabled: true, hasDirtyMutations: false }).block).toBeUndefined();
        expect(guard.afterToolCall(call, false, { enabled: true })).toEqual({});
      }
      expect(guard.onRoundFinished(true)).toEqual({ shouldAbort: false });
    }
    expect(guard.isWindDownTriggered).toBe(false);

    // Round 18: emits Stage 1 soft wind-down warning once (not repeated on sibling parallel calls)
    guard.onAssistantRoundStart(true);
    const c1 = { name: 'read', arguments: { path: 'src/a.astro' } };
    const c2 = { name: 'read', arguments: { path: 'src/b.astro' } };
    expect(guard.beforeToolCall(c1, { enabled: true, hasDirtyMutations: false }).block).toBeUndefined();
    expect(guard.beforeToolCall(c2, { enabled: true, hasDirtyMutations: false }).block).toBeUndefined();
    const w1 = guard.afterToolCall(c1, false, { enabled: true });
    const w2 = guard.afterToolCall(c2, false, { enabled: true });
    expect(w1.warningReason).toBe('round_budget_warn');
    expect(w1.warningMessage).toContain('18 tool rounds');
    expect(w2.warningMessage).toBeUndefined();
    guard.onRoundFinished(true);

    // Advance rounds 19..24 cleanly
    for (let r = 19; r <= 24; r++) {
      guard.onAssistantRoundStart(true);
      const call = { name: 'read', arguments: { path: `src/r-${r}.astro` } };
      expect(guard.beforeToolCall(call, { enabled: true, hasDirtyMutations: false }).block).toBeUndefined();
      guard.afterToolCall(call, false, { enabled: true });
      guard.onRoundFinished(true);
    }

    // Round 25 without dirty mutations: blocks immediately
    guard.onAssistantRoundStart(true);
    const blocked = guard.beforeToolCall(
      { name: 'edit', arguments: { path: 'src/a.astro' } },
      { enabled: true, hasDirtyMutations: false },
    );
    expect(blocked.reason).toBe('round_budget_limit');
    expect(blocked.block).toContain('Turn step limit reached');
  });

  it('grants up to 2 cleanup calls (edit/write/read) at Stage 2 when hasDirtyMutations is true, then triggers escape-hatch abort if blocks are ignored', () => {
    const guard = new TurnLoopGuard({ warnRound: 2, hardRound: 3, cleanupGraceCalls: 2, escapeAbortBlockedRounds: 2 });
    guard.onUserEntrySeen(1);

    for (let r = 1; r <= 2; r++) {
      guard.onAssistantRoundStart(true);
      const call = { name: 'edit', arguments: { path: `src/p${r}.astro` } };
      guard.beforeToolCall(call, { enabled: true, hasDirtyMutations: true });
      guard.afterToolCall(call, false, { enabled: true });
      guard.onRoundFinished(true);
    }

    // Round 3 enters Stage 2: bash is blocked, but 2 cleanup edits are allowed
    guard.onAssistantRoundStart(true);
    const bashAttempt = guard.beforeToolCall(
      { name: 'bash', arguments: { command: 'ls' } },
      { enabled: true, hasDirtyMutations: true },
    );
    expect(bashAttempt.block).toBeDefined();

    const clean1 = guard.beforeToolCall(
      { name: 'edit', arguments: { path: 'src/p1.astro' } },
      { enabled: true, hasDirtyMutations: true },
    );
    expect(clean1).toEqual({ usedCleanupGrace: true });
    expect(
      guard.afterToolCall(
        { name: 'edit', arguments: { path: 'src/p1.astro' } },
        false,
        { enabled: true, usedCleanupGrace: true },
      ).warningReason,
    ).toBe('cleanup_grace');

    const clean2 = guard.beforeToolCall(
      { name: 'read', arguments: { path: 'src/p1.astro' } },
      { enabled: true, hasDirtyMutations: true },
    );
    expect(clean2).toEqual({ usedCleanupGrace: true });

    // 3rd cleanup call is blocked
    const clean3 = guard.beforeToolCall(
      { name: 'edit', arguments: { path: 'src/p1.astro' } },
      { enabled: true, hasDirtyMutations: true },
    );
    expect(clean3.block).toBeDefined();
    expect(guard.onRoundFinished(true)).toEqual({ shouldAbort: false });

    // Model ignores block for 2 consecutive rounds -> escape hatch triggers abort
    guard.onAssistantRoundStart(true);
    expect(
      guard.beforeToolCall({ name: 'bash', arguments: { command: 'ls' } }, { enabled: true, hasDirtyMutations: true })
        .block,
    ).toBeDefined();
    expect(guard.onRoundFinished(true)).toEqual({ shouldAbort: false });

    guard.onAssistantRoundStart(true);
    expect(
      guard.beforeToolCall({ name: 'bash', arguments: { command: 'ls' } }, { enabled: true, hasDirtyMutations: true })
        .block,
    ).toBeDefined();
    expect(guard.onRoundFinished(true).shouldAbort).toBe(true);
  });

  it('detects identical tool calls (key-order invariant), consecutive error streaks, and same-route screenshot thrash, and resets on new genuine UserEntry', () => {
    const guard = new TurnLoopGuard();
    guard.onUserEntrySeen(100);

    // Identical call 3x warns, 4x blocks (even with reversed JSON keys)
    for (let i = 1; i <= 3; i++) {
      guard.onAssistantRoundStart(true);
      const call = {
        name: 'bash',
        arguments: i % 2 === 0 ? { timeout: 10, command: 'rg foo src/' } : { command: 'rg foo src/', timeout: 10 },
      };
      expect(guard.beforeToolCall(call, { enabled: true, hasDirtyMutations: false }).block).toBeUndefined();
      const after = guard.afterToolCall(call, false, { enabled: true });
      if (i === 3) expect(after.warningReason).toBe('identical_tool_call_warn');
      guard.onRoundFinished(true);
    }
    guard.onAssistantRoundStart(true);
    const fourth = guard.beforeToolCall(
      { name: 'bash', arguments: { command: 'rg foo src/', timeout: 10 } },
      { enabled: true, hasDirtyMutations: false },
    );
    expect(fourth.reason).toBe('identical_tool_call_block');

    // Same UserEntry ID (e.g. after compaction) does NOT reset!
    guard.onUserEntrySeen(100);
    expect(guard.currentRound).toBe(4);
    expect(guard.isWindDownTriggered).toBe(true);

    // New genuine UserEntry (e.g. mid-run user steer) resets all counters!
    guard.onUserEntrySeen(101);
    expect(guard.currentRound).toBe(0);
    expect(guard.isWindDownTriggered).toBe(false);

    // Same-route screenshot thrash: 4x warns (mentioning reduced-motion), 6x blocks that route only
    for (let i = 1; i <= 5; i++) {
      guard.onAssistantRoundStart(true);
      const call = { name: 'screenshot_page', arguments: { route: '/christmas/', viewport: i % 2 ? 'desktop' : 'mobile' } };
      expect(guard.beforeToolCall(call, { enabled: true, hasDirtyMutations: false }).block).toBeUndefined();
      const after = guard.afterToolCall(call, false, { enabled: true });
      if (i === 4) {
        expect(after.warningReason).toBe('screenshot_thrash_warn');
        expect(after.warningMessage).toContain('prefers-reduced-motion');
      }
      guard.onRoundFinished(true);
    }
    guard.onAssistantRoundStart(true);
    const sixthSameRoute = guard.beforeToolCall(
      { name: 'screenshot_page', arguments: { route: '/christmas' } },
      { enabled: true, hasDirtyMutations: false },
    );
    expect(sixthSameRoute.reason).toBe('screenshot_thrash_block');
    // Different route and other tools remain open!
    expect(
      guard.beforeToolCall(
        { name: 'screenshot_page', arguments: { route: '/about' } },
        { enabled: true, hasDirtyMutations: false },
      ).block,
    ).toBeUndefined();

    // Consecutive error rounds: 3 warns, 5 enters Stage 2
    guard.reset();
    for (let r = 1; r <= 5; r++) {
      guard.onAssistantRoundStart(true);
      const call = { name: 'bash', arguments: { command: `false-${r}` } };
      expect(guard.beforeToolCall(call, { enabled: true, hasDirtyMutations: false }).block).toBeUndefined();
      const after = guard.afterToolCall(call, true, { enabled: true });
      if (r === 3) expect(after.warningReason).toBe('error_streak_warn');
      guard.onRoundFinished(true);
    }
    guard.onAssistantRoundStart(true);
    expect(
      guard.beforeToolCall({ name: 'bash', arguments: { command: 'echo ok' } }, { enabled: true, hasDirtyMutations: false })
        .reason,
    ).toBe('error_streak_limit');
  });
});

describe('HalleyPiRuntime end-to-end resilience (watchdogs, partial checkpoints, screenshots, flight recorder)', () => {
  async function setupRuntimeHarness(opts?: {
    interactiveIdleTimeoutMs?: number;
    pauseAstroForBuild?: () => Promise<void>;
    loopGuardThresholds?: Partial<ConstructorParameters<typeof TurnLoopGuard>[0]>;
    onLlmRequest?: (reqIndex: number, body: Record<string, unknown>, res: http.ServerResponse, req: http.IncomingMessage) => void;
    screenshotPageErrors?: string[];
  }) {
    const root = await tmpDir('halley-agent-resilience-');
    const repoRoot = path.join(root, 'repo');
    const stateDir = path.join(root, 'state');
    await fs.mkdir(path.join(repoRoot, 'src/pages'), { recursive: true });
    await fs.mkdir(path.join(repoRoot, '.github/workflows'), { recursive: true });
    await fs.writeFile(path.join(repoRoot, 'src/pages/index.astro'), '<h1>Hello</h1>\n');
    await fs.writeFile(path.join(repoRoot, '.github/workflows/ci.yml'), 'name: CI\n');
    await exec('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    await exec('git', ['config', 'user.name', 'Test'], { cwd: repoRoot });
    await exec('git', ['config', 'user.email', 'test@example.com'], { cwd: repoRoot });
    await exec('git', ['add', '-A'], { cwd: repoRoot });
    await exec('git', ['commit', '-qm', 'init'], { cwd: repoRoot });

    const screenshotRequests: Array<Record<string, unknown>> = [];
    let llmCallIndex = 0;

    const cpServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (req.url === '/internal/session/title') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ title: 'Christmas Theme', titleSource: 'auto' }));
          return;
        }
        if (req.url === '/internal/screenshot') {
          const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
          screenshotRequests.push(parsed);
          const rm = parsed.reducedMotion === 'no-preference' ? 'no-preference' : 'reduce';
          const headers: Record<string, string> = {
            'Content-Type': 'image/png',
            'X-Screenshot-Width': '1280',
            'X-Screenshot-Height': '800',
            'X-Screenshot-Reduced-Motion': rm,
          };
          if (opts?.screenshotPageErrors?.length) {
            headers['X-Screenshot-Page-Errors'] = encodeURIComponent(
              JSON.stringify(opts.screenshotPageErrors),
            );
          }
          res.writeHead(200, headers);
          res.end(TINY_PNG);
          return;
        }
        if (req.url?.startsWith('/internal/llm/anthropic/v1/messages')) {
          llmCallIndex += 1;
          const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
          if (opts?.onLlmRequest) {
            opts.onLlmRequest(llmCallIndex, parsed, res, req);
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.end(buildAnthropicSse({ text: 'Done!' }));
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

    const clock = new ManualClock(Date.parse('2026-12-06T12:00:00Z'));
    const checkpoints: Array<{ summary: string; suppressAutoFix?: boolean }> = [];
    const snapshots: Array<{ busy: boolean; runFailure?: { reason: string; detail?: string } }> = [];
    let abortCallbackCount = 0;

    const createRuntime = () =>
      new HalleyPiRuntime({
        clock,
        repoRoot,
        stateDir,
        sessionId: 'sess-resilience',
        previewBase: '/p/sess-resilience/',
        astroPort: 4321,
        controlPlaneInternalUrl: cpUrl,
        workspaceToken: 'ws-tok',
        modelId: 'haiku-latest',
        thinkingLevel: 'off',
        fileLock: new PerFileMutex(),
        uploadManager: new UploadManager(path.join(stateDir, 'uploads')),
        onLockChange: () => {},
        onRunAborted: () => {
          abortCallbackCount += 1;
        },
        onRunFinishedWithEdits: async (summary, finishOpts) => {
          checkpoints.push({ summary, suppressAutoFix: finishOpts?.suppressAutoFix });
        },
        pauseAstroForBuild: opts?.pauseAstroForBuild,
        interactiveIdleTimeoutMs: opts?.interactiveIdleTimeoutMs ?? 4 * 60_000,
        loopGuardThresholds: opts?.loopGuardThresholds,
        onTranscriptUpdate: (snap) => {
          snapshots.push({ busy: snap.live.busy, runFailure: snap.live.runFailure });
        },
      });

    const runtime = createRuntime();
    await runtime.start();
    cleanups.push(() => runtime.stop());

    return {
      repoRoot,
      stateDir,
      clock,
      runtime,
      createRuntime,
      checkpoints,
      snapshots,
      screenshotRequests,
      getAbortCallbackCount: () => abortCallbackCount,
    };
  }

  it('forwards reducedMotion on screenshot_page, surfaces pageErrors, and skips mutation checkpoints for cd . && read-only bash', async () => {
    const h = await setupRuntimeHarness({
      screenshotPageErrors: ['ReferenceError: snowInit is not defined'],
      onLlmRequest: (idx, _body, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (idx === 1) {
          res.end(
            buildAnthropicSse({
              toolCalls: [
                { id: 'tc_bash', name: 'bash', input: { command: 'cd . && ls src/pages' } },
                {
                  id: 'tc_shot_def',
                  name: 'screenshot_page',
                  input: { route: '/', viewport: 'desktop' },
                },
                {
                  id: 'tc_shot_anim',
                  name: 'screenshot_page',
                  input: { route: '/', viewport: 'mobile', reducedMotion: 'no-preference' },
                },
              ],
            }),
          );
        } else {
          res.end(buildAnthropicSse({ text: 'Inspected without mutating anything.' }));
        }
      },
    });

    await h.runtime.submitUserInput({ requestId: 'req-1', text: 'Check the homepage snow' });
    await until(() => h.screenshotRequests.length === 2 && !h.runtime.isBusy(), 30_000);
    // Flush throttle
    h.clock.advance(500);

    // Read-only `cd . && ls` did NOT mark the run as mutated!
    expect(h.checkpoints).toEqual([]);
    expect(h.screenshotRequests[0]).toEqual({ route: '/', viewport: 'desktop' });
    expect(h.screenshotRequests[1]).toEqual({
      route: '/',
      viewport: 'mobile',
      reducedMotion: 'no-preference',
    });

    const trace = await h.runtime.getDebugTrace();
    const defOut =
      trace.entries.find((e) => e.role === 'tool' && e.toolCallId === 'tc_shot_def')?.toolOutput ?? '';
    const animOut =
      trace.entries.find((e) => e.role === 'tool' && e.toolCallId === 'tc_shot_anim')?.toolOutput ?? '';
    expect(defOut).toContain('reduced-motion');
    expect(defOut).toContain('ReferenceError: snowInit is not defined');
    expect(animOut).not.toContain('reduced-motion');
    expect(animOut).toContain('Captured mobile');
    expect(trace.flightRecorder?.some((e) => e.kind === 'tool_end' && e.toolName === 'screenshot_page')).toBe(
      true,
    );
    expect(defOut).toContain('[image attachment omitted]');

    // The downloadable trace names the image of each screenshot and carries the picture itself
    const images = new TraceImageCollector();
    const withImages = await h.runtime.getDebugTrace(images);
    const shot = withImages.entries.find((e) => e.toolCallId === 'tc_shot_def')!;
    expect(shot.images).toHaveLength(1);
    expect(shot.images![0]!.path).toMatch(/^images\/00[12]-entry\d+-screenshot_page\./);
    expect(shot.toolOutput).toContain(`[image attachment: ${shot.images![0]!.path}]`);
    expect(images.files).toHaveLength(2);
    expect(images.files[0]!.data.length).toBeGreaterThan(0);
  });

  it('says that the AI service refused the key, and logs it under the ids of the message that started the turn', async () => {
    const warn = vi.spyOn(logger, 'warn');
    cleanups.push(() => warn.mockRestore());
    let refuse = true;
    const h = await setupRuntimeHarness({
      onLlmRequest: (_idx, _body, res) => {
        if (!refuse) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.end(buildAnthropicSse({ text: 'Done!' }));
          return;
        }
        res.writeHead(401, { 'Content-Type': 'application/json', 'x-should-retry': 'false' });
        res.end('{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}');
      },
    });
    const last = () => h.snapshots.at(-1);
    const refused = () => warn.mock.calls.filter(([, f]) => (f as { code?: string })?.code === 'AI_KEY_REJECTED').map(([, f]) => f);
    await runWithRequestContext({ requestId: 'm-key-1', runId: 'run-key-1' }, () =>
      h.runtime.submitUserInput({ requestId: 'run-key-1', text: 'Hello' }),
    );
    await vi.waitFor(() => expect(refused()).toHaveLength(1), { timeout: 10_000 });
    expect(refused()[0]).toMatchObject({ requestId: 'm-key-1', runId: 'run-key-1' });
    h.clock.advance(500);
    await vi.waitFor(() => expect(last()?.runFailure?.detail).toBe(AI_KEY_REJECTED_TEXT), { timeout: 5_000 });

    await runWithRequestContext({ requestId: 'm-key-2' }, () => h.runtime.continueRun());
    await vi.waitFor(() => expect(refused()).toHaveLength(2), { timeout: 10_000 });
    expect(refused()[1]).toMatchObject({ requestId: 'm-key-2' });

    // with a working key, Continue answers the message that is still there
    refuse = false;
    await h.runtime.continueRun();
    await vi.waitFor(() => {
      h.clock.advance(500);
      expect(last()).toEqual({ busy: false, runFailure: undefined });
    }, { timeout: 10_000 });
    expect(refused()).toHaveLength(2);
  });

  it('checkpoints partial mutations and suppresses auto-repair on user abort() and on mid-turn runFailure', async () => {
    let hangSecondCall = true;
    let failSecondCall = false;
    let pendingResponses: http.ServerResponse[] = [];

    const h = await setupRuntimeHarness({
      onLlmRequest: (idx, _body, res) => {
        if (idx === 1 || idx === 3) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.end(
            buildAnthropicSse({
              toolCalls: [
                {
                  id: `tc_write_${idx}`,
                  name: 'write',
                  input: { path: 'src/pages/index.astro', content: `<h1>Edit ${idx}</h1>\n` },
                },
              ],
            }),
          );
          return;
        }
        if (hangSecondCall) {
          pendingResponses.push(res);
          reqOnClose(res);
          return;
        }
        if (failSecondCall) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              type: 'error',
              error: { type: 'invalid_request_error', message: 'Synthetic non-retryable failure' },
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(buildAnthropicSse({ text: 'Recovered!' }));
      },
    });

    function reqOnClose(res: http.ServerResponse) {
      res.on('close', () => {
        pendingResponses = pendingResponses.filter((r) => r !== res);
      });
    }

    // 1) Start turn 1 -> writes file -> hangs on round 2 -> user clicks Stop (`abort()`)
    await h.runtime.submitUserInput({ requestId: 'req-abort', text: 'Add Christmas header' });
    await until(() => pendingResponses.length === 1);
    await h.runtime.abort();
    expect(h.checkpoints).toEqual([{ summary: 'Partial edit (stopped)', suppressAutoFix: true }]);

    // 2) Start turn 2 -> writes file -> round 2 fails with 400 (`runFailure`) -> settles partial edit
    hangSecondCall = false;
    failSecondCall = true;
    await h.runtime.submitUserInput({ requestId: 'req-fail', text: 'Update subtitle' });
    await until(() => h.checkpoints.length === 2 && !h.runtime.isBusy());
    expect(h.checkpoints[1]).toEqual({ summary: 'Partial edit (interrupted)', suppressAutoFix: true });

    // 3) User clicks Continue (`continueRun()`) -> succeeds cleanly!
    failSecondCall = false;
    await h.runtime.continueRun();
    await until(() => !h.runtime.isBusy());
    const trace = await h.runtime.getDebugTrace();
    const lifecycleEvents = (trace.flightRecorder ?? [])
      .filter((e) => e.kind === 'lifecycle')
      .map((e) => e.event);
    expect(lifecycleEvents).toContain('user_abort');
    expect(lifecycleEvents).toContain('run_failure');
    expect(lifecycleEvents).toContain('partial_checkpoint');
    expect(lifecycleEvents).toContain('continue_run');
  });

  it('interactive idle watchdog aborts a wedged chat run on ManualClock and persists flight-recorder.jsonl across restart', async () => {
    const hungResponses: http.ServerResponse[] = [];
    const h = await setupRuntimeHarness({
      interactiveIdleTimeoutMs: 4_000,
      onLlmRequest: (_idx, _body, res) => {
        // Accept TCP + send SSE headers so fetch resolves, then stall without emitting progress
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        hungResponses.push(res);
      },
    });

    await h.runtime.submitUserInput({ requestId: 'req-watchdog', text: 'Will wedge' });
    await until(() => h.runtime.isBusy() && hungResponses.length === 1);

    // Advance 3s (< 4s idle limit): still busy
    for (let step = 0; step < 3; step++) {
      h.clock.advance(1_000);
      await new Promise((r) => setImmediate(r));
    }
    expect(h.runtime.isBusy()).toBe(true);

    // Advance past 4s idle limit: watchdog fires `abort('idle_watchdog')` and notifies onRunAborted
    h.clock.advance(1_500);
    for (const r of hungResponses) r.destroy();
    await until(() => !h.runtime.isBusy());
    expect(h.getAbortCallbackCount()).toBe(1);

    // Push > 400 flight events to verify compaction & reload across restart
    for (let i = 0; i < 405; i++) {
      h.runtime.recordFlightEvent({
        ts: new Date(h.clock.now()).toISOString(),
        kind: 'tool_start',
        toolName: 'read',
        target: `src/f-${i}.astro`,
        round: 1,
      });
    }
    await h.runtime.stop();

    const rawJsonl = await fs.readFile(path.join(h.stateDir, 'flight-recorder.jsonl'), 'utf8');
    const diskLines = rawJsonl.trim().split('\n');
    expect(diskLines.length).toBeLessThanOrEqual(310);

    const restarted = h.createRuntime();
    await restarted.start();
    cleanups.push(() => restarted.stop());
    const reloadedTrace = await restarted.getDebugTrace();
    expect(reloadedTrace.flightRecorder?.length).toBe(300);
    expect(reloadedTrace.entries.some((e) => e.role === 'user' && e.text.includes('Will wedge'))).toBe(true);
  });

  it('pauses the interactive idle watchdog while synchronous run_checks is waiting on a build slot', async () => {
    let enteredBuildQueue = false;
    let releaseBuildQueue!: () => void;

    const h = await setupRuntimeHarness({
      interactiveIdleTimeoutMs: 4_000,
      pauseAstroForBuild: () => {
        enteredBuildQueue = true;
        return new Promise<void>((resolve) => {
          releaseBuildQueue = resolve;
        });
      },
      onLlmRequest: (idx, _body, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (idx === 1) {
          res.end(
            buildAnthropicSse({
              toolCalls: [{ id: 'tc_checks_1', name: 'run_checks', input: {} }],
            }),
          );
        } else {
          res.end(buildAnthropicSse({ text: 'Checks finished!' }));
        }
      },
    });

    // Without requestBackgroundChecks configured, run_checks executes synchronously (same path as check-repair)
    await h.runtime.submitUserInput({ requestId: 'req-sync-checks', text: 'Run site checks' });
    await until(() => enteredBuildQueue, 20_000);

    // Advance 12s (3x the 4s idle watchdog) while run_checks is waiting: must NOT abort!
    for (let step = 0; step < 12; step++) {
      h.clock.advance(1_000);
      await new Promise((r) => setImmediate(r));
    }
    expect(h.runtime.isBusy()).toBe(true);

    releaseBuildQueue();
    await until(() => !h.runtime.isBusy(), 30_000);

    const trace = await h.runtime.getDebugTrace();
    expect(
      trace.flightRecorder?.some((e) => e.kind === 'lifecycle' && e.event === 'idle_watchdog_abort'),
    ).toBe(false);
    expect(
      trace.entries.some((e) => e.role === 'assistant' && e.text?.includes('Checks finished!')),
    ).toBe(true);
  });

  it('keeps queued followUp check-repair from marking active chat turn as check-repair, and ignores duplicate continueRun() while busy', async () => {
    const purposes: string[] = [];
    let releaseFirstChatResponse!: () => void;
    let firstChatInFlight = false;

    const h = await setupRuntimeHarness({
      onLlmRequest: (idx, _body, res, req) => {
        purposes.push(String(req.headers['x-halley-purpose'] ?? ''));
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (idx === 1) {
          firstChatInFlight = true;
          void new Promise<void>((resolve) => {
            releaseFirstChatResponse = resolve;
          }).then(() => {
            res.end(
              buildAnthropicSse({
                toolCalls: [{ id: 'tc_ls_1', name: 'bash', input: { command: 'ls src/pages' } }],
              }),
            );
          });
          return;
        }
        if (idx === 2) {
          // Second round of the SAME chat turn while check-repair is still queued in inbox
          res.end(buildAnthropicSse({ text: 'Chat turn done.' }));
          return;
        }
        // Third call is the queued check-repair turn actually executing
        res.end(buildAnthropicSse({ text: 'Repair turn done.' }));
      },
    });

    await h.runtime.submitUserInput({ requestId: 'req-chat-1', text: 'Inspect pages' });
    await until(() => firstChatInFlight);

    // Queue a check-repair followUp while chat turn is still running
    await h.runtime.submitCheckRepair(
      [{ name: 'astro build', command: 'npm run build', passed: false, durationMs: 10, output: 'err' }],
      'followUp',
    );
    // Calling continueRun() while busy must be a safe no-op (never throws ConversationBusy)
    await expect(h.runtime.continueRun()).resolves.toBeUndefined();

    releaseFirstChatResponse();
    await until(() => purposes.length >= 3 && !h.runtime.isBusy(), 20_000);

    // Rounds 1 & 2 (active chat turn) stayed 'chat'; Round 3 (actual repair turn) switched to 'check-repair'!
    expect(purposes[0]).toBe('chat');
    expect(purposes[1]).toBe('chat');
    expect(purposes[2]).toBe('check-repair');
  });

  it('preserves per-call identicalStreak across parallel tool calls in TurnLoopGuard', () => {
    const guard = new TurnLoopGuard();
    guard.onUserEntrySeen(1);

    // Rounds 1 & 2: read('a.astro')
    for (let r = 1; r <= 2; r++) {
      guard.onAssistantRoundStart(true);
      const call = { name: 'read', arguments: { path: 'src/a.astro' } };
      const pre = guard.beforeToolCall(call, { enabled: true, hasDirtyMutations: false });
      guard.afterToolCall(call, false, { enabled: true, identicalStreak: pre.identicalStreak });
      guard.onRoundFinished(true);
    }

    // Round 3: parallel [read('a.astro'), read('b.astro')] — both beforeToolCall run before afterToolCall
    guard.onAssistantRoundStart(true);
    const cA = { name: 'read', arguments: { path: 'src/a.astro', extra: undefined } };
    const cB = { name: 'read', arguments: { path: 'src/b.astro' } };
    const preA = guard.beforeToolCall(cA, { enabled: true, hasDirtyMutations: false });
    const preB = guard.beforeToolCall(cB, { enabled: true, hasDirtyMutations: false });
    expect(preA.identicalStreak).toBe(3);
    expect(preB.identicalStreak).toBe(1);

    const afterA = guard.afterToolCall(cA, false, { enabled: true, identicalStreak: preA.identicalStreak });
    expect(afterA.warningReason).toBe('identical_tool_call_warn');
  });

  it('enforces TurnLoopGuard end-to-end through HalleyPiRuntime (wind-down suppressAutoFix, domain pre-blocks, and escape-hatch abort with no extra LLM call)', async () => {
    let llmCalls = 0;
    const h = await setupRuntimeHarness({
      loopGuardThresholds: { warnRound: 1, hardRound: 2, cleanupGraceCalls: 1, escapeAbortBlockedRounds: 2 },
      onLlmRequest: (idx, _body, res) => {
        llmCalls = idx;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (idx === 1) {
          // Turn 1, Round 1 (hits warnRound=1): writes a file -> Stage 1 wind-down diagnostic emitted
          res.end(
            buildAnthropicSse({
              toolCalls: [
                {
                  id: 'tc_wd_1',
                  name: 'write',
                  input: { path: 'src/pages/index.astro', content: '<h1>Wound Down</h1>\n' },
                },
              ],
            }),
          );
          return;
        }
        if (idx === 2) {
          // Turn 1 finishes cleanly after Stage 1 warning -> afterRun passes suppressAutoFix: true
          res.end(buildAnthropicSse({ text: 'Wrapped up cleanly.' }));
          return;
        }
        if (idx === 3) {
          // Turn 2, Round 1: read-only bash
          res.end(
            buildAnthropicSse({
              toolCalls: [{ id: 'tc_esc_1', name: 'bash', input: { command: 'ls src/pages' } }],
            }),
          );
          return;
        }
        if (idx === 4) {
          // Turn 2, Round 2 (hits hardRound=2, blocked round #1): tries domain-protected .github write -> still counted as Stage 2 block!
          res.end(
            buildAnthropicSse({
              toolCalls: [
                {
                  id: 'tc_esc_2',
                  name: 'write',
                  input: { path: '.github/workflows/ci.yml', content: 'broken\n' },
                },
              ],
            }),
          );
          return;
        }
        if (idx === 5) {
          // Turn 2, Round 3 (blocked round #2): ignores Stage 2 block again -> escape-hatch aborts!
          res.end(
            buildAnthropicSse({
              toolCalls: [{ id: 'tc_esc_3', name: 'bash', input: { command: 'ls' } }],
            }),
          );
          return;
        }
        // Should NEVER be reached because escapeAbortPending blocks beforeRequest until abort commits
        res.end(buildAnthropicSse({ text: 'Surplus call that should never run' }));
      },
    });

    // Turn 1: triggers Stage 1 warning, finishes cleanly -> checkpoint has suppressAutoFix: true
    await h.runtime.submitUserInput({ requestId: 'req-wd-1', text: 'Edit index' });
    await until(() => h.checkpoints.length === 1 && !h.runtime.isBusy(), 20_000);
    expect(h.checkpoints[0]).toEqual({ summary: 'Update website', suppressAutoFix: true });

    // Turn 2: ignores Stage 2 block for 2 consecutive rounds -> escape-hatch aborts with NO 6th LLM call
    await h.runtime.submitUserInput({ requestId: 'req-esc-1', text: 'Loop forever' });
    await until(() => h.getAbortCallbackCount() === 1 && !h.runtime.isBusy(), 20_000);
    expect(llmCalls).toBe(5);

    const trace = await h.runtime.getDebugTrace();
    expect(trace.flightRecorder?.some((e) => e.kind === 'loop_guard' && e.stage === 'warn')).toBe(true);
    expect(trace.flightRecorder?.some((e) => e.kind === 'loop_guard' && e.stage === 'abort')).toBe(true);
  });

  it('preserves pre-compaction entries in getDebugTrace() via raw root.entries() after compaction', async () => {
    const h = await setupRuntimeHarness({
      onLlmRequest: (_idx, _body, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(
          buildAnthropicSse({
            text: 'Here is a detailed assistant response with enough tokens to exceed the small keepRecentTokens cutoff.',
          }),
        );
      },
    });

    await h.runtime.submitUserInput({
      requestId: 'req-c1',
      text: 'FIRST_UNIQUE_PRE_COMPACTION_MESSAGE with extra words so it definitely gets summarized away during compaction.',
    });
    await until(() => !h.runtime.isBusy(), 20_000);
    await h.runtime.submitUserInput({
      requestId: 'req-c2',
      text: 'SECOND_POST_COMPACTION_MESSAGE with enough words to stay in the recent verbatim tail after compaction runs.',
    });
    await until(() => !h.runtime.isBusy(), 20_000);

    // Lower model-specific keepRecentTokens so pi-durable's selectCut actually compacts Turn 1 and writes a pi.compaction entry
    const internal = h.runtime as unknown as {
      harness: { waitForTask: (id: unknown, ctx: unknown) => Promise<unknown> };
      root: {
        configure: (change: unknown, ctx: unknown) => Promise<void>;
        compact: (inst: string | undefined, ctx: unknown) => Promise<unknown>;
        context: (ctx: unknown) => Promise<{ entries: Array<{ kind: string; model?: Array<{ content?: unknown }> }> }>;
      };
    };
    const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context');
    const modelKey = `anthropic/${h.runtime.getResolvedModelId()}`;
    await internal.root.configure(
      { compaction: { keepRecentTokens: 10, modelOverrides: { [modelKey]: { keepRecentTokens: 10 } } } },
      BACKGROUND_CONTEXT,
    );
    const compactTaskId = await internal.root.compact('Summarize briefly', BACKGROUND_CONTEXT);
    await internal.harness.waitForTask(compactTaskId, BACKGROUND_CONTEXT);

    const activeCtx = await internal.root.context(BACKGROUND_CONTEXT);
    expect(activeCtx.entries.some((e) => e.kind === 'pi.compaction')).toBe(true);
    expect(
      activeCtx.entries.some((e) => JSON.stringify(e.model ?? '').includes('FIRST_UNIQUE_PRE_COMPACTION_MESSAGE')),
    ).toBe(false);

    const trace = await h.runtime.getDebugTrace();
    expect(trace.entries.some((e) => e.kind === 'pi.compaction')).toBe(true);
    expect(
      trace.entries.some((e) => e.role === 'user' && e.text?.includes('FIRST_UNIQUE_PRE_COMPACTION_MESSAGE')),
    ).toBe(true);
    expect(
      trace.entries.some((e) => e.role === 'user' && e.text?.includes('SECOND_POST_COMPACTION_MESSAGE')),
    ).toBe(true);
  });
});
