import type { LiveRunStateDto, TranscriptEntryDto } from '@halley/shared';
import { Loader2 } from 'lucide-react';
import { friendlyToolLabel } from './TranscriptBlocks.js';

export interface TurnProgress {
  isWorking: boolean;
  label: string;
  stepCount: number;
  hasActiveTool: boolean;
}

/**
 * Computes a continuous, flicker-free progress summary for the current in-flight
 * turn across Sending -> Active Tool -> Thinking (between tools) phases.
 */
export function computeTurnProgress(
  entries: TranscriptEntryDto[],
  live: LiveRunStateDto,
  sending: boolean,
  formatToolLabel: (name?: string) => string = friendlyToolLabel,
): TurnProgress {
  let lastUserIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]!.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }

  let completedToolsInTurn = 0;
  const start = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  for (let i = start; i < entries.length; i++) {
    if (entries[i]!.role === 'tool') {
      completedToolsInTurn += 1;
    }
  }

  const runningTools = live.activeTools.filter(
    (t) => t.status !== 'done' && t.status !== 'error',
  );
  const activeTool = runningTools[0] ?? null;
  const isWorking = live.busy || sending;
  const isInitialSend = sending && !live.busy;
  const stepCount = isInitialSend
    ? 0
    : completedToolsInTurn + (runningTools.length > 0 ? 1 : 0);

  const label = activeTool
    ? `${formatToolLabel(activeTool.name)}…`
    : isInitialSend
      ? 'Sending…'
      : 'Thinking…';

  return {
    isWorking,
    label,
    stepCount,
    hasActiveTool: Boolean(activeTool),
  };
}

interface WorkingStatusBarProps {
  entries: TranscriptEntryDto[];
  live: LiveRunStateDto;
  sending?: boolean;
  /**
   * When true (desktop), hides the bar while live assistant text is actively
   * streaming and no tool is running, so the streaming cursor takes over cleanly.
   */
  hideWhileStreaming?: boolean;
  formatToolLabel?: (name?: string) => string;
}

export function WorkingStatusBar({
  entries,
  live,
  sending = false,
  hideWhileStreaming = false,
  formatToolLabel = friendlyToolLabel,
}: WorkingStatusBarProps) {
  const { isWorking, label, stepCount, hasActiveTool } = computeTurnProgress(
    entries,
    live,
    sending,
    formatToolLabel,
  );

  if (!isWorking) return null;
  if (hideWhileStreaming && live.streamingText && !hasActiveTool) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-between gap-2 rounded-xl border border-amber-200/80 bg-amber-50/60 px-3 py-2 text-xs text-amber-950"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-600" />
        <span className="truncate font-medium">{label}</span>
      </div>
      {stepCount > 0 && (
        <span className="shrink-0 rounded-full border border-amber-200/80 bg-white/90 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-900 tabular-nums">
          {stepCount} {stepCount === 1 ? 'step' : 'steps'}
        </span>
      )}
    </div>
  );
}
