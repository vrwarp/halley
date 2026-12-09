import type { HandoffReason, HandoffSource } from '@halley/shared';
import { HANDOFF_SOURCE_NOTE, formatDate } from './wording.js';

export interface HandoffInfo {
  reason: string;
  source: string;
}

const REASON_WORDS: Record<HandoffReason, string> = {
  move: 'This draft was moved back from the improved version',
  canary_down: 'This draft continues one from the improved version',
  drill: 'This draft was moved between versions',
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
  return (
    <div data-testid="handoff-notice" className="rounded-xl border border-stone-200 bg-white px-3.5 py-3 text-xs leading-relaxed text-stone-600">
      <p className="font-semibold text-stone-900">Summary of the earlier conversation</p>
      <p className="mt-1">
        {reason}
        {when ? ` on ${when}` : ''}. The conversation starts fresh here: the assistant was given a summary of the earlier one and carries on from
        it.{' '}
        {hasEarlierThread ? 'The earlier conversation is above, to read.' : 'The earlier conversation itself cannot be shown here.'}
      </p>
      {sourceNote && (
        <p className="mt-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-amber-950" data-testid="handoff-source-note">
          {sourceNote} Check that the assistant has understood before you go on.
        </p>
      )}
    </div>
  );
}
