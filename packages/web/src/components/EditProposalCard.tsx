import type { EditProposalMetadata } from '@halley/shared';
import { ArrowRight, Check } from 'lucide-react';

export interface EditProposalCardProps {
  proposal: EditProposalMetadata;
  isBrowseOnly: boolean;
  onStartEditing?: (proposal: EditProposalMetadata) => void;
}

/** Halley's plan for a change asked for in a Browse & Ask chat: offered first, then kept as the record once the edit has started. */
export function EditProposalCard({ proposal, isBrowseOnly, onStartEditing }: EditProposalCardProps) {
  if (!isBrowseOnly) {
    return (
      <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 text-xs text-stone-600 space-y-2">
        <span className="block font-semibold text-stone-700">Edit plan</span>
        <p className="leading-relaxed text-stone-500">{proposal.summary}</p>
        {proposal.files.length > 0 && (
          <p className="text-[11px] text-stone-500">
            {proposal.files.join(' · ')}
          </p>
        )}
        <div className="flex items-center gap-1 pt-0.5 text-[11px] font-medium text-stone-500">
          <Check className="h-3.5 w-3.5 text-emerald-600" />
          <span>Edit started. Your conversation was carried over.</span>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-stone-200 bg-white p-3.5 text-xs text-stone-800 space-y-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <span className="block font-semibold text-stone-900">Edit plan</span>
      <p className="leading-relaxed text-stone-600">{proposal.summary}</p>
      {proposal.files.length > 0 && (
        <p className="text-[11px] text-stone-500">
          {proposal.files.join(' · ')}
        </p>
      )}
      {onStartEditing && (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => onStartEditing(proposal)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-stone-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-stone-800"
          >
            <span>Start editing and apply</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
