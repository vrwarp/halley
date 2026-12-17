/**
 * "That didn't work": a small button beside Publish, Upload, the assistant box and Halley's save
 * notices. It marks the moment (the recorder freezes a case with Halley's action in progress) and
 * opens Help, which starts from what it already knows.
 */
import type { HelpSituationId } from '@halley/shared';
import { useHelp } from './HelpProvider.js';
import { getRecorder } from './instance.js';

/** A failure this recent is the one "That didn't work" is about. */
export const SAME_FAILURE_MS = 2 * 60_000;

export type MiniButtonAction = 'publish' | 'save' | 'upload' | 'assistant';

const ACTION: Record<MiniButtonAction, { intent: string; situation: HelpSituationId }> = {
  publish: { intent: 'publish.start', situation: 'publish_failed' },
  save: { intent: 'draft.save', situation: 'save_failed' },
  upload: { intent: 'image.upload', situation: 'upload_failed' },
  assistant: { intent: 'assistant.send', situation: 'assistant_not_answering' },
};

/**
 * `compact`: the small form for phones and narrow screens (beside the assistant's Send), with the
 * same name for screen readers.
 */
export function ThatDidntWork({ action, className = '', compact = false }: { action: MiniButtonAction; className?: string; compact?: boolean }) {
  const help = useHelp();
  const { intent, situation } = ACTION[action];
  // Decision 27: when this action just failed, the pill pulses gently; it never opens Help by itself
  const pulsing = help.failed !== null && help.failed.split('.')[0] === intent.split('.')[0];
  return (
    <button
      type="button"
      data-help-id={`didnt-work.${action}`}
      data-testid={`didnt-work-${action}`}
      data-help-pulse={pulsing ? 'failure' : undefined}
      title="That didn't work"
      aria-label="That didn't work"
      onClick={() => {
        const recorder = getRecorder();
        // One problem, one code (decision 16, fix round 3): when this action just failed, its case (the code
        // the error card already showed) is the one Help files; a new one only when nothing failed
        const recent = recorder.latestFrozenCase(SAME_FAILURE_MS);
        const same = recent && recent.trigger.kind !== 'manual' && (recent.trigger.action ?? '').split('.')[0] === intent.split('.')[0] ? recent : null;
        const frozen = same ?? recorder.freezeCase({ kind: 'manual', action: intent }) ?? recorder.latestFrozenCase(5_000);
        help.open({ source: 'mini_button', frozen, code: frozen?.code ?? null, situation });
      }}
      className={`${pulsing ? 'halley-help-pulse ' : ''}inline-flex shrink-0 items-center rounded-full border border-[#CFE0D5] bg-[#F3F8F5] font-medium text-[#2F5D4A] hover:bg-[#E3EEE7] ${compact ? 'min-h-9 px-2 text-[11px] lg:py-1' : 'px-2 py-1 text-[11px]'} ${className}`}
    >
      {compact ? (
        <>
          <span className="lg:hidden">Didn't work</span>
          <span className="hidden lg:inline">That didn't work</span>
        </>
      ) : (
        "That didn't work"
      )}
    </button>
  );
}
