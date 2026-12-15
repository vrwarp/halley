/**
 * "That didn't work": a small button beside Publish, Upload, the assistant box and Halley's save
 * notices. It marks the moment (the recorder freezes a case with Halley's action in progress) and
 * opens Help, which starts from what it already knows.
 */
import type { HelpSituationId } from '@halley/shared';
import { useHelp } from './HelpProvider.js';
import { getRecorder } from './instance.js';

export type MiniButtonAction = 'publish' | 'save' | 'upload' | 'assistant';

const ACTION: Record<MiniButtonAction, { intent: string; situation: HelpSituationId }> = {
  publish: { intent: 'publish.start', situation: 'publish_failed' },
  save: { intent: 'draft.save', situation: 'save_failed' },
  upload: { intent: 'image.upload', situation: 'upload_failed' },
  assistant: { intent: 'assistant.send', situation: 'assistant_not_answering' },
};

export function ThatDidntWork({ action, className = '' }: { action: MiniButtonAction; className?: string }) {
  const help = useHelp();
  const { intent, situation } = ACTION[action];
  return (
    <button
      type="button"
      data-help-id={`didnt-work.${action}`}
      data-testid={`didnt-work-${action}`}
      title="That didn't work"
      onClick={() => {
        const recorder = getRecorder();
        const frozen = recorder.freezeCase({ kind: 'manual', action: intent }) ?? recorder.latestFrozenCase(5_000);
        help.open({ source: 'mini_button', frozen, code: frozen?.code ?? null, situation });
      }}
      className={`inline-flex shrink-0 items-center rounded-full border border-[#CFE0D5] bg-[#F3F8F5] px-2 py-1 text-[11px] font-medium text-[#2F5D4A] hover:bg-[#E3EEE7] ${className}`}
    >
      That didn't work
    </button>
  );
}
