/**
 * Shared harness of the E2E suites: a fixture Astro site, a scripted fake of the Anthropic API, a
 * fake GitHub, and a real control plane (with its supervisor, runners and Astro dev servers).
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export const execFileAsync = promisify(execFile);
const require = createRequire(path.resolve('packages/control-plane/package.json'));
export const { chromium } = require('playwright') as typeof import('playwright');

export async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('Failed to allocate port')));
      }
    });
    srv.on('error', reject);
  });
}

export async function createFixtureAstroRepo(repoDir: string, opts: FixtureOptions = {}): Promise<void> {
  await fs.mkdir(path.join(repoDir, 'src/pages/events'), { recursive: true });
  await fs.mkdir(path.join(repoDir, 'src/lib'), { recursive: true });

  await fs.writeFile(
    path.join(repoDir, 'package.json'),
    JSON.stringify(
      {
        name: 'fixture-astro-site',
        version: '0.0.1',
        private: true,
        type: 'module',
        scripts: {
          check: opts.checkScript ?? 'node -e "console.log(\'astro check ok\')"',
          build: 'astro build',
        },
      },
      null,
      2,
    ),
  );

  await fs.writeFile(
    path.join(repoDir, 'astro.config.mjs'),
    `import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://example.org',
  base: '/test-site',
});
`,
  );

  await fs.writeFile(
    path.join(repoDir, 'src/lib/url.ts'),
    `export function url(path) {
  const base = '/test-site';
  if (path === '/') return base + '/';
  return base + (path.startsWith('/') ? path : '/' + path);
}
`,
  );

  await fs.mkdir(path.join(repoDir, 'src/styles'), { recursive: true });
  await fs.mkdir(path.join(repoDir, 'src/content/announcements'), { recursive: true });
  // A public image, which an assistant-written page links root-relative (`/test-site/images/…`)
  await fs.mkdir(path.join(repoDir, 'public/images'), { recursive: true });
  await fs.writeFile(
    path.join(repoDir, 'public/images/welcome.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#b45309"/></svg>\n',
  );

  await fs.writeFile(
    path.join(repoDir, 'src/styles/site.css'),
    `body { font-family: system-ui, sans-serif; margin: 0; padding: 1.5rem; color: #1c1917; }\nh1 { letter-spacing: -0.02em; }\n`,
  );

  await fs.writeFile(
    path.join(repoDir, 'src/content.config.ts'),
    `import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const announcements = defineCollection({
  loader: glob({ pattern: '**/*.json', base: './src/content/announcements' }),
  schema: z.object({
    title: z.string(),
    date: z.string(),
  }),
});

export const collections = { announcements };
`,
  );

  await fs.writeFile(
    path.join(repoDir, 'src/content/announcements/welcome.json'),
    JSON.stringify({ title: 'Fall Fellowship Kickoff', date: '2026-09-13' }, null, 2) + '\n',
  );

  await fs.writeFile(
    path.join(repoDir, 'src/pages/index.astro'),
    `---
import { getCollection } from 'astro:content';
import { url } from '../lib/url';
import '../styles/site.css';

const items = await getCollection('announcements');
---
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Home | Fixture</title></head>
  <body>
    <main>
      <h1>Welcome to <span class="serif-accent">our community</span></h1>
      <p>Join us every Sunday morning at 10am.</p>
      <section data-collection="announcements">
        {items.map((item) => <small>{item.data.title}</small>)}
      </section>
      <a href={url('/im-new')}>I'm New</a>
      <a href={url('/events')}>Events</a>
    </main>
  </body>
</html>
`,
  );

  await fs.writeFile(
    path.join(repoDir, 'src/pages/im-new.astro'),
    `---
import { url } from '../lib/url';
---
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>I'm New | Fixture</title></head>
  <body>
    <main>
      <h1>I'm New Here</h1>
      <p>We would love to welcome you this Sunday.</p>
      <a href={url('/')}>Back Home</a>
    </main>
  </body>
</html>
`,
  );

  await fs.writeFile(
    path.join(repoDir, 'src/pages/events/index.astro'),
    `---
import { url } from '../../lib/url';
---
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Events | Fixture</title></head>
  <body>
    <main>
      <h1>Upcoming Events</h1>
      <ul>
        <li>Community Coffee — Every Sunday</li>
      </ul>
      <a href={url('/events/summer-picnic')}>Summer Picnic</a>
    </main>
  </body>
</html>
`,
  );

  await fs.writeFile(
    path.join(repoDir, 'src/pages/events/summer-picnic.astro'),
    `---
---
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Summer Picnic | Fixture</title></head>
  <body>
    <main>
      <h1>Summer Picnic</h1>
      <p>Past summer gathering.</p>
    </main>
  </body>
</html>
`,
  );

  // Symlink pre-installed node_modules containing astro so no network install is needed
  const astroNodeModules = path.resolve('packages/astro-dev-edit/node_modules');
  await fs.symlink(astroNodeModules, path.join(repoDir, 'node_modules'));

  await fs.writeFile(path.join(repoDir, '.gitignore'), 'node_modules/\ndist/\n.astro/\n');
  for (const [rel, contents] of Object.entries(opts.extraFiles ?? {})) {
    await fs.mkdir(path.dirname(path.join(repoDir, rel)), { recursive: true });
    await fs.writeFile(path.join(repoDir, rel), contents);
  }

  await execFileAsync('git', ['init', '-b', 'main'], { cwd: repoDir });
  await execFileAsync('git', ['config', 'user.name', 'Fixture Bot'], { cwd: repoDir });
  await execFileAsync('git', ['config', 'user.email', 'fixture@example.org'], { cwd: repoDir });
  await execFileAsync('git', ['add', '-A'], { cwd: repoDir });
  await execFileAsync('git', ['commit', '-m', 'Initial fixture site'], { cwd: repoDir });
}

/** Token counts the fake model reports with an answer (what the spend figures are computed from). */
export interface FakeAnthropicUsage {
  inputTokens: number;
  outputTokens: number;
}
const DEFAULT_FAKE_USAGE: FakeAnthropicUsage = { inputTokens: 150, outputTokens: 40 };

export function sendAnthropicSse(
  res: http.ServerResponse,
  blocks: Array<{ type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }>,
  usage: FakeAnthropicUsage = DEFAULT_FAKE_USAGE,
): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  const emit = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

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
      usage: {
        input_tokens: usage.inputTokens,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: 1,
      },
    },
  });

  let hasToolUse = false;
  blocks.forEach((block, index) => {
    if (block.type === 'text') {
      emit('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'text', text: '' },
      });
      const mid = Math.max(1, Math.floor(block.text.length / 2));
      for (const chunk of [block.text.slice(0, mid), block.text.slice(mid)].filter(Boolean)) {
        emit('content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: { type: 'text_delta', text: chunk },
        });
      }
      emit('content_block_stop', { type: 'content_block_stop', index });
    } else {
      hasToolUse = true;
      emit('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      });
      const fullJson = JSON.stringify(block.input);
      const mid = Math.max(1, Math.floor(fullJson.length / 2));
      for (const part of [fullJson.slice(0, mid), fullJson.slice(mid)].filter(Boolean)) {
        emit('content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json: part },
        });
      }
      emit('content_block_stop', { type: 'content_block_stop', index });
    }
  });

  emit('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: hasToolUse ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: usage.outputTokens },
  });
  emit('message_stop', { type: 'message_stop' });
  res.end();
}

/** The same blocks as one JSON message, for a request that did not ask for a stream. */
export function sendAnthropicJson(res: http.ServerResponse, blocks: FakeAnthropicBlock[], usage: FakeAnthropicUsage = DEFAULT_FAKE_USAGE): void {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      id: `msg_fake_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-5-5',
      content: blocks,
      stop_reason: blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: usage.inputTokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: usage.outputTokens },
    }),
  );
}

/** Options for the fixture site (defaults: the site the main E2E suite uses). */
export interface FixtureOptions {
  /** `npm run check` script of the fixture (e.g. a slow one, to keep site checks running for a while). */
  checkScript?: string;
  /** More files of the site, by path in the repository (written before the first commit). */
  extraFiles?: Record<string, string>;
}

export type FakeAnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

/** One model request as a scripted fake sees it. */
export interface FakeAnthropicRequest {
  /** Latest user text, without the `[Current Preview]` line, lower-cased. */
  lower: string;
  /** Latest user text as sent. */
  lastUserPrompt: string;
  /** Every user text of the conversation, oldest first. */
  userTexts: string[];
  /** The request follows a tool result (the turn is continuing). */
  isToolResult: boolean;
  /** A tool result in the last message was an error. */
  hadToolError: boolean;
  /** Text of the tool results in the last message. */
  toolResultText: string;
  /** `x-halley-purpose` the runner sent. */
  purpose: string;
  /** The system prompt, flattened to text. */
  system: string;
  /** Model id the request names. */
  model: string;
  /** Names of the tools offered with the request. */
  toolNames: string[];
  /** The request carries at least one image block. */
  hasImage: boolean;
  /** `usage`: the token counts to report with the answer (default: a few hundred). */
  reply: (blocks: FakeAnthropicBlock[], usage?: FakeAnthropicUsage) => void;
}

/** Scripted replies for a suite; return true when the request was answered. */
export type FakeAnthropicHandler = (req: FakeAnthropicRequest) => boolean | Promise<boolean>;

export function startFakeAnthropicServer(custom?: FakeAnthropicHandler): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/v1/messages')) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: unknown }>;
        system?: unknown;
        model?: string;
        stream?: boolean;
        tools?: Array<{ name?: string }>;
      };
      const msgs = body.messages ?? [];
      const lastMsg = [...msgs].reverse().find((m) => m.role !== 'system');
      const lastContent = lastMsg?.content;

      // Check if this is a follow-up after tool_result
      const isToolResult =
        Array.isArray(lastContent) &&
        lastContent.some((b: { type?: string }) => b.type === 'tool_result');

      // Find the latest user prompt text
      let lastUserPrompt = '';
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        if (m?.role === 'user') {
          if (typeof m.content === 'string') {
            lastUserPrompt = m.content;
            break;
          }
          if (Array.isArray(m.content)) {
            const textPart = m.content.find((b: { type?: string; text?: string }) => b.type === 'text');
            if (textPart?.text) {
              lastUserPrompt = textPart.text;
              break;
            }
          }
        }
      }

      const lower = lastUserPrompt.replace(/^\[Current Preview\][^\n]*\n*/i, '').toLowerCase();

      if (custom) {
        const userTexts: string[] = [];
        for (const m of msgs) {
          if (m.role !== 'user') continue;
          if (typeof m.content === 'string') userTexts.push(m.content);
          else if (Array.isArray(m.content)) {
            for (const b of m.content as Array<{ type?: string; text?: string }>) {
              if (b.type === 'text' && b.text) userTexts.push(b.text);
            }
          }
        }
        const results = Array.isArray(lastContent)
          ? (lastContent as Array<{ type?: string; is_error?: boolean; content?: unknown }>).filter((b) => b.type === 'tool_result')
          : [];
        const handled = await custom({
          lower,
          lastUserPrompt,
          userTexts,
          isToolResult,
          hadToolError: results.some((b) => Boolean(b.is_error)),
          toolResultText: JSON.stringify(results.map((b) => b.content)),
          purpose: String(req.headers['x-halley-purpose'] ?? ''),
          system:
            typeof body.system === 'string'
              ? body.system
              : Array.isArray(body.system)
                ? (body.system as Array<{ text?: string }>).map((b) => b.text ?? '').join('\n')
                : '',
          model: String(body.model ?? ''),
          toolNames: (body.tools ?? []).map((t) => String(t.name ?? '')),
          hasImage: JSON.stringify(msgs).includes('"type":"image"'),
          reply: (blocks, usage) =>
            body.stream === false || body.stream === undefined ? sendAnthropicJson(res, blocks, usage) : sendAnthropicSse(res, blocks, usage),
        });
        if (handled) return;
      }

      if (lower.includes('womens-gathering') || lower.includes('unlisted')) {
        if (!isToolResult) {
          sendAnthropicSse(res, [
            {
              type: 'tool_use',
              id: 'toolu_unlisted_1',
              name: 'write',
              input: {
                path: 'src/pages/womens-gathering.astro',
                content: `---
// halley:visibility unlisted
import { url } from '../lib/url';
const indexable = false;
---
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="robots" content="noindex, nofollow" />
    <title>Women's Gathering | Fixture</title>
  </head>
  <body>
    <main>
      <h1>Women's Gathering</h1>
      <img id="gathering-photo" src={'/test-site/images/welcome.svg'} alt="Coffee and prayer" />
      <p>Join us for coffee, prayer, and encouragement.</p>
      <a href={url('/')}>Back Home</a>
    </main>
  </body>
</html>
`,
              },
            },
          ]);
          return;
        }
        sendAnthropicSse(res, [
          {
            type: 'text',
            text: "Done! I've created the unlisted Women's Gathering page so only people with the direct link can find it.",
          },
        ]);
        return;
      }

      if (lower.includes('thanksgiving') || lower.includes('summer-picnic')) {
        if (!isToolResult) {
          sendAnthropicSse(res, [
            {
              type: 'tool_use',
              id: 'toolu_events_1',
              name: 'write',
              input: {
                path: 'src/pages/events/index.astro',
                content: `---
import { url } from '../../lib/url';
---
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Events | Fixture</title></head>
  <body>
    <main>
      <h1>Upcoming Events</h1>
      <ul>
        <li>Thanksgiving Potluck — November 21 at 5pm</li>
        <li>Community Coffee — Every Sunday</li>
      </ul>
    </main>
  </body>
</html>
`,
              },
            },
            {
              type: 'tool_use',
              id: 'toolu_imnew_1',
              name: 'write',
              input: {
                path: 'src/pages/im-new.astro',
                content: `---
import { url } from '../lib/url';
---
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>I'm New | Fixture</title></head>
  <body>
    <main>
      <h1>I'm New Here</h1>
      <p>We would love to welcome you this Sunday — kids check-in opens at 9:45am.</p>
      <a href={url('/')}>Back Home</a>
    </main>
  </body>
</html>
`,
              },
            },
            {
              type: 'tool_use',
              id: 'toolu_del_1',
              name: 'bash',
              input: {
                command: 'rm -f src/pages/events/summer-picnic.astro',
              },
            },
          ]);
          return;
        }
        sendAnthropicSse(res, [
          {
            type: 'text',
            text: "All set! I added the Thanksgiving Potluck event, updated the I'm New page with kids check-in details, and removed the old Summer Picnic page.",
          },
        ]);
        return;
      }

      if (lower.includes('screenshot')) {
        if (!isToolResult) {
          sendAnthropicSse(res, [
            {
              type: 'tool_use',
              id: 'toolu_shot_desktop',
              name: 'screenshot_page',
              input: { route: '/im-new', viewport: 'desktop' },
            },
            {
              type: 'tool_use',
              id: 'toolu_shot_mobile',
              name: 'screenshot_page',
              input: { route: '/im-new', viewport: 'mobile' },
            },
          ]);
          return;
        }
        const hadError =
          Array.isArray(lastContent) &&
          lastContent.some((b: { is_error?: boolean }) => Boolean(b.is_error));
        sendAnthropicSse(res, [
          {
            type: 'text',
            text: hadError
              ? 'Screenshot tool returned an error!'
              : 'Captured both desktop and mobile screenshots cleanly via shared browser!',
          },
        ]);
        return;
      }

      if (lower.includes('check')) {
        if (!isToolResult) {
          sendAnthropicSse(res, [
            {
              type: 'tool_use',
              id: 'toolu_checks_1',
              name: 'run_checks',
              input: {},
            },
          ]);
          return;
        }
        sendAnthropicSse(res, [
          {
            type: 'text',
            text: 'Everything passed all site checks cleanly and is ready to publish!',
          },
        ]);
        return;
      }

      sendAnthropicSse(res, [{ type: 'text', text: 'Updated!' }]);
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

/** A pull request as the fake GitHub holds it. */
export interface FakePullRequest {
  /** `owner/name` from the request path. */
  repo: string;
  number: number;
  title: string;
  body: string;
  headBranch: string;
  headSha: string;
  draft: boolean;
  merged: boolean;
  mergeSha: string | null;
}

export function startFakeGitHubServer(repoDir: string): Promise<{
  url: string;
  getPrCount: () => number;
  isMerged: () => boolean;
  /** Every pull request created so far (of one repository when `repo` is given). */
  listPrs: (repo?: string) => FakePullRequest[];
  /** Plays the maintainer merging a pull request by hand on GitHub. */
  mergePr: (number: number, mergeSha?: string) => void;
  close: () => Promise<void>;
}> {
  type FakePr = FakePullRequest;
  let prCounter = 0;
  let anyMerged = false;
  const prs = new Map<number, FakePr>();
  const repoOf = (urlPath: string) => urlPath.match(/^\/repos\/([^/]+\/[^/]+)\//)?.[1] ?? '';

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const urlPath = (req.url || '').split('?')[0]!;

    res.setHeader('Content-Type', 'application/json');

    // GraphQL auto-merge (return errors so publishService uses clean REST squash merge fallback)
    if (req.method === 'POST' && urlPath === '/graphql') {
      const gql = JSON.parse(rawBody || '{}') as { query?: string; variables?: { id?: string } };
      if (gql.query?.includes('markPullRequestReadyForReview')) {
        const pr = [...prs.values()].find((p) => `PR_fake_${p.number}` === gql.variables?.id);
        if (pr) pr.draft = false;
        res.writeHead(200);
        res.end(
          JSON.stringify(
            pr
              ? { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }
              : { errors: [{ message: 'Unknown pull request' }] },
          ),
        );
        return;
      }
      res.writeHead(200);
      res.end(JSON.stringify({ errors: [{ message: 'Auto-merge disabled in fake' }] }));
      return;
    }

    // List open PRs
    if (req.method === 'GET' && urlPath.endsWith('/pulls')) {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const headParam = reqUrl.searchParams.get('head') || '';
      const headBranchFilter = headParam.includes(':') ? headParam.split(':')[1] : headParam;
      const openPrs = [...prs.values()].filter(
        (p) => !p.merged && p.repo === repoOf(urlPath) && (!headBranchFilter || p.headBranch === headBranchFilter),
      );
      res.writeHead(200);
      res.end(
        JSON.stringify(
          openPrs.map((p) => ({
            number: p.number,
            html_url: `https://github.com/test/site/pull/${p.number}`,
            node_id: `PR_fake_${p.number}`,
            head: { sha: p.headSha },
            draft: p.draft,
            state: 'open',
          })),
        ),
      );
      return;
    }

    // Create PR
    if (req.method === 'POST' && urlPath.endsWith('/pulls')) {
      const body = JSON.parse(rawBody) as { title: string; body: string; head: string; draft?: boolean };
      prCounter += 1;
      let headSha = 'abc1234';
      try {
        const { stdout } = await execFileAsync('git', ['rev-parse', `refs/heads/${body.head}`], {
          cwd: repoDir,
        });
        headSha = stdout.trim();
      } catch {
        // fallback
      }
      const created: FakePr = {
        repo: repoOf(urlPath),
        draft: body.draft === true,
        number: prCounter,
        title: body.title,
        body: body.body,
        headBranch: body.head,
        headSha,
        merged: false,
        mergeSha: null,
      };
      prs.set(created.number, created);
      res.writeHead(201);
      res.end(
        JSON.stringify({
          number: created.number,
          html_url: `https://github.com/test/site/pull/${created.number}`,
          node_id: `PR_fake_${created.number}`,
          head: { sha: created.headSha },
          draft: created.draft,
        }),
      );
      return;
    }

    // Reviews of a pull request (none: the tests' maintainer only merges)
    if (req.method === 'GET' && /\/pulls\/\d+\/reviews$/.test(urlPath)) {
      res.writeHead(200);
      res.end('[]');
      return;
    }

    // Edit a pull request's title or text
    const patchMatch = urlPath.match(/\/pulls\/(\d+)$/);
    if (req.method === 'PATCH' && patchMatch) {
      const pr = prs.get(Number(patchMatch[1]));
      const patch = JSON.parse(rawBody || '{}') as { title?: string; body?: string };
      if (!pr) {
        res.writeHead(404);
        res.end(JSON.stringify({ message: 'Not Found' }));
        return;
      }
      if (typeof patch.title === 'string') pr.title = patch.title;
      if (typeof patch.body === 'string') pr.body = patch.body;
      res.writeHead(200);
      res.end(
        JSON.stringify({
          number: pr.number,
          html_url: `https://github.com/test/site/pull/${pr.number}`,
          node_id: `PR_fake_${pr.number}`,
          head: { sha: pr.headSha },
          draft: pr.draft,
        }),
      );
      return;
    }

    // Get PR state
    const prMatch = urlPath.match(/\/pulls\/(\d+)$/);
    if (req.method === 'GET' && prMatch) {
      const pr = prs.get(Number(prMatch[1]));
      res.writeHead(200);
      res.end(
        JSON.stringify({
          number: pr?.number ?? Number(prMatch[1]),
          html_url: `https://github.com/test/site/pull/${pr?.number ?? prMatch[1]}`,
          node_id: `PR_fake_${pr?.number ?? prMatch[1]}`,
          draft: Boolean(pr?.draft),
          merged: Boolean(pr?.merged),
          merge_commit_sha: pr?.mergeSha ?? null,
          state: pr?.merged ? 'closed' : 'open',
          head: { sha: pr?.headSha || 'abc1234' },
        }),
      );
      return;
    }

    // Check runs & combined commit status
    if (req.method === 'GET' && urlPath.endsWith('/check-runs')) {
      res.writeHead(200);
      res.end(
        JSON.stringify({
          total_count: 1,
          check_runs: [{ id: 1, name: 'CI / verify', status: 'completed', conclusion: 'success' }],
        }),
      );
      return;
    }
    if (req.method === 'GET' && urlPath.endsWith('/status')) {
      res.writeHead(200);
      res.end(JSON.stringify({ state: 'success', statuses: [] }));
      return;
    }

    // Workflows list
    if (req.method === 'GET' && urlPath.endsWith('/actions/workflows')) {
      res.writeHead(200);
      res.end(
        JSON.stringify({
          workflows: [
            { id: 1, name: 'CI', path: '.github/workflows/ci.yml', state: 'active' },
            { id: 2, name: 'Deploy Pages', path: '.github/workflows/deploy.yml', state: 'active' },
          ],
        }),
      );
      return;
    }

    // Squash merge -> advance `main` in upstream repoDir so other open drafts detect real upstream updates!
    const mergeMatch = urlPath.match(/\/pulls\/(\d+)\/merge$/);
    if (req.method === 'PUT' && mergeMatch) {
      const pr = prs.get(Number(mergeMatch[1]));
      let newMergeSha = `deadbeef0000000000000000000000000000000${pr?.number ?? 1}`;
      if (pr) {
        try {
          await execFileAsync('git', ['checkout', '-B', 'main', `refs/heads/${pr.headBranch}`], {
            cwd: repoDir,
          });
          const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoDir });
          newMergeSha = stdout.trim();
        } catch {
          // fallback if branch ref wasn't pushed to repoDir
        }
        pr.merged = true;
        pr.mergeSha = newMergeSha;
      }
      anyMerged = true;
      res.writeHead(200);
      res.end(JSON.stringify({ sha: newMergeSha, merged: true }));
      return;
    }

    // Actions runs (Pages deploy)
    if (req.method === 'GET' && urlPath.endsWith('/actions/runs')) {
      res.writeHead(200);
      res.end(
        JSON.stringify({
          workflow_runs: [
            {
              id: 1,
              name: 'Deploy Pages',
              path: '.github/workflows/deploy.yml',
              event: 'push',
              status: 'completed',
              conclusion: 'success',
            },
          ],
        }),
      );
      return;
    }

    // Commits list on base branch (drives /api/sessions/:id/upstream-status & checkAndAutoSync)
    if (req.method === 'GET' && urlPath.endsWith('/commits')) {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const branch = reqUrl.searchParams.get('sha') || 'main';
      const perPage = Math.max(1, Number(reqUrl.searchParams.get('per_page') || '30'));
      try {
        const { stdout } = await execFileAsync(
          'git',
          ['log', `-n`, String(perPage), '--format=%H%x00%an%x00%aI%x00%s', branch],
          { cwd: repoDir },
        );
        const commits = stdout
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const [sha = '', name = 'Fixture Bot', date = new Date().toISOString(), subject = ''] =
              line.split('\0');
            return {
              sha,
              commit: {
                message: subject,
                author: { name, date },
              },
              author: { login: 'fixture-bot' },
            };
          });
        res.writeHead(200);
        res.end(JSON.stringify(commits));
      } catch {
        res.writeHead(200);
        res.end(JSON.stringify([]));
      }
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ message: `Unhandled fake GitHub route: ${req.method} ${urlPath}` }));
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        getPrCount: () => prCounter,
        isMerged: () => anyMerged,
        listPrs: (repo) => [...prs.values()].filter((p) => !repo || p.repo === repo).map((p) => ({ ...p })),
        mergePr: (number, mergeSha) => {
          const pr = prs.get(number);
          if (!pr) throw new Error(`fake GitHub: no pull request ${number}`);
          pr.merged = true;
          pr.draft = false;
          pr.mergeSha = mergeSha ?? pr.headSha;
        },
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

export type Browser = import('playwright').Browser;
export type Page = import('playwright').Page;
export type Frame = import('playwright').Frame;

/**
 * One fully isolated Halley stack per scenario: its own fixture repo, data dir (SQLite +
 * workspaces + git mirror), fake Anthropic, fake GitHub and control-plane process. A failure (or
 * leftover state such as a merged PR advancing `main`) in one scenario cannot leak into another.
 */
export interface HalleyStack {
  baseUrl: string;
  repoDir: string;
  /** The stack's private directory (everything below lives in it). */
  tmpDir: string;
  /** The control plane's DATA_DIR. */
  dataDir: string;
  /** Outgoing email as `.eml` files (`<mailDir>/outbox`), when `improvements` is on. */
  mailDir: string | null;
  /** The code repository the developer works on, when `improvements` is on. */
  codeRepo: { dir: string; head: string; name: string } | null;
  fakeGitHub: Awaited<ReturnType<typeof startFakeGitHubServer>>;
  logs: string[];
  /**
   * Stops the control plane and starts it again on the same data. `env` changes its environment
   * from then on (what an operator does when production is updated: `HALLEY_DEPLOYED_COMMIT`, or
   * a different `HALLEY_IMPROVEMENTS` level).
   */
  restartControlPlane: (opts?: { abrupt?: boolean; env?: NodeJS.ProcessEnv }) => Promise<string>;
  /**
   * Asks the control plane alone to stop (SIGTERM to its process, as a service manager would) and
   * waits until it has exited. Nothing is swept: what is still running afterwards was left behind.
   */
  stopControlPlane: () => Promise<void>;
  close: () => Promise<void>;
}

export const CP_START_ATTEMPTS = 5;
export const CP_HEALTH_TIMEOUT_MS = 30_000;

/**
 * Resolves 'healthy' once /api/health answers OK, 'exited' if the process dies first. Throws if
 * neither happens in time.
 */
export async function waitForControlPlane(proc: ChildProcess, port: number): Promise<'healthy' | 'exited'> {
  let exited = proc.exitCode !== null || proc.signalCode !== null;
  const onExit = () => {
    exited = true;
  };
  proc.once('exit', onExit);
  try {
    const deadline = Date.now() + CP_HEALTH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (exited) return 'exited';
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (res.ok) return 'healthy';
      } catch (err) {
        // Not listening yet: keep polling until the deadline or the process exits.
        void err;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`control plane did not become healthy on port ${port} within ${CP_HEALTH_TIMEOUT_MS}ms`);
  } finally {
    proc.off('exit', onExit);
  }
}

export function signalGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (!proc.pid) return;
  try {
    process.kill(-proc.pid, signal); // the whole process group (spawned detached)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
}

/**
 * Kills every process whose environment mentions `marker` (this stack's private tmp dir). Runners and
 * `astro dev` run in their own process groups, so a group kill of the control plane cannot reach them
 * if something upstream died abruptly; without this sweep a leaked child can keep running after the
 * suite and hold the runner's event loop / ports open.
 */
/** Command lines of the processes the sweep killed (for the warning that names them). */
const sweptCommands = new Map<number, string>();

export async function sweepProcessesMentioning(marker: string): Promise<number[]> {
  if (process.platform !== 'linux') return [];
  const killed: number[] = [];
  for (const entry of await fs.readdir('/proc')) {
    const pid = Number(entry);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    let environ: string;
    try {
      environ = await fs.readFile(`/proc/${pid}/environ`, 'utf8');
    } catch {
      continue; // exited meanwhile, or not ours to read
    }
    if (!environ.includes(marker)) continue;
    const cmdline = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8').then(
      (c) => c.replaceAll('\0', ' ').trim(),
      () => '',
    );
    try {
      process.kill(pid, 'SIGKILL');
      killed.push(pid);
      sweptCommands.set(pid, cmdline);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
    }
  }
  return killed;
}

export async function stopProcess(proc: ChildProcess, marker?: string): Promise<void> {
  if (proc.exitCode === null && proc.signalCode === null) {
    const exited = new Promise<void>((resolve) => proc.once('exit', () => resolve()));
    signalGroup(proc, 'SIGTERM');
    const timer = setTimeout(() => signalGroup(proc, 'SIGKILL'), 5_000);
    await exited;
    clearTimeout(timer);
  }
  proc.stdout?.destroy();
  proc.stderr?.destroy();
  if (marker) {
    const leaked = await sweepProcessesMentioning(marker);
    if (leaked.length > 0) console.warn(`[e2e] killed ${leaked.length} leaked process(es) after stop: ${leaked.map((pid) => `${pid} (${(sweptCommands.get(pid) ?? '').slice(0, 160)})`).join(', ')}`);
  }
}

/**
 * The control plane derives its public/internal URLs from PORT, so PORT=0 cannot work. Instead
 * pick a free port and, if another process grabs it between our probe and the child's bind
 * (EADDRINUSE), retry with a fresh port.
 */
export async function startControlPlane(
  env: NodeJS.ProcessEnv,
  logs: string[],
): Promise<{ proc: ChildProcess; port: number }> {
  for (let attempt = 1; ; attempt++) {
    const port = await getFreePort();
    const attemptLogs: string[] = [];
    const proc = spawn(process.execPath, ['packages/control-plane/dist/index.js'], {
      cwd: process.cwd(),
      env: { ...env, PORT: String(port), HALLEY_PUBLIC_URL: `http://127.0.0.1:${port}` },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // own process group so teardown can kill the whole tree
    });
    const onData = (d: Buffer) => {
      const text = d.toString();
      logs.push(text);
      attemptLogs.push(text);
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    let outcome: 'healthy' | 'exited';
    try {
      outcome = await waitForControlPlane(proc, port);
    } catch (err) {
      await stopProcess(proc, env.DATA_DIR);
      throw new Error(`${(err as Error).message}\n${attemptLogs.join('')}`);
    }
    if (outcome === 'healthy') return { proc, port };
    const output = attemptLogs.join('');
    if (/EADDRINUSE/.test(output) && attempt < CP_START_ATTEMPTS) {
      logs.push(`[e2e] port ${port} was taken before the control plane bound it; retrying\n`);
      continue;
    }
    throw new Error(`control plane exited during startup (code ${proc.exitCode})\n${output}`);
  }
}

export interface StackOptions {
  /** Extra environment for the control plane (inherited by the supervisor and the runners). */
  env?: NodeJS.ProcessEnv;
  anthropic?: FakeAnthropicHandler;
  fixture?: FixtureOptions;
  /**
   * Boots the stack with `HALLEY_IMPROVEMENTS=full`: the control plane then also starts the canary
   * launcher (which runs the canary supervisor) and the developer service, and the developer works
   * on a copy of this checkout's source (`createHalleyCodeRepo`).
   */
  improvements?: ImprovementsStackOptions;
}

export interface ImprovementsStackOptions {
  /**
   * Replaces commands of the developer (`HALLEY_DEVELOPER_COMMANDS_FILE`); top-level keys of
   * `ProjectCommands`. `{stack}` in any string is replaced by the stack's private directory.
   * Default: the real install and build, and checks narrowed to the web package (see
   * `IMPROVEMENTS_FAST_CHECKS`), because the full type check and unit suite take minutes.
   */
  commands?: Record<string, unknown>;
}

/** The code repository's name on the fake GitHub. */
export const E2E_CODE_REPO = 'test/halley-code';

/**
 * The developer's checks, narrowed for the E2E suite: the real commands, on the web package only
 * (where the scripted developer makes its change). Install and build stay the real ones.
 */
export const IMPROVEMENTS_FAST_CHECKS = {
  typecheck: { cmd: ['pnpm', '--filter', '@halley/web', 'typecheck'], timeoutMs: 5 * 60_000 },
  test: { cmd: ['pnpm', '--filter', '@halley/web', 'test'], timeoutMs: 5 * 60_000 },
};

/**
 * A code repository for the developer: this checkout's source as it is on disk right now (tracked
 * and new files, without anything git ignores), committed once on `main`. Returns the commit.
 */
export async function createHalleyCodeRepo(dir: string): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  await execFileAsync(
    'sh',
    ['-c', 'git ls-files -coz --exclude-standard | tar --null --ignore-failed-read -T - -cf - | tar -xf - -C "$1"', 'sh', dir],
    { cwd: process.cwd(), maxBuffer: 16 * 1024 * 1024 },
  );
  const git = (args: string[]) => execFileAsync('git', args, { cwd: dir, maxBuffer: 16 * 1024 * 1024 });
  await git(['init', '-q', '-b', 'main']);
  await git(['config', 'user.name', 'Fixture Bot']);
  await git(['config', 'user.email', 'fixture@example.org']);
  await git(['add', '-A']);
  await git(['commit', '-q', '-m', 'Halley source for the self-improvement E2E suite']);
  return (await git(['rev-parse', 'HEAD'])).stdout.trim();
}

export async function startStack(label: string, opts: StackOptions = {}): Promise<HalleyStack> {
  // The run's id (set by the watchdog's global setup) keeps this run's stacks apart from those of
  // another run on the same machine: clean-up sweeps match on this directory name
  const runId = process.env.HALLEY_E2E_RUN_ID ? `${process.env.HALLEY_E2E_RUN_ID}-` : '';
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `halley-e2e-${runId}${label}-`));
  const repoDir = path.join(tmpDir, 'fixture-repo');
  const dataDir = path.join(tmpDir, 'data');
  const logs: string[] = [];
  const cleanups: Array<() => Promise<void>> = [() => fs.rm(tmpDir, { recursive: true, force: true })];
  const close = async () => {
    for (const fn of cleanups.reverse()) {
      await fn().catch((err: unknown) => console.warn(`[e2e:${label}] cleanup step failed`, err));
    }
  };
  try {
    await fs.mkdir(dataDir, { recursive: true });
    const [, fakeAnthropic] = await Promise.all([
      createFixtureAstroRepo(repoDir, opts.fixture),
      startFakeAnthropicServer(opts.anthropic),
    ]);
    cleanups.push(fakeAnthropic.close);
    const fakeGitHub = await startFakeGitHubServer(repoDir);
    cleanups.push(fakeGitHub.close);
    let codeRepo: HalleyStack['codeRepo'] = null;
    let mailDir: string | null = null;
    let improvementsEnv: NodeJS.ProcessEnv = {};
    if (opts.improvements) {
      const codeDir = path.join(tmpDir, 'code-repo');
      codeRepo = { dir: codeDir, head: await createHalleyCodeRepo(codeDir), name: E2E_CODE_REPO };
      mailDir = path.join(tmpDir, 'mail');
      const commandsFile = path.join(tmpDir, 'developer-commands.json');
      const commands = JSON.stringify(opts.improvements.commands ?? IMPROVEMENTS_FAST_CHECKS).replaceAll('{stack}', tmpDir);
      await fs.writeFile(commandsFile, commands);
      improvementsEnv = {
        HALLEY_IMPROVEMENTS: 'full',
        HALLEY_CODE_REPO: E2E_CODE_REPO,
        HALLEY_CODE_BASE_BRANCH: 'main',
        HALLEY_DEV_LOCAL_CODE_REPO: codeDir,
        // Production "runs" the commit the developer starts from, so its builds are compatible
        HALLEY_DEPLOYED_COMMIT: codeRepo.head,
        // The scripted model is the fake Anthropic for triage, developer and reviewer alike
        HALLEY_DEVELOPER_MODEL: 'haiku-latest',
        HALLEY_DEVELOPER_REVIEW_MODEL: 'haiku-latest',
        HALLEY_DEVELOPER_COMMANDS_FILE: commandsFile,
        HALLEY_MAIL_FIXTURES_DIR: mailDir,
        // The launcher's patience, shortened: poll for a new build often, call a build good after 3 s
        HALLEY_CANARY_POLL_MS: '300',
        HALLEY_CANARY_SETTLE_MS: '3000',
        HALLEY_CANARY_STOP_GRACE_MS: '8000',
      };
    }
    const cpEnv: NodeJS.ProcessEnv = {
      ...process.env,
      DATA_DIR: dataDir,
      HALLEY_REPO: 'test/fixture-site',
      HALLEY_BASE_BRANCH: 'main',
      HALLEY_DEV_LOCAL_REPO: repoDir,
      GITHUB_TOKEN: 'fake-github-token',
      GITHUB_API_URL: fakeGitHub.url,
      ANTHROPIC_API_KEY: 'fake-anthropic-key',
      ANTHROPIC_BASE_URL: fakeAnthropic.url,
      HALLEY_MODEL_ID: 'haiku-latest',
      HALLEY_THINKING_LEVEL: 'high',
      HALLEY_ADMIN_EMAILS: 'admin@thecrossing.website',
      HALLEY_ALLOWED_DOMAINS: 'thecrossing.website',
      HALLEY_WEB_DIST: path.resolve('packages/web/dist'),
      HALLEY_DEV_LOGIN: 'true',
      // if this test worker dies abruptly, the control plane (and through it the supervisor,
      // runners and astro dev servers) exits instead of leaking into the next run
      HALLEY_EXIT_WITH_PARENT: '1',
      ...improvementsEnv,
      ...opts.env,
    };
    let { proc: currentProc, port: currentPort } = await startControlPlane(cpEnv, logs);
    cleanups.push(() => stopProcess(currentProc, tmpDir));
    const restartControlPlane = async (opts?: { abrupt?: boolean; env?: NodeJS.ProcessEnv }): Promise<string> => {
      if (opts?.env) Object.assign(cpEnv, opts.env);
      if (opts?.abrupt && currentProc.exitCode === null && currentProc.signalCode === null) {
        const exited = new Promise<void>((resolve) => currentProc.once('exit', () => resolve()));
        signalGroup(currentProc, 'SIGKILL');
        await exited;
        currentProc.stdout?.destroy();
        currentProc.stderr?.destroy();
        await sweepProcessesMentioning(tmpDir);
      } else {
        await stopProcess(currentProc, tmpDir);
      }
      const next = await startControlPlane(cpEnv, logs);
      currentProc = next.proc;
      currentPort = next.port;
      return `http://127.0.0.1:${currentPort}`;
    };
    const stopControlPlane = async (): Promise<void> => {
      if (currentProc.exitCode !== null || currentProc.signalCode !== null) return;
      const exited = new Promise<void>((resolve) => currentProc.once('exit', () => resolve()));
      currentProc.kill('SIGTERM');
      await exited;
    };
    return {
      baseUrl: `http://127.0.0.1:${currentPort}`,
      repoDir,
      tmpDir,
      dataDir,
      mailDir,
      codeRepo,
      fakeGitHub,
      logs,
      restartControlPlane,
      stopControlPlane,
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}

export async function signIn(page: Page, baseUrl: string, email: string): Promise<void> {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.fill('input[placeholder="admin@example.com (optional)"]', email);
  await page.click('button:has-text("Dev Sign In")');
  await page.waitForSelector('input[placeholder*="Easter service times"]');
}

/** The preview iframe's Frame (re-resolved each call: the iframe navigates between routes). */
export async function previewFrame(page: Page): Promise<Frame> {
  const handle = await page.waitForSelector('iframe');
  const frame = await handle.contentFrame();
  if (!frame) throw new Error('preview iframe has no content frame');
  return frame;
}

/** Waits until the preview bridge has actually switched into Edit mode (it styles the cursor then). */
export async function waitForPreviewEditMode(page: Page): Promise<void> {
  const frame = await previewFrame(page);
  await frame.waitForFunction(
    () => Boolean(document.getElementById('__halley-edit-cursor')?.textContent?.includes('cursor: pointer')),
    undefined,
    { timeout: 10_000 },
  );
}

/**
 * Arms a listener for the preview's `halley:patch-saved` message (posted to the editor page once
 * the app's POST /api/sessions/:id/editor/patch for the inline edit succeeded). Call before
 * triggering the save, await after.
 */
export async function armPatchSaved(page: Page): Promise<() => Promise<void>> {
  const key = `__e2ePatch_${Math.random().toString(36).slice(2)}`;
  await page.evaluate((k) => {
    const w = window as unknown as Record<string, unknown>;
    w[k] = 'pending';
    const onMsg = (e: MessageEvent) => {
      const type = (e.data as { type?: string } | null)?.type;
      if (type === 'halley:patch-saved') w[k] = 'saved';
      else if (type === 'halley:edit-error') w[k] = `error: ${(e.data as { message?: string }).message ?? ''}`;
      else return;
      window.removeEventListener('message', onMsg);
    };
    window.addEventListener('message', onMsg);
  }, key);
  return async () => {
    const handle = await page.waitForFunction(
      (k) => (window as unknown as Record<string, string>)[k] !== 'pending' && (window as unknown as Record<string, string>)[k],
      key,
      { timeout: 15_000 },
    );
    const state = await handle.jsonValue();
    if (state !== 'saved') throw new Error(`inline edit was not saved (${String(state)})`);
  };
}
