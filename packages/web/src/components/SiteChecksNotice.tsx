import type { SiteChecksStateDto } from '@halley/shared';
import { AlertCircle, Loader2, Wrench } from 'lucide-react';
import { useEffect, useState } from 'react';

interface SiteChecksNoticeProps {
  checks: SiteChecksStateDto | null;
  /** Local time (ms) at which Halley starts the fix on its own; null when no countdown is running. */
  autoFixAt: number | null;
  onFixNow: () => void;
  onHold: () => void;
}

/**
 * Thin row above the composer for the site checks that run behind the conversation. Silent when
 * they pass. When they fail, the user decides (or Halley fixes it after a short countdown that any
 * activity cancels).
 */
export function SiteChecksNotice({ checks, autoFixAt, onFixNow, onHold }: SiteChecksNoticeProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (autoFixAt === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [autoFixAt]);

  if (!checks) return null;
  const { status } = checks;
  if (status === 'idle' || status === 'passed') return null;

  if (status === 'running') {
    return (
      <div
        role="status"
        aria-label="Site checks"
        className="flex min-h-[30px] items-center gap-2 border-t border-[#E7E5E4] bg-[#FAF9F7] px-3.5 text-[11px] text-stone-500"
      >
        <Loader2 className="h-3 w-3 animate-spin" />
        <span>Checking the site in the background. You can keep going.</span>
      </div>
    );
  }

  if (status === 'repairing') {
    return (
      <div
        role="status"
        aria-label="Site checks"
        className="flex min-h-[34px] items-center gap-2 border-t border-amber-200 bg-amber-50 px-3.5 text-xs text-amber-900"
      >
        <Wrench className="h-3.5 w-3.5 shrink-0" />
        <span>Halley is fixing a problem it found with the last change.</span>
      </div>
    );
  }

  const secondsLeft = autoFixAt !== null ? Math.max(0, Math.ceil((autoFixAt - now) / 1000)) : null;
  let text: string;
  if (status === 'failed_pending') {
    text = 'Found a problem with the last change. Halley will come back to it after this.';
  } else if (status === 'gave_up') {
    text = "Halley couldn't fix a problem with the last change on its own.";
  } else if (secondsLeft !== null) {
    text = `Found a problem with the last change. Halley will fix it in ${secondsLeft}s.`;
  } else {
    text = 'Found a problem with the last change.';
  }
  const showActions = status === 'awaiting_user' || status === 'gave_up';

  return (
    <div
      role="status"
      aria-label="Site checks"
      className="flex min-h-[42px] items-center gap-2 border-t border-amber-200 bg-amber-50 py-1 pl-3.5 pr-2 text-xs text-amber-900"
    >
      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{text}</span>
      {showActions && (
        <>
          {secondsLeft !== null && (
            <button
              type="button"
              onClick={onHold}
              className="inline-flex h-7 shrink-0 items-center rounded-[7px] px-2 text-[11px] font-semibold text-amber-900 transition hover:bg-amber-100"
            >
              Not now
            </button>
          )}
          <button
            type="button"
            onClick={onFixNow}
            className="inline-flex h-7 shrink-0 items-center rounded-[7px] bg-amber-600 px-2.5 text-[11px] font-semibold text-white transition hover:bg-amber-700"
          >
            {status === 'gave_up' ? 'Try again' : 'Fix it'}
          </button>
        </>
      )}
    </div>
  );
}

/** Transcript line that starts a turn fixing failed site checks (in place of a user message). */
export function CheckRepairLine({ failedChecks, showDetail }: { failedChecks: string[]; showDetail?: boolean }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
      <Wrench className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0">
        Halley found a problem with the last change and is fixing it.
        {showDetail && failedChecks.length > 0 && (
          <span className="ml-1 font-mono text-[11px] text-amber-800">({failedChecks.join(', ')})</span>
        )}
      </span>
    </div>
  );
}
