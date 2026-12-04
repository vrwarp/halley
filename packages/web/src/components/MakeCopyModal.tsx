import { Check, Copy, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface Props {
  draftTitle: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (newTitle: string) => void;
}

export function MakeCopyModal({ draftTitle, busy, error, onCancel, onConfirm }: Props) {
  const defaultTitle = `${draftTitle} (Copy)`;
  const [title, setTitle] = useState(defaultTitle);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setTitle(`${draftTitle} (Copy)`);
  }, [draftTitle]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [draftTitle]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    onConfirm(title.trim() || defaultTitle);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/35 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="make-copy-modal-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-5 shadow-xl space-y-4 sm:p-6"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-stone-100 text-stone-700">
            <Copy className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h3 id="make-copy-modal-title" className="text-base font-semibold text-stone-900">
              Make a copy of &ldquo;{draftTitle}&rdquo;
            </h3>
            <p className="mt-0.5 text-xs text-stone-500">Opens your new draft right away.</p>
          </div>
        </div>

        <div>
          <label
            htmlFor="make-copy-name"
            className="mb-1.5 block text-xs font-semibold text-stone-800"
          >
            New draft name
          </label>
          <input
            ref={inputRef}
            id="make-copy-name"
            type="text"
            value={title}
            disabled={busy}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full rounded-xl border border-stone-700 bg-white px-3 py-2.5 text-sm font-medium text-stone-900 outline-none ring-[3px] ring-stone-900/10 transition focus:border-stone-900 disabled:opacity-50"
          />
        </div>

        <ul className="space-y-2 rounded-xl bg-[#FAF9F7] px-3.5 py-2.5 text-xs text-stone-600">
          <li className="flex items-center gap-2">
            <Check className="h-3.5 w-3.5 shrink-0 text-stone-500" />
            <span>Copies all page edits, images, and chat summary.</span>
          </li>
          <li className="flex items-center gap-2">
            <Check className="h-3.5 w-3.5 shrink-0 text-stone-500" />
            <span>Leaves the original draft and live site unchanged.</span>
          </li>
        </ul>

        {error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>
        )}

        <div className="flex justify-end gap-2 pt-0.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="min-h-[40px] rounded-lg px-3.5 py-2 text-xs font-medium text-stone-600 hover:bg-stone-100 disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-40"
          >
            {busy ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Making a copy…
              </>
            ) : (
              'Make a copy'
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
