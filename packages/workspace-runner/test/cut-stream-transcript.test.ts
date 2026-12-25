import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { PerFileMutex } from '@halley/astro-dev-edit';
import type { TranscriptEntryDto } from '@halley/shared';
import { HalleyPiRuntime } from '../src/pi-runtime.js';
import { UploadManager } from '../src/uploads.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const event = (e: Record<string, unknown> & { type: string }) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
const start =
  event({
    type: 'message_start',
    message: {
      id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 },
    },
  }) + event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
const delta = (text: string) => event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
const end =
  event({ type: 'content_block_stop', index: 0 }) +
  event({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 25 } }) +
  event({ type: 'message_stop' });

it('shows a reply once when its stream was cut and the runner asked again', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-cut-stream-'));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const repoRoot = path.join(root, 'repo');
  await fs.mkdir(repoRoot);
  let modelRequests = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (!req.url?.startsWith('/internal/llm/anthropic/v1/messages')) {
        res.writeHead(404).end();
        return;
      }
      modelRequests += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (modelRequests === 1) res.write(start + delta('The page is '), () => res.destroy());
      else res.end(start + delta('The page is ready.') + end);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  }));

  let entries: TranscriptEntryDto[] = [];
  const settled = Promise.withResolvers<void>();
  const runtime = new HalleyPiRuntime({
    repoRoot,
    stateDir: path.join(root, 'state'),
    sessionId: 'sess-cut',
    previewBase: '/p/sess-cut/',
    astroPort: 4321,
    controlPlaneInternalUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    workspaceToken: 'ws-tok',
    modelId: 'haiku-latest',
    thinkingLevel: 'off',
    fileLock: new PerFileMutex(),
    uploadManager: new UploadManager(path.join(root, 'uploads')),
    onLockChange: () => {},
    onRunFinishedWithEdits: async () => {},
    onTranscriptUpdate: (snap) => {
      entries = snap.entries;
      if (modelRequests === 2 && !snap.live.busy) settled.resolve();
    },
  });
  await runtime.start();
  cleanups.push(() => runtime.stop());

  await runtime.submitUserInput({ requestId: 'req-1', text: 'Make the page' });
  await settled.promise;
  expect(entries.filter((e) => e.role === 'assistant').map((e) => e.text)).toEqual(['The page is ready.']);
}, 20_000);
