/**
 * The Help sheet: slides up over the current screen (the person keeps their place), in Help's own
 * calm colour. On opening, the recorder freezes what happened and Help's agent answers with a card:
 * one line (with a short detail under it), up to four answers, and a box to type a reply instead. An answer
 * asks the agent again, runs the one repair, sends the report, or closes Help.
 *
 * When the agent can't answer (signed out, no AI, its allowance used, no answer, an odd answer),
 * the sheet shows a plain "What happened?" form, so a report can always go.
 */
import {
  HELP_REPAIR_LABELS,
  agentCardSpeaksWell,
  repairLine,
  type FrozenCase,
  type HelpAgentCard,
  type HelpAgentContext,
  type HelpAgentTurn,
  type HelpAnswer,
  type HelpRepairId,
  type HelpStatus,
  type HelpSupportAction,
} from '@halley/shared';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { HelpApiError, helpApi } from '../api.js';
import { deviceEvidence } from '../case-payload.js';
import { HELP_COLORS as C, type HelpNavigator, type HelpOpenRequest, type HelpPlace } from '../HelpProvider.js';
import { getRecorder } from '../instance.js';
import { setReplayState } from '../replay/capture.js';
import { sendReplay } from '../replay/send.js';
import { failureCodes, momentOf, situationOf, whereWords } from '../situation.js';

interface Props {
  request: HelpOpenRequest;
  place: HelpPlace;
  status: HelpStatus | null;
  onClose: () => void;
  navigator: () => HelpNavigator | null;
  /** Closed for now: the conversation is kept, so opening Help again carries on. */
  hidden?: boolean;
  /** Start over: a new Help, with a new code. */
  onStartOver?: () => void;
  /** The report went: the next Help starts fresh. */
  onDone?: () => void;
}

type View = { kind: 'thinking' } | { kind: 'card'; card: HelpAgentCard; n: number } | { kind: 'fallback' } | { kind: 'sending' } | { kind: 'sent' } | { kind: 'failed'; why: 'away' | 'full' };

/** Why sending didn't go, in plain words. */
export function failedWords(why: 'away' | 'full'): string {
  return why === 'full' ? "Halley's server is out of space right now. Try again in a little while." : "Halley's server didn't answer. Try again.";
}

/** Recent intents and screens, oldest first (`screen:editor`, `intent:publish.open`). */
function trail(): string[] {
  return getRecorder()
    .snapshot()
    .events.filter((e) => (e.kind === 'intent' && !e.action.startsWith('help.')) || e.kind === 'screen')
    .slice(-30)
    .map((e) => (e.kind === 'intent' ? `intent:${e.action}` : e.kind === 'screen' ? `screen:${e.screen}` : '').slice(0, 80));
}

export function HelpSheet({ request, place, status, onClose, navigator, hidden = false, onStartOver, onDone }: Props) {
  const frozen: FrozenCase | null = request.frozen ?? null;
  const [code] = useState(() => request.code ?? frozen?.code ?? getRecorder().newReferenceCode());
  const [view, setView] = useState<View>({ kind: 'thinking' });
  const [reply, setReply] = useState('');
  const [words, setWords] = useState('');
  const [repairResult, setRepairResult] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const turns = useRef<HelpAgentTurn[]>([]);
  const answers = useRef<HelpAnswer[]>([]);
  const tried = useRef<string[]>([]);
  const cards = useRef(0);
  const filed = useRef(false);
  const situation = request.situation ?? situationOf(frozen);
  const developer = status?.developerName ?? 'the developer';

  const context = (): HelpAgentContext => ({
    source: request.source,
    route: place.route,
    where: whereWords(place.screen, place.route),
    sessionId: place.sessionId,
    failure: failureCodes(frozen),
    trail: trail(),
    summary: request.summary?.slice(0, 300) ?? null,
    turns: turns.current.slice(-20),
    tried: tried.current.slice(-10),
  });

  /** Asks the agent for the next card; anything but a good card shows the plain form. */
  const ask = async () => {
    setView({ kind: 'thinking' });
    if (!place.signedIn) {
      setView({ kind: 'fallback' });
      return;
    }
    try {
      const r = await helpApi.agent({ code, context: context() });
      if (r.ok && agentCardSpeaksWell(r.card)) {
        cards.current += 1;
        setView({ kind: 'card', card: r.card, n: cards.current });
        return;
      }
      console.warn('[halley] help: the agent could not answer; Help shows its plain form', r.ok ? 'not_a_card' : r.reason);
    } catch (err) {
      console.warn('[halley] help: the agent did not answer; Help shows its plain form', err);
    }
    setView({ kind: 'fallback' });
  };

  useEffect(() => {
    getRecorder().recordIntent('help.open');
    void ask();
    // Opening runs once per request (the sheet is keyed by it)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (hidden) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, hidden]);

  // Once the report went, the next Help starts fresh
  useEffect(() => {
    if (view.kind === 'sent') onDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.kind]);

  // The replay shows the card that was on screen
  const shownLine = view.kind === 'card' ? view.card.line : null;
  useEffect(() => {
    setReplayState({ help: hidden ? null : view.kind === 'card' ? { card: `ai.${view.n}`, line: view.card.line } : view.kind === 'fallback' ? { card: 'fallback' } : null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownLine, view.kind, hidden]);
  useEffect(() => () => setReplayState({ help: null }), []);

  const caseBody = (sentByPerson: boolean) => {
    const text = words.trim();
    return {
      code,
      moment: momentOf(situation),
      source: request.source,
      situation,
      ...(place.sessionId ? { sessionId: place.sessionId } : {}),
      ...(place.route ? { route: place.route } : {}),
      evidence: deviceEvidence(getRecorder(), frozen),
      answers: answers.current,
      ...(text ? { words: text } : {}),
      sentByPerson,
    };
  };

  /** Files the case (once before a repair, again with everything on Send: filing adds to it). */
  const file = async (sentByPerson: boolean) => {
    await helpApi.fileCase(caseBody(sentByPerson));
    if (!filed.current) void sendReplay(code, frozen);
    filed.current = true;
  };

  const send = async () => {
    setView({ kind: 'sending' });
    try {
      await file(true);
    } catch (err) {
      console.warn('[halley] help: Halley could not take this now', err);
      setView({ kind: 'failed', why: err instanceof HelpApiError && err.status === 507 ? 'full' : 'away' });
      return;
    }
    try {
      await helpApi.send(code);
    } catch (err) {
      // The case is kept with "sent by the person"; Halley sends it on its own when it can
      console.warn('[halley] help: sending to the developer waits for Halley', err);
    }
    setView({ kind: 'sent' });
  };

  const record = (label: string, answer: string, typed?: string) => {
    const card = view.kind === 'card' ? view.card : null;
    answers.current = [...answers.current, { card: `ai.${cards.current}`.slice(0, 80), answer, label: label.slice(0, 300), at: Date.now(), ...(typed ? { typed: typed.slice(0, 1000) } : {}) }];
    turns.current = [...turns.current, { line: (card?.line ?? '').slice(0, 200), reply: (typed ?? label).slice(0, 1000) }];
  };

  const repair = async (id: HelpRepairId) => {
    setRepairing(true);
    let result: string;
    try {
      if (!filed.current) await file(false);
      const rec = await helpApi.repair(code, id, place.sessionId ? { sessionId: place.sessionId } : {});
      result = repairLine(rec);
      tried.current = [...tried.current, `${id}: ${rec.outcome}`];
    } catch (err) {
      console.warn('[halley] help: the repair did not run', err);
      result = `${HELP_REPAIR_LABELS[id]} didn't run.`;
      tried.current = [...tried.current, `${id}: did_not_run`];
    }
    setRepairing(false);
    setRepairResult(result);
    turns.current = [...turns.current, { line: '(repair)', reply: result }];
    await ask();
  };

  const act = (label: string, i: number, d: HelpSupportAction) => {
    record(label, `ai_${i}`);
    if (d.kind === 'next') void ask();
    else if (d.kind === 'repair') void repair(d.repair);
    else if (d.kind === 'send') void send();
    else onClose();
  };

  const typedReply = () => {
    const text = reply.trim();
    if (!text) return;
    record('Typed', 'typed', text);
    setReply('');
    void ask();
  };

  const openMyHelp = () => {
    onClose();
    const nav = navigator();
    if (nav) nav.openMyHelp();
    else window.location.assign('/?view=help');
  };

  if (hidden) return null;

  const button = 'flex min-h-12 w-full items-center rounded-2xl border bg-white px-4 text-left text-base font-medium hover:brightness-[0.98] disabled:opacity-50';
  const primary = 'min-h-12 rounded-2xl px-5 text-base font-semibold text-white disabled:opacity-50';

  return (
    <div data-help-ui className="fixed inset-0 z-[400] flex flex-col justify-end">
      <div className="halley-help-backdrop absolute inset-0 bg-[#1F3A2E]/25" aria-hidden onClick={onClose} />
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Halley Help"
        data-testid="help-sheet"
        className="halley-help-sheet relative mx-auto flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl border border-b-0 shadow-2xl"
        style={{ background: C.sheet, borderColor: C.border, color: C.ink, paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <header className="flex items-center gap-3 px-5 pt-4">
          <p className="flex-1 text-sm font-semibold tracking-wide" style={{ color: C.accent }}>
            Halley Help
          </p>
          {onStartOver && turns.current.length > 0 && view.kind !== 'sent' && view.kind !== 'sending' && (
            <button type="button" data-testid="help-start-over" onClick={onStartOver} className="text-sm underline underline-offset-4" style={{ color: C.soft }}>
              Start over
            </button>
          )}
          <button type="button" aria-label="Close Help" data-testid="help-close" onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/70">
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 pb-5 pt-3">
          {repairResult && (view.kind === 'card' || view.kind === 'thinking') && (
            <p data-testid="help-repair-line" className="mb-3 rounded-2xl px-3 py-2 text-sm" style={{ background: C.accentSoft }}>
              {repairResult}
            </p>
          )}

          {view.kind === 'thinking' && (
            <p data-testid="help-thinking" role="status" className="py-6 text-base" style={{ color: C.soft }}>
              {repairing ? `${HELP_REPAIR_LABELS.restart_workspace}…` : 'Looking at what happened…'}
            </p>
          )}

          {view.kind === 'card' && (
            <div data-testid="help-card" data-card={`ai.${view.n}`}>
              <p data-testid="help-card-line" className="text-xl font-semibold leading-snug">
                {view.card.line}
              </p>
              {view.card.more && (
                <p data-testid="help-card-more" className="mt-2 text-base leading-relaxed" style={{ color: C.soft }}>
                  {view.card.more}
                </p>
              )}
              <div className="mt-5 flex flex-col gap-2.5">
                {view.card.answers.map((a, i) => (
                  <button key={`${i}-${a.label}`} type="button" data-testid={`help-answer-${i}`} disabled={repairing} className={button} style={{ borderColor: C.border, color: C.ink }} onClick={() => act(a.label, i, a.do)}>
                    {a.label}
                  </button>
                ))}
              </div>
              <form
                className="mt-4 flex flex-col gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  typedReply();
                }}
              >
                <label className="text-sm" style={{ color: C.soft }} htmlFor="help-typed">
                  Type a reply instead
                </label>
                <div className="flex gap-2">
                  <input id="help-typed" data-testid="help-typed" value={reply} maxLength={1000} onChange={(e) => setReply(e.target.value)} className="min-h-11 flex-1 rounded-2xl border bg-white px-4 text-base" style={{ borderColor: C.border }} />
                  <button type="submit" data-testid="help-typed-send" disabled={!reply.trim()} className="min-h-11 rounded-2xl border bg-white px-4 text-base font-medium disabled:opacity-50" style={{ borderColor: C.border }}>
                    Reply
                  </button>
                </div>
              </form>
            </div>
          )}

          {view.kind === 'fallback' && (
            <form
              data-testid="help-fallback"
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <label htmlFor="help-words" className="text-xl font-semibold leading-snug">
                What happened?
              </label>
              <p className="text-sm" style={{ color: C.soft }}>
                Halley adds what it saw on this device. It goes to {developer}.
              </p>
              <textarea id="help-words" data-testid="help-words" value={words} maxLength={5000} rows={4} onChange={(e) => setWords(e.target.value)} className="rounded-2xl border bg-white p-3 text-base" style={{ borderColor: C.border }} />
              <div>
                <button type="submit" data-testid="help-send" className={primary} style={{ background: C.accent }}>
                  Send
                </button>
              </div>
            </form>
          )}

          {view.kind === 'sending' && (
            <p role="status" className="py-6 text-base" style={{ color: C.soft }}>
              Sending…
            </p>
          )}

          {view.kind === 'sent' && (
            <div data-testid="help-sent">
              <p data-testid="help-sent-line" className="text-xl font-semibold leading-snug">
                Sent. You'll see it in My help.
              </p>
              <div className="mt-4 flex flex-wrap gap-3">
                <button type="button" data-testid="help-open-my-help" className={primary} style={{ background: C.accent }} onClick={openMyHelp}>
                  Open My help
                </button>
                <button type="button" className="min-h-12 rounded-2xl px-4 text-base font-medium" onClick={onClose}>
                  Close
                </button>
              </div>
            </div>
          )}

          {view.kind === 'failed' && (
            <div role="alert" data-testid="help-send-failed" className="rounded-2xl border bg-white p-3 text-base" style={{ borderColor: C.border }}>
              <p>{failedWords(view.why)}</p>
              <button type="button" data-testid="help-send-retry" className={`mt-2 ${primary}`} style={{ background: C.accent }} onClick={() => void send()}>
                Try again
              </button>
            </div>
          )}

          <p className="mt-5 text-sm" style={{ color: C.soft }}>
            Your code: <span data-testid="help-sheet-code" className="font-mono font-semibold" style={{ color: C.ink }}>{code}</span>
          </p>
        </div>
      </section>
    </div>
  );
}
