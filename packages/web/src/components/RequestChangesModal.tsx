import type { EditorSessionDto } from '@halley/shared';
import { X } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api.js';

interface Props {
  session: EditorSessionDto;
  onClose: () => void;
  onSent: (updated: EditorSessionDto) => void;
}

export function RequestChangesModal({ session, onClose, onSent }: Props) {
  const [feedback, setFeedback] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!feedback.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const { session: updated } = await api.requestProposalChanges(session.id, feedback.trim());
      onSent(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send feedback right now.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/25 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="request-changes-title"
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[#E7E5E4] bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-stone-100 px-6 py-4">
          <div>
            <h2 id="request-changes-title" className="text-base font-semibold text-stone-900">
              Request changes
            </h2>
            <p className="mt-0.5 text-xs text-stone-600">
              This unlocks the proposal so {session.ownerName} can revise and resubmit.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close"
            className="rounded-lg p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="space-y-3 px-6 py-5">
            <div>
              <label htmlFor="request-changes-feedback" className="block text-xs font-semibold text-stone-700">
                What needs to be updated?
              </label>
              <textarea
                id="request-changes-feedback"
                rows={4}
                required
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder={`Tell ${session.ownerName} what to adjust before publishing…`}
                className="mt-1.5 w-full rounded-xl border border-stone-300 bg-[#FAF9F7] px-3.5 py-2.5 text-sm text-stone-900 placeholder:text-stone-400 focus:border-amber-600 focus:bg-white focus:outline-none"
              />
            </div>

            {error && (
              <p className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700">
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-stone-100 bg-stone-50/60 px-6 py-4">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!feedback.trim() || submitting}
              className="rounded-xl bg-amber-700 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-40"
            >
              {submitting ? 'Sending…' : 'Send back for changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
