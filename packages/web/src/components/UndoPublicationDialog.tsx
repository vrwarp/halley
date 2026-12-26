import { useState } from 'react';
import { api } from '../api.js';
import { useBackDismiss } from '../lib/app-history.js';

export interface UndoPublicationTarget {
  title: string;
  sha: string;
  sessionId?: string | null;
  /** True when the thing being undone is itself an undo, so this puts the changes back. */
  putBack?: boolean;
}

interface Props {
  target: UndoPublicationTarget;
  onCancel: () => void;
  /** The undo draft is ready: open it with the publish window showing. */
  onPrepared: (sessionId: string) => void;
}

/**
 * Asks why a published edit is being undone, then prepares the undo draft. Published History on
 * the dashboard and the published edit's own screen both open this, so the wording, the example
 * and the error are the same in both places.
 */
export function UndoPublicationDialog({ target, onCancel, onPrepared }: Props) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useBackDismiss('undo-publication', () => {
    if (!busy) onCancel();
  });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { session } = await api.revertPublication({
        sessionId: target.sessionId ?? undefined,
        sha: target.sha,
        reason: reason.trim(),
        title: target.title,
      });
      onPrepared(session.id);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : target.putBack
            ? "Couldn't start putting it back."
            : "Couldn't start the undo.",
      );
    } finally {
      setBusy(false);
    }
  };

  const words = target.putBack
    ? {
        title: 'Put back',
        about: 'Prepares a draft that puts these changes back on the latest live site so you can review them before publishing.',
        label: 'Reason for putting it back (required)',
        example: 'e.g., "The Easter banner was right after all"',
        submit: 'Review & put back',
        busy: 'Preparing…',
      }
    : {
        title: 'Undo',
        about: 'Prepares an undo draft on top of the latest live site so you can review it before publishing.',
        label: 'Reason for undoing (required)',
        example: 'e.g., "Wrong service time listed on Easter banner"',
        submit: 'Review & undo',
        busy: 'Preparing undo…',
      };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/35 p-4 backdrop-blur-[2px]">
      <form
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="undo-publication-title"
        className="w-full max-w-md space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-xl sm:p-6"
      >
        <div>
          <h3 id="undo-publication-title" className="text-base font-semibold text-stone-900">
            {words.title} &quot;{target.title}&quot;?
          </h3>
          <p className="mt-1 text-xs text-stone-500">{words.about}</p>
        </div>
        <div>
          <label htmlFor="undo-publication-reason" className="mb-1 block text-xs font-medium text-stone-700">
            {words.label}
          </label>
          <input
            id="undo-publication-reason"
            type="text"
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={words.example}
            className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm focus:border-stone-900 focus:outline-none"
          />
        </div>
        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[40px] rounded-lg px-3.5 py-2 text-xs font-medium text-stone-600 hover:bg-stone-100"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!reason.trim() || busy}
            className="min-h-[40px] rounded-lg bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-40"
          >
            {busy ? words.busy : words.submit}
          </button>
        </div>
      </form>
    </div>
  );
}
