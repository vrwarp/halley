/**
 * Every error is a doorway: the calm card that replaces "Something went wrong".
 *
 * "That didn't work. You didn't break anything." + what is safe, with **Try again**, **Get help**,
 * **Carry on** and the reference code. After a second failed Try again, **Get help** becomes the
 * big button.
 *
 * Deliberately self-contained: it imports nothing but React, so it still renders when the rest of
 * the app is broken (and a later slice can ship it as its own small bundle).
 */
import { useState, type ReactNode } from 'react';

/** What the card can truthfully say is safe. */
export type ErrorCardSafety = 'saved' | 'server_kept' | 'unknown';

export const ERROR_CARD_WORDS = {
  title: "That didn't work.",
  notYou: "You didn't break anything.",
  safe: {
    saved: 'Your work is saved.',
    server_kept: 'Everything Halley had already saved is safe.',
    unknown: 'Anything Halley had already saved is safe.',
  } satisfies Record<ErrorCardSafety, string>,
  tryAgain: 'Try again',
  trying: 'Trying again…',
  getHelp: 'Get help',
  carryOn: 'Carry on',
  code: 'Your reference code',
  stillNot: 'It still didn’t work. Help can look into it with you.',
} as const;

export interface ErrorCardProps {
  /** The reference code (from the frozen case); null only when none could be made. */
  code: string | null;
  safety: ErrorCardSafety;
  /** A short extra line about what happened, in plain words (no codes or statuses). */
  what?: string | null;
  onTryAgain?: (() => void | Promise<void>) | null;
  onGetHelp?: (() => void) | null;
  onCarryOn?: (() => void) | null;
  carryOnLabel?: string;
  /** Failed tries so far, when the caller counts them (the error boundary does). */
  failedTries?: number;
  /** Fills the screen (an error screen) instead of sitting inline. */
  fullScreen?: boolean;
  /** Extra content under the buttons (for example a countdown to the next automatic try). */
  footer?: ReactNode;
  testId?: string;
}

const C = {
  bg: '#EEF4F0',
  border: '#CFE0D5',
  ink: '#1F3A2E',
  soft: '#4B6B5C',
  accent: '#2F5D4A',
};

export function ErrorCard({
  code,
  safety,
  what,
  onTryAgain,
  onGetHelp,
  onCarryOn,
  carryOnLabel = ERROR_CARD_WORDS.carryOn,
  failedTries,
  fullScreen = false,
  footer,
  testId = 'help-error-card',
}: ErrorCardProps) {
  const [ownTries, setOwnTries] = useState(0);
  const [trying, setTrying] = useState(false);
  const tries = failedTries ?? ownTries;
  const helpIsBig = tries >= 2 || !onTryAgain;

  const tryAgain = async () => {
    if (!onTryAgain || trying) return;
    setTrying(true);
    try {
      await onTryAgain();
    } finally {
      setTrying(false);
      // Counted as failed until the caller unmounts the card (it worked) or says otherwise
      setOwnTries((n) => n + 1);
    }
  };

  const big = 'min-h-12 rounded-2xl px-5 text-base font-semibold';
  const quiet = 'min-h-12 rounded-2xl border px-5 text-base font-medium';

  const card = (
    <div
      role="alert"
      data-testid={testId}
      data-help-tries={tries}
      className="w-full max-w-md rounded-3xl border p-6 text-left shadow-sm"
      style={{ background: C.bg, borderColor: C.border, color: C.ink }}
    >
      <p className="text-xl font-semibold leading-snug">{ERROR_CARD_WORDS.title}</p>
      <p className="mt-2 text-base leading-relaxed">{ERROR_CARD_WORDS.notYou}</p>
      <p className="mt-1 text-base leading-relaxed">{ERROR_CARD_WORDS.safe[safety]}</p>
      {what && (
        <p className="mt-2 text-sm leading-relaxed" style={{ color: C.soft }}>
          {what}
        </p>
      )}
      {tries >= 2 && onTryAgain && (
        <p className="mt-2 text-sm leading-relaxed" style={{ color: C.soft }}>
          {ERROR_CARD_WORDS.stillNot}
        </p>
      )}
      <div className="mt-5 flex flex-col gap-2.5">
        {helpIsBig && onGetHelp && (
          <button type="button" data-help-id="error-card.get-help" onClick={onGetHelp} className={big} style={{ background: C.accent, color: 'white' }}>
            {ERROR_CARD_WORDS.getHelp}
          </button>
        )}
        {onTryAgain && (
          <button
            type="button"
            data-help-id="error-card.try-again"
            onClick={() => void tryAgain()}
            disabled={trying}
            className={helpIsBig ? quiet : big}
            style={helpIsBig ? { borderColor: C.border, background: 'white', color: C.ink } : { background: C.accent, color: 'white' }}
          >
            {trying ? ERROR_CARD_WORDS.trying : ERROR_CARD_WORDS.tryAgain}
          </button>
        )}
        {!helpIsBig && onGetHelp && (
          <button
            type="button"
            data-help-id="error-card.get-help"
            onClick={onGetHelp}
            className={quiet}
            style={{ borderColor: C.border, background: 'white', color: C.ink }}
          >
            {ERROR_CARD_WORDS.getHelp}
          </button>
        )}
        {onCarryOn && (
          <button type="button" data-help-id="error-card.carry-on" onClick={onCarryOn} className="min-h-11 rounded-2xl px-5 text-base font-medium underline-offset-4 hover:underline" style={{ color: C.soft }}>
            {carryOnLabel}
          </button>
        )}
      </div>
      {code && (
        <p className="mt-5 border-t pt-3 text-sm" style={{ borderColor: C.border, color: C.soft }}>
          {ERROR_CARD_WORDS.code}:{' '}
          <span data-testid="help-reference-code" className="select-all font-mono font-semibold tracking-wide" style={{ color: C.ink }}>
            {code}
          </span>
        </p>
      )}
      {footer}
    </div>
  );

  if (!fullScreen) return card;
  return <div className="flex min-h-dvh items-center justify-center bg-[#FAF9F7] px-4 py-10">{card}</div>;
}
