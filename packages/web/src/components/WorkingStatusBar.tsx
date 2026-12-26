import type { LiveRunStateDto, TranscriptEntryDto } from '@halley/shared';
import { Loader2, Square } from 'lucide-react';
import { friendlyToolLabel } from './TranscriptBlocks.js';

export function activeToolLabel(name?: string): string {
  switch (name) {
    case 'read':
      return 'Reading';
    case 'edit':
    case 'write':
      return 'Updating';
    case 'create_page':
      return 'Creating starter page';
    case 'set_page_visibility':
      return 'Changing page visibility';
    case 'rename_session':
      return 'Renaming draft';
    case 'bash':
      return 'Running a check';
    case 'process_image':
      return 'Optimizing image';
    case 'screenshot_page':
      return 'Inspecting page layout';
    case 'run_checks':
      return 'Checking site health';
    case 'propose_edit':
      return 'Preparing edit plan';
    default:
      return name || 'Working';
  }
}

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
  formatToolLabel: (name?: string) => string = activeToolLabel,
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

  const resolveToolLabel = formatToolLabel === friendlyToolLabel ? activeToolLabel : formatToolLabel;
  const label = activeTool
    ? `${resolveToolLabel(activeTool.name)}…`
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
  /**
   * Optional Stop handler rendered directly on the active status bar so Stop
   * stays safely separated from Queue in the composer.
   */
  onStop?: () => void;
}

export function WorkingStatusBar({
  entries,
  live,
  sending = false,
  hideWhileStreaming = false,
  formatToolLabel = activeToolLabel,
  onStop,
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
      className="flex items-center justify-between gap-2 rounded-xl border border-amber-200/75 bg-amber-50/55 py-1.5 pr-1.5 pl-3 text-xs text-amber-950"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-600" />
        <span className="truncate font-medium">{label}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        {stepCount > 0 && (
          <span className="text-[11px] font-medium text-amber-900/75 tabular-nums">
            {stepCount} {stepCount === 1 ? 'step' : 'steps'}
          </span>
        )}
        {onStop && live.busy && (
          <button
            type="button"
            onClick={onStop}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-600/25 bg-white/85 px-2.5 text-[11px] font-semibold text-amber-950 transition hover:bg-white"
          >
            <Square className="h-2.5 w-2.5 fill-current" />
            <span>Stop</span>
          </button>
        )}
      </div>
    </div>
  );
}
