import { isExpiredDraft } from './session-state.js';
import { type ChatServerMessage, type PublishProgressPayload } from '@halley/shared';
import { WebSocket, WebSocketServer } from 'ws';
import { type TimerHandle } from './clock.js';
import { canChatSession, canViewSession, isProposalLockedForUser } from './db.js';
import { WorkspaceCrashLoopError } from './drivers/workspace-driver.js';
import { ignore, logger } from './log.js';
import { isAllowedWsOrigin } from './proxy/preview-proxy.js';
import {
  PUBLISH_LOCKED_STATES,
  type App,
  type ControlPlaneContext,
  type ControlPlaneExtras,
} from './control-plane-context.js';

/**
 * Chat WebSocket bridge (browser <-> workspace runner) and the upgrade router (preview HMR goes to
 * the preview proxy). Returns the upgrade handler the HTTP server wires to its 'upgrade' event.
 */
export function register(
  _app: App,
  ctx: ControlPlaneContext,
  extra: Pick<ControlPlaneExtras, 'previewProxy' | 'resumePendingRevert'>,
) {
  const { config, clock, nowIso, db, auth, driver, browserWsBySession, browserWsUserBySocket } = ctx;
  const { previewProxy, resumePendingRevert } = extra;
  const MAX_PENDING_WS_MESSAGES = 50;
  const WS_PING_INTERVAL_MS = 20_000;

  const handleWsUpgrade = (
    req: import('node:http').IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer,
    wss: WebSocketServer,
  ) => {
    const urlPath = (req.url ?? '').split('?')[0] ?? '';
    const wsProto = req.headers['sec-websocket-protocol'] || '';
    if (urlPath.startsWith('/p/') || wsProto.includes('vite-hmr')) {
      void previewProxy.handleUpgrade(req, socket, head);
      return;
    }

    // Without an 'error' listener a client reset on the raw socket is an uncaught exception
    socket.on('error', (err) => {
      ignore(err, 'chat ws upgrade socket error', { url: req.url }, 'debug');
      socket.destroy();
    });

    if (!isAllowedWsOrigin(req, config.publicUrl)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const chatMatch = urlPath.match(/^\/ws\/sessions\/([^/]+)$/);
    if (!chatMatch?.[1]) {
      socket.destroy();
      return;
    }
    const user = auth.getUserFromCookieHeader(req.headers.cookie);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const sessionId = decodeURIComponent(chatMatch[1]);
    const session = db.getSession(sessionId);
    if (!session || !canViewSession(session, user)) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const handleBrowserSocket = async (browserWs: WebSocket) => {
      // ws emits 'error' for protocol violations (e.g. a frame over maxPayload, invalid UTF-8) and
      // socket resets. An EventEmitter 'error' with no listener crashes the whole process.
      browserWs.on('error', (err) => {
        logger.warn('chat ws error from browser; closing socket', { sessionId, err });
        browserWs.terminate();
      });

      let set = browserWsBySession.get(sessionId);
      if (!set) {
        set = new Set();
        browserWsBySession.set(sessionId, set);
      }
      set.add(browserWs);
      browserWsUserBySocket.set(browserWs, user.id);

      let runnerWs: WebSocket | null = null;
      let browserClosed = false;
      const pendingMessages: string[] = [];

      // Every WS_PING_INTERVAL_MS (on the injected clock): ping the browser so reverse proxies
      // (Synology Nginx, Cloudflare, etc.) don't drop idle WebSockets, and check the runner leg.
      // A runner socket still CONNECTING, or OPEN but silent since the previous ping, after a full
      // interval is stuck: terminate it, which closes the browser with 1012 so the client reconnects.
      let runnerPrevState: number | null = null;
      let runnerAwaitingPong = false;
      let pingTimer: TimerHandle | null = null;
      const pingTick = () => {
        pingTimer = null;
        if (browserClosed) return;
        if (browserWs.readyState === WebSocket.OPEN) browserWs.ping();
        const rws = runnerWs;
        if (rws) {
          const state = rws.readyState;
          if (state === WebSocket.CONNECTING && runnerPrevState === WebSocket.CONNECTING) {
            logger.warn('chat ws: runner connection stuck connecting; terminating', { sessionId });
            rws.terminate();
          } else if (state === WebSocket.OPEN && runnerAwaitingPong) {
            logger.warn('chat ws: runner connection unresponsive to ping; terminating', { sessionId });
            rws.terminate();
          } else if (state === WebSocket.OPEN) {
            runnerAwaitingPong = true;
            rws.ping();
          }
          runnerPrevState = state;
        }
        pingTimer = clock.setTimeout(pingTick, WS_PING_INTERVAL_MS);
      };
      pingTimer = clock.setTimeout(pingTick, WS_PING_INTERVAL_MS);

      // Register close handler BEFORE awaiting driver.ensureRunning so early disconnects
      // never leak pingTimer, browserWsBySession entries, or orphan runnerWs sockets.
      browserWs.on('close', () => {
        browserClosed = true;
        clock.clearTimeout(pingTimer);
        pingTimer = null;
        set?.delete(browserWs);
        // Drop the session's entry with its last socket (the map must not grow with every session)
        if (set && set.size === 0 && browserWsBySession.get(sessionId) === set) browserWsBySession.delete(sessionId);
        if (
          runnerWs &&
          (runnerWs.readyState === WebSocket.OPEN || runnerWs.readyState === WebSocket.CONNECTING)
        ) {
          runnerWs.close();
        }
      });

      const buildPublishPayload = (s: import('./db.js').SessionRecord): PublishProgressPayload => ({
        state: s.publish_state,
        prNumber: s.pr_number,
        prUrl: s.pr_url,
        error: s.publish_error,
      });

      // Push current spend, publish status, state sync, and boot progress immediately.
      // Check spend against the acting user so a Contributor's spend cap never blocks a Reviewer in Browse & edit.
      const latestSession = db.getSession(sessionId) ?? session;
      const spend = db.getSpendStatus(user.id);
      const initialPublishPayload = buildPublishPayload(latestSession);
      const initialAstroReady = driver.isSessionAstroReady
        ? driver.isSessionAstroReady(sessionId)
        : Boolean(latestSession.astro_url && latestSession.status === 'running');
      browserWs.send(JSON.stringify({ type: 'spend_status', ...spend }));
      browserWs.send(JSON.stringify({ type: 'publish_state', payload: initialPublishPayload }));
      browserWs.send(
        JSON.stringify({
          type: 'session_state_sync',
          workspaceLocked: PUBLISH_LOCKED_STATES.has(latestSession.publish_state),
          previewPaused: false,
          astroReady: initialAstroReady,
          publishProgress: initialPublishPayload,
        } satisfies ChatServerMessage),
      );
      const currentBootProgress = driver.getBootProgress?.(sessionId);
      if (currentBootProgress) {
        browserWs.send(JSON.stringify({ type: 'boot_progress', progress: currentBootProgress }));
      }

      browserWs.on('message', (data) => {
        try {
          onBrowserMessage(data);
        } catch (err) {
          logger.error('chat ws message handling failed', { code: 'WS_MESSAGE_HANDLING_FAILED', sessionId, err });
        }
      });
      const onBrowserMessage = (data: import('ws').RawData) => {
        const curSession = db.getSession(sessionId) ?? latestSession;
        const freshUser = db.getUserById(user.id) ?? user;
        if (!db.isEmailAllowed(freshUser.email) || !canViewSession(curSession, freshUser)) {
          browserWs.close(4403, 'Access changed');
          return;
        }
        if (isProposalLockedForUser(curSession, freshUser)) {
          if (browserWs.readyState === WebSocket.OPEN) {
            browserWs.send(
              JSON.stringify({
                type: 'error',
                message: 'Withdraw your proposal to make more edits.',
              }),
            );
          }
          return;
        }
        const canChat = canChatSession(curSession, freshUser);
        if (!canChat) {
          if (browserWs.readyState === WebSocket.OPEN) {
            browserWs.send(
              JSON.stringify({
                type: 'error',
                message: 'This draft is read-only. You do not have permission to send messages.',
              }),
            );
          }
          return;
        }
        db.touchSessionActivity(sessionId);
        driver.touchSession?.(sessionId);
        const str = data.toString();
        logBrowserMessage(sessionId, str);
        if (curSession.kind === 'browse' && !curSession.has_messages) {
          try {
            const parsed = JSON.parse(str) as { type?: string };
            if (parsed?.type === 'submit_input') {
              db.markSessionHasMessages(sessionId);
            }
          } catch (err) {
            ignore(err, 'non-JSON browser WS frame; runner will validate');
          }
        }
        if (runnerWs && runnerWs.readyState === WebSocket.OPEN) {
          runnerWs.send(str);
        } else if (pendingMessages.length < MAX_PENDING_WS_MESSAGES) {
          pendingMessages.push(str);
        } else if (browserWs.readyState === WebSocket.OPEN) {
          browserWs.send(
            JSON.stringify({
              type: 'error',
              message: 'Your draft is still starting. Wait a moment before sending more messages.',
            }),
          );
        }
      };

      // Nothing to connect to: the page shows the saved chat
      if (isExpiredDraft(latestSession)) return;

      try {
        const ep = await driver.ensureRunning(latestSession);
        if (browserClosed || browserWs.readyState !== WebSocket.OPEN) {
          return;
        }
        if (latestSession.kind === 'revert') {
          void resumePendingRevert(sessionId)
            .then((message) => {
              if (message && browserWs.readyState === WebSocket.OPEN) {
                browserWs.send(JSON.stringify({ type: 'error', message } satisfies ChatServerMessage));
              }
            })
            .catch((err) => logger.error('revert: resuming pending revert failed', { code: 'REVERT_RESUME_FAILED', sessionId, err }));
        }
        const wsUrl = ep.runnerUrl.replace(/^http/, 'ws') + '/ws';
        runnerWs = new WebSocket(wsUrl);
        runnerWs.on('pong', () => {
          runnerAwaitingPong = false;
        });
        runnerWs.on('open', () => {
          if (browserClosed) {
            runnerWs?.close();
            return;
          }
          while (pendingMessages.length > 0 && runnerWs?.readyState === WebSocket.OPEN) {
            runnerWs.send(pendingMessages.shift()!);
          }
        });
        runnerWs.on('error', (err) => {
          ignore(err, 'chat ws: runner socket error', { sessionId }, 'debug');
          if (browserWs.readyState === WebSocket.OPEN) {
            browserWs.send(
              JSON.stringify({
                type: 'error',
                message: 'Lost connection to your draft. Reconnecting…',
              }),
            );
          }
        });
        runnerWs.on('close', () => {
          // Close the browser socket with 1012 (Service Restart) so the client reconnects
          // cleanly instead of black-holing prompts to a dead runner socket.
          if (!browserClosed && browserWs.readyState === WebSocket.OPEN) {
            browserWs.close(1012, 'Workspace connection closed');
          }
        });
        runnerWs.on('message', (data) => {
          runnerAwaitingPong = false; // any frame proves the runner leg is alive
          if (browserWs.readyState !== WebSocket.OPEN) return;
          const raw = data.toString();
          // Only state-sync frames are rewritten; skip JSON.parse for every other (streaming) frame
          if (raw.includes('"session_state_sync"')) {
            try {
              const parsed = JSON.parse(raw) as { type?: string; workspaceLocked?: boolean };
              if (parsed.type === 'session_state_sync') {
                const cur = db.getSession(sessionId);
                const enriched = {
                  ...parsed,
                  ...(cur
                    ? {
                        publishProgress: buildPublishPayload(cur),
                        workspaceLocked: Boolean(parsed.workspaceLocked) || PUBLISH_LOCKED_STATES.has(cur.publish_state),
                      }
                    : {}),
                };
                browserWs.send(JSON.stringify(enriched));
                return;
              }
            } catch (err) {
              ignore(err, 'chat ws: unparseable state-sync frame from runner; forwarding raw', { sessionId }, 'debug');
            }
          }
          browserWs.send(raw);
        });
      } catch (err) {
        if (!browserClosed && browserWs.readyState === WebSocket.OPEN) {
          if (err instanceof WorkspaceCrashLoopError) {
            const now = nowIso();
            browserWs.send(
              JSON.stringify({
                type: 'boot_progress',
                progress: {
                  stage: 'error',
                  message: err.oom
                    ? 'Your draft ran out of memory.'
                    : 'Your draft was paused after stopping repeatedly.',
                  detail: err.message,
                  startedAt: now,
                  updatedAt: now,
                  crashLoop: true,
                  oom: err.oom,
                  retryAfterSec: err.retryAfterSec,
                },
              }),
            );
          }
          browserWs.send(
            JSON.stringify({
              type: 'error',
              message: err instanceof Error ? err.message : 'Could not connect to your draft.',
            }),
          );
        }
      }
    };

    wss.handleUpgrade(req, socket, head, (browserWs) => {
      void handleBrowserSocket(browserWs).catch((err) => {
        logger.error('chat ws handler failed', { code: 'WS_HANDLER_FAILED', sessionId, err });
        try {
          browserWs.close(1011, 'Internal error');
        } catch (closeErr) {
          ignore(closeErr, 'closing chat ws after handler failure failed', { sessionId }, 'debug');
        }
      });
    });
  };
  return { handleWsUpgrade };
}

const TRACE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MESSAGE_TYPE = /^[a-z][a-z0-9_]{0,47}$/;

/**
 * Logs each browser message's id and type (never its text), so Halley Help can follow a message
 * from the tap to the log lines it caused. The line carries the id as `requestId` too, so the
 * evidence collector finds it by the id the device recorded.
 */
export function logBrowserMessage(sessionId: string, raw: string): void {
  let msgId: string | undefined;
  let type: string | undefined;
  let runId: string | undefined;
  try {
    const parsed = JSON.parse(raw) as { msgId?: unknown; type?: unknown; requestId?: unknown };
    if (typeof parsed.msgId === 'string' && TRACE_ID.test(parsed.msgId)) msgId = parsed.msgId;
    if (typeof parsed.type === 'string' && MESSAGE_TYPE.test(parsed.type)) type = parsed.type;
    if (type === 'submit_input' && typeof parsed.requestId === 'string' && TRACE_ID.test(parsed.requestId)) runId = parsed.requestId;
  } catch (err) {
    ignore(err, 'ws: browser message is not JSON; the runner will refuse it', { sessionId }, 'debug');
    return;
  }
  logger.info('ws: browser message', {
    code: 'WS_BROWSER_MESSAGE',
    sessionId,
    ...(msgId ? { msgId, requestId: msgId } : {}),
    ...(runId ? { runId } : {}),
    ...(type ? { type } : {}),
  });
}
