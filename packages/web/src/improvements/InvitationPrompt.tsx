import type { ImprovementInvitation } from '@halley/shared';
import { Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ACCOUNT_MENU_EVENT, isAccountMenuOpen } from '../components/AccountMenu.js';
import { improvementsApi, plainError } from './api.js';
import { PrimaryButton, QuietButton } from './Dialog.js';

/** How long nothing must have been typed before the invitation may appear. */
export const INVITATION_QUIET_MS = 4000;
const CHECK_MS = 1000;

/** True while the person is in the middle of writing something. */
export function isTypingNow(doc: Document = document): boolean {
  const el = doc.activeElement as HTMLElement | null;
  if (!el || el === doc.body) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(type);
  }
  return el.isContentEditable === true;
}

/** What accepting means: always on the card on a wide screen, behind one tap on a phone. */
const WHAT_IT_MEANS = (
  <>
    <li>It is on the improved version of Halley. There you get every change people have asked for, not only yours.</li>
    <li>The screen will reload when you switch.</li>
    <li>You can go back to the normal version at any time from the account menu.</li>
  </>
);

interface Props {
  invitation: ImprovementInvitation;
  /** The assistant is in the middle of a turn in the open draft. */
  turnRunning: boolean;
  onAccepted: () => void;
  onDeclined: () => void;
}

/**
 * "Your change is ready to try". Waits for an idle moment: it does not appear while a text box
 * has focus, shortly after a key was pressed, or while the assistant is working. Once shown it
 * stays put, takes no focus and covers no text box (a card in a corner, not a modal).
 */
export function InvitationPrompt({ invitation, turnRunning, onAccepted, onDeclined }: Props) {
  const [shown, setShown] = useState(false);
  const [gone, setGone] = useState<string | null>(null);
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(() => isAccountMenuOpen());
  const lastKeyRef = useRef(0);
  const turnRef = useRef(turnRunning);
  turnRef.current = turnRunning;

  useEffect(() => {
    if (shown) return;
    const onKey = () => {
      lastKeyRef.current = Date.now();
    };
    const check = () => {
      if (turnRef.current || isTypingNow()) return;
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastKeyRef.current < INVITATION_QUIET_MS) return;
      setShown(true);
    };
    document.addEventListener('keydown', onKey, true);
    const timer = setInterval(check, CHECK_MS);
    check();
    return () => {
      document.removeEventListener('keydown', onKey, true);
      clearInterval(timer);
    };
  }, [shown, invitation.id]);

  // While the account menu is open the card steps aside: the two would lie on top of each other
  useEffect(() => {
    const sync = () => setMenuOpen(isAccountMenuOpen());
    sync();
    document.addEventListener(ACCOUNT_MENU_EVENT, sync);
    return () => document.removeEventListener(ACCOUNT_MENU_EVENT, sync);
  }, []);

  if (!shown || gone === invitation.id || menuOpen) return null;

  const respond = async (accept: boolean) => {
    setBusy(accept ? 'accept' : 'decline');
    setError(null);
    try {
      await improvementsApi.respondToInvitation(invitation.id, accept);
      if (accept) {
        onAccepted();
      } else {
        setGone(invitation.id);
        onDeclined();
      }
    } catch (err) {
      if (!accept) {
        // "Not now" always works for this visit, even when the answer could not be saved: the
        // card must never be stuck on screen. It may be offered again after a reload.
        setGone(invitation.id);
        setBusy(null);
        return;
      }
      setError(plainError(err));
      setBusy(null);
    }
  };

  return (
    <aside
      role="region"
      aria-label="A change you asked for is ready to try"
      data-testid="improvement-invitation"
      // A card in a corner. On a phone it sits at the bottom edge, clear of the header and of
      // what the person reads first, and stays short (what switching means is one tap away).
      className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-[70] mx-auto max-w-sm rounded-2xl border border-emerald-200 bg-white p-4 shadow-xl sm:inset-x-auto sm:bottom-5 sm:right-5 sm:mx-0"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
          <Sparkles className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-stone-900">Your change is ready to try</p>
          <p className="mt-0.5 text-xs leading-relaxed text-stone-600">
            Report {invitation.reportNumber}, &ldquo;{invitation.reportTitle}&rdquo;: {invitation.summary}
          </p>
        </div>
      </div>
      <ul className="mt-3 hidden list-disc space-y-1 pl-5 text-xs leading-relaxed text-stone-600 sm:block">{WHAT_IT_MEANS}</ul>
      <details className="mt-2 text-xs leading-relaxed text-stone-600 sm:hidden" data-testid="invitation-what-it-means">
        <summary className="min-h-[32px] cursor-pointer select-none py-1.5 font-medium text-stone-800 underline underline-offset-2">
          What happens when I switch?
        </summary>
        <ul className="mt-1 list-disc space-y-1 pl-5">{WHAT_IT_MEANS}</ul>
      </details>
      {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
      <div className="mt-3 flex justify-end gap-2">
        <QuietButton disabled={busy !== null} onClick={() => void respond(false)}>
          Not now
        </QuietButton>
        <PrimaryButton busy={busy === 'accept'} disabled={busy !== null} onClick={() => void respond(true)}>
          Try it
        </PrimaryButton>
      </div>
    </aside>
  );
}
