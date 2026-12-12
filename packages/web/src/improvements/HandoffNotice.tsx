import type { HandoffReason, HandoffSource } from '@halley/shared';
import { HANDOFF_SOURCE_NOTE, formatDate } from './wording.js';

export interface HandoffInfo {
  reason: string;
  source: string;
  /** What the assistant was told about the earlier conversation, as text a person can read. */
  summary?: string;
}

const REASON_WORDS: Record<HandoffReason, string> = {
  move: 'This draft was moved back from the improved version',
  canary_down: 'This draft continues one from the improved version',
  drill: 'This draft was moved between versions',
  switched_off: 'This draft was moved back from the improved version when improvements were switched off',
};

/**
 * Shown between the earlier conversation and the new one after a draft came back to the normal
 * version: the conversation starts fresh from a summary, and says so, including when the summary
 * had to be pieced together.
 */
export function HandoffNotice({ handoff, at, hasEarlierThread }: { handoff: HandoffInfo; at?: string; hasEarlierThread: boolean }) {
  const reason = REASON_WORDS[handoff.reason as HandoffReason] ?? REASON_WORDS.move;
  const sourceNote = HANDOFF_SOURCE_NOTE[handoff.source as HandoffSource] ?? null;
  const when = formatDate(at);
  const summary = handoff.summary?.trim() ?? '';
  return (
    <div data-testid="handoff-notice" className="rounded-xl border border-stone-200 bg-white px-3.5 py-3 text-xs leading-relaxed text-stone-600">
      <p className="font-semibold text-stone-900">Summary of the earlier conversation</p>
      <p className="mt-1">
        {reason}
        {when ? ` on ${when}` : ''}. The conversation starts fresh here: the assistant was given a summary of the earlier one and carries on from
        it.{' '}
        {hasEarlierThread
          ? 'The earlier conversation is above, to read.'
          : summary
            ? 'The earlier conversation itself cannot be shown here; the summary is below.'
            : 'The earlier conversation itself cannot be shown here.'}
      </p>
      {summary && (
        // Open by itself when it is all there is to read of the earlier conversation
        <details className="mt-1.5" open={!hasEarlierThread} data-testid="handoff-summary">
          <summary className="cursor-pointer select-none font-medium text-stone-800">What the assistant was told</summary>
          <p className="mt-1.5 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg bg-stone-50 px-2.5 py-2 text-stone-700 [overflow-wrap:anywhere]">
            {summary}
          </p>
        </details>
      )}
      {sourceNote && (
        <p className="mt-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-amber-950" data-testid="handoff-source-note">
          {sourceNote} Check that the assistant has understood before you go on.
        </p>
      )}
    </div>
  );
}
