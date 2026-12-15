/**
 * The live connection's part of the trace: Halley's intent names for client messages, and
 * assistant runs (start and end, with the run's id) for the flight recorder.
 *
 * An assistant run's id is the `requestId` the composer gives a `submit_input` message; the
 * workspace logs its lines for that turn under the same id (as `runId`).
 */
import type { ChatServerMessage } from '@halley/shared';
import type { FlightRecorder } from './recorder.js';

/** Halley's name for what a client message sets out to do. */
export function intentForClientMessage(payload: Record<string, unknown>): string | null {
  switch (payload.type) {
    case 'submit_input':
      return 'assistant.send';
    case 'abort':
      return 'assistant.stop';
    case 'continue_run':
      return 'assistant.continue';
    case 'cancel_queued':
      return 'assistant.cancel_queued';
    case 'checks_action':
      return payload.action === 'fix_now' ? 'checks.fix_now' : 'checks.hold';
    default:
      return null;
  }
}

const RUN_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export interface AssistantRunTracker {
  /** A client message was sent (remembers the run id of a `submit_input`, and a stop). */
  noteSent(payload: Record<string, unknown>): void;
  /** A server frame arrived (busy turning on or off starts or ends a run). */
  observe(msg: ChatServerMessage): void;
}

export function createAssistantRunTracker(getRecorder: () => FlightRecorder): AssistantRunTracker {
  let busy = false;
  let pendingRunId: string | null = null;
  let currentRunId: string | null = null;
  let stopRequested = false;
  return {
    noteSent(payload) {
      if (payload.type === 'submit_input' && typeof payload.requestId === 'string' && RUN_ID.test(payload.requestId)) {
        pendingRunId = payload.requestId;
      }
      if (payload.type === 'abort') stopRequested = true;
    },
    observe(msg) {
      if (msg.type !== 'transcript_state') return;
      const nowBusy = msg.live.busy;
      if (nowBusy && !busy) {
        currentRunId = pendingRunId;
        pendingRunId = null;
        stopRequested = false;
        getRecorder().record({ kind: 'assistant_run', phase: 'start', ...(currentRunId ? { runId: currentRunId } : {}) });
      } else if (!nowBusy && busy) {
        const outcome = msg.live.runFailure ? 'error' : stopRequested ? 'aborted' : 'ok';
        getRecorder().record({
          kind: 'assistant_run',
          phase: 'end',
          outcome,
          ...(currentRunId ? { runId: currentRunId } : {}),
          ...(msg.live.runFailure ? { inside: { message: msg.live.runFailure.reason.slice(0, 2000) } } : {}),
        });
        currentRunId = null;
        stopRequested = false;
      }
      busy = nowBusy;
    },
  };
}
