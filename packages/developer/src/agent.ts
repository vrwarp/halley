/**
 * The developer's model runtime: a small Pi harness setup, modelled on the workspace runner's
 * (`packages/workspace-runner/src/pi-runtime.ts`) without any of the site-editing machinery.
 *
 * - Every model request goes through the control plane's model proxy with the developer token,
 *   the spend purpose `developer` and the report id, so spend is attributed per report. No model
 *   key ever reaches the developer.
 * - Each report has its own durable conversation in `DATA_DIR/conversations/<reportId>/pi.sqlite`,
 *   so a repair turn continues the conversation of the original work.
 */
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go';
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  hook,
  section,
  ToolTask,
} from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { createBashTool, createEditTool, createReadTool, createWriteTool } from '@earendil-works/pi-durable/tools';
import { num, obj, opt, str } from '@earendil-works/pi-schema';
import {
  DEVELOPER_JOB_ID_HEADER,
  DEVELOPER_REPORT_ID_HEADER,
  DEVELOPER_SPEND_PURPOSE,
  parseModelRef,
  type LlmProvider,
  type ThinkingLevel,
} from '@halley/shared';
import { toolEnv } from './commands.js';
import { ignore, logger } from './log.js';
import { CancelledError, run, tail } from './proc.js';
import { checkFilePath, checkShellCommand } from './shell-guard.js';

const promptFile = (name: string) => new URL(`../prompts/${name}`, import.meta.url);
/** The developer's system prompt (rules and scope). A file so it can be read and reviewed as prose. */
export const DEVELOPER_SYSTEM_PROMPT = fsSync.readFileSync(promptFile('developer.md'), 'utf8');
export const TRIAGE_SYSTEM_PROMPT = fsSync.readFileSync(promptFile('triage.md'), 'utf8');

export const BASH_DEFAULT_TIMEOUT_S = 120;
export const BASH_MAX_TIMEOUT_S = 900;
const LIST_LIMIT = 400;
const GREP_LIMIT = 200;

export interface AgentOptions {
  dataDir: string;
  controlPlaneUrl: string;
  /** Developer token, read at each request. */
  getToken: () => string;
  /** Longest a single agent turn may run. */
  turnTimeoutMs?: number;
}

export interface Attribution {
  reportId?: string;
  jobId: string;
}

export interface TurnRequest extends Attribution {
  reportId: string;
  /** The worktree the agent works in. */
  cwd: string;
  /** Model ref, e.g. `opencode-go/glm-5.3`. */
  model: string;
  thinkingLevel?: ThinkingLevel;
  message: string;
  /** Screen captures of the report. Shown to the model when it can look at images. */
  images?: TurnImage[];
  signal?: AbortSignal;
  onActivity?: (what: string) => void;
}

export interface TurnImage {
  /** Base64. */
  data: string;
  mimeType: string;
}

/**
 * What goes into the turn besides the message: the images themselves for a model that takes
 * images, otherwise a line saying that there was a screen capture it cannot see. Pure.
 */
export function turnContent(
  message: string,
  images: readonly TurnImage[],
  modelTakesImages: boolean,
): Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> {
  if (images.length === 0) return [{ type: 'text', text: message }];
  if (!modelTakesImages) {
    return [
      {
        type: 'text',
        text: `${message}\n\n(The reporter attached a screen capture. The model you run on cannot look at images, so work from the description.)`,
      },
    ];
  }
  const note =
    images.length === 1
      ? 'The screen capture the reporter attached follows. Look at it before you start.'
      : `The ${images.length} screen captures the reporter attached follow. Look at them before you start.`;
  return [
    { type: 'text', text: `${message}\n\n${note}` },
    ...images.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType })),
  ];
}

export interface TurnResult {
  ok: boolean;
  /** The agent's final message. */
  text: string;
  error?: string;
}

export interface CompleteRequest extends Attribution {
  model: string;
  thinkingLevel?: ThinkingLevel;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  signal?: AbortSignal;
}

function resolveAnthropicAlias(requested: string, ids: readonly string[]): string {
  const family = /^(haiku|sonnet|opus)-latest$/.exec(requested)?.[1];
  if (!family) return requested;
  const version = (id: string) => (id.replace(/-\d{8}$/, '').match(/\d+/g) ?? ['0']).map(Number);
  const candidates = ids
    .filter((id) => id.includes(family) && !/-\d{8}$/.test(id))
    .sort((a, b) => {
      const va = version(a);
      const vb = version(b);
      for (let i = 0; i < Math.max(va.length, vb.length); i++) {
        const d = (vb[i] ?? 0) - (va[i] ?? 0);
        if (d !== 0) return d;
      }
      return 0;
    });
  return candidates[0] ?? requested;
}

/** Glob with `*`, `**` and `?` (paths use `/`). */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export class DeveloperAgent {
  private readonly models = createModels();
  private readonly cpBase: string;
  private catalogLoaded = false;
  private anthropicIds: string[] = [];
  /** What the next model request is billed to; one job runs at a time. */
  private attribution: Attribution = { jobId: '' };

  constructor(private readonly opts: AgentOptions) {
    this.cpBase = opts.controlPlaneUrl.replace(/\/+$/, '');
  }

  private authHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.opts.getToken()}`,
      'x-halley-purpose': DEVELOPER_SPEND_PURPOSE,
    };
    if (this.attribution.reportId) headers[DEVELOPER_REPORT_ID_HEADER] = this.attribution.reportId;
    if (this.attribution.jobId) headers[DEVELOPER_JOB_ID_HEADER] = this.attribution.jobId;
    return headers;
  }

  /** Points both providers at the control plane's proxies and loads the live model catalog. */
  private async refreshCatalog(): Promise<void> {
    const anthropicProxyBase = `${this.cpBase}/internal/llm/anthropic`;
    const goProxyBase = `${this.cpBase}/internal/llm/opencode-go`;
    const baseAnthropic = anthropicProvider();
    const baseGo = opencodeGoProvider();
    let anthropicModels = baseAnthropic.getModels() as unknown as Array<Record<string, unknown>>;
    let goModels = baseGo.getModels() as unknown as Array<Record<string, unknown>>;
    try {
      const res = await fetch(`${this.cpBase}/internal/llm/catalog`, {
        headers: { Authorization: `Bearer ${this.opts.getToken()}` },
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) {
        const data = (await res.json()) as Record<string, unknown>;
        if (Array.isArray(data.anthropic) && data.anthropic.length > 0) {
          anthropicModels = data.anthropic as Array<Record<string, unknown>>;
        }
        if (Array.isArray(data['opencode-go']) && data['opencode-go'].length > 0) {
          // The control plane lists models that read text only apart (chat may not use them; the developer may)
          const textOnly = Array.isArray(data['opencode-go-text']) ? (data['opencode-go-text'] as Array<Record<string, unknown>>) : [];
          goModels = [...(data['opencode-go'] as Array<Record<string, unknown>>), ...textOnly];
        }
      } else {
        logger.warn('agent: model catalog not available; using the built-in list', { status: res.status });
      }
    } catch (err) {
      ignore(err, 'agent: model catalog fetch failed; using the built-in list');
    }
    const proxiedAnthropic = anthropicModels.map((m) => ({ ...m, baseUrl: anthropicProxyBase }));
    const proxiedGo = goModels.map((m) => ({
      ...m,
      baseUrl: String(m.baseUrl || 'https://opencode.ai/inference/go/openai/v1').replace(
        /^https:\/\/opencode\.ai\/inference\/go/,
        goProxyBase,
      ),
    }));
    this.anthropicIds = proxiedAnthropic.map((m) => String((m as { id?: unknown }).id ?? ''));
    const auth = {
      apiKey: {
        name: 'Halley developer token',
        login: async () => ({ type: 'api_key' as const, key: this.opts.getToken() }),
        resolve: async () => ({
          auth: { apiKey: this.opts.getToken(), headers: this.authHeaders() },
          source: 'Halley developer token',
        }),
      },
    };
    this.models.setProvider({
      ...baseAnthropic,
      name: 'Anthropic (Halley proxy)',
      baseUrl: anthropicProxyBase,
      getModels: () => proxiedAnthropic as never,
      auth,
    });
    this.models.setProvider({
      ...baseGo,
      name: 'OpenCode Go (Halley proxy)',
      getModels: () => proxiedGo as never,
      auth,
    });
    this.catalogLoaded = true;
  }

  private async resolveModel(ref: string): Promise<{ provider: LlmProvider; modelId: string }> {
    if (!this.catalogLoaded) await this.refreshCatalog();
    const parsed = parseModelRef(ref);
    const resolve = () =>
      parsed.provider === 'anthropic' ? resolveAnthropicAlias(parsed.modelId, this.anthropicIds) : parsed.modelId;
    let modelId = resolve();
    if (!this.models.getModel(parsed.provider, modelId)) {
      await this.refreshCatalog();
      modelId = resolve();
    }
    if (!this.models.getModel(parsed.provider, modelId)) {
      throw new Error(`Model "${parsed.provider}/${modelId}" is not in the model catalog.`);
    }
    return { provider: parsed.provider, modelId };
  }

  /** One model call without tools (triage). */
  async complete(req: CompleteRequest): Promise<{ ok: boolean; text: string; error?: string }> {
    this.attribution = { reportId: req.reportId, jobId: req.jobId };
    const { provider, modelId } = await this.resolveModel(req.model);
    const model = this.models.getModel(provider, modelId)!;
    const level = req.thinkingLevel ?? 'off';
    const msg = await this.models.completeSimple(
      model,
      {
        systemPrompt: req.systemPrompt,
        messages: [{ role: 'user', content: req.userPrompt, timestamp: Date.now() }],
      },
      {
        maxTokens: req.maxTokens ?? 2048,
        sessionId: req.reportId ?? req.jobId,
        maxRetries: 1,
        signal: req.signal,
        headers: this.authHeaders(),
        // never pass reasoning: 'off' (pi-ai treats any string as "on")
        ...(level === 'off' ? {} : { reasoning: level }),
      },
    );
    if (req.signal?.aborted) throw new CancelledError();
    if (msg.stopReason === 'error' || msg.stopReason === 'aborted') {
      return { ok: false, text: '', error: msg.errorMessage || 'The model call did not succeed.' };
    }
    const text = msg.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof (b as { text?: unknown }).text === 'string')
      .map((b) => b.text)
      .join('');
    return { ok: true, text };
  }

  conversationDir(reportId: string): string {
    return path.join(this.opts.dataDir, 'conversations', reportId.replace(/[^A-Za-z0-9_.-]/g, '_'));
  }

  private buildExtension(cwd: string, onActivity: (what: string) => void) {
    const listFilesTool = defineTool({
      name: 'list_files',
      description:
        'List files of the working copy (tracked and new, ignoring node_modules and build output). ' +
        'Optional `pattern` is a glob such as `packages/web/src/**/*.tsx`; optional `path` limits the listing to a directory.',
      parameters: obj({
        pattern: opt(str({ description: 'Glob with *, ** and ?' })),
        path: opt(str({ description: 'Directory to list, relative to the working copy' })),
      }),
      execute: async (args) => {
        const dir = String(args.path ?? '').replace(/^\.\/?/, '').replace(/\/+$/, '');
        const r = await run('git', ['ls-files', '-co', '--exclude-standard', '-z', ...(dir ? ['--', dir] : [])], {
          cwd,
          env: toolEnv(),
          timeoutMs: 30_000,
          maxOutputBytes: 8 * 1024 * 1024,
        });
        if (r.code !== 0) return { output: [{ type: 'text' as const, text: tail(r.output, 1000) }], isError: true };
        let files = r.stdout.split('\0').filter(Boolean);
        if (args.pattern) {
          const re = globToRegExp(String(args.pattern).replace(/^\.\//, ''));
          files = files.filter((f) => re.test(f) || re.test(path.posix.basename(f)));
        }
        const shown = files.slice(0, LIST_LIMIT);
        const more = files.length > shown.length ? `\n[${files.length - shown.length} more; narrow the pattern or path]` : '';
        return { output: [{ type: 'text' as const, text: shown.length ? `${shown.join('\n')}${more}` : 'No files match.' }] };
      },
    });

    const grepTool = defineTool({
      name: 'grep',
      description:
        'Search file contents of the working copy with a regular expression (extended syntax). ' +
        'Returns `file:line:text`. Optional `path` limits the search to a file or directory; optional `glob` to matching file names.',
      parameters: obj({
        pattern: str({ description: 'Regular expression' }),
        path: opt(str({ description: 'File or directory, relative to the working copy' })),
        glob: opt(str({ description: 'File name glob such as *.ts' })),
        context: opt(num({ description: 'Lines of context around each match (0-5)' })),
      }),
      execute: async (args) => {
        const gitArgs = ['grep', '-n', '-I', '-E', '--untracked', '--no-color'];
        const ctxLines = Math.max(0, Math.min(5, Math.floor(Number(args.context ?? 0)) || 0));
        if (ctxLines > 0) gitArgs.push(`-C${ctxLines}`);
        gitArgs.push('-e', String(args.pattern), '--');
        const where = String(args.path ?? '').replace(/^\.\/?/, '');
        if (args.glob) gitArgs.push(`:(glob)${where ? `${where.replace(/\/+$/, '')}/` : ''}**/${String(args.glob)}`);
        else if (where) gitArgs.push(where);
        const r = await run('git', gitArgs, { cwd, env: toolEnv(), timeoutMs: 30_000, maxOutputBytes: 1024 * 1024 });
        if (r.code === 1 && !r.output.trim()) return { output: [{ type: 'text' as const, text: 'No matches.' }] };
        if (r.code !== 0) return { output: [{ type: 'text' as const, text: tail(r.output, 1000) }], isError: true };
        const lines = r.stdout.split('\n').filter(Boolean);
        const shown = lines.slice(0, GREP_LIMIT).map((l) => (l.length > 400 ? `${l.slice(0, 400)}...` : l));
        const more = lines.length > shown.length ? `\n[${lines.length - shown.length} more lines; narrow the search]` : '';
        return { output: [{ type: 'text' as const, text: `${shown.join('\n')}${more}` }] };
      },
    });

    // The shell: confined to the worktree, a clean environment without the developer's token,
    // and a bounded timeout. Output is capped by the harness's default limits.
    const bashToolDef = createBashTool({
      prepare: (execution) => {
        execution.cwd = cwd;
        execution.inheritEnv = false;
        execution.env = { ...(toolEnv() as Record<string, string>), ...execution.env, GIT_TERMINAL_PROMPT: '0' };
      },
    });
    const boundedBash: typeof bashToolDef = {
      ...bashToolDef,
      execute: async (args, api, ctx) => {
        const requested = Number(args.timeout);
        const timeout =
          Number.isFinite(requested) && requested > 0 ? Math.min(requested, BASH_MAX_TIMEOUT_S) : BASH_DEFAULT_TIMEOUT_S;
        return bashToolDef.execute({ ...args, timeout }, api, ctx);
      },
    };

    return defineExtension({
      name: 'halley-developer',
      tools: [createReadTool(), createWriteTool(), createEditTool(), boundedBash, listFilesTool, grepTool],
      sections: [section('halley_developer_role', () => DEVELOPER_SYSTEM_PROMPT)],
      hooks: [
        hook(ToolTask, {
          beforeTool: (call) => {
            const args = (call.arguments ?? {}) as Record<string, unknown>;
            if (call.name === 'bash') {
              const check = checkShellCommand(String(args.command ?? ''), cwd);
              if (!check.allowed) return { block: check.reason };
              onActivity('Running a command');
            } else if (call.name === 'write' || call.name === 'edit') {
              const check = checkFilePath(String(args.path ?? ''), cwd, 'write');
              if (!check.allowed) return { block: check.reason };
              onActivity('Changing the code');
            } else if (call.name === 'read' || call.name === 'grep' || call.name === 'list_files') {
              const check = checkFilePath(String(args.path ?? ''), cwd, 'read');
              if (!check.allowed) return { block: check.reason };
              onActivity('Reading the code');
            }
            return undefined;
          },
        }),
      ],
    });
  }

  /**
   * Runs one turn of the report's conversation in `cwd` and resolves with the agent's final
   * message. Rejects with CancelledError when `signal` fires.
   */
  async runTurn(req: TurnRequest): Promise<TurnResult> {
    this.attribution = { reportId: req.reportId, jobId: req.jobId };
    const { provider, modelId } = await this.resolveModel(req.model);
    const thinkingLevel = req.thinkingLevel ?? 'medium';
    const dir = this.conversationDir(req.reportId);
    await fs.mkdir(dir, { recursive: true });

    const registry = createRegistry();
    registry.install(this.buildExtension(req.cwd, req.onActivity ?? (() => undefined)));

    const storage = await openNodeSqliteStorage(path.join(dir, 'pi.sqlite'));
    const harness = await Harness.open(
      storage,
      {
        models: this.models,
        registry,
        env: () => new NodeExecutionEnv({ cwd: req.cwd }),
        settings: () => ({
          stream: { timeoutMs: 120_000 },
          retry: { maxRetries: 2 },
        }),
      },
      BACKGROUND_CONTEXT,
    );
    let onAbort: (() => void) | null = null;
    let deadline: NodeJS.Timeout | null = null;
    try {
      const agent = { model: { provider, modelId }, thinkingLevel, cwd: req.cwd };
      const root = await harness.root(BACKGROUND_CONTEXT, { agent });
      await root.configure(agent, BACKGROUND_CONTEXT);
      // A turn cut off by a crash or a cancel must not come back to life under this one.
      await root.abort(BACKGROUND_CONTEXT);
      harness.resume();

      let stopReason: 'cancelled' | 'deadline' | null = null;
      const stop = (why: 'cancelled' | 'deadline') => {
        if (stopReason) return;
        stopReason = why;
        void root.abort(BACKGROUND_CONTEXT).catch((e) => ignore(e, 'agent: abort turn'));
      };
      onAbort = () => stop('cancelled');
      if (req.signal?.aborted) throw new CancelledError();
      req.signal?.addEventListener('abort', onAbort, { once: true });
      deadline = setTimeout(() => stop('deadline'), this.opts.turnTimeoutMs ?? 45 * 60_000);
      deadline.unref();

      const submission = await root.submit(
        {
          type: 'input',
          requestId: `${req.jobId}-${Date.now()}`,
          content: turnContent(
            req.message,
            req.images ?? [],
            ((this.models.getModel(provider, modelId) as { input?: unknown } | undefined)?.input as string[] | undefined)?.includes('image') ?? false,
          ) as never,
        },
        BACKGROUND_CONTEXT,
      );
      await submission.wait(BACKGROUND_CONTEXT);
      if (stopReason === 'cancelled') throw new CancelledError();

      const page = await root.entries({ order: 'descending' }, 20, undefined, BACKGROUND_CONTEXT);
      let text = '';
      let error: string | undefined;
      for (const entry of page.items) {
        if (!AssistantEntry.is(entry)) continue;
        const msg = entry.model?.[0] as
          | { content?: Array<{ type: string; text?: string }>; stopReason?: string; errorMessage?: string }
          | undefined;
        if (msg?.stopReason === 'error' || msg?.stopReason === 'aborted') {
          error = msg.errorMessage || 'The model call did not succeed.';
        }
        text = (msg?.content ?? [])
          .filter((b) => b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('\n')
          .trim();
        break;
      }
      if (stopReason === 'deadline') return { ok: false, text, error: 'The turn ran out of time.' };
      if (error) return { ok: false, text, error };
      if (!text) return { ok: false, text, error: 'The model gave no final message.' };
      return { ok: true, text };
    } finally {
      if (deadline) clearTimeout(deadline);
      if (onAbort) req.signal?.removeEventListener('abort', onAbort);
      await harness.close(BACKGROUND_CONTEXT).catch((e) => ignore(e, 'agent: close harness'));
    }
  }
}
