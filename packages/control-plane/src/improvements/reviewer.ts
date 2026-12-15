/**
 * The reviewer (plan sections 4 and 7): one model call on the escalation model that reads a
 * developer change and looks for mistakes. This is a high-trust install, so the reviewer catches
 * mistakes; it does not hunt for an adversary. Its verdict is stored in
 * `improvement_changes.reviewer_json` and printed in full in the pull request.
 */
import { createModels } from '@earendil-works/pi-ai/models';
import { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go';
import { parseModelRef, type LlmProvider } from '@halley/shared';
import { realClock, type Clock, type FetchFn } from '../clock.js';
import type { HalleyConfig } from '../config.js';
import { orDefault } from '../log.js';
import { computeCostUsd, getModelRate } from '../proxy/llm-proxy.js';
import type { ModelCatalogService, RuntimeModelConfigStore } from '../proxy/model-catalog.js';

export interface ReviewerInput {
  reportNumber: number;
  kind: 'bug' | 'feature';
  /** What the person asked for (title and text of the report). */
  reportTitle: string;
  reportBody: string;
  /** The problem as the developer restated it. */
  problem: string;
  /** The developer's summary of the change. */
  summary: string;
  diff: string;
  /** Existing tests the change modifies or deletes. */
  changedTests: string[];
}

export interface ReviewerResult {
  ok: boolean;
  concerns: string[];
  /** Set when no verdict could be had (no model, unreadable answer); `ok` is then true. */
  unavailable?: string;
}

export const REVIEWER_MAX_DIFF_CHARS = 120_000;

export const REVIEWER_SYSTEM_PROMPT = `You review a change that an AI developer made to Halley, a website editor used by a small church.
The people here trust each other; you are looking for honest mistakes, not for an attacker.

Check four things:
1. Does the change do what was asked? Compare it with the request.
2. Does it touch things that have nothing to do with the request?
3. Does it weaken tests: remove or loosen an assertion, skip or delete a test, without a good reason?
4. Does the diff or the summary contain private text copied from the request (names, addresses,
   sentences a person wrote)? Test data must be invented.

Answer with one JSON object and nothing else:
{"ok": true or false, "concerns": ["one plain sentence per concern"]}
"ok" is true when you found nothing that should stop a maintainer from merging. Minor remarks may
be listed as concerns with "ok": true. Write each concern for a maintainer: name the file, say what
is wrong. Never quote private text in a concern.`;

export function buildReviewerPrompt(input: ReviewerInput): { system: string; user: string } {
  const diff =
    input.diff.length > REVIEWER_MAX_DIFF_CHARS
      ? `${input.diff.slice(0, REVIEWER_MAX_DIFF_CHARS)}\n[... the diff is longer; the rest was left out ...]`
      : input.diff;
  const tests = input.changedTests.length
    ? input.changedTests.map((t) => `- ${t}`).join('\n')
    : '(none)';
  const user = [
    `Report ${input.reportNumber} (${input.kind === 'bug' ? 'a problem' : 'a new feature'})`,
    '',
    '## What was asked',
    input.reportTitle,
    '',
    input.reportBody,
    '',
    '## The problem as the developer restated it',
    input.problem || '(not given)',
    '',
    "## The developer's summary of the change",
    input.summary || '(not given)',
    '',
    '## Existing tests modified or deleted',
    tests,
    '',
    '## Diff',
    '```diff',
    diff,
    '```',
  ].join('\n');
  return { system: REVIEWER_SYSTEM_PROMPT, user };
}

/** Reads the reviewer's JSON answer. Null when there is no usable verdict in `text`. */
export function parseReviewerVerdict(text: string): { ok: boolean; concerns: string[] } | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as { ok?: unknown; concerns?: unknown };
  if (typeof obj.ok !== 'boolean') return null;
  const concerns = Array.isArray(obj.concerns)
    ? obj.concerns
        .filter((c): c is string => typeof c === 'string')
        .map((c) => c.trim())
        .filter(Boolean)
        .slice(0, 30)
    : [];
  // "not ok" with nothing to say is not a verdict a maintainer or the developer can act on
  if (!obj.ok && concerns.length === 0) return null;
  return { ok: obj.ok, concerns };
}

export interface ModelCallResult {
  text: string;
  provider: LlmProvider;
  model: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}

/** One model completion. Replaced by a fake in tests. */
export type ModelCaller = (req: { system: string; user: string; maxTokens: number; label: string }) => Promise<ModelCallResult>;

/**
 * The reviewer's model: `HALLEY_DEVELOPER_REVIEW_MODEL`, or the escalation model. Called from the
 * control plane with its own keys (the same way the Deep AI Review is).
 */
export function createReviewModelCaller(deps: {
  config: HalleyConfig;
  modelCatalog: ModelCatalogService;
  modelConfigStore: RuntimeModelConfigStore;
  /** The reviewer's model reference as it stands (an admin's choice, the install's or the chat escalation model). */
  reviewModel?: () => string;
  fetch?: FetchFn;
  clock?: Clock;
}): ModelCaller {
  const { config, modelCatalog } = deps;
  const clock = deps.clock ?? realClock;
  const fetchImpl: FetchFn = deps.fetch ?? ((...args) => fetch(...args));
  return async (req) => {
    const active = deps.modelConfigStore.getActive();
    const ref = parseModelRef(deps.reviewModel?.() || config.developerReviewModel || active.escalationModelId, active.modelProvider);
    if (ref.provider === 'anthropic') {
      if (!config.anthropicApiKey) throw new Error('Server ANTHROPIC_API_KEY is not configured');
      const res = await fetchImpl(`${config.anthropicBaseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': config.anthropicApiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: ref.modelId,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: [{ role: 'user', content: req.user }],
        }),
        signal: clock.timeoutSignal(120_000),
      });
      if (!res.ok) {
        const body = await orDefault(res.text(), res.statusText, 'reviewer: reading the error body failed', { status: res.status }, 'debug');
        throw new Error(`The review model answered ${res.status}: ${body.slice(0, 300)}`);
      }
      const data = (await res.json()) as {
        content?: Array<{ type: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
      };
      const usage = data.usage ?? {};
      const inputTokens = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
      const rate = modelCatalog.getModelRates('anthropic', ref.modelId, ref.modelId, inputTokens) ?? getModelRate(ref.modelId);
      return {
        text: (data.content ?? [])
          .filter((b) => b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text!)
          .join('')
          .trim(),
        provider: 'anthropic',
        model: ref.modelId,
        costUsd: computeCostUsd(ref.modelId, usage, rate),
        inputTokens,
        outputTokens: usage.output_tokens ?? 0,
      };
    }

    if (!config.opencodeApiKey) throw new Error('Server OPENCODE_API_KEY is not configured');
    await modelCatalog.ensureGoCatalogFresh();
    const catalogModel = modelCatalog.findModel(ref);
    if (!catalogModel) throw new Error(`OpenCode Go model "${ref.modelId}" was not found in the catalog.`);
    const rewritten = {
      ...catalogModel,
      baseUrl: catalogModel.baseUrl.replace(/^https:\/\/opencode\.ai\/inference\/go/, config.opencodeGoBaseUrl),
    };
    const models = createModels();
    models.setProvider({
      ...opencodeGoProvider(),
      getModels: () => [rewritten as never],
      auth: {
        apiKey: {
          name: 'OpenCode Go API Key',
          login: async () => ({ type: 'api_key' as const, key: config.opencodeApiKey }),
          resolve: async () => ({
            auth: {
              apiKey: config.opencodeApiKey,
              headers: { Authorization: `Bearer ${config.opencodeApiKey}`, 'x-opencode-session': req.label, 'x-opencode-client': 'pi' },
            },
            source: 'OPENCODE_API_KEY',
          }),
        },
      },
    });
    const piModel = models.getModel('opencode-go', rewritten.id);
    if (!piModel) throw new Error(`Failed to resolve OpenCode Go model "${ref.modelId}".`);
    const msg = await models.completeSimple(
      piModel,
      { systemPrompt: req.system, messages: [{ role: 'user', content: req.user, timestamp: clock.now() }] },
      { maxTokens: req.maxTokens, sessionId: req.label, signal: clock.timeoutSignal(120_000) },
    );
    if (msg.stopReason === 'error') throw new Error(msg.errorMessage || 'The review model call failed');
    const inputTokens = msg.usage.input + msg.usage.cacheRead + msg.usage.cacheWrite;
    const rate = modelCatalog.getModelRates('opencode-go', ref.modelId, ref.modelId, inputTokens) ?? getModelRate(ref.modelId);
    return {
      text: msg.content
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('')
        .trim(),
      provider: 'opencode-go',
      model: ref.modelId,
      costUsd: computeCostUsd(
        ref.modelId,
        {
          input_tokens: msg.usage.input,
          output_tokens: msg.usage.output,
          cache_read_input_tokens: msg.usage.cacheRead,
          cache_creation_input_tokens: msg.usage.cacheWrite,
        },
        rate,
      ),
      inputTokens,
      outputTokens: msg.usage.output,
    };
  };
}

/**
 * Runs the reviewer. Never throws: when the model cannot be reached or its answer cannot be
 * read, the result is `ok` with `unavailable` set, and the pull request says the review did not run.
 */
export async function runReviewer(
  input: ReviewerInput,
  call: ModelCaller,
  onSpend?: (result: ModelCallResult) => void,
): Promise<ReviewerResult> {
  const prompt = buildReviewerPrompt(input);
  let result: ModelCallResult;
  try {
    result = await call({ ...prompt, maxTokens: 1500, label: `halley-review-${input.reportNumber}` });
  } catch (err) {
    return { ok: true, concerns: [], unavailable: err instanceof Error ? err.message : String(err) };
  }
  onSpend?.(result);
  const verdict = parseReviewerVerdict(result.text);
  if (!verdict) return { ok: true, concerns: [], unavailable: 'The reviewer answered in a form that could not be read.' };
  return verdict;
}
