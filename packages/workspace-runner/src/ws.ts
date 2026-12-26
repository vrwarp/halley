import { ChatClientMessageSchema, type ChatClientMessage, type ChatServerMessage } from '@halley/shared';
import { WebSocketServer, type WebSocket } from 'ws';
import type { RunnerWsHandlers, WsClientState } from './index.js';
import { ignoreExpected, logger, runWithRequestContext } from './log.js';
import type { RunnerContext } from './runner-context.js';

/**
 * The runner's WebSocket side: connection setup (snapshot frames, client commands), and the
 * ping/pong heartbeat on the injected clock (a client that missed two pongs is terminated).
 */
export function createRunnerWs(ctx: RunnerContext): { wss: WebSocketServer; wsHandlers: RunnerWsHandlers } {
  const {
    config,
    clock,
    wsClients,
    wsEpoch,
    safeSend,
    pageService,
    astroManager,
  } = ctx;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  wss.on('error', (err) => logger.error('ws: server error', { code: 'WS_SERVER_ERROR', err }));

  function handleConnection(ws: WebSocket): void {
    const state: WsClientState = { missedPongs: 0, queue: [], pendingTranscript: null, seq: 0 };
    wsClients.set(ws, state);
    // An unhandled 'error' on a socket (ECONNRESET, invalid frame) would crash the whole runner
    ws.on('error', (err) => {
      ignoreExpected(err, 'ws: client socket error');
      wsClients.delete(ws);
    });
    ws.on('pong', () => {
      state.missedPongs = 0;
    });
    // Snapshot frames: consecutive seqs; the client rebases on the first frame of a connection
    if (ctx.latestTranscript) {
      safeSend(ws, ctx.lastTranscriptPayload || JSON.stringify(ctx.latestTranscript));
    }
    safeSend(
      ws,
      JSON.stringify({
        type: 'page_requests_sync',
        pageRequests: pageService.listPageRequests(),
      }),
    );
    safeSend(
      ws,
      JSON.stringify({
        type: 'session_state_sync',
        workspaceLocked: ctx.currentWorkspaceLocked,
        lockedFile: ctx.currentLockedFile,
        previewPaused: ctx.currentPreviewPaused,
        previewPauseReason: ctx.currentPreviewPauseReason,
        astroReady: astroManager.getStatus().ready,
        mergeReview: ctx.activeMergeState,
        checks: ctx.backgroundChecks.getState(),
      } satisfies ChatServerMessage),
    );
    ws.on('message', async (raw) => {
      if (ctx.draining) {
        safeSend(ws, JSON.stringify({ type: 'error', message: 'Your draft is going to sleep; reconnect to wake it.' }));
        return;
      }
      if (ctx.readOnly) {
        safeSend(ws, JSON.stringify({ type: 'error', message: 'This draft is read-only.' }));
        return;
      }
      let frame: unknown;
      try {
        frame = JSON.parse(raw.toString());
      } catch (err) {
        ignoreExpected(err, 'ws: client sent a non-JSON frame');
        safeSend(ws, JSON.stringify({ type: 'error', message: 'Invalid JSON frame' }));
        return;
      }
      try {
        const parsed = ChatClientMessageSchema.parse(frame);
        // Halley Help's trace: lines written while handling this message (and the assistant turn a
        // submit starts) carry the message id as requestId and the submit's id as runId
        const trace = { requestId: parsed.msgId, runId: parsed.type === 'submit_input' ? safeTraceId(parsed.requestId) : undefined };
        if (trace.requestId || trace.runId) {
          await runWithRequestContext(trace, () => handleClientMessage(parsed));
        } else {
          await handleClientMessage(parsed);
        }
      } catch (err) {
        safeSend(
          ws,
          JSON.stringify({
            type: 'error',
            message: err instanceof Error ? err.message : 'Invalid command',
          }),
        );
      }
    });
    ws.on('close', () => wsClients.delete(ws));
  }

  async function handleClientMessage(parsed: ChatClientMessage): Promise<void> {
    logger.info('ws: client message', { code: 'WS_CLIENT_MESSAGE', type: parsed.type, msgId: parsed.msgId });
    if (parsed.type === 'submit_input') {
      // A message does not change the site: checks keep running; a pending automatic fix waits
      ctx.backgroundChecks.hold();
      await ctx.piRuntime?.submitUserInput(parsed);
    } else if (parsed.type === 'abort') {
      ctx.backgroundChecks.onAgentAborted();
      await ctx.piRuntime?.abort();
    } else if (parsed.type === 'continue_run') {
      ctx.backgroundChecks.hold();
      await ctx.piRuntime?.continueRun();
    } else if (parsed.type === 'cancel_queued') {
      await ctx.piRuntime?.cancelQueued?.(parsed.submissionId);
    } else if (parsed.type === 'checks_action') {
      if (parsed.action === 'hold') ctx.backgroundChecks.hold();
      else await ctx.backgroundChecks.fixNow();
    }
  }

  /** Pings every client; a client that missed two consecutive pongs is terminated (half-open TCP). */
  function heartbeat(): void {
    for (const [ws, state] of wsClients) {
      if (state.missedPongs >= 2) {
        logger.info('ws: terminating client that missed 2 heartbeats');
        wsClients.delete(ws);
        ws.terminate();
        continue;
      }
      state.missedPongs++;
      try {
        ws.ping();
      } catch (err) {
        ignoreExpected(err, 'ws: ping failed (socket closing)');
      }
    }
  }
  const armHeartbeat = () => {
    if (ctx.shuttingDown || config.wsHeartbeatMs <= 0) return;
    ctx.wsHeartbeatTimer = clock.setTimeout(() => {
      heartbeat();
      armHeartbeat();
    }, config.wsHeartbeatMs);
    ctx.wsHeartbeatTimer.unref?.();
  };
  armHeartbeat();

  const wsHandlers: RunnerWsHandlers = {
    handleConnection,
    heartbeat,
    clientCount: () => wsClients.size,
    maxMissedPongs: () => Math.max(0, ...[...wsClients.values()].map((c) => c.missedPongs)),
    // highest seq sent on any open connection (per-connection counters)
    sequence: () => ({ epoch: wsEpoch, seq: Math.max(0, ...[...wsClients.values()].map((c) => c.seq)) }),
  };

  return { wss, wsHandlers };
}

/** A client-made id, if it is safe to log as a trace id. */
function safeTraceId(id: string): string | undefined {
  return /^[A-Za-z0-9._:-]{1,128}$/.test(id) ? id : undefined;
}
