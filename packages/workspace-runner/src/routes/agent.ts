import { countChanges } from '@halley/shared';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ChatClientMessageSchema, type OptimizationFindingDto } from '@halley/shared';
import type { Hono } from 'hono';
import { buildOptimizationPrompt, runDeterministicOptimizationPrePass } from '../astro-optimizer.js';
import { writeFileAtomic } from '../fs-util.js';
import { readJsonBodyOrEmpty } from '../log.js';
import type { RunnerContext } from '../runner-context.js';
import { buildTraceArchive, TraceImageCollector } from '../trace-archive.js';

/**
 * Agent (Pi) endpoints: context notes, optimization, prompts, transcript, debug trace. Registered
 * by createRunner (see RunnerContext).
 */
export function registerAgentRoutes(app: Hono, ctx: RunnerContext): void {
  const {
    REPO_ROOT,
    STATE_DIR,
    gitIdentity,
    changesOrEmpty,
    broadcast,
    notifySessionDiverged,
    notifyOptimizationSettled,
    cancelSpeculativeVerify,
    scheduleIdleSpeculativeVerify,
    pageService,
  } = ctx;
  app.post('/internal/context-note', async (c) => {
    const body = (await c.req.json()) as { note?: string; persist?: boolean };
    if (body.note?.trim()) {
      ctx.piRuntime?.addSystemContextNote(body.note.trim());
      if (body.persist) {
        await fs.mkdir(STATE_DIR, { recursive: true });
        await writeFileAtomic(path.join(STATE_DIR, 'handoff-context.txt'), body.note.trim(), { durable: true });
      }
    }
    return c.json({ ok: true });
  });

  app.post('/internal/optimize/start', async (c) => {
    if (ctx.readOnly) return c.json({ error: 'Read-only' }, 403);
    cancelSpeculativeVerify();
    const body = (await readJsonBodyOrEmpty(c)) as {
      findings?: OptimizationFindingDto[];
      modelProvider?: import('@halley/shared').LlmProvider;
      modelId?: string;
      defaultModelProvider?: import('@halley/shared').LlmProvider;
      defaultModelId?: string;
      thinkingLevel?: 'off' | 'low' | 'medium' | 'high';
      defaultThinkingLevel?: 'off' | 'low' | 'medium' | 'high';
    };
    const findings = body.findings ?? [];

    const prePass = await runDeterministicOptimizationPrePass(REPO_ROOT, findings, gitIdentity);
    if (prePass.checkpoint) {
      const changes = await changesOrEmpty();
      broadcast({
        type: 'checkpoint_created',
        checkpoint: prePass.checkpoint,
        changedFilesCount: countChanges(changes),
      });
      notifySessionDiverged(
        countChanges(changes),
        changes.map((c) => c.path),
      );
    }

    if (prePass.agentFindings.length > 0 && ctx.piRuntime) {
      const promptText = buildOptimizationPrompt({
        agentFindings: prePass.agentFindings,
        completedDeterministic: prePass.completedSummaries,
      });
      await ctx.piRuntime.submitOptimizationRequest(promptText, {
        modelProvider: body.modelProvider,
        modelId: body.modelId || ctx.MODEL_ID,
        defaultModelProvider: body.defaultModelProvider || ctx.MODEL_PROVIDER,
        defaultModelId: body.defaultModelId || ctx.MODEL_ID,
        thinkingLevel: body.thinkingLevel,
        defaultThinkingLevel: body.defaultThinkingLevel ?? ctx.THINKING_LEVEL,
        onSettled: () => notifyOptimizationSettled(),
      });
    } else {
      await notifyOptimizationSettled();
      if (prePass.completedSummaries.length > 0) {
        scheduleIdleSpeculativeVerify(1_000);
      }
    }

    return c.json({
      ok: true,
      completedDeterministic: prePass.completedSummaries,
      agentRefactorCount: prePass.agentFindings.length,
      checkpoint: prePass.checkpoint,
    });
  });

  app.post('/internal/prompt', async (c) => {
    if (ctx.readOnly) return c.json({ error: 'Read-only' }, 403);
    const body = ChatClientMessageSchema.parse(await c.req.json());
    if (body.type === 'submit_input') {
      ctx.backgroundChecks.hold();
      await ctx.piRuntime?.submitUserInput(body);
    } else if (body.type === 'abort') {
      ctx.backgroundChecks.onAgentAborted();
      await ctx.piRuntime?.abort();
    } else if (body.type === 'continue_run') {
      ctx.backgroundChecks.hold();
      await ctx.piRuntime?.continueRun();
    } else if (body.type === 'cancel_queued') {
      await ctx.piRuntime?.cancelQueued?.(body.submissionId);
    } else if (body.type === 'checks_action') {
      if (body.action === 'hold') ctx.backgroundChecks.hold();
      else await ctx.backgroundChecks.fixNow();
    }
    return c.json({ ok: true });
  });

  app.get('/internal/transcript', (c) => {
    const base = ctx.latestTranscript ?? {
      type: 'transcript_state',
      entries: [],
      live: { busy: false, streamingText: '', activeTools: [], queuedCount: 0 },
      usageUsd: 0,
    };
    return c.json({
      ...base,
      pageRequests: pageService.listPageRequests(),
    });
  });

  app.get('/internal/debug/trace', async (c) => {
    if (!ctx.piRuntime) {
      return c.json({ error: 'Agent runtime is not ready yet' }, 503);
    }
    return c.json(await ctx.piRuntime.getDebugTrace());
  });

  /** The same trace as a .zip with its images. The caller sends the container logs to put in it. */
  app.post('/internal/debug/trace/archive', async (c) => {
    if (!ctx.piRuntime) {
      return c.json({ error: 'Agent runtime is not ready yet' }, 503);
    }
    const body = (await readJsonBodyOrEmpty(c)) as { recentLogs?: string[] };
    const images = new TraceImageCollector();
    const trace = await ctx.piRuntime.getDebugTrace(images);
    const zip = await buildTraceArchive({ ...trace, recentLogs: body.recentLogs ?? [] }, images);
    return c.body(new Uint8Array(zip), 200, { 'Content-Type': 'application/zip' });
  });
}
