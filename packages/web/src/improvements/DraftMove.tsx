import type { EditorSessionDto } from '@halley/shared';
import { ArrowLeftRight, Loader2, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { appBaseOfSide, createAppUrls, type AppSide } from '../lib/app-route.js';
import { ImprovementsApiError, improvementsApi, plainError } from './api.js';
import { Dialog, ErrorNote, PrimaryButton, QuietButton, SecondaryButton } from './Dialog.js';
import { useImprovements } from './ImprovementsContext.js';

type DraftRef = Pick<EditorSessionDto, 'id' | 'title' | 'side'>;

const sideOf = (draft: Pick<EditorSessionDto, 'side'>): AppSide => draft.side ?? 'normal';

export function moveLabel(draft: Pick<EditorSessionDto, 'side'>): string {
  return sideOf(draft) === 'improved' ? 'Move back to the normal version' : 'Move this draft to the improved version';
}

/** Whether the signed-in person is offered "move" for this draft (the server decides in the end). */
export function useCanMoveDraft(draft: Pick<EditorSessionDto, 'kind' | 'status' | 'isOwner' | 'side'> | null | undefined): boolean {
  const { status } = useImprovements();
  if (!draft || !status || status.level !== 'full') return false;
  if (draft.kind === 'browse' || draft.status === 'published' || draft.status === 'merged') return false;
  // Switched off by an admin: drafts can still come back from the improved version, but none go there
  if (status.switchedOff && sideOf(draft) !== 'improved') return false;
  return Boolean(draft.isOwner) || status.role !== 'contributor';
}

interface ContinueProps {
  draft: Pick<EditorSessionDto, 'id' | 'title'>;
  /** Extra buttons next to the main one ("Try again", "Back"). */
  onRetry?: () => void;
  onBack?: () => void;
  backLabel?: string;
}

/**
 * "Your page is safe. Continue it on the normal version?" for an improved draft that cannot be
 * reached. Starts a new draft on the normal version from the saved copy and opens it; the person
 * does this alone, no admin is needed.
 */
export function ContinueOnNormalPanel({ draft, onRetry, onBack, backLabel = 'Back' }: ContinueProps) {
  const { goTo } = useImprovements();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const copy = await improvementsApi.continueOnNormal(draft.id);
      goTo(createAppUrls(appBaseOfSide('normal')).editorUrl(copy.id));
    } catch (err) {
      setError(plainError(err, 'That did not work. Your page is still safe; please try again in a moment.'));
      setBusy(false);
    }
  };

  return (
    <div data-testid="continue-on-normal" className="w-full max-w-md rounded-2xl border border-[#E7E5E4] bg-white p-5 text-center shadow-xs sm:p-8">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-emerald-200 bg-emerald-50 text-emerald-700">
        <ShieldCheck className="h-6 w-6" />
      </div>
      <h2 className="mt-4 text-lg font-semibold text-stone-900">Your page is safe</h2>
      <p className="mt-2 text-sm leading-relaxed text-stone-600">
        The improved version of Halley is not available right now, so &ldquo;{draft.title}&rdquo; cannot be opened there.
      </p>
      <p className="mt-2 text-sm font-medium text-stone-900">Continue it on the normal version?</p>
      <ul className="mx-auto mt-3 max-w-sm list-disc space-y-1 pl-5 text-left text-xs leading-relaxed text-stone-600">
        <li>You get a new draft with your page exactly as it was last saved.</li>
        <li>The conversation starts fresh from a summary of the earlier one, which you can still read.</li>
        <li>Nothing is taken away: the original draft will be there when the improved version is back.</li>
      </ul>
      {error && <ErrorNote className="mt-4 text-left">{error}</ErrorNote>}
      <div className="mt-5 flex flex-col gap-2">
        <PrimaryButton busy={busy} onClick={() => void go()}>
          {busy ? 'Getting your page ready…' : 'Continue on the normal version'}
        </PrimaryButton>
        {onRetry && (
          <SecondaryButton disabled={busy} onClick={onRetry}>
            Try the improved version again
          </SecondaryButton>
        )}
        {onBack && (
          <QuietButton disabled={busy} onClick={onBack}>
            {backLabel}
          </QuietButton>
        )}
      </div>
    </div>
  );
}

/** The calm full screen shown in the editor in place of a workspace that cannot start. */
export function ImprovedUnavailableScreen(props: ContinueProps) {
  return (
    <div className="flex flex-1 items-center justify-center bg-[#FAF9F7] px-4 py-6 sm:px-6 sm:py-12">
      <ContinueOnNormalPanel {...props} />
    </div>
  );
}

interface MoveProps {
  draft: DraftRef;
  onClose: () => void;
  /** The draft now lives on the version this screen shows: refresh it in place. */
  onMovedHere?: (draft: EditorSessionDto) => void;
}

/**
 * Moves a draft to the other version (`POST /api/sessions/:id/move`), after saying what that
 * means. When the draft ends up on the other version, the page loads that version's editor.
 */
export function MoveDraftDialog({ draft, onClose, onMovedHere }: MoveProps) {
  const { uiSide, goTo, refreshStatus } = useImprovements();
  const from = sideOf(draft);
  const to: AppSide = from === 'improved' ? 'normal' : 'improved';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unreachable, setUnreachable] = useState(false);

  const move = async () => {
    setBusy(true);
    setError(null);
    try {
      const moved = await improvementsApi.moveDraft(draft.id, to);
      void refreshStatus();
      if (to !== uiSide) {
        goTo(createAppUrls(appBaseOfSide(to)).editorUrl(moved.id));
        return;
      }
      onMovedHere?.(moved);
      onClose();
    } catch (err) {
      if (err instanceof ImprovementsApiError && err.status === 503 && err.canContinueOnNormal) {
        setUnreachable(true);
      } else {
        setError(plainError(err, 'The draft could not be moved. Nothing was changed. Please try again.'));
      }
      setBusy(false);
    }
  };

  if (unreachable) {
    return (
      <div className="fixed inset-0 z-[80] flex items-center justify-center bg-stone-950/35 p-4 backdrop-blur-[2px]">
        <div role="dialog" aria-modal="true" aria-label="Your page is safe">
          <ContinueOnNormalPanel draft={draft} onBack={onClose} backLabel="Not now" />
        </div>
      </div>
    );
  }

  return (
    <Dialog
      title={to === 'improved' ? 'Move this draft to the improved version?' : 'Move this draft back to the normal version?'}
      description={<>&ldquo;{draft.title}&rdquo;</>}
      onClose={onClose}
      busy={busy}
      size="sm"
      testId="move-draft-dialog"
      footer={
        <>
          <QuietButton disabled={busy} onClick={onClose}>
            Cancel
          </QuietButton>
          <PrimaryButton data-autofocus busy={busy} onClick={() => void move()}>
            {busy ? 'Moving…' : to === 'improved' ? 'Move to the improved version' : 'Move back to the normal version'}
          </PrimaryButton>
        </>
      }
    >
      {to === 'improved' ? (
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-stone-700">
          <li>Your page and the whole conversation move with it.</li>
          <li>You will work on it with the improved version of Halley, which is a trial and may still change.</li>
          <li>You can move it back whenever you like.</li>
        </ul>
      ) : (
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-stone-700">
          <li>Your page moves exactly as it is.</li>
          <li>The conversation starts fresh from a summary of the earlier one.</li>
          <li>The earlier conversation stays readable above the new one.</li>
        </ul>
      )}
      {busy && (
        <p role="status" className="mt-4 flex items-center gap-2 rounded-lg bg-[#FAF9F7] px-3 py-2 text-xs text-stone-700">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-600" />
          Moving your draft. This can take a minute; please keep this page open.
        </p>
      )}
      {error && <ErrorNote className="mt-4">{error}</ErrorNote>}
    </Dialog>
  );
}

/** The "move" entry for the editor's menus. Renders nothing when the person cannot move the draft. */
export function MoveDraftMenuItem({
  draft,
  variant,
  disabled,
  onPick,
}: {
  draft: Pick<EditorSessionDto, 'kind' | 'status' | 'isOwner' | 'side'>;
  variant: 'desktop' | 'mobile';
  disabled?: boolean;
  onPick: () => void;
}) {
  const canMove = useCanMoveDraft(draft);
  if (!canMove) return null;
  const hint = sideOf(draft) === 'improved' ? 'Your page moves; the chat starts fresh' : 'Your page and the whole chat move';
  if (variant === 'mobile') {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={onPick}
        className="flex min-h-[52px] w-full items-center gap-3 px-4 py-2 text-left text-sm font-medium text-stone-800 disabled:opacity-40"
      >
        <ArrowLeftRight className="h-4 w-4 shrink-0 text-stone-600" />
        <span className="min-w-0">
          <span className="block leading-tight">{moveLabel(draft)}</span>
          <span className="mt-0.5 block text-xs font-normal text-stone-500">{hint}</span>
        </span>
      </button>
    );
  }
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onPick}
      className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-stone-100 disabled:opacity-40"
    >
      <ArrowLeftRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-600" />
      <span className="min-w-0">
        <span className="block text-xs font-semibold text-stone-900">{moveLabel(draft)}</span>
        <span className="mt-0.5 block text-[11px] text-stone-500">{hint}</span>
      </span>
    </button>
  );
}
