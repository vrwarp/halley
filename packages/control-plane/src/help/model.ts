/**
 * Halley Help's model: which AI the help agent runs on, and one
 * way to talk to it whatever the provider.
 *
 * Help runs on whichever provider the install is configured for: the admin picks Help's model in
 * Admin → Models (kept as the Help setting `model`, a model reference like `haiku-latest` or
 * `opencode-go/<id>`). With nothing picked, Help follows the install: a small Anthropic model when
 * the assistant runs on Anthropic, the assistant's own model otherwise. Every call is paid from
 * **Help's own daily allowance** by the caller, never the editing allowance.
 *
 * How much the model thinks before it answers is the Help setting `thinking_level` (Admin → Models).
 * Thinking is paid for like the answer, so a higher level costs more of Help's allowance.
 *
 * - Anthropic: the Messages API, called directly (streamed).
 * - OpenCode Go: through the same library the main assistant and the optimizer use, so every
 *   protocol OpenCode Go serves (Anthropic messages, OpenAI chat completions and responses, Google)
 *   works, with tools.
 */
import { createModels } from '@earendil-works/pi-ai/models';
import { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go';
import type { AssistantMessage, Message, Tool } from '@earendil-works/pi-ai';
import { formatModelRef, parseModelRef, type ModelRef, type ThinkingLevel } from '@halley/shared';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { ignore } from '../log.js';
import { computeCostUsd, getModelRate } from '../proxy/llm-proxy.js';

/** A tool as the help agent declares it (Anthropic shape; translated for other protocols). */
export interface HelpModelTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface HelpToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface HelpModelTurn {
  calls: HelpToolCall[];
  text: string;
  costUsd: number;
}

/** A failed call: `status` is the HTTP status when there was one (0 for no answer). */
export class HelpModelError extends Error {
  constructor(
    readonly status: number,
    readonly kind: 'failed' | 'timeout',
    message: string,
  ) {
    super(message);
  }
}

/** One conversation with Help's model: a turn, then the results of the tools it called, and so on. */
export interface HelpModelConversation {
  readonly ref: ModelRef;
  /** What one turn of `inputChars` characters might cost, USD (checked against Help's allowance first). */
  estimateUsd(inputChars: number, maxTokens: number): number;
  turn(signal: AbortSignal): Promise<HelpModelTurn>;
  addToolResults(results: Array<{ id: string; name: string; content: string }>): void;
  /** A plain note to the model as the next user message (used when it answered without a tool). */
  addUserNote(text: string): void;
  /** Characters sent so far (for the estimate). */
  size(): number;
}

export interface HelpConversationOptions {
  system: string;
  user: string;
  tools: readonly HelpModelTool[];
  /** Room for the answer itself; room for thinking is added on top. */
  maxTokens: number;
  requireTool: boolean;
  thinkingLevel: ThinkingLevel;
}

/**
 * Output tokens set aside for thinking at each level, on top of the answer: thinking counts toward
 * the request's output cap, so without this room a thinking model can run out before it answers.
 * On models that take a thinking budget, this is also the budget.
 */
export const HELP_THINKING_ROOM_TOKENS: Record<ThinkingLevel, number> = { off: 0, low: 1500, medium: 4000, high: 8000 };

/**
 * Anthropic models that take a thinking budget in tokens (Claude 3.x, 4, 4.1 and 4.5). Later ones
 * decide how much to think themselves, steered by an effort level, and refuse a budget.
 */
export function usesThinkingBudget(modelId: string): boolean {
  return /^claude-3/.test(modelId) || /^claude-(opus|sonnet|haiku)-4(-[015])?(-\d{8})?$/.test(modelId);
}

/**
 * What a Messages request carries for a thinking level. With thinking on, the tool is not forced:
 * a forced tool call skips thinking (or is refused with it), so the system prompt asks for the tool.
 */
export function anthropicThinkingParams(modelId: string, level: ThinkingLevel): Record<string, unknown> {
  if (level === 'off') return {};
  if (usesThinkingBudget(modelId)) return { thinking: { type: 'enabled', budget_tokens: HELP_THINKING_ROOM_TOKENS[level] } };
  return { thinking: { type: 'adaptive' }, output_config: { effort: level } };
}

/**
 * The model Help runs on, or null when no provider it could use has a key.
 * `setting`: the admin's choice (Help setting `model`), else `HALLEY_HELP_MODEL`, else the install's.
 */
export function resolveHelpModel(ctx: ControlPlaneContext, setting: string | null): ModelRef | null {
  const active = ctx.modelConfigStore?.getActive?.() ?? ctx.config;
  const provider = active.modelProvider ?? 'anthropic';
  const configured = (p: ModelRef['provider']) => (p === 'anthropic' ? Boolean(ctx.config.anthropicApiKey) : Boolean(ctx.config.opencodeApiKey));
  const candidates: string[] = [];
  if (setting?.trim()) candidates.push(setting.trim());
  if (process.env.HALLEY_HELP_MODEL?.trim()) candidates.push(process.env.HALLEY_HELP_MODEL.trim());
  // Follow the install: Anthropic → a small model; OpenCode Go → the assistant's own model
  candidates.push(provider === 'anthropic' ? 'anthropic/haiku-latest' : `${provider}/${active.modelId}`);
  // The other provider, when only it has a key
  candidates.push(provider === 'anthropic' && ctx.config.opencodeApiKey ? `opencode-go/${active.modelId}` : 'anthropic/haiku-latest');
  for (const raw of candidates) {
    let ref: ModelRef;
    try {
      ref = parseModelRef(raw, provider);
    } catch (err) {
      ignore(err, 'help model: a model reference could not be read', { raw: raw.slice(0, 80) }, 'debug');
      continue;
    }
    if (ref.provider === 'opencode-go' && !ctx.modelCatalog.findModel(ref)) continue;
    if (configured(ref.provider)) return ref;
  }
  return null;
}

/** `haiku-latest` → `anthropic/haiku-latest` style label (for settings and the issue's versions). */
export function helpModelLabel(ref: ModelRef | null): string {
  return ref ? formatModelRef(ref) : 'none';
}

export async function openHelpConversation(
  ctx: ControlPlaneContext,
  ref: ModelRef,
  opts: HelpConversationOptions,
): Promise<HelpModelConversation> {
  let convo: HelpModelConversation;
  if (ref.provider === 'anthropic') {
    const model = await ctx.optimizeService.resolveConcreteAnthropicModel(ref.modelId);
    convo = new AnthropicConversation(ctx, { ...ref, modelId: model }, opts);
  } else {
    await ctx.modelCatalog.ensureGoCatalogFresh().catch((err) => ignore(err, 'help model: the OpenCode Go list could not be refreshed', {}, 'debug'));
    convo = new GoConversation(ctx, ref, opts);
  }
  return convo;
}

/** Thinking blocks are kept exactly as they came: the next request must send them back unchanged. */
type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string };
type Usage = { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };

/** Reads a Messages answer, streamed (SSE) or plain JSON. */
export function parseModelAnswer(body: string, contentType: string): { content: ContentBlock[]; usage: Usage } {
  if (!contentType.includes('event-stream')) {
    const j = JSON.parse(body) as { content?: ContentBlock[]; usage?: Usage };
    return { content: j.content ?? [], usage: j.usage ?? {} };
  }
  const blocks: Array<{ type: string; id?: string; name?: string; text: string; json: string; thinking: string; signature: string; data: string }> = [];
  const usage: Usage = {};
  for (const chunk of body.split(/\n\n/)) {
    const dataLine = chunk.split('\n').find((l) => l.startsWith('data:'));
    if (!dataLine) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(dataLine.slice(5).trim()) as Record<string, unknown>;
    } catch (err) {
      ignore(err, 'help model: an answer line was not readable', {}, 'debug');
      continue;
    }
    const type = ev.type;
    if (type === 'message_start') Object.assign(usage, ((ev.message as { usage?: Usage })?.usage ?? {}) as Usage);
    else if (type === 'content_block_start') {
      const cb = ev.content_block as { type: string; id?: string; name?: string; text?: string; thinking?: string; signature?: string; data?: string };
      blocks[ev.index as number] = { type: cb.type, id: cb.id, name: cb.name, text: cb.text ?? '', json: '', thinking: cb.thinking ?? '', signature: cb.signature ?? '', data: cb.data ?? '' };
    } else if (type === 'content_block_delta') {
      const b = blocks[ev.index as number];
      const delta = ev.delta as { type: string; text?: string; partial_json?: string; thinking?: string; signature?: string };
      if (b && delta.type === 'text_delta') b.text += delta.text ?? '';
      if (b && delta.type === 'input_json_delta') b.json += delta.partial_json ?? '';
      if (b && delta.type === 'thinking_delta') b.thinking += delta.thinking ?? '';
      if (b && delta.type === 'signature_delta') b.signature += delta.signature ?? '';
    } else if (type === 'message_delta') Object.assign(usage, (ev.usage ?? {}) as Usage);
  }
  const content: ContentBlock[] = blocks.filter(Boolean).flatMap((b): ContentBlock[] => {
    // A thinking block is kept even when its text is empty (the default): its signature is what counts
    if (b.type === 'thinking') return [{ type: 'thinking', thinking: b.thinking, signature: b.signature }];
    if (b.type === 'redacted_thinking') return [{ type: 'redacted_thinking', data: b.data }];
    if (b.type === 'tool_use') {
      let input: Record<string, unknown> = {};
      try {
        input = b.json ? (JSON.parse(b.json) as Record<string, unknown>) : {};
      } catch (err) {
        ignore(err, 'help model: a tool call was not readable', {}, 'debug');
      }
      return [{ type: 'tool_use', id: b.id ?? '', name: b.name ?? '', input }];
    }
    // Empty text (and any kind of block Help does not read) is left out: the API refuses it sent back
    return b.type === 'text' && b.text ? [{ type: 'text', text: b.text }] : [];
  });
  return { content, usage };
}

const EST_CHARS_PER_TOKEN = 3.6;

class AnthropicConversation implements HelpModelConversation {
  private messages: Array<{ role: 'user' | 'assistant'; content: unknown }>;

  constructor(
    private readonly ctx: ControlPlaneContext,
    readonly ref: ModelRef,
    private readonly opts: HelpConversationOptions,
  ) {
    this.messages = [{ role: 'user', content: opts.user }];
  }

  addUserNote(text: string): void {
    this.messages.push({ role: 'user', content: text });
  }

  size(): number {
    return this.opts.system.length + JSON.stringify(this.messages).length;
  }

  estimateUsd(inputChars: number, maxTokens: number): number {
    const rate = getModelRate(this.ref.modelId);
    return ((inputChars / EST_CHARS_PER_TOKEN) * rate.input + (maxTokens + HELP_THINKING_ROOM_TOKENS[this.opts.thinkingLevel]) * rate.output) / 1_000_000;
  }

  async turn(signal: AbortSignal): Promise<HelpModelTurn> {
    const { ctx, opts } = this;
    const thinking = opts.thinkingLevel !== 'off';
    let res: Response;
    try {
      res = await (ctx.deps.fetch ?? fetch)(`${ctx.config.anthropicBaseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': ctx.config.anthropicApiKey, 'anthropic-version': '2023-06-01', 'x-halley-purpose': 'help' },
        body: JSON.stringify({
          model: this.ref.modelId,
          max_tokens: opts.maxTokens + HELP_THINKING_ROOM_TOKENS[opts.thinkingLevel],
          stream: true,
          system: opts.system,
          messages: this.messages,
          ...anthropicThinkingParams(this.ref.modelId, opts.thinkingLevel),
          ...(opts.tools.length > 0 ? { tools: opts.tools, ...(opts.requireTool && !thinking ? { tool_choice: { type: 'any' } } : {}) } : {}),
        }),
        signal,
      });
    } catch (err) {
      const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new HelpModelError(0, timeout ? 'timeout' : 'failed', err instanceof Error ? err.message : String(err));
    }
    if (!res.ok) throw new HelpModelError(res.status, 'failed', `the AI answered ${res.status}`);
    const answer = parseModelAnswer(await res.text(), res.headers.get('content-type') ?? '');
    if (answer.content.length > 0) this.messages.push({ role: 'assistant', content: answer.content });
    return {
      calls: answer.content.filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input })),
      text: answer.content.filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text').map((b) => b.text).join(''),
      costUsd: computeCostUsd(this.ref.modelId, answer.usage),
    };
  }

  addToolResults(results: Array<{ id: string; name: string; content: string }>): void {
    this.messages.push({ role: 'user', content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })) });
  }
}

class GoConversation implements HelpModelConversation {
  private messages: Message[];

  constructor(
    private readonly ctx: ControlPlaneContext,
    readonly ref: ModelRef,
    private readonly opts: HelpConversationOptions,
  ) {
    this.messages = [{ role: 'user', content: opts.user, timestamp: ctx.clock.now() }];
  }

  addUserNote(text: string): void {
    this.messages.push({ role: 'user', content: text, timestamp: this.ctx.clock.now() });
  }

  size(): number {
    return this.opts.system.length + JSON.stringify(this.messages).length;
  }

  private rate() {
    return this.ctx.modelCatalog.getModelRates('opencode-go', this.ref.modelId) ?? getModelRate(this.ref.modelId);
  }

  estimateUsd(inputChars: number, maxTokens: number): number {
    const rate = this.rate();
    return ((inputChars / EST_CHARS_PER_TOKEN) * rate.input + (maxTokens + HELP_THINKING_ROOM_TOKENS[this.opts.thinkingLevel]) * rate.output) / 1_000_000;
  }

  async turn(signal: AbortSignal): Promise<HelpModelTurn> {
    const { ctx } = this;
    const catalogModel = ctx.modelCatalog.findModel(this.ref);
    if (!catalogModel) throw new HelpModelError(0, 'failed', `OpenCode Go model ${this.ref.modelId} is not in the catalog`);
    const key = ctx.config.opencodeApiKey;
    const base = opencodeGoProvider();
    const model = { ...catalogModel, baseUrl: catalogModel.baseUrl.replace(/^https:\/\/opencode\.ai\/inference\/go/, ctx.config.opencodeGoBaseUrl) };
    const models = createModels();
    const headers = { Authorization: `Bearer ${key}`, 'x-opencode-session': 'halley-help', 'x-opencode-client': 'pi' };
    models.setProvider({
      ...base,
      getModels: () => [model as never],
      auth: {
        apiKey: {
          name: 'OpenCode Go API Key',
          login: async () => ({ type: 'api_key' as const, key }),
          resolve: async () => ({ auth: { apiKey: key, headers }, source: 'OPENCODE_API_KEY' }),
        },
      },
    });
    const piModel = models.getModel('opencode-go', model.id);
    if (!piModel) throw new HelpModelError(0, 'failed', `OpenCode Go model ${this.ref.modelId} could not be resolved`);
    const tools: Tool[] = this.opts.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.input_schema }));
    let msg: AssistantMessage;
    try {
      msg = await models.completeSimple(
        piModel,
        { systemPrompt: this.opts.system, messages: this.messages, ...(tools.length > 0 ? { tools } : {}) },
        {
          maxTokens: this.opts.maxTokens + HELP_THINKING_ROOM_TOKENS[this.opts.thinkingLevel],
          sessionId: 'halley-help',
          signal,
          maxRetries: 0,
          // Never pass reasoning: 'off' (pi-ai treats it as a level to think at)
          ...(this.opts.thinkingLevel === 'off' ? {} : { reasoning: this.opts.thinkingLevel }),
          ...(ctx.deps.fetch ? { fetch: ctx.deps.fetch } : {}),
        },
      );
    } catch (err) {
      const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new HelpModelError(0, timeout ? 'timeout' : 'failed', err instanceof Error ? err.message : String(err));
    }
    if (msg.stopReason === 'error' || msg.stopReason === 'aborted') {
      const status = Number(/\b([45]\d\d)\b/.exec(msg.errorMessage ?? '')?.[1] ?? 0);
      throw new HelpModelError(status, msg.stopReason === 'aborted' || signal.aborted ? 'timeout' : 'failed', (msg.errorMessage ?? 'the AI did not answer').slice(0, 200));
    }
    this.messages.push(msg);
    return {
      calls: msg.content.flatMap((b) => (b.type === 'toolCall' ? [{ id: b.id, name: b.name, input: (b.arguments ?? {}) as Record<string, unknown> }] : [])),
      text: msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''),
      costUsd: computeCostUsd(
        this.ref.modelId,
        { input_tokens: msg.usage.input, output_tokens: msg.usage.output, cache_read_input_tokens: msg.usage.cacheRead, cache_creation_input_tokens: msg.usage.cacheWrite },
        this.rate(),
      ),
    };
  }

  addToolResults(results: Array<{ id: string; name: string; content: string }>): void {
    for (const r of results) {
      this.messages.push({ role: 'toolResult', toolCallId: r.id, toolName: r.name, content: [{ type: 'text', text: r.content }], isError: false, timestamp: this.ctx.clock.now() } as Message);
    }
  }
}
