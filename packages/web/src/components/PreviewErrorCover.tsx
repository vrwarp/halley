import { AlertTriangle, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';

interface Props {
  /** Not known yet whether the page really is broken. */
  checking?: boolean;
  /** Halley is working in this draft, on this page or on something else. */
  working: boolean;
  /** Changes in this session are a draft, so the live website cannot be affected. */
  isDraft: boolean;
  /** The preview has an error screen to show under this cover. */
  hasDetails: boolean;
  /** Absent when this person cannot ask Halley for changes. Resolves to false when it was not sent. */
  onAskFix?: () => Promise<boolean>;
}

const ASK_TIMEOUT_MS = 15_000;

/** Covers a preview page that could not be rendered; the technical error is one click away. */
export function PreviewErrorCover({ checking, working, isDraft, hasDetails, onAskFix }: Props) {
  const [showDetails, setShowDetails] = useState(false);
  const [asking, setAsking] = useState(false);
  // Halley started on it, so a later "still broken" can be asked about again
  useEffect(() => {
    if (working) setAsking(false);
    if (working || !asking) return;
    // sent, but nothing started: it was refused or got lost on the way
    const timer = setTimeout(() => setAsking(false), ASK_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [working, asking]);

  if (checking) {
    return (
      <div
        role="status"
        data-testid="preview-loading-cover"
        className="absolute inset-0 z-20 flex items-center justify-center gap-2.5 bg-[#FAF9F7] text-xs text-stone-500"
      >
        <Loader2 className="h-4 w-4 animate-spin text-amber-700" />
        Loading the page…
      </div>
    );
  }

  if (showDetails && hasDetails) {
    return (
      <button
        type="button"
        onClick={() => setShowDetails(false)}
        className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded-full border border-stone-300 bg-white px-3.5 py-1.5 text-xs font-medium text-stone-700 shadow-md hover:bg-stone-50"
      >
        Hide technical details
      </button>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="preview-error-cover"
      className="absolute inset-0 z-20 flex items-center justify-center bg-[#FAF9F7] px-4 sm:px-6"
    >
      <div className="w-full max-w-sm rounded-2xl border border-[#E7E5E4] bg-white p-5 text-center shadow-sm sm:p-7">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-50">
          {working ? (
            <Loader2 className="h-5 w-5 animate-spin text-amber-700" />
          ) : (
            <AlertTriangle className="h-5 w-5 text-amber-700" />
          )}
        </div>
        <h2 className="mt-4 text-base font-semibold tracking-tight text-stone-900 sm:text-lg">
          {working ? "This page can't be shown yet" : "This page couldn't load right now"}
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-stone-500">
          {working
            ? 'Halley is working at the moment. If the page is only half-finished, it will come back here by itself.'
            : isDraft
              ? 'Your live site is not affected. The page will come back here once the problem is fixed.'
              : 'The page will come back here once the problem is fixed.'}
        </p>
        {!working && onAskFix && (
          <button
            type="button"
            disabled={asking}
            onClick={async () => {
              setAsking(true);
              if (!(await onAskFix())) setAsking(false);
            }}
            className="mt-4 rounded-lg bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
          >
            Ask Halley to fix it
          </button>
        )}
        {!working && hasDetails && (
          <button
            type="button"
            onClick={() => setShowDetails(true)}
            className="mx-auto mt-3 block text-[11.5px] text-stone-500 underline underline-offset-2 hover:text-stone-800"
          >
            Show technical details
          </button>
        )}
      </div>
    </div>
  );
}
