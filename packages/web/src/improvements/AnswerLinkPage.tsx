import type { AnswerLinkInfo } from '@halley/shared';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { HalleyLogo } from '../components/HalleyLogo.js';
import { ImprovementsApiError, improvementsApi, plainError } from './api.js';
import { ErrorNote, PrimaryButton, SecondaryButton } from './Dialog.js';

interface Props {
  token: string;
  /** Opens Halley itself (drops the token from the address). */
  onOpenHalley: () => void;
}

type State =
  | { step: 'loading' }
  | { step: 'ask'; info: AnswerLinkInfo }
  | { step: 'closed'; info: AnswerLinkInfo | null; reason: string }
  | { step: 'invalid' }
  | { step: 'error'; message: string }
  | { step: 'sent'; info: AnswerLinkInfo };

/**
 * The page behind the link in a question email (`/?improvementAnswer=<token>`). It needs no
 * sign-in: the link is the permission, once. Shows the question, takes the answer, and is kind
 * about links that were already used or are too old.
 */
export function AnswerLinkPage({ token, onOpenHalley }: Props) {
  const fieldId = useId();
  const [state, setState] = useState<State>({ step: 'loading' });
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ step: 'loading' });
    improvementsApi
      .answerLinkInfo(token)
      .then((info) => {
        if (cancelled) return;
        setState(
          info.open
            ? { step: 'ask', info }
            : { step: 'closed', info, reason: 'This question has already been answered, or the link is too old.' },
        );
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ImprovementsApiError && err.status === 404) setState({ step: 'invalid' });
        else setState({ step: 'error', message: plainError(err, 'The question could not be loaded. Please try again.') });
      });
    return () => {
      cancelled = true;
    };
  }, [token, attempt]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state.step !== 'ask' || !answer.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await improvementsApi.answerByLink(token, answer.trim());
      setState({ step: 'sent', info: state.info });
    } catch (err) {
      if (err instanceof ImprovementsApiError && err.status === 410) {
        setState({ step: 'closed', info: state.info, reason: 'This question was answered in the meantime, or the link is too old.' });
      } else if (err instanceof ImprovementsApiError && err.status === 404) {
        setState({ step: 'invalid' });
      } else {
        setError(plainError(err, 'Your answer could not be sent. Please try again.'));
      }
    } finally {
      setBusy(false);
    }
  };

  const openHalley = (
    <SecondaryButton onClick={onOpenHalley}>Open Halley</SecondaryButton>
  );

  return (
    <div className="flex min-h-dvh items-start justify-center bg-[#FAF9F7] px-4 py-8 text-[#1C1917] sm:items-center">
      <main className="w-full max-w-md rounded-2xl border border-[#E7E5E4] bg-white p-5 shadow-xs sm:p-7" data-testid="answer-link-page">
        <div className="flex items-center gap-2.5">
          <HalleyLogo className="h-8 w-8 shrink-0 rounded-[9px]" />
          <p className="text-sm font-semibold text-stone-900">Halley</p>
        </div>

        {state.step === 'loading' && (
          <p role="status" className="mt-6 flex items-center gap-2 text-sm text-stone-500">
            <Loader2 className="h-4 w-4 animate-spin text-amber-600" /> Loading the question…
          </p>
        )}

        {state.step === 'ask' && (
          <form onSubmit={(e) => void send(e)} className="mt-5">
            <h1 className="text-base font-semibold text-stone-900">A question about your report</h1>
            <p className="mt-1 text-xs text-stone-500">
              Report {state.info.reportNumber}: &ldquo;{state.info.reportTitle}&rdquo;
            </p>
            <p className="mt-4 whitespace-pre-wrap rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm leading-relaxed text-stone-900 [overflow-wrap:anywhere]">
              {state.info.question}
            </p>
            <label htmlFor={fieldId} className="mb-1.5 mt-4 block text-xs font-semibold text-stone-800">
              Your answer
            </label>
            <textarea
              id={fieldId}
              rows={5}
              value={answer}
              disabled={busy}
              autoFocus
              onChange={(e) => setAnswer(e.target.value)}
              className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 outline-none transition focus:border-stone-900 focus:ring-[3px] focus:ring-stone-900/10 disabled:opacity-50"
            />
            {error && <ErrorNote className="mt-2">{error}</ErrorNote>}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-stone-500">This link works once. Your answer stays on this church&rsquo;s Halley.</p>
              <PrimaryButton type="submit" busy={busy} disabled={!answer.trim()}>
                Send answer
              </PrimaryButton>
            </div>
          </form>
        )}

        {state.step === 'sent' && (
          <div className="mt-5">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
              <div>
                <h1 className="text-base font-semibold text-stone-900">Thank you, your answer was sent</h1>
                <p className="mt-1 text-sm leading-relaxed text-stone-600">
                  Work on Report {state.info.reportNumber} can continue now. You can close this page, or open Halley to follow the report.
                </p>
              </div>
            </div>
            <div className="mt-4">{openHalley}</div>
          </div>
        )}

        {state.step === 'closed' && (
          <div className="mt-5">
            <h1 className="text-base font-semibold text-stone-900">This question is already taken care of</h1>
            <p className="mt-1 text-sm leading-relaxed text-stone-600">
              {state.reason} Nothing more is needed from you here.
              {state.info ? ` If you want to add something to Report ${state.info.reportNumber}, open Halley and look under My reports.` : ''}
            </p>
            <div className="mt-4">{openHalley}</div>
          </div>
        )}

        {state.step === 'invalid' && (
          <div className="mt-5">
            <h1 className="text-base font-semibold text-stone-900">This link does not work any more</h1>
            <p className="mt-1 text-sm leading-relaxed text-stone-600">
              It may be old, or not copied completely. Open Halley and look under My reports to see your reports and answer any open question.
            </p>
            <div className="mt-4">{openHalley}</div>
          </div>
        )}

        {state.step === 'error' && (
          <div className="mt-5">
            <ErrorNote>{state.message}</ErrorNote>
            <div className="mt-4 flex flex-wrap gap-2">
              <PrimaryButton onClick={() => setAttempt((n) => n + 1)}>Try again</PrimaryButton>
              {openHalley}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
