import { Camera } from 'lucide-react';
import { useEffect, useRef } from 'react';

interface Props {
  /** Shown when the previous attempt shared something other than this tab. */
  hint: string | null;
  onCancel: () => void;
  /** Runs inside the click, so the browser accepts it as the user gesture tab capture requires. */
  onContinue: () => void;
}

/** Tells the user that the browser's own tab-sharing prompt comes next. */
export function CapturePrimerModal({ hint, onCancel, onContinue }: Props) {
  const continueRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    continueRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/35 p-4 backdrop-blur-[2px]"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="capture-primer-title"
        aria-describedby="capture-primer-body"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-xl sm:p-6"
      >
        <div className="flex items-start gap-3.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-800">
            <Camera className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h3 id="capture-primer-title" className="text-base font-semibold text-stone-900">
              Take a preview screenshot
            </h3>
            <p id="capture-primer-body" className="mt-1 text-sm leading-relaxed text-stone-600">
              Next, your browser will ask to share this tab so Halley can capture your preview. You can stop sharing anytime.
            </p>
          </div>
        </div>

        {hint && (
          <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
            {hint}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-0.5">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[40px] rounded-lg px-3.5 py-2 text-xs font-medium text-stone-600 hover:bg-stone-100"
          >
            Not now
          </button>
          <button
            ref={continueRef}
            type="button"
            onClick={onContinue}
            className="min-h-[40px] rounded-lg bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800"
          >
            Continue
          </button>
        </div>
      </div>
    </div>
  );
}
