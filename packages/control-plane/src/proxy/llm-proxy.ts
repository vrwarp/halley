import crypto from 'node:crypto';
import type { SpendPurpose } from '@halley/shared';
import type { Context } from 'hono';
import { realClock, timeoutSignal, type Clock, type FetchFn } from '../clock.js';
import type { HalleyConfig } from '../config.js';
import type { ControlPlaneDb } from '../db.js';
import { ignore, logger } from '../log.js';

// Per-million-token pricing (USD) for Anthropic models, aligned with @earendil-works/pi-ai
export const MODEL_RATES: Record<
  string,
  { input: number; output: number; cacheWrite: number; cacheRead: number }
> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
  'claude-haiku-5': { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
  'claude-haiku-4-5': { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
  'claude-haiku-4-5-20251001': { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  'claude-sonnet-4-6': { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  'claude-sonnet-4-5': { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  'claude-sonnet-4-5-20250929': { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  'claude-sonnet-4-20250514': { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  'claude-opus-5-5': { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-7': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-6': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-5': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-5-20251101': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  // Legacy Opus 4 / 4.1 pricing
  'claude-opus-4-1': { input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 },
  'claude-opus-4-20250514': { input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 },
};

export function getModelRate(model: string) {
  return (
    MODEL_RATES[model] ??
    (model.includes('opus')
      ? MODEL_RATES['claude-opus-5-5']!
      : model.includes('haiku')
        ? MODEL_RATES['claude-haiku-5-5']!
        : MODEL_RATES['claude-sonnet-5-5']!)
  );
}

export function computeCostUsd(
  model: string,
  usage: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  },
): number {
  const rate = getModelRate(model);
  const inp = (usage.input_tokens ?? 0) / 1_000_000;
  const out = (usage.output_tokens ?? 0) / 1_000_000;
  const cw = (usage.cache_creation_input_tokens ?? 0) / 1_000_000;
  const cr = (usage.cache_read_input_tokens ?? 0) / 1_000_000;
  return inp * rate.input + out * rate.output + cw * rate.cacheWrite + cr * rate.cacheRead;
}

function modelFamily(modelId: string): 'haiku' | 'sonnet' | 'opus' | null {
  const lower = modelId.toLowerCase();
  if (lower.includes('haiku')) return 'haiku';
  if (lower.includes('sonnet')) return 'sonnet';
  if (lower.includes('opus')) return 'opus';
  return null;
}

/**
 * Family-based allowlist (F15): prevents workspaces or prompt-injected agents from
 * requesting arbitrary expensive models. Escalation models (e.g. opus-latest) are only
 * permitted when `purpose === 'conflict-escalation'`.
 */
export function isModelAllowedForPurpose(
  requestedModel: string,
  purpose: SpendPurpose,
  config: Pick<HalleyConfig, 'modelId' | 'conflictModelId' | 'escalationModelId'>,
  opts?: { sessionEscalationAllowed?: boolean },
): boolean {
  const allowedBaseIds = new Set([config.modelId, config.conflictModelId]);
  if (allowedBaseIds.has(requestedModel)) return true;

  const reqFamily = modelFamily(requestedModel);
  const baseFamilies = new Set(
    [config.modelId, config.conflictModelId].map(modelFamily).filter(Boolean),
  );
  if (reqFamily && baseFamilies.has(reqFamily)) return true;

  if (
    purpose === 'conflict-escalation' ||
    (purpose === 'optimize' && opts?.sessionEscalationAllowed)
  ) {
    if (requestedModel === config.escalationModelId) return true;
    const escFamily = modelFamily(config.escalationModelId);
    if (reqFamily && escFamily && reqFamily === escFamily) return true;
  }

  return false;
}

export { hashWorkspaceToken } from '@halley/shared/auth';

const VALID_PURPOSES = new Set<SpendPurpose>([
  'chat',
  'conflict',
  'conflict-escalation',
  'handoff',
  'optimize',
  'check-repair',
]);

// Tracks in-flight spend per escalation runId so streaming responses can abort at the ceiling (F16)
const activeRunSpendUsd = new Map<string, { spent: number; updatedAt: number }>();
// Tracks conservative in-flight USD reservations per user to prevent parallel TOCTOU cap bypass
const inFlightUserReservationsUsd = new Map<string, number>();

function addUserReservation(userId: string, amountUsd: number): () => void {
  if (amountUsd <= 0) return () => {};
  const prev = inFlightUserReservationsUsd.get(userId) ?? 0;
  inFlightUserReservationsUsd.set(userId, prev + amountUsd);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = inFlightUserReservationsUsd.get(userId) ?? 0;
    const next = cur - amountUsd;
    if (next <= 1e-9) {
      inFlightUserReservationsUsd.delete(userId);
    } else {
      inFlightUserReservationsUsd.set(userId, next);
    }
  };
}

function pruneStaleRuns(nowMs: number) {
  const cutoff = nowMs - 30 * 60_000;
  for (const [k, v] of activeRunSpendUsd.entries()) {
    if (v.updatedAt < cutoff) activeRunSpendUsd.delete(k);
  }
}

const DEFAULT_LLM_HEADERS_TIMEOUT_MS = Number(process.env.HALLEY_LLM_HEADERS_TIMEOUT_MS || 90_000);
const DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS = Number(process.env.HALLEY_LLM_STREAM_IDLE_TIMEOUT_MS || 60_000);

export function createLlmProxyHandler(
  config: HalleyConfig,
  db: ControlPlaneDb,
  onSpendUpdated?: (userId: string, sessionId: string) => void,
  deps: {
    clock?: Clock;
    fetch?: FetchFn;
    headersTimeoutMs?: number;
    streamIdleTimeoutMs?: number;
  } = {},
): LlmProxyHandler {
  const clock = deps.clock ?? realClock;
  const fetchImpl: FetchFn = deps.fetch ?? ((input, init) => fetch(input, init));
  const headersTimeoutMs = deps.headersTimeoutMs ?? DEFAULT_LLM_HEADERS_TIMEOUT_MS;
  const streamIdleTimeoutMs = deps.streamIdleTimeoutMs ?? DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS;
  const sseEncoder = new TextEncoder();
  /** In-flight SSE streams: each entry records the usage seen so far and aborts the upstream. */
  const inFlightStreams = new Set<() => void>();
  const handler = async (c: Context): Promise<Response> => {
    const authHeader = c.req.header('authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const xApiKey = c.req.header('x-api-key') || '';
    const rawToken = bearer || xApiKey;

    if (!rawToken) {
      return c.json({ error: { message: 'Missing workspace token' } }, 401);
    }

    const session = db.resolveSessionByWorkspaceToken(rawToken);
    if (!session) {
      return c.json({ error: { message: 'Invalid workspace token' } }, 401);
    }

    if (!config.anthropicApiKey) {
      return c.json({ error: { message: 'Server ANTHROPIC_API_KEY is not configured' } }, 500);
    }

    // An agent turn calling the model is session activity even when no browser tab is open:
    // keep the idle reaper from stopping a workspace mid-turn (throttled in memory, ≤1 write/15s).
    try {
      db.touchSessionActivity(session.id);
    } catch (err) {
      ignore(err, 'llm-proxy: recording session activity failed', { sessionId: session.id });
    }

    const subPath = c.req.path.replace(/^\/internal\/llm\/anthropic/, '') || '/v1/messages';
    const isCountTokens = subPath.includes('/count_tokens');

    const rawPurpose = (c.req.header('x-halley-purpose') || 'chat') as SpendPurpose;
    const purpose: SpendPurpose = VALID_PURPOSES.has(rawPurpose) ? rawPurpose : 'chat';

    const bodyBytes = new Uint8Array(await c.req.arrayBuffer());
    const bodyText = bodyBytes.byteLength > 0 ? utf8.decode(bodyBytes) : '';
    let requestedModel = config.modelId;
    /** What goes upstream: the original bytes unless the model field had to be rewritten. */
    let upstreamBody: Uint8Array | string = bodyBytes;

    if (bodyText.trim().length > 0) {
      let parsedBody: Record<string, unknown>;
      try {
        const parsed = JSON.parse(bodyText) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return c.json(
            {
              type: 'error',
              error: { type: 'invalid_request_error', message: 'Request body must be a JSON object.' },
            },
            400,
          );
        }
        parsedBody = parsed as Record<string, unknown>;
      } catch {
        return c.json(
          {
            type: 'error',
            error: { type: 'invalid_request_error', message: 'Malformed JSON request body.' },
          },
          400,
        );
      }

      const rawModel = parsedBody.model;
      if (typeof rawModel === 'string' && rawModel.trim().length > 0) {
        requestedModel = rawModel.trim();
      }
      // Forward the original bytes when the model the allowlist checks is exactly the one upstream
      // will read: present, already trimmed, and the only `"model"` token in the body (a duplicate
      // key could otherwise be read differently upstream). Anything else is re-serialized.
      if (rawModel !== requestedModel || countOccurrences(bodyText, '"model"') !== 1) {
        parsedBody.model = requestedModel;
        upstreamBody = JSON.stringify(parsedBody);
      }
    }
    const upstreamBodyLength = typeof upstreamBody === 'string' ? upstreamBody.length : upstreamBody.byteLength;
    const upstreamInit = (): RequestInit['body'] =>
      upstreamBodyLength > 0 ? (upstreamBody as RequestInit['body']) : undefined;

    // F15: Enforce model allowlist (count_tokens is allowed for escalation model estimation)
    const allowCheckPurpose: SpendPurpose = isCountTokens ? 'conflict-escalation' : purpose;
    if (
      !isModelAllowedForPurpose(requestedModel, allowCheckPurpose, config, {
        sessionEscalationAllowed: Boolean(session.optimize_escalation_allowed),
      })
    ) {
      return c.json(
        {
          type: 'error',
          error: {
            type: 'permission_error',
            message: `Model "${requestedModel}" is not allowed for purpose "${purpose}".`,
          },
        },
        403,
      );
    }

    // Free token counting endpoint: forward directly without charging spend
    const upstreamUrl = `${config.anthropicBaseUrl}${subPath}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-api-key': config.anthropicApiKey,
      'anthropic-version': c.req.header('anthropic-version') || '2023-06-01',
    };
    const beta = c.req.header('anthropic-beta');
    if (beta) headers['anthropic-beta'] = beta;

    if (isCountTokens) {
      const upstream = await fetchImpl(upstreamUrl, {
        method: c.req.method,
        headers,
        body: upstreamInit(),
        signal: timeoutSignal(clock, 20_000, c.req.raw.signal),
      });
      const txt = await upstream.text();
      return new Response(txt, {
        status: upstream.status,
        headers: { 'Content-Type': upstream.headers.get('content-type') || 'application/json' },
      });
    }

    const spend = db.getSpendStatus(session.owner_user_id);
    const totalAllowanceUsd = spend.dailyCapUsd + spend.extraGrantedUsd;
    const inFlightReservedUsd = inFlightUserReservationsUsd.get(session.owner_user_id) ?? 0;
    // Halley's own fix of failed site checks runs past the cap: leaving the site broken because the
    // budget ran out mid-change is worse than the small overrun. The spend is still recorded.
    const capExempt = purpose === 'check-repair';
    if (!capExempt && (spend.capped || spend.spentTodayUsd + inFlightReservedUsd >= totalAllowanceUsd)) {
      return c.json(
        {
          type: 'error',
          error: {
            type: 'rate_limit_error',
            message: `Daily AI editing budget ($${totalAllowanceUsd.toFixed(2)}) reached for today. Ask an admin to grant extra allowance.`,
          },
        },
        429,
      );
    }

    // F16: Per-run hard ceiling check (used by escalation runs, capped at config.escalationMaxUsd)
    pruneStaleRuns(clock.now());
    const runId = c.req.header('x-halley-run-id') || '';
    const requestedCeiling = Number(c.req.header('x-halley-run-ceiling-usd') || '0');
    const runCeilingUsd =
      runId && Number.isFinite(requestedCeiling) && requestedCeiling > 0
        ? Math.min(requestedCeiling, config.escalationMaxUsd)
        : purpose === 'conflict-escalation'
          ? config.escalationMaxUsd
          : 0;
    const effectiveRunKey = runId ? `${session.id}:${runId}` : '';
    const priorRunSpent = effectiveRunKey ? activeRunSpendUsd.get(effectiveRunKey)?.spent ?? 0 : 0;

    if (runCeilingUsd > 0 && priorRunSpent >= runCeilingUsd) {
      return c.json(
        {
          type: 'error',
          error: {
            type: 'run_ceiling_reached',
            message: `Stopped at $${priorRunSpent.toFixed(2)} to stay within the $${runCeilingUsd.toFixed(2)} estimate ceiling.`,
          },
        },
        429,
      );
    }

    const approxPromptTokens = Math.ceil(upstreamBodyLength / 4);
    const reservationUsd = Math.min(
      0.05,
      Math.max(
        0.002,
        computeCostUsd(requestedModel, { input_tokens: approxPromptTokens, output_tokens: 256 }),
      ),
    );
    const releaseReservation = addUserReservation(session.owner_user_id, reservationUsd);

    const abortController = new AbortController();
    const onClientAbort = () => abortController.abort();
    c.req.raw.signal?.addEventListener('abort', onClientAbort, { once: true });
    if (c.req.raw.signal?.aborted) onClientAbort();
    const headersSignal = headersTimeoutMs > 0 ? clock.timeoutSignal(headersTimeoutMs) : null;
    const onHeadersTimeout = () => abortController.abort(headersSignal?.reason);
    headersSignal?.addEventListener('abort', onHeadersTimeout, { once: true });

    let upstream: Response;
    try {
      upstream = await fetchImpl(upstreamUrl, {
        method: c.req.method,
        headers,
        body: upstreamInit(),
        signal: abortController.signal,
      });
    } catch (err) {
      headersSignal?.removeEventListener('abort', onHeadersTimeout);
      releaseReservation();
      c.req.raw.signal?.removeEventListener('abort', onClientAbort);
      if (headersSignal?.aborted && !c.req.raw.signal?.aborted) {
        logger.warn('llm-proxy: upstream response headers timed out', {
          sessionId: session.id,
          purpose,
          headersTimeoutMs,
        });
        return c.json(
          {
            type: 'error',
            error: {
              type: 'api_error',
              message: `Upstream LLM response headers timed out after ${Math.round(headersTimeoutMs / 1000)}s.`,
            },
          },
          504,
        );
      }
      throw err;
    }
    headersSignal?.removeEventListener('abort', onHeadersTimeout);

    const recordRunCost = (cost: number) => {
      if (!effectiveRunKey || cost <= 0) return priorRunSpent;
      const cur = activeRunSpendUsd.get(effectiveRunKey)?.spent ?? 0;
      const next = cur + cost;
      activeRunSpendUsd.set(effectiveRunKey, { spent: next, updatedAt: clock.now() });
      return next;
    };

    const contentType = upstream.headers.get('content-type') || 'application/json';
    if (!contentType.includes('text/event-stream') || !upstream.body) {
      let txt: string;
      try {
        txt = await upstream.text();
      } catch (err) {
        c.req.raw.signal?.removeEventListener('abort', onClientAbort);
        releaseReservation();
        throw err;
      }
      c.req.raw.signal?.removeEventListener('abort', onClientAbort);
      try {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(txt);
        } catch (err) {
          ignore(err, 'llm-proxy: upstream returned non-JSON body; no usage to bill', {
            sessionId: session.id,
            status: upstream.status,
          }, 'debug');
          parsedJson = null;
        }
        const json = (parsedJson ?? {}) as {
          model?: string;
          usage?: {
            input_tokens?: number;
            output_tokens?: number;
            cache_creation_input_tokens?: number;
            cache_read_input_tokens?: number;
          };
        };
        if (json.usage) {
          const billedModel =
            typeof json.model === 'string' && json.model.trim() ? json.model.trim() : requestedModel;
          const cost = computeCostUsd(billedModel, json.usage);
          recordRunCost(cost);
          db.recordSpend(
            session.owner_user_id,
            cost,
            (json.usage.input_tokens ?? 0) +
              (json.usage.cache_creation_input_tokens ?? 0) +
              (json.usage.cache_read_input_tokens ?? 0),
            json.usage.output_tokens ?? 0,
            undefined,
            { sessionId: session.id, purpose, model: billedModel },
          );
          onSpendUpdated?.(session.owner_user_id, session.id);
        }
      } catch (err) {
        // Losing a spend record weakens the daily cap: make it loud.
        logger.error('llm-proxy: failed to record spend', { sessionId: session.id, purpose, err });
      } finally {
        releaseReservation();
      }
      return new Response(txt, {
        status: upstream.status,
        headers: { 'Content-Type': contentType },
      });
    }

    // Stream SSE while tapping usage events and enforcing in-flight per-run ceiling
    let billedModel = requestedModel;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheWrite = 0;
    let cacheRead = 0;
    let spendRecorded = false;
    let lineBuf = '';
    let unparsedEvents = 0;
    const decoder = new TextDecoder();

    let reader: ReadableStreamDefaultReader<Uint8Array>;
    try {
      reader = upstream.body.getReader();
    } catch (err) {
      c.req.raw.signal?.removeEventListener('abort', onClientAbort);
      releaseReservation();
      throw err;
    }

    const flushSpendOnce = () => {
      if (spendRecorded) return;
      spendRecorded = true;
      inFlightStreams.delete(drainStream);
      c.req.raw.signal?.removeEventListener('abort', drainStream);
      if (unparsedEvents > 0) {
        // Usage accounting may be incomplete if an event carrying usage was unparseable
        logger.warn('llm-proxy: some SSE events could not be parsed for usage accounting', {
          sessionId: session.id,
          unparsedEvents,
        });
      }
      try {
        const cost = computeCostUsd(billedModel, {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cache_creation_input_tokens: cacheWrite,
          cache_read_input_tokens: cacheRead,
        });
        if (cost > 0 || inputTokens > 0 || outputTokens > 0) {
          recordRunCost(cost);
          db.recordSpend(
            session.owner_user_id,
            cost,
            inputTokens + cacheWrite + cacheRead,
            outputTokens,
            undefined,
            { sessionId: session.id, purpose, model: billedModel },
          );
          onSpendUpdated?.(session.owner_user_id, session.id);
        }
      } catch (err) {
        // Typically the SQLite database was closed during graceful shutdown; still worth a trace.
        logger.error('llm-proxy: failed to record streamed spend', { sessionId: session.id, purpose, err });
      } finally {
        releaseReservation();
      }
    };

    // Shutdown or client disconnect: bill what was streamed so far and stop the upstream call
    const drainStream = () => {
      flushSpendOnce();
      abortController.abort();
      reader
        .cancel()
        .catch((err) => ignore(err, 'llm-proxy: cancelling upstream on shutdown failed', { sessionId: session.id }, 'debug'));
    };
    inFlightStreams.add(drainStream);
    c.req.raw.signal?.removeEventListener('abort', onClientAbort);
    c.req.raw.signal?.addEventListener('abort', drainStream, { once: true });
    if (c.req.raw.signal?.aborted) drainStream();
    const stream = new ReadableStream({
      async pull(controller) {
        const idleSignal = streamIdleTimeoutMs > 0 ? clock.timeoutSignal(streamIdleTimeoutMs) : null;
        let readTimedOut = false;
        let onIdleAbort: (() => void) | null = null;
        const readPromise = reader.read();
        if (idleSignal) {
          readPromise.catch((lateErr) =>
            ignore(
              lateErr,
              'llm-proxy: aborted upstream read settled after idle timeout',
              { sessionId: session.id },
              'debug',
            ),
          );
        }
        let readResult: Awaited<ReturnType<typeof reader.read>>;
        try {
          readResult = idleSignal
            ? await Promise.race([
                readPromise,
                new Promise<never>((_, reject) => {
                  onIdleAbort = () => {
                    readTimedOut = true;
                    reject(
                      idleSignal.reason ??
                        new DOMException('Upstream LLM stream idle timeout', 'TimeoutError'),
                    );
                  };
                  if (idleSignal.aborted) onIdleAbort();
                  else idleSignal.addEventListener('abort', onIdleAbort, { once: true });
                }),
              ])
            : await readPromise;
        } catch (err) {
          if (idleSignal && onIdleAbort) idleSignal.removeEventListener('abort', onIdleAbort);
          flushSpendOnce();
          if (readTimedOut && !c.req.raw.signal?.aborted) {
            logger.warn('llm-proxy: upstream SSE stream stalled; aborting stream', {
              sessionId: session.id,
              purpose,
              streamIdleTimeoutMs,
            });
            abortController.abort();
            reader
              .cancel()
              .catch((cancelErr) =>
                ignore(
                  cancelErr,
                  'llm-proxy: cancelling stalled upstream stream failed',
                  { sessionId: session.id },
                  'debug',
                ),
              );
            const errPayload = JSON.stringify({
              type: 'error',
              error: {
                type: 'api_error',
                message: `Upstream LLM stream timed out after ${Math.round(streamIdleTimeoutMs / 1000)}s of inactivity.`,
              },
            });
            const prefix = lineBuf.length > 0 ? '\n\n' : '';
            controller.enqueue(sseEncoder.encode(`${prefix}event: error\ndata: ${errPayload}\n\n`));
            controller.close();
            return;
          }
          throw err;
        }
        if (idleSignal && onIdleAbort) idleSignal.removeEventListener('abort', onIdleAbort);
        const { done, value } = readResult;
        if (done) {
          flushSpendOnce();
          controller.close();
          return;
        }
        controller.enqueue(value);
        lineBuf += decoder.decode(value, { stream: true });
        const lines = lineBuf.split('\n');
        lineBuf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const payload = line.slice(6).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const evt = JSON.parse(payload) as {
              type?: string;
              message?: {
                model?: string;
                usage?: {
                  input_tokens?: number;
                  output_tokens?: number;
                  cache_creation_input_tokens?: number;
                  cache_read_input_tokens?: number;
                };
              };
              usage?: {
                input_tokens?: number;
                output_tokens?: number;
              };
            };
            if (evt.type === 'message_start') {
              if (typeof evt.message?.model === 'string' && evt.message.model.trim()) {
                billedModel = evt.message.model.trim();
              }
              if (evt.message?.usage) {
                inputTokens = evt.message.usage.input_tokens ?? inputTokens;
                outputTokens = evt.message.usage.output_tokens ?? outputTokens;
                cacheWrite = evt.message.usage.cache_creation_input_tokens ?? cacheWrite;
                cacheRead = evt.message.usage.cache_read_input_tokens ?? cacheRead;
              }
            } else if (evt.type === 'message_delta' && evt.usage) {
              if (typeof evt.usage.output_tokens === 'number') {
                outputTokens = evt.usage.output_tokens;
              }
            }

            // In-flight ceiling guard: abort stream if run exceeds its ceiling
            if (runCeilingUsd > 0) {
              const currentCost = computeCostUsd(billedModel, {
                input_tokens: inputTokens,
                output_tokens: outputTokens,
                cache_creation_input_tokens: cacheWrite,
                cache_read_input_tokens: cacheRead,
              });
              if (priorRunSpent + currentCost > runCeilingUsd) {
                flushSpendOnce();
                abortController.abort();
                reader
                  .cancel()
                  .catch((err) => ignore(err, 'llm-proxy: cancelling upstream after ceiling failed', { sessionId: session.id }, 'debug'));
                controller.close();
                return;
              }
            }
          } catch {
            // Lines are split on \n so a payload is complete; an unparseable one is counted and
            // reported once when the stream ends (per-line logging would flood).
            unparsedEvents += 1;
          }
        }
      },
      cancel() {
        flushSpendOnce();
        abortController.abort();
        reader
          .cancel()
          .catch((err) => ignore(err, 'llm-proxy: cancelling upstream after client abort failed', { sessionId: session.id }, 'debug'));
      },
    });

    return new Response(stream, {
      status: upstream.status,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  };
  return Object.assign(handler, {
    inFlightStreams: () => inFlightStreams.size,
    drain: () => {
      for (const drainOne of [...inFlightStreams]) drainOne();
    },
  });
}

const utf8 = new TextDecoder();

function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) n++;
  return n;
}

export interface LlmProxyHandler {
  (c: Context): Promise<Response>;
  /** Number of SSE responses still streaming. */
  inFlightStreams(): number;
  /** Records spend for every in-flight stream and aborts their upstream calls (graceful shutdown). */
  drain(): void;
}
