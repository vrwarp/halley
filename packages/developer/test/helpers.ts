import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { DeveloperEvent } from '@halley/shared';
import type { ProjectCommands } from '../src/commands.js';

export function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `halley-dev-${prefix}-`));
}

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
};

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env: GIT_ENV,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

/** Protocol version the fixture's fake supervisor reports. */
export const FIXTURE_PROTOCOL = 2;

/**
 * A small monorepo standing in for Halley: same layout where the developer looks at it
 * (protocol constants, supervisor entry, web bundle, control plane source), trivial scripts.
 */
export const FIXTURE_FILES: Record<string, string> = {
  '.gitignore': 'node_modules\ndist\n',
  'package.json': `${JSON.stringify(
    { name: 'fixture-monorepo', private: true, type: 'module', dependencies: { '@earendil-works/pi-durable': '1.6.0' } },
    null,
    2,
  )}\n`,
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      '@earendil-works/pi-durable':\n        specifier: 1.6.0\n        version: 1.6.0\n",
  'scripts/install.mjs': "import fs from 'node:fs';\nfs.mkdirSync('node_modules', { recursive: true });\nfs.writeFileSync('node_modules/.installed', 'yes');\n",
  'scripts/build.mjs': [
    "import fs from 'node:fs';",
    "if (!fs.existsSync('node_modules/.installed')) { console.error('not installed'); process.exit(1); }",
    "if (fs.existsSync('packages/web/src/BROKEN')) { console.error('web build broke'); process.exit(1); }",
    "fs.mkdirSync('packages/workspace-runner/dist', { recursive: true });",
    "for (const f of fs.readdirSync('packages/workspace-runner/src')) fs.copyFileSync(`packages/workspace-runner/src/${f}`, `packages/workspace-runner/dist/${f}`);",
    "fs.mkdirSync('packages/web/dist', { recursive: true });",
    "const page = fs.readFileSync('packages/web/src/index.html', 'utf8');",
    "fs.writeFileSync('packages/web/dist/index.html', page.replace('%BASE%', process.env.HALLEY_WEB_BASE || '/'));",
    '',
  ].join('\n'),
  'scripts/test.mjs': [
    "import { greeting } from '../packages/workspace-runner/src/greeting.js';",
    "if (greeting !== 'hello') { console.error(`greeting test failed: got ${greeting}`); process.exit(1); }",
    "console.log('1 test passed');",
    '',
  ].join('\n'),
  // Runs the named test files (the evidence run): each is a module that exits non-zero when it fails
  'scripts/test-files.mjs': [
    "import path from 'node:path';",
    "import { pathToFileURL } from 'node:url';",
    'for (const f of process.argv.slice(2)) await import(pathToFileURL(path.resolve(f)).href);',
    "console.log('test files passed');",
    '',
  ].join('\n'),
  'packages/shared/src/protocol.ts': `export const WORKSPACE_HOST_PROTOCOL_VERSION = ${FIXTURE_PROTOCOL};\n`,
  'packages/workspace-runner/src/runner-protocol.ts': 'export const RUNNER_PROTOCOL_VERSION = 2;\n',
  'packages/workspace-runner/src/greeting.js': "export const greeting = 'helo';\n",
  'packages/workspace-runner/src/supervisor.js': [
    "import http from 'node:http';",
    "import { greeting } from './greeting.js';",
    `const protocolVersion = ${FIXTURE_PROTOCOL};`,
    "if (process.env.HALLEY_DEVELOPER_TOKEN) { console.error('token leaked into the build environment'); process.exit(3); }",
    'const server = http.createServer((req, res) => {',
    "  res.setHeader('Content-Type', 'application/json');",
    '  res.end(JSON.stringify({ ok: true, protocolVersion, greeting }));',
    '});',
    "server.listen(Number(process.env.SUPERVISOR_PORT), '127.0.0.1');",
    "process.on('SIGTERM', () => server.close(() => process.exit(0)));",
    '',
  ].join('\n'),
  'packages/web/src/index.html': '<!doctype html><base href="%BASE%"><title>fixture</title>\n',
  'packages/control-plane/src/index.js': "export const controlPlane = 'v1';\n",
  'docs/notes.md': '# Notes\n',
};

export const FIXTURE_COMMANDS: ProjectCommands = {
  install: { cmd: ['node', 'scripts/install.mjs'] },
  build: { cmd: ['node', 'scripts/build.mjs'] },
  typecheck: { cmd: ['node', '-e', ''] },
  test: { cmd: ['node', 'scripts/test.mjs'] },
  e2e: { cmd: ['node', '-e', ''] },
  testFiles: { cmd: ['node', 'scripts/test-files.mjs'] },
  improvedBuildEnv: { HALLEY_WEB_BASE: '/next/' },
  smoke: { entry: 'packages/workspace-runner/dist/supervisor.js', timeoutMs: 15_000 },
};

export interface FixtureRepo {
  /** Bare repository the developer clones from and pushes to. */
  bare: string;
  /** A working copy for the test to add commits to the base branch. */
  work: string;
  /** First commit of `main`. */
  initial: string;
  commitToMain(files: Record<string, string>, message: string): string;
  branchHead(branch: string): string | null;
  fileAt(ref: string, file: string): string | null;
}

export function makeFixtureRepo(root: string): FixtureRepo {
  const bare = path.join(root, 'code.git');
  const work = path.join(root, 'seed');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '--bare', '--quiet', '--initial-branch', 'main');
  fs.mkdirSync(work, { recursive: true });
  git(work, 'init', '--quiet', '--initial-branch', 'main');
  writeFiles(work, FIXTURE_FILES);
  git(work, 'add', '-A');
  git(work, 'commit', '--quiet', '-m', 'Initial fixture');
  git(work, 'remote', 'add', 'origin', bare);
  git(work, 'push', '--quiet', 'origin', 'main');
  const initial = git(work, 'rev-parse', 'HEAD');
  return {
    bare,
    work,
    initial,
    commitToMain(files, message) {
      writeFiles(work, files);
      git(work, 'add', '-A');
      git(work, 'commit', '--quiet', '-m', message);
      git(work, 'push', '--quiet', 'origin', 'main');
      return git(work, 'rev-parse', 'HEAD');
    },
    branchHead(branch) {
      try {
        return git(bare, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
      } catch {
        return null;
      }
    },
    fileAt(ref, file) {
      try {
        return git(bare, 'show', `${ref}:${file}`);
      } catch {
        return null;
      }
    },
  };
}

export type FakeBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

/** Answers one model request in the Anthropic streaming format (as tests/e2e-harness.ts does). */
export function sendAnthropicSse(res: http.ServerResponse, blocks: FakeBlock[]): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const emit = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  emit('message_start', {
    type: 'message_start',
    message: {
      id: `msg_fake_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'claude-haiku-5-5',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 150, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 },
    },
  });
  let hasToolUse = false;
  blocks.forEach((block, index) => {
    if (block.type === 'text') {
      emit('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } });
    } else {
      hasToolUse = true;
      emit('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      });
      emit('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
      });
    }
    emit('content_block_stop', { type: 'content_block_stop', index });
  });
  emit('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: hasToolUse ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 40 },
  });
  emit('message_stop', { type: 'message_stop' });
  res.end();
}

export interface ModelRequest {
  headers: http.IncomingHttpHeaders;
  body: {
    system?: unknown;
    messages?: Array<{ role: string; content: unknown }>;
    tools?: Array<{ name: string }>;
  };
  /** Text of the system prompt. */
  system: string;
  /** How many tool results the conversation carries after its last plain user message. */
  toolResultsInTurn: number;
  /** Text of the last plain user message. */
  lastUserText: string;
}

export type ModelScript = (req: ModelRequest) => FakeBlock[] | { status: number };

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? String((b as { text?: unknown }).text ?? '') : ''))
    .join('');
}

function hasToolResult(content: unknown): boolean {
  return Array.isArray(content) && content.some((b) => b && typeof b === 'object' && (b as { type?: string }).type === 'tool_result');
}

export interface FakeControlPlane {
  url: string;
  events: DeveloperEvent[];
  modelRequests: ModelRequest[];
  eventHeaders: http.IncomingHttpHeaders[];
  /** Replaces how model requests are answered. */
  setModel(script: ModelScript): void;
  /** Makes the next `n` event deliveries fail with HTTP 503. */
  failEvents(n: number): void;
  eventsFor(jobId: string): DeveloperEvent[];
  /** Resolves when `jobId` has a terminal event (`job_done` or `job_failed`). */
  waitForEnd(jobId: string, timeoutMs?: number): Promise<DeveloperEvent[]>;
  close(): Promise<void>;
}

/** A control plane as the developer sees it: the events endpoint and the model proxy. */
export async function startFakeControlPlane(): Promise<FakeControlPlane> {
  const events: DeveloperEvent[] = [];
  const modelRequests: ModelRequest[] = [];
  const eventHeaders: http.IncomingHttpHeaders[] = [];
  let script: ModelScript = () => [{ type: 'text', text: 'ok' }];
  let failNext = 0;
  const waiters = new Set<() => void>();

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const url = req.url ?? '';
      if (req.method === 'POST' && url === '/internal/developer/events') {
        if (failNext > 0) {
          failNext--;
          res.writeHead(503).end('{}');
          return;
        }
        eventHeaders.push(req.headers);
        events.push(JSON.parse(raw) as DeveloperEvent);
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
        for (const w of waiters) w();
        return;
      }
      if (req.method === 'POST' && url.startsWith('/internal/llm/anthropic/') && url.includes('/v1/messages')) {
        const body = JSON.parse(raw) as ModelRequest['body'];
        const messages = body.messages ?? [];
        let toolResultsInTurn = 0;
        let lastUserText = '';
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i]!;
          if (m.role !== 'user') continue;
          if (hasToolResult(m.content)) {
            toolResultsInTurn++;
            continue;
          }
          lastUserText = textOf(m.content);
          break;
        }
        const system = typeof body.system === 'string' ? body.system : textOf(body.system);
        const request: ModelRequest = { headers: req.headers, body, system, toolResultsInTurn, lastUserText };
        modelRequests.push(request);
        const answer = script(request);
        if (Array.isArray(answer)) sendAnthropicSse(res, answer);
        else res.writeHead(answer.status, { 'Content-Type': 'application/json' }).end('{"type":"error","error":{"type":"api_error","message":"scripted failure"}}');
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"not found"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  const eventsFor = (jobId: string) => events.filter((e) => e.jobId === jobId);
  return {
    url: `http://127.0.0.1:${port}`,
    events,
    modelRequests,
    eventHeaders,
    setModel: (s) => {
      script = s;
    },
    failEvents: (n) => {
      failNext = n;
    },
    eventsFor,
    waitForEnd(jobId, timeoutMs = 60_000) {
      return new Promise((resolve, reject) => {
        const ended = () => eventsFor(jobId).some((e) => e.type === 'job_done' || e.type === 'job_failed');
        const check = () => {
          if (!ended()) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve(eventsFor(jobId));
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`job ${jobId} did not end; events: ${JSON.stringify(eventsFor(jobId))}`));
        }, timeoutMs);
        waiters.add(check);
        check();
      });
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
