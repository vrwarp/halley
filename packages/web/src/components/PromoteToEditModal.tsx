import { Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useBackDismiss } from '../lib/app-history.js';

export interface PromoteToEditModalProps {
  open: boolean;
  /** Pre-filled edit title (empty string if current title is generic "Browse & Ask"). */
  initialTitle: string;
  /** Optional contextual description ("What happens next") shown above the title field. */
  contextMessage?: string;
  /**
   * True when triggered from an agent EditProposalCard ("Start editing & apply"). The card behind
   * the dialog already shows the plan, so `contextMessage` (that same plan) is not repeated here.
   */
  isApply?: boolean;
  /**
   * The person proposes changes for an editor to review and publish: they cannot publish, and
   * their drafts are listed under "Your Proposals". The wording says so.
   */
  contributor?: boolean;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (title: string) => void | Promise<void>;
}

export function PromoteToEditModal(props: PromoteToEditModalProps) {
  const { open, busy = false, onCancel } = props;

  useBackDismiss(open && 'promote-to-edit', () => {
    if (!busy) onCancel();
  });

  if (!open) return null;
  return <PromoteToEditModalDialog key={props.initialTitle} {...props} />;
}

function PromoteToEditModalDialog({
  initialTitle,
  contextMessage,
  isApply = false,
  contributor = false,
  busy = false,
  error = null,
  onCancel,
  onConfirm,
}: PromoteToEditModalProps) {
  const [title, setTitle] = useState(initialTitle);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || busy) return;
    void onConfirm(trimmed);
  };

  // Sentences are written out in full so they can be found by searching for them.
  // Under the title "Name this edit" the request to name it would say the same thing twice.
  const lead = contributor
    ? isApply
      ? 'Nothing goes live until an editor reviews and publishes it.'
      : 'Give this proposal a name. Nothing goes live until an editor reviews and publishes it.'
    : isApply
      ? 'Nothing goes live until you publish.'
      : 'Give this edit a name. Nothing goes live until you publish.';
  const whatHappensNext =
    (!isApply && contextMessage) ||
    (contributor
      ? 'Moves this chat into Your Proposals with your full conversation preserved.'
      : 'Moves this chat into Active Drafts with your full conversation preserved.');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="promote-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E7E5E4] bg-white p-5 text-[#1C1917] shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="promote-modal-title" className="text-base font-semibold text-stone-900">
              {contributor
                ? isApply
                  ? 'Name this proposal'
                  : 'Start a proposal'
                : isApply
                  ? 'Name this edit'
                  : 'Start a website edit'}
            </h2>
            <p className="mt-1 text-xs text-stone-500">{lead}</p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close"
            className="rounded-lg p-1 text-stone-400 transition hover:bg-stone-100 hover:text-stone-700 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 rounded-xl border border-stone-200 bg-[#FAF9F7] px-3.5 py-2.5 text-xs text-stone-700 space-y-1">
          <div className="font-semibold text-stone-900">What happens next</div>
          <p className="leading-relaxed">{whatHappensNext}</p>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="promote-title-input" className="block text-xs font-semibold text-stone-700">
              {contributor ? 'Proposal title' : 'Edit title'}
            </label>
            <input
              ref={inputRef}
              id="promote-title-input"
              type="text"
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder='e.g., "Update Sunday service times to 10:00 AM"'
              disabled={busy}
              className="w-full rounded-xl border border-stone-300 bg-[#FAF9F7] px-3.5 py-2.5 text-sm text-stone-900 placeholder:text-stone-400 focus:border-stone-900 focus:bg-white focus:outline-none disabled:opacity-60"
            />
          </div>

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50 disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-help-id="chat.start-editing"
              disabled={!title.trim() || busy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:opacity-40"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>
                {busy
                  ? 'Starting…'
                  : contributor
                    ? isApply
                      ? 'Start proposal & apply'
                      : 'Start proposal'
                    : isApply
                      ? 'Start editing & apply'
                      : 'Start editing'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
