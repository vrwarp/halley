import type { EditProposalMetadata } from '@halley/shared';
import { ArrowRight, Check } from 'lucide-react';

export interface EditProposalCardProps {
  proposal: EditProposalMetadata;
  isBrowseOnly: boolean;
  onStartEditing?: (proposal: EditProposalMetadata) => void;
}

export function EditProposalCard({ proposal, isBrowseOnly, onStartEditing }: EditProposalCardProps) {
  if (!isBrowseOnly) {
    return (
      <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 text-xs text-stone-600 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-stone-700">Ready to make this edit</span>
          <span className="rounded-full bg-stone-200/70 px-2 py-0.5 text-[11px] font-medium text-stone-600">
            Completed
          </span>
        </div>
        <p className="leading-relaxed text-stone-500">{proposal.summary}</p>
        {proposal.files.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {proposal.files.map((f) => (
              <span key={f} className="rounded-md bg-white border border-stone-200 px-2 py-0.5 text-[11px] text-stone-500">
                {f}
              </span>
            ))}
          </div>
        )}
        <div className="flex items-center gap-1 pt-0.5 text-[11px] font-medium text-stone-500">
          <Check className="h-3.5 w-3.5 text-emerald-600" />
          <span>Edit started — full conversation carried over</span>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-stone-200 border-l-4 border-l-stone-900 bg-white p-3.5 text-xs text-stone-800 space-y-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-stone-900">Ready to make this edit</span>
        <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700">
          Proposed plan
        </span>
      </div>
      <p className="leading-relaxed text-stone-600">{proposal.summary}</p>
      {proposal.files.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {proposal.files.map((f) => (
            <span key={f} className="rounded-md bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700">
              {f}
            </span>
          ))}
        </div>
      )}
      {onStartEditing && (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => onStartEditing(proposal)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-stone-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-stone-800"
          >
            <span>Start editing &amp; apply</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
