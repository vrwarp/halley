/**
 * The Help sheet: slides up over the current screen (the person keeps their place), in Help's own
 * calm colour, and walks the cards: one question each, two to four big answers, "I'm not sure" on
 * every card, **Send now** beside **Tell me more**, and **Skip, just send it**. Typing or voice is
 * a side door that only fills one answer slot and is reflected back as a card. "What I know so far"
 * shows what Halley already saw, in plain words, and can be corrected.
 *
 * The case is filed as soon as Help opens from an error (or after the first answer when someone is
 * stuck), and later answers are added to it; a step Halley can't take now waits on the device.
 */
import { HELP_SITUATIONS, type CreateHelpCaseRequest, type EnrichHelpCaseRequest, type FrozenCase, type HelpAllowance, type HelpStatus } from '@halley/shared';
import {
  Check,
  Clock,
  Hand,
  Home,
  Image as ImageIcon,
  Lightbulb,
  Lock,
  Mail,
  MessageCircle,
  Mic,
  Pencil,
  RefreshCw,
  Send,
  FileText,
  HelpCircle,
  Wifi,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { helpApi } from '../api.js';
import { scriptedBrain } from '../brain/cards.js';
import { matchFrozenCase } from '../brain/match.js';
import { SITUATIONS } from '../brain/situations.js';
import { deviceEvidence } from '../case-payload.js';
import { answersOf, currentCard, startEngine, step, type EngineAction, type EngineEffect, type EngineState } from '../engine/engine.js';
import { knownSoFar } from '../engine/known.js';
import { PHASES, PHASE_LABELS, RHYTHM_PHASE, type CardSource, type HelpActionId, type HelpCtx, type HelpIcon, type RecentProblem } from '../engine/types.js';
import type { HelpNavigator, HelpOpenRequest, HelpPlace } from '../HelpProvider.js';
import { getRecorder } from '../instance.js';
import { runLights, type LightsReport } from '../lights/lights.js';
import { addToTray } from '../tray.js';
import { LightsView } from './LightsView.js';

const C = {
  sheet: '#F3F8F5',
  border: '#CFE0D5',
  ink: '#1F3A2E',
  soft: '#4B6B5C',
  accent: '#2F5D4A',
  accentSoft: '#E3EEE7',
};

const ICONS: Record<HelpIcon, typeof Check> = {
  pencil: Pencil,
  image: ImageIcon,
  send: Send,
  page: FileText,
  chat: MessageCircle,
  mail: Mail,
  lock: Lock,
  clock: Clock,
  question: HelpCircle,
  idea: Lightbulb,
  refresh: RefreshCw,
  home: Home,
  check: Check,
  wifi: Wifi,
  hand: Hand,
};

type SpeechRecognitionLike = { start: () => void; stop: () => void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; lang: string };

function speechRecognition(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

interface Props {
  request: HelpOpenRequest;
  place: HelpPlace;
  status: HelpStatus | null;
  onClose: () => void;
  navigator: () => HelpNavigator | null;
  /** Tests (and a later slice's AI agent) may give their own cards. */
  brain?: CardSource;
}

interface Prepared {
  ctx: HelpCtx;
  frozen: FrozenCase | null;
}

const HOUR = 60 * 60_000;

async function prepare(request: HelpOpenRequest, place: HelpPlace, status: HelpStatus | null): Promise<Prepared> {
  const recorder = getRecorder();
  const all = await recorder.listFrozenCases();
  const frozen = request.frozen ?? (request.code ? (all.find((c) => c.code === request.code) ?? null) : null);
  const code = frozen?.code ?? request.code ?? recorder.newReferenceCode();
  const recent: RecentProblem[] = all
    .filter((c) => c.code !== code && Date.now() - c.createdAt <= HOUR && c.trigger.kind !== 'manual')
    .map((c) => {
      const m = matchFrozenCase(c);
      const situation = m?.situation ?? 'general';
      return { code: c.code, at: c.createdAt, situation, title: situation === 'general' ? "Something didn't work" : HELP_SITUATIONS[situation].title };
    });
  // "That didn't work" beside an action: the person told us what failed, so it is a known problem
  const matched = matchFrozenCase(frozen) ?? (request.source === 'mini_button' && request.situation ? { situation: request.situation, known: true, fix: null } : null);
  const situation = request.situation ?? matched?.situation ?? (request.disabled ? 'control_not_working' : 'general');
  return {
    frozen,
    ctx: {
      code,
      source: request.source,
      signedIn: place.signedIn,
      developer: status?.developerName ?? 'the developer',
      screen: place.screen,
      route: place.route,
      sessionId: place.sessionId,
      frozen,
      recent,
      subject: request.subject ?? null,
      disabled: request.disabled ?? null,
      matched,
      situation,
      lights: null,
      allowance: null,
      workSaved: request.workSaved ?? null,
      canRetry: Boolean(request.retry),
      action: frozen?.trigger.action ?? recorder.recentIntent(),
    },
  };
}

export function HelpSheet({ request, place, status, onClose, navigator, brain = scriptedBrain }: Props) {
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [engine, setEngine] = useState<EngineState | null>(null);
  const [lights, setLights] = useState<LightsReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [allowance, setAllowance] = useState<HelpAllowance | null>(null);
  const [frozen, setFrozen] = useState<FrozenCase | null>(null);
  const [delivery, setDelivery] = useState<'none' | 'sending' | 'sent' | 'waiting'>('none');
  const [showKnown, setShowKnown] = useState(false);
  const [typed, setTyped] = useState('');
  const [listening, setListening] = useState(false);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const engineRef = useRef<EngineState | null>(null);
  engineRef.current = engine;
  const lightsRef = useRef<LightsReport | null>(null);
  lightsRef.current = lights;
  const frozenRef = useRef<FrozenCase | null>(null);
  frozenRef.current = frozen;
  const filedRef = useRef(false);

  const ctx = useMemo<HelpCtx | null>(
    () => (prepared ? { ...prepared.ctx, frozen, lights, allowance, developer: status?.developerName ?? prepared.ctx.developer } : null),
    [prepared, frozen, lights, allowance, status],
  );
  const ctxRef = useRef<HelpCtx | null>(null);
  ctxRef.current = ctx;

  // ---- carrying out the engine's effects, one after another ----

  const caseBody = useCallback((sentByPerson: boolean): CreateHelpCaseRequest => {
    const c = ctxRef.current!;
    const st = engineRef.current!;
    const l = lightsRef.current;
    return {
      code: c.code,
      moment: st.moment,
      source: c.source,
      situation: st.situation,
      ...(c.subject ? { subject: c.subject } : {}),
      ...(c.sessionId ? { sessionId: c.sessionId } : {}),
      ...(c.route ? { route: c.route } : {}),
      evidence: deviceEvidence(getRecorder(), frozenRef.current),
      answers: st.answers,
      ...(st.goal ? { goal: st.goal } : {}),
      ...(l ? { lights: { at: l.at, sentence: l.sentence, lights: l.lights } } : {}),
      sentByPerson,
    };
  }, []);

  const deliver = useCallback(
    (kind: 'file' | 'enrich', code: string, body: CreateHelpCaseRequest | EnrichHelpCaseRequest) => {
      queue.current = queue.current.then(async () => {
        setDelivery('sending');
        try {
          if (kind === 'file') await helpApi.fileCase(body as CreateHelpCaseRequest);
          else await helpApi.enrichCase(code, body as EnrichHelpCaseRequest);
          setDelivery('sent');
        } catch (err) {
          console.warn('[halley] help: Halley could not take this now; it waits on this device', err);
          addToTray(kind === 'file' ? { kind, code, at: Date.now(), body: body as CreateHelpCaseRequest } : { kind, code, at: Date.now(), body: body as EnrichHelpCaseRequest });
          setDelivery('waiting');
        }
      });
    },
    [],
  );

  const act = useCallback(
    async (a: HelpActionId) => {
      const nav = navigator();
      switch (a) {
        case 'retry':
          await request.retry?.();
          return;
        case 'reload':
          window.location.reload();
          return;
        case 'go_dashboard':
          if (nav) nav.openDashboard();
          else window.location.assign('/');
          return;
        case 'open_my_help':
          if (nav) nav.openMyHelp();
          else window.location.assign('/?view=help');
          return;
        case 'copy_code':
          await navigator_clipboard(ctxRef.current?.code ?? '');
          return;
        case 'check_again':
          void checkLights();
          return;
      }
    },
    // checkLights is stable (defined below with useCallback and no changing deps)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [navigator, request],
  );

  const run = useCallback(
    (effects: EngineEffect[]) => {
      const c = ctxRef.current!;
      for (const e of effects) {
        if (e.type === 'file') {
          filedRef.current = true;
          deliver('file', c.code, caseBody(e.sentByPerson));
        } else if (e.type === 'enrich') {
          const { type: _t, ...rest } = e;
          deliver('enrich', c.code, rest);
        } else if (e.type === 'use_case') {
          void getRecorder()
            .getFrozenCase(e.code)
            .then((fc) => {
              if (!fc) return;
              setFrozen(fc);
              if (filedRef.current) deliver('enrich', c.code, { events: fc.events.slice(-2000) });
            });
        } else if (e.type === 'act') {
          void act(e.act).catch((err) => console.warn('[halley] help: that action did not work', err));
        } else if (e.type === 'close') {
          onClose();
        }
      }
    },
    [act, caseBody, deliver, onClose],
  );

  const dispatch = useCallback(
    (action: EngineAction) => {
      const c = ctxRef.current;
      const st = engineRef.current;
      if (!c || !st) return;
      const r = step(brain, c, st, action);
      engineRef.current = r.state;
      setEngine(r.state);
      run(r.effects);
    },
    [brain, run],
  );

  // ---- the lights ----

  const checkLights = useCallback(async () => {
    setChecking(true);
    try {
      const recorder = getRecorder();
      const report = await runLights({ sessionId: place.sessionId, events: () => recorder.snapshot().events, recorderStatus: () => recorder.status() });
      setLights(report);
      if (filedRef.current && ctxRef.current) deliver('enrich', ctxRef.current.code, { lights: { at: report.at, sentence: report.sentence, lights: report.lights } });
      return report;
    } finally {
      setChecking(false);
    }
  }, [deliver, place.sessionId]);

  // ---- opening ----

  useEffect(() => {
    let cancelled = false;
    void prepare(request, place, status).then((p) => {
      if (cancelled) return;
      setPrepared(p);
      setFrozen(p.frozen);
      frozenRef.current = p.frozen;
      const r = startEngine(brain, p.ctx);
      engineRef.current = r.state;
      ctxRef.current = p.ctx;
      setEngine(r.state);
      run(r.effects);
      getRecorder().recordIntent('help.open');
    });
    void checkLights().catch((err) => console.warn('[halley] help: the lights could not run', err));
    if (place.signedIn) {
      void helpApi
        .allowance()
        .then((a) => !cancelled && setAllowance(a))
        .catch((err) => console.warn('[halley] help: the allowance could not be read', err));
    }
    return () => {
      cancelled = true;
    };
    // Opening runs once per request (the sheet is keyed by it)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const card = ctx && engine ? currentCard(brain, ctx, engine) : null;
  const cardCtx = ctx && engine ? { ...ctx, situation: engine.situation } : null;
  const answers = card && cardCtx ? answersOf(card, cardCtx) : [];
  const now = () => Date.now();
  const phase = card ? RHYTHM_PHASE[card.rhythm] : 'gathering';
  const known = cardCtx && engine ? knownSoFar(cardCtx, frozen?.events ?? getRecorder().snapshot().events, engine.goal) : [];
  const reassure = card && cardCtx ? (card.reassure?.(cardCtx) ?? null) : null;
  const more = card && cardCtx ? (card.more?.(cardCtx) ?? null) : null;
  const notSure = answers.find((a) => a.id === 'not_sure');
  const mainAnswers = answers.filter((a) => a.id !== 'not_sure');

  const startVoice = () => {
    const Rec = speechRecognition();
    if (!Rec) return;
    const rec = new Rec();
    rec.lang = navigator_language();
    rec.onresult = (e) => {
      const text = Array.from(e.results)
        .map((r) => r[0]?.transcript ?? '')
        .join(' ');
      setTyped(text);
    };
    rec.onend = () => setListening(false);
    setListening(true);
    rec.start();
  };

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
          <p className="text-sm font-semibold tracking-wide" style={{ color: C.accent }}>
            Halley Help
          </p>
          <ol aria-label="Progress" data-testid="help-progress" className="flex flex-1 items-center gap-1">
            {PHASES.map((p) => {
              const idx = PHASES.indexOf(p);
              const cur = PHASES.indexOf(phase);
              return (
                <li key={p} aria-current={p === phase ? 'step' : undefined} className="flex flex-1 flex-col gap-0.5">
                  <span className="h-1 rounded-full" style={{ background: idx <= cur ? C.accent : C.border }} />
                  <span className="hidden text-[10px] sm:block" style={{ color: p === phase ? C.ink : C.soft }}>
                    {PHASE_LABELS[p]}
                  </span>
                </li>
              );
            })}
          </ol>
          <button type="button" aria-label="Close Help" data-testid="help-close" onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/70">
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 pb-5 pt-3">
          {!card || !cardCtx || !engine ? (
            <p className="py-8 text-base" style={{ color: C.soft }}>
              One moment…
            </p>
          ) : (
            <div key={engine.cardId} className="halley-help-card" data-testid="help-card" data-card={engine.cardId}>
              {reassure && (
                <p data-testid="help-reassure" className="mb-1 text-base font-medium" style={{ color: C.accent }}>
                  {reassure}
                </p>
              )}
              <p data-testid="help-card-line" className="text-xl font-semibold leading-snug">
                {card.line(cardCtx)}
              </p>
              {more && (
                <div className="mt-1">
                  <button type="button" className="text-sm font-medium underline underline-offset-4" style={{ color: C.soft }} onClick={() => dispatch({ type: 'more' })}>
                    {engine.expanded ? 'Less' : 'More'}
                  </button>
                  {engine.expanded && (
                    <p data-testid="help-card-more" className="mt-1 text-base leading-relaxed" style={{ color: C.soft }}>
                      {more}
                    </p>
                  )}
                </div>
              )}

              {card.special === 'lights' && (
                <div className="mt-4">
                  <LightsView lights={lights} checking={checking} onCheckAgain={() => void checkLights()} />
                </div>
              )}
              {card.special === 'disabled' && cardCtx.disabled?.doc && (
                <p className="mt-2 text-sm" style={{ color: C.soft }}>
                  From the help page “{cardCtx.disabled.doc.title}”.
                </p>
              )}
              {card.special === 'send' && <SendSummary ctx={cardCtx} engine={engine} known={known.map((k) => k.text)} />}
              {card.special === 'sent' && <Ticket code={cardCtx.code} delivery={delivery} />}

              {engine.reflect ? (
                <div data-testid="help-reflect" className="mt-5 rounded-2xl border bg-white p-4" style={{ borderColor: C.border }}>
                  <p className="text-lg font-semibold">
                    So: {engine.reflect.answer ? engine.reflect.answer.label.replace(/\.$/, '') : `“${engine.reflect.text}”`}. Right?
                  </p>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <BigButton onClick={() => dispatch({ type: 'reflect_yes', at: now() })} icon="check">
                      Yes
                    </BigButton>
                    <BigButton onClick={() => dispatch({ type: 'reflect_no' })} icon="pencil" quiet>
                      No, let me change it
                    </BigButton>
                  </div>
                </div>
              ) : (
                <>
                  <div className={`mt-5 grid gap-2.5 ${card.special === 'areas' ? 'grid-cols-2' : 'grid-cols-1'}`}>
                    {mainAnswers.map((a) => (
                      <BigButton key={a.id} testId={`help-answer-${a.id}`} icon={a.icon} tall={card.special === 'areas'} quiet={a.id === 'something_else' ? false : undefined} onClick={() => dispatch({ type: 'answer', answerId: a.id, at: now() })}>
                        {a.label}
                      </BigButton>
                    ))}
                  </div>
                  {notSure && (
                    <button type="button" data-testid="help-answer-not_sure" className="mt-2.5 min-h-12 w-full rounded-2xl border border-dashed px-4 text-base font-medium" style={{ borderColor: C.border, color: C.ink }} onClick={() => dispatch({ type: 'answer', answerId: 'not_sure', at: now() })}>
                      {notSure.label}
                    </button>
                  )}
                  {card.typing && (
                    <div className="mt-3">
                      {!engine.typing ? (
                        <button type="button" data-testid="help-type-instead" className="text-sm font-medium underline underline-offset-4" style={{ color: C.soft }} onClick={() => dispatch({ type: 'type_open' })}>
                          Type or say it instead
                        </button>
                      ) : (
                        <form
                          className="flex flex-col gap-2"
                          onSubmit={(e) => {
                            e.preventDefault();
                            dispatch({ type: 'typed', text: typed });
                            setTyped('');
                          }}
                        >
                          <label className="text-sm" style={{ color: C.soft }} htmlFor="help-typed">
                            In a few words (this fills in one answer)
                          </label>
                          <div className="flex gap-2">
                            <input
                              id="help-typed"
                              data-testid="help-typed"
                              autoFocus
                              value={typed}
                              maxLength={1000}
                              onChange={(e) => setTyped(e.target.value)}
                              className="min-h-12 flex-1 rounded-2xl border bg-white px-4 text-base"
                              style={{ borderColor: C.border }}
                            />
                            {speechRecognition() && (
                              <button type="button" aria-label="Say it" onClick={startVoice} disabled={listening} className="flex h-12 w-12 items-center justify-center rounded-2xl border bg-white" style={{ borderColor: C.border }}>
                                <Mic className="h-5 w-5" />
                              </button>
                            )}
                          </div>
                          <div className="flex gap-3">
                            <button type="submit" disabled={!typed.trim()} className="min-h-11 rounded-2xl px-4 text-base font-semibold text-white disabled:opacity-50" style={{ background: C.accent }}>
                              Use these words
                            </button>
                            <button type="button" className="text-sm underline underline-offset-4" onClick={() => dispatch({ type: 'type_close' })}>
                              Never mind
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}
                </>
              )}

              {card.special !== 'sent' && card.special !== 'send' && (
                <div className="mt-5 border-t pt-3" style={{ borderColor: C.border }}>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" data-testid="help-send-now" className="min-h-12 rounded-2xl px-3 text-base font-semibold text-white" style={{ background: C.accent }} onClick={() => dispatch({ type: 'send_now', at: now() })}>
                      {card.first ? 'Send it' : 'Send now'}
                    </button>
                    <button type="button" data-testid="help-tell-more" className="min-h-12 rounded-2xl border bg-white px-3 text-base font-medium" style={{ borderColor: C.border }} onClick={() => dispatch({ type: 'tell_more', at: now() })}>
                      {card.first ? 'Walk me through it' : 'Tell me more'}
                    </button>
                  </div>
                  <button type="button" data-testid="help-skip-send" className="mt-2 w-full text-center text-sm underline underline-offset-4" style={{ color: C.soft }} onClick={() => dispatch({ type: 'skip_send', at: now() })}>
                    Skip, just send it
                  </button>
                </div>
              )}

              <div className="mt-4 rounded-2xl border bg-white/70 p-3" style={{ borderColor: C.border }}>
                <button type="button" data-testid="help-known-toggle" className="flex w-full items-center justify-between text-sm font-semibold" onClick={() => setShowKnown((v) => !v)}>
                  <span>What I know so far</span>
                  <span style={{ color: C.soft }}>{showKnown ? 'Hide' : `${known.length}`}</span>
                </button>
                {showKnown && (
                  <ul data-testid="help-known" className="mt-2 flex flex-col gap-1.5">
                    {known.map((k) => (
                      <li key={k.id} className="flex items-start justify-between gap-3 text-sm">
                        <span>{k.text}</span>
                        <button type="button" className="shrink-0 underline underline-offset-2" style={{ color: C.soft }} onClick={() => dispatch({ type: 'correct', fact: k.id, label: `Not right: ${k.text}`, at: now() })}>
                          Not right
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <p className="mt-3 text-sm" style={{ color: C.soft }}>
                Your code: <span data-testid="help-sheet-code" className="font-mono font-semibold" style={{ color: C.ink }}>{cardCtx.code}</span>
                {delivery === 'waiting' && <span data-testid="help-waiting"> · Halley's server didn't answer. I'll send this when it's back.</span>}
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function BigButton({ children, onClick, icon, quiet, tall, testId }: { children: ReactNode; onClick: () => void; icon?: HelpIcon; quiet?: boolean; tall?: boolean; testId?: string }) {
  const Icon = icon ? ICONS[icon] : null;
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={`flex w-full items-center gap-3 rounded-2xl border px-4 text-left text-base font-medium transition hover:brightness-[0.98] ${tall ? 'min-h-24 flex-col justify-center text-center' : 'min-h-14'}`}
      style={{ background: quiet ? '#FFFFFF' : '#FFFFFF', borderColor: C.border, color: C.ink }}
    >
      {Icon && (
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl" style={{ background: C.accentSoft, color: C.accent }}>
          <Icon className="h-5 w-5" />
        </span>
      )}
      <span>{children}</span>
    </button>
  );
}

function SendSummary({ ctx, engine, known }: { ctx: HelpCtx; engine: EngineState; known: string[] }) {
  const situation = SITUATIONS[engine.situation];
  const lines = [
    `What it's about: ${HELP_SITUATIONS[situation.id].title}.`,
    ...(engine.goal?.words ? [`What you wanted: ${engine.goal.words}.`] : []),
    ...engine.answers.filter((a) => a.answer !== 'not_sure').map((a) => `You said: ${a.typed ?? a.label}.`),
    ...known.filter((k) => !k.startsWith('You wanted') && !k.startsWith('It looks like')),
  ];
  return (
    <div data-testid="help-send-summary" className="mt-3 rounded-2xl border bg-white p-3 text-base" style={{ borderColor: C.border }}>
      <ul className="flex flex-col gap-1">
        {lines.slice(0, 10).map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <p className="mt-2 text-sm" style={{ color: C.soft }}>
        It goes to {ctx.developer} inside Halley, with what this device noticed. Your words stay in Halley.
      </p>
    </div>
  );
}

function Ticket({ code, delivery }: { code: string; delivery: 'none' | 'sending' | 'sent' | 'waiting' }) {
  return (
    <div data-testid="help-ticket" className="mt-4 rounded-2xl border-2 border-dashed bg-white p-4 text-center" style={{ borderColor: C.accent }}>
      <p className="text-sm" style={{ color: C.soft }}>
        Your code
      </p>
      <p data-testid="help-ticket-code" className="select-all font-mono text-2xl font-semibold tracking-wider">
        {code}
      </p>
      <p className="mt-1 text-sm" style={{ color: C.soft }}>
        {delivery === 'waiting' ? "Halley's server didn't answer. I'll send this when it's back." : delivery === 'sending' ? 'Sending…' : 'Received.'}
      </p>
    </div>
  );
}

async function navigator_clipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard) await navigator.clipboard.writeText(text);
}

function navigator_language(): string {
  return typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-GB';
}
