import { FlaskConical } from 'lucide-react';
import { useImprovements } from './ImprovementsContext.js';

function Unseen({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      aria-label={`${count} new ${count === 1 ? 'change' : 'changes'}`}
      className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-emerald-700 px-1 text-[10px] font-bold leading-none text-white"
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

/**
 * The quiet, always-there sign that this is the improved version, with "What changed" and the
 * way back. `bar`: a slim strip across the top of a page. `pill`: for the editor's top bar.
 * `strip`: one line under the editor's top bar on a phone.
 * Renders nothing on the normal version and when the feature is off.
 */
export function ImprovedLabel({ variant }: { variant: 'bar' | 'pill' | 'strip' }) {
  const { status, uiSide, openWhatChanged, askToSwitchSide } = useImprovements();
  if (!status || status.level !== 'full' || uiSide !== 'improved') return null;

  if (variant === 'strip') {
    // The editor on a phone: one slim line under the top bar
    return (
      <button
        type="button"
        onClick={openWhatChanged}
        data-testid="improved-label"
        className="flex w-full shrink-0 items-center justify-center gap-1.5 border-b border-emerald-200/80 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-950"
      >
        <FlaskConical className="h-3 w-3 shrink-0" />
        <span className="truncate">Improved version · trial, may change</span>
        <Unseen count={status.unseenChanges} />
      </button>
    );
  }

  if (variant === 'pill') {
    return (
      <button
        type="button"
        onClick={openWhatChanged}
        title="See what changed on the improved version"
        data-testid="improved-label"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100"
      >
        <FlaskConical className="h-3 w-3" />
        <span>Improved version · trial, may change</span>
        <Unseen count={status.unseenChanges} />
      </button>
    );
  }

  return (
    <div
      data-testid="improved-label"
      className="border-b border-emerald-200/80 bg-emerald-50/80 text-emerald-950"
    >
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5 text-xs sm:px-6">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <FlaskConical className="h-3.5 w-3.5" />
          Improved version · trial, may change
        </span>
        <button type="button" onClick={openWhatChanged} className="inline-flex items-center gap-1.5 font-medium underline underline-offset-2 hover:text-emerald-800">
          What changed
          <Unseen count={status.unseenChanges} />
        </button>
        <button
          type="button"
          onClick={() => askToSwitchSide('normal')}
          className="font-medium underline underline-offset-2 hover:text-emerald-800"
        >
          Go back to the normal version
        </button>
      </div>
    </div>
  );
}

/**
 * Quiet notes about the state of the improved version: `down` for people who use it (their pages
 * are safe), `frozen` for editors and admins only.
 */
export function ImprovedVersionNotice() {
  const { status, openImprovementsAdmin } = useImprovements();
  if (!status || status.level !== 'full' || !status.canary) return null;
  const { state } = status.canary;
  if (state === 'down' && status.side === 'improved') {
    return (
      <div role="status" data-testid="improved-down-note" className="border-b border-amber-200 bg-amber-50 text-amber-950">
        <p className="mx-auto max-w-5xl px-4 py-2 text-xs leading-relaxed sm:px-6">
          <strong className="font-semibold">The improved version is not available right now.</strong> Your pages are safe. Open a draft to
          continue it on the normal version, or wait: your drafts will be there when the improved version is back.
        </p>
      </div>
    );
  }
  if (state === 'frozen' && status.role !== 'contributor') {
    return (
      <div role="status" data-testid="improved-frozen-note" className="border-b border-stone-200 bg-stone-100/70 text-stone-700">
        <p className="mx-auto max-w-5xl px-4 py-1.5 text-xs leading-relaxed sm:px-6">
          The improved version is not taking new changes until Halley is updated.{' '}
          <button type="button" onClick={() => openImprovementsAdmin('overview')} className="font-medium underline underline-offset-2">
            Details
          </button>
        </p>
      </div>
    );
  }
  return null;
}
