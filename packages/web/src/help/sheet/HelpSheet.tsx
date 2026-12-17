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
import {
  HELP_DEVICE_REPAIRS,
  HELP_GOALS,
  HELP_GOAL_IDS,
  HELP_SITUATIONS,
  goalCardLine,
  goalProgress,
  repairLine,
  type CreateHelpCaseRequest,
  type EnrichHelpCaseRequest,
  type FrozenCase,
  type HelpAllowance,
  type HelpGoalId,
  type HelpGoalState,
  type HelpProbe,
  type HelpRepairId,
  type HelpRepairRecord,
  type HelpStatus,
} from '@halley/shared';
import {
  ArrowRight,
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
import { AgentBrain, agentStarts } from '../agent/agent-brain.js';
import { HelpApiError, helpApi } from '../api.js';
import { scriptedBrain } from '../brain/cards.js';
import { clarifySummary } from '../brain/clarify.js';
import { matchFrozenCase } from '../brain/match.js';
import { clearAfterSaving } from '../cache.js';
import { joinsSitting, noteSitting, sittingCode } from '../sitting.js';
import { inferGoals } from '../goals/infer.js';
import { prepareRequest } from '../prepare.js';
import { forgetRescued, rescueToOffer } from '../rescue.js';
import { DISABLED_SHOW } from '../brain/disabled.js';
import { Thumb } from './Thumb.js';
import { SITUATIONS } from '../brain/situations.js';
import { deviceEvidence } from '../case-payload.js';
import { captureReplayFrame, setReplayState } from '../replay/capture.js';
import { sendReplay } from '../replay/send.js';
import { OwnReplay } from '../replay/OwnReplay.js';
import { answersOf, ASK_PERSON_ID, currentCard, filesOnOpen, footerOf, isEnding, MYSELF_ID, somethingWrong, startEngine, step, type CardFooter, type EngineAction, type EngineEffect, type EngineState } from '../engine/engine.js';
import { knownSoFar } from '../engine/known.js';
import { RHYTHM_PHASE, type CardSource, type HelpActionId, type HelpCtx, type HelpIcon, type RecentProblem } from '../engine/types.js';
import { noAlongside, type HelpAlongside, type HelpNavigator, type HelpOpenRequest, type HelpPlace } from '../HelpProvider.js';
import { getRecorder } from '../instance.js';
import { failedFromCase, failedFromSituation, lightsSentence, runLights, type LightsReport } from '../lights/lights.js';
import { addToTray } from '../tray.js';
import { setHelpStep } from '../help-fallback.js';
import { TellSomeone, useTray } from './TellSomeone.js';
import { REPAIR_POLL_MS, REPAIR_WAIT_MS } from './repair-timing.js';
import { Receipt } from './Receipt.js';
import { TicketStub } from '../TicketStub.js';
import { UNDO_PILL_BY_SITUATION, trackUndo, undoMs } from './undo.js';
import { statusLine } from './status-line.js';
import { LightsView } from './LightsView.js';
import { deviceFactsFromUserAgent } from '../instrument.js';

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
  next: ArrowRight,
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
  /** Tests may give their own cards; by default the help agent, wrapping the scripted brain. */
  brain?: CardSource;
  /** The ghost hand, the goal badge and watching, outside the sheet. */
  alongside?: HelpAlongside;
}

interface Prepared {
  ctx: HelpCtx;
  frozen: FrozenCase | null;
}

const HOUR = 60 * 60_000;

/** A phone-sized screen (decision 38: the quick card first after an error). */
function isPhone(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 640px)').matches;
}

/** Waits at most `ms` for an optional piece of context; Help never waits long on a lookup. */
async function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([p, new Promise<T>((resolve) => (timer = setTimeout(() => resolve(fallback), ms)))]);
  } catch (err) {
    console.warn('[halley] help: a lookup did not answer; Help carries on without it', err);
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function prepare(request: HelpOpenRequest, place: HelpPlace, status: HelpStatus | null, alongside: HelpAlongside): Promise<Prepared> {
  const recorder = getRecorder();
  const all = await recorder.listFrozenCases();
  const frozen = request.frozen ?? (request.code ? (all.find((c) => c.code === request.code) ?? null) : null);
  // One sitting, one case: Help opened again in the same sitting adds to the first case (fix round 1)
  const code = frozen?.code ?? request.code ?? (joinsSitting(request.source) ? sittingCode() : null) ?? recorder.newReferenceCode();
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
  const events = recorder.snapshot().events;
  // Goal first: the trail, the draft's assistant chat (decision 17) and, quietly, what Help remembers
  const chat = place.signedIn && place.sessionId ? await within(helpApi.assistantChat(place.sessionId).then((c) => c.messages.map((m) => m.text)), 1_500, [] as string[]) : [];
  const guess = inferGoals({ events, chat, screen: place.screen, memory: alongside.me?.memory ?? null });
  const rescued = request.source === 'button' || request.source === 'struggle' || request.source === 'menu' ? rescueToOffer() : null;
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
      contact: status?.contactName ?? null,
      goalGuesses: guess.confident ? guess.ranked : [],
      goal: request.goal ?? null,
      repairs: [],
      rescue: rescued ? { key: rescued.key, text: rescued.text } : null,
      clarify: { asked: [], standing: [], says: [] },
      watchLater: Boolean(alongside.me?.watchLater.length) && request.source === 'button' && !request.code,
      phone: isPhone(),
    },
  };
}

/**
 * "Simple mode: the assistant is resting. I can still help and send this." — said only when the AI
 * really is away (not set up, overloaded, failed, too slow, its allowance used, or the assistant
 * light down), with who knows once it is sent. A card Help refused is not the AI resting: then
 * Help just carries on with its own questions, with no banner (fix round 1).
 */
export function simpleModeLine(o: { aiAway: boolean; assistantDown: boolean; helpCapped: boolean; practiceAi: boolean; sent: boolean; contact: string | null; developer: string }): string | null {
  if (!(o.aiAway || o.assistantDown || o.helpCapped || o.practiceAi)) return null;
  const who = o.contact ? `${o.contact} and ${o.developer} know.` : `${o.developer.charAt(0).toUpperCase()}${o.developer.slice(1)} knows.`;
  return `Basic help mode: the AI assistant is currently unavailable, but you can still send a report.${o.sent ? ` ${who} Please try again later.` : ''}`;
}

/** The person's words read back, lightly tidied (spaces, a closing full stop), never replaced. */
export function tidyTyped(text: string): string {
  return text.replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
}

export function HelpSheet({ request, place, status, onClose, navigator, brain: givenBrain, alongside = noAlongside }: Props) {
  const openedAt = useRef(Date.now());
  // The help agent writes cards in front of the scripted brain (signed in only; it falls back by itself)
  const agentRef = useRef<AgentBrain | null>(null);
  if (!givenBrain && !agentRef.current && place.signedIn) agentRef.current = new AgentBrain(scriptedBrain);
  const brain: CardSource = givenBrain ?? agentRef.current ?? scriptedBrain;
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [goal, setGoal] = useState<HelpGoalState | null>(request.goal ?? null);
  const [repairs, setRepairs] = useState<HelpRepairRecord[]>([]);
  const [clarify, setClarify] = useState<{ asked: string[]; standing: string[]; says: string[] }>({ asked: [], standing: [], says: [] });
  const [contact, setContact] = useState<string | null>(status?.contactName ?? null);
  const [engine, setEngine] = useState<EngineState | null>(null);
  const [lights, setLights] = useState<LightsReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [allowance, setAllowance] = useState<HelpAllowance | null>(null);
  const [frozen, setFrozen] = useState<FrozenCase | null>(null);
  const [delivery, setDelivery] = useState<'none' | 'sending' | 'sent' | 'waiting'>('none');
  /** Why it waits: Halley's server away, or out of room (a full disk). */
  const [waitWhy, setWaitWhy] = useState<'away' | 'full'>('away');
  /** What "Send it" did on the server: sent, folded into a known problem, kept as a note, … */
  const [sendResult, setSendResult] = useState<string | null>(null);
  const [showKnown, setShowKnown] = useState(false);
  /** The case went to the developer (Send it, or the short path): no more Send buttons. */
  const [told, setTold] = useState(false);
  const [typed, setTyped] = useState('');
  const [listening, setListening] = useState(false);
  const queue = useRef<Promise<void>>(Promise.resolve());
  /** Decision 28: the short undo after "That didn't work" (nothing leaves until it is over). */
  const [undo, setUndo] = useState<{ until: number; left: number } | null>(null);
  const [withdrawn, setWithdrawn] = useState(false);
  /** Decision 49: the one extra question, asked before anything is sent (only when the goal isn't known). */
  /** Decision 49's question is showing: on a card that opened for a failure, or alone before a stuck note is sent. */
  const [goalFirst, setGoalFirst] = useState<'open' | 'send' | false>(false);
  const goalFirstRef = useRef<(() => void) | null>(null);
  const pendingFile = useRef<CreateHelpCaseRequest | null>(null);
  const withdrawnRef = useRef(false);
  const holdRef = useRef<(() => void) | null>(null);
  const engineRef = useRef<EngineState | null>(null);
  engineRef.current = engine;
  const lightsRef = useRef<LightsReport | null>(null);
  lightsRef.current = lights;
  const frozenRef = useRef<FrozenCase | null>(null);
  frozenRef.current = frozen;
  const filedRef = useRef(false);
  const brainNotedRef = useRef<string | null>(null);
  const goalRef = useRef<HelpGoalState | null>(null);
  goalRef.current = goal;
  const cardLineRef = useRef<string | null>(null);

  const ctx = useMemo<HelpCtx | null>(
    () =>
      prepared
        ? // The engine reads the countdown too, so "What didn't work?" asked during it takes its answer
          // (decision 76: the answer goes with the report; nothing is sent early)
          { ...prepared.ctx, frozen, lights, allowance, developer: status?.developerName ?? prepared.ctx.developer, goal, repairs, clarify, contact: contact ?? status?.contactName ?? null, told, sendingIn: undo ? Math.max(1, undo.left) : null }
        : null,
    [prepared, frozen, lights, allowance, status, goal, repairs, clarify, contact, told, undo],
  );
  const ctxRef = useRef<HelpCtx | null>(null);
  ctxRef.current = ctx;

  // ---- carrying out the engine's effects, one after another ----

  /** The card the person is looking at now, as Joy will see it on the case. */
  const seenCard = useCallback(() => {
    const c = ctxRef.current;
    const st = engineRef.current;
    if (!c || !st) return undefined;
    const card = brain.card(st.cardId, { ...c, situation: st.situation });
    if (!card || card.special === 'thinking') return undefined;
    const cc = { ...c, situation: st.situation };
    return { id: st.cardId.slice(0, 80), line: card.line(cc).slice(0, 400), answers: answersOf(card, cc).slice(0, 8).map((a) => a.label.slice(0, 300)), at: Date.now() };
  }, [brain]);

  const caseBody = useCallback((sentByPerson: boolean): CreateHelpCaseRequest => {
    const c = ctxRef.current!;
    const st = engineRef.current!;
    const l = lightsRef.current;
    const agent = agentRef.current;
    const brainMode = agent ? (agent.mode === 'scripted' ? 'scripted' : agent.used ? 'agent' : undefined) : undefined;
    if (brainMode) brainNotedRef.current = brainMode;
    const card = seenCard();
    return {
      ...(brainMode ? { brain: brainMode } : {}),
      ...(card ? { card } : {}),
      code: c.code,
      moment: st.moment,
      source: c.source,
      situation: st.situation,
      ...(c.subject ? { subject: c.subject } : {}),
      ...(c.sessionId ? { sessionId: c.sessionId } : {}),
      ...(c.route ? { route: c.route } : {}),
      evidence: deviceEvidence(getRecorder(), frozenRef.current),
      answers: st.answers,
      ...(st.goal ? { goal: st.goal } : goalRef.current ? { goal: { words: HELP_GOALS[goalRef.current.goalId].title, confirmed: goalRef.current.confidence === 'confirmed' } } : {}),
      ...(l ? { lights: { at: l.at, sentence: l.sentence, lights: l.lights, failed: l.failed } } : {}),
      // A rehearsal: the practice switch was on (fix round 1: marked as practice everywhere)
      ...(status?.practice ? { practice: { state: status.practice.state, since: status.practice.since, until: status.practice.until } } : {}),
      sentByPerson,
    };
  }, [seenCard, status?.practice]);

  const deliver = useCallback(
    (kind: 'file' | 'enrich', code: string, body: CreateHelpCaseRequest | EnrichHelpCaseRequest) => {
      // Decision 49: the case waiting behind the one question takes its answer before it goes
      if (kind === 'file') pendingFile.current = body as CreateHelpCaseRequest;
      queue.current = queue.current.then(async () => {
        // Taken back during the undo: nothing leaves
        if (withdrawnRef.current) return;
        setDelivery('sending');
        try {
          if (kind === 'file') {
            await helpApi.fileCase(body as CreateHelpCaseRequest);
            // The replay's medium layers follow the core case
            void sendReplay(code, frozenRef.current);
          } else await helpApi.enrichCase(code, body as EnrichHelpCaseRequest);
          setDelivery('sent');
        } catch (err) {
          console.warn('[halley] help: Halley could not take this now; it waits on this device', err);
          setWaitWhy(err instanceof HelpApiError && err.status === 507 ? 'full' : 'away');
          // The phone itself was offline: say so, not "Halley wasn't answering" (fix round 1)
          const offline = typeof globalThis.navigator !== 'undefined' && globalThis.navigator.onLine === false;
          const label = kind === 'file' ? (offline ? 'Your phone was offline' : (HELP_SITUATIONS[(body as CreateHelpCaseRequest).situation as keyof typeof HELP_SITUATIONS]?.title ?? 'A report')) : 'More for a report';
          await addToTray(kind === 'file' ? { kind, code, at: Date.now(), label, body: body as CreateHelpCaseRequest } : { kind, code, at: Date.now(), label, body: body as EnrichHelpCaseRequest });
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

  /** Runs after everything already queued for the server (so a case is filed before it is added to). */
  const afterFiling = useCallback((fn: () => Promise<void>) => {
    queue.current = queue.current.then(() => (withdrawnRef.current ? undefined : fn())).catch((err) => console.warn('[halley] help: a step after filing did not work', err));
  }, []);
  const dispatchRef = useRef<(a: EngineAction) => void>(() => {});
  const brainNoted = brainNotedRef;

  /** Tells the case which brain wrote the cards (scripted: Help ran without its AI). */
  const noteBrain = useCallback(() => {
    const agent = agentRef.current;
    if (!agent || !filedRef.current || !ctxRef.current) return;
    const mode = agent.mode === 'scripted' ? 'scripted' : agent.used ? 'agent' : null;
    if (!mode || brainNoted.current === mode) return;
    brainNoted.current = mode;
    deliver('enrich', ctxRef.current.code, { brain: mode });
  }, [deliver]);

  /** The goal card: pinned on the sheet and kept on the case (so it resumes on any device). */
  const pinGoal = useCallback(
    (goalId: HelpGoalId, words: string, confidence: 'confirmed' | 'guessed') => {
      // Steps done in the last two minutes count (the person may be part way there already)
      const since = Date.now() - 2 * 60_000;
      const progress = goalProgress(goalId, getRecorder().snapshot().events, since);
      const state: HelpGoalState = {
        goalId,
        words,
        confidence,
        step: progress.next,
        steps: HELP_GOALS[goalId].steps.length,
        since,
        achievedAt: null,
        paused: false,
        sessionId: place.sessionId,
      };
      setGoal(state);
      goalRef.current = state;
      const code = ctxRef.current?.code;
      // Showing how files nothing; the goal goes with the case if one is filed later
      if (code && filedRef.current) afterFiling(() => helpApi.setGoal(code, state).then(() => undefined));
    },
    [afterFiling, place.sessionId],
  );

  /** A safe repair: on the server (with its probes there), or on this device and recorded. */
  const runRepair = useCallback(
    (repair: HelpRepairId) => {
      const c = ctxRef.current!;
      const at = new Date().toISOString();
      const show = (rec: HelpRepairRecord) => setRepairs((prev) => [...prev.filter((r) => !(r.repair === rec.repair && r.outcome === 'running')), rec]);
      show({ repair, at, where: HELP_DEVICE_REPAIRS.includes(repair) ? 'device' : 'server', outcome: 'running', before: null, after: null, note: null, reportQuietly: false });
      const done = (rec: HelpRepairRecord) => {
        show(rec);
        if (engineRef.current?.cardId === 'repair.running') dispatchRef.current({ type: 'goto', id: 'repair.result' });
      };
      const failed = (err: unknown) => {
        console.warn('[halley] help: the repair did not run', err);
        done({ repair, at, where: 'server', outcome: 'not_fixed', before: null, after: null, note: 'repair_failed', reportQuietly: false });
      };
      if (repair === 'retry_save') {
        afterFiling(async () => {
          const before: HelpProbe = { state: 'down', code: 'save_failed', ms: 0 };
          let device: { outcome: HelpRepairRecord['outcome']; before: HelpProbe; after: HelpProbe | null; note: string | null };
          if (globalThis.navigator?.onLine === false) device = { outcome: 'skipped_upstream', before, after: null, note: 'offline' };
          else {
            const t0 = Date.now();
            try {
              await request.retry?.();
              device = { outcome: 'fixed', before, after: { state: 'ok', code: 'saved', ms: Date.now() - t0 }, note: null };
            } catch (err) {
              console.warn('[halley] help: saving again did not work', err);
              device = { outcome: 'not_fixed', before, after: { state: 'down', code: 'save_failed', ms: Date.now() - t0 }, note: null };
            }
          }
          const rec = await helpApi.repair(c.code, repair, { device }).catch((err) => {
            console.warn('[halley] help: the repair could not be recorded yet', err);
            return { repair, at, where: 'device' as const, ...device, reportQuietly: device.outcome === 'fixed' };
          });
          done(rec);
        });
        return;
      }
      if (repair === 'clear_cache') {
        afterFiling(async () => {
          const t0 = Date.now();
          const evidence = deviceEvidence(getRecorder(), frozenRef.current);
          // The case's device evidence first: to the server, or kept on this device
          const result = await clearAfterSaving(
            async () => {
              await helpApi.enrichCase(c.code, { events: [...(evidence.frozenCase?.events ?? []), ...(evidence.snapshot?.events ?? [])].slice(-5000) });
            },
            () => void addToTray({ kind: 'enrich', code: c.code, at: Date.now(), label: 'Notes from this phone', body: { events: (evidence.snapshot?.events ?? []).slice(-5000) } }),
          );
          const device = { outcome: 'fixed' as const, before: { state: 'unknown' as const, code: 'stale_copy', ms: 0 }, after: { state: 'ok' as const, code: result.saved === 'server' ? 'cleared' : 'cleared_offline', ms: Date.now() - t0 }, note: 'reload_to_check' };
          const rec = await helpApi.repair(c.code, repair, { device }).catch((err) => {
            console.warn('[halley] help: the repair could not be recorded yet', err);
            return { repair, at, where: 'device' as const, ...device, reportQuietly: true };
          });
          done(rec);
        });
        return;
      }
      afterFiling(async () => {
        try {
          let rec = await helpApi.repair(c.code, repair, { confirmed: true, ...(c.sessionId ? { sessionId: c.sessionId } : {}) });
          const started = Date.now();
          while (rec.outcome === 'running' && Date.now() - started < REPAIR_WAIT_MS) {
            await new Promise((r) => setTimeout(r, REPAIR_POLL_MS));
            const list = await helpApi.repairs(c.code);
            rec = list.filter((r) => r.repair === repair).at(-1) ?? rec;
          }
          done(rec);
        } catch (err) {
          failed(err);
        }
      });
    },
    [afterFiling, request],
  );

  const run = useCallback(
    (effects: EngineEffect[]) => {
      const c = ctxRef.current!;
      for (const e of effects) {
        // Decision 49 on the stuck path too (fix round 4): before a stuck moment is sent, the one
        // question, unless Help already knows the goal; what is sent waits behind it and takes its answer
        const sending = (e.type === 'file' || e.type === 'enrich') && e.sentByPerson === true;
        const es = engineRef.current;
        if (sending && !goalFirstRef.current && es?.moment === 'stuck' && !es.goal?.words && !goalRef.current) {
          let answered: () => void = () => {};
          const asked = new Promise<void>((resolve) => (answered = resolve));
          goalFirstRef.current = () => {
            goalFirstRef.current = null;
            setGoalFirst(false);
            answered();
          };
          queue.current = queue.current.then(() => asked);
          setGoalFirst('send');
        }
        if (e.type === 'file') {
          filedRef.current = true;
          noteSitting(c.code);
          deliver('file', c.code, caseBody(e.sentByPerson));
          noteBrain();
          const g = goalRef.current;
          if (g) afterFiling(() => helpApi.setGoal(c.code, g).then(() => undefined));
        } else if (e.type === 'enrich') {
          const { type: _t, ...rest } = e;
          const card = seenCard();
          deliver('enrich', c.code, { ...rest, ...(card ? { card } : {}) });
        } else if (e.type === 'use_case') {
          void getRecorder()
            .getFrozenCase(e.code)
            .then((fc) => {
              if (!fc) return;
              setFrozen(fc);
              if (filedRef.current) deliver('enrich', c.code, { events: fc.events.slice(-2000) });
            });
        } else if (e.type === 'goal') {
          pinGoal(e.goalId, e.words, e.confidence);
        } else if (e.type === 'repair') {
          runRepair(e.repair);
        } else if (e.type === 'clarify') {
          setClarify((prev) => {
            const keeps = e.keeps.length > 0 ? e.keeps : prev.standing;
            const standing = prev.standing.length > 0 && keeps.length > 0 ? keeps.filter((k) => prev.standing.includes(k)) : keeps;
            return { asked: [...prev.asked, e.q], standing: standing.length > 0 ? standing : prev.standing, says: [...prev.says, e.says] };
          });
        } else if (e.type === 'ask_agent') {
          const agent = agentRef.current;
          const st = engineRef.current;
          if (!agent) {
            dispatchRef.current({ type: 'goto', id: e.fallback });
            continue;
          }
          void agent.next(c.code, ctxRef.current!, st, getRecorder().snapshot().events, e.from).then((id) => {
            if (engineRef.current?.cardId !== 'thinking') return;
            dispatchRef.current({ type: 'goto', id: id ?? e.fallback });
            noteBrain();
          });
        } else if (e.type === 'act') {
          void special(e).catch((err) => console.warn('[halley] help: that action did not work', err));
        } else if (e.type === 'close') {
          onClose();
        }
      }
    },
    // special is stable enough: it reads everything through refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [act, caseBody, deliver, onClose, pinGoal, runRepair, noteBrain, seenCard],
  );

  /** The support actions (on top of the slice-2 ones in `act`). */
  const special = async (e: Extract<EngineEffect, { type: 'act' }>) => {
    const c = ctxRef.current!;
    const g = goalRef.current;
    switch (e.act) {
      case 'ask_person':
        afterFiling(async () => {
          const r = await helpApi.askPerson(c.code);
          setContact(r.named ? r.name : null);
        });
        return;
      case 'point': {
        const goalId = e.goalId ?? g?.goalId;
        if (!goalId) return;
        const quiet = engineRef.current?.quiet || engineRef.current?.filing === 'none';
        alongside.point(goalId, g?.goalId === goalId ? g.words : HELP_GOALS[goalId].title.toLowerCase(), quiet ? null : c.code, { showMe: Boolean(engineRef.current?.quiet), step: g?.goalId === goalId ? g.step : 0, since: g?.since });
        return;
      }
      case 'prepare_request': {
        if (!e.prepare) return;
        prepareRequest(c.sessionId, e.prepare);
        // Open the draft when the person isn't in it; the person reads it and presses Send
        if (c.sessionId && c.screen !== 'editor') navigator()?.openDraft(c.sessionId);
        alongside.point('ask_assistant', 'ask the assistant for a change', filedRef.current ? c.code : null, { step: 1 });
        return;
      }
      case 'myself':
        alongside.myself({ goal: g, code: filedRef.current ? c.code : null, note: cardLineRef.current ?? 'Carry on where you were.' });
        return;
      case 'show_control':
        if (c.disabled) alongside.myself({ goal: null, code: null, note: c.disabled.line, target: DISABLED_SHOW[c.disabled.helpId] ?? c.disabled.helpId });
        return;
      case 'not_now':
        if (g) alongside.pauseGoal(c.code, g);
        return;
      case 'watch_now':
        afterFiling(() => alongside.watch(c.code));
        return;
      case 'watch_later':
        afterFiling(() => helpApi.watch(c.code, 'later').then(() => undefined));
        return;
      case 'rescue_put_back': {
        const r = c.rescue;
        if (!r) return;
        if (r.key === 'composer-input') {
          prepareRequest(c.sessionId, r.text);
          if (c.sessionId && c.screen !== 'editor') navigator()?.openDraft(c.sessionId);
        } else putBack(r.key, r.text);
        forgetRescued(r.key);
        return;
      }
      case 'rescue_copy':
        if (c.rescue) await navigator_clipboard(c.rescue.text);
        return;
      default:
        await act(e.act);
    }
  };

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
  dispatchRef.current = dispatch;

  // ---- the undo (decision 28) ----

  useEffect(() => {
    if (!undo) return;
    const t = setInterval(() => setUndo((u) => (u ? { ...u, left: Math.max(0, Math.ceil((u.until - Date.now()) / 1000)) } : u)), 500);
    return () => clearInterval(t);
  }, [undo !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  /** "Undo": nothing is filed or sent; Halley keeps only a quiet note that it happened. */
  const takeBack = useCallback(() => {
    withdrawnRef.current = true;
    holdRef.current?.();
    setUndo(null);
    setWithdrawn(true);
    const c = ctxRef.current;
    void helpApi
      .note({ kind: 'withdrawn', ...(c?.route ? { route: c.route } : {}), ...(c && UNDO_PILL_BY_SITUATION[c.situation] ? { helpId: UNDO_PILL_BY_SITUATION[c.situation] } : {}) })
      .catch((err) => console.warn('[halley] help: the quiet note could not be filed', err));
  }, []);

  // ---- the lights ----

  const checkLights = useCallback(async () => {
    setChecking(true);
    try {
      const recorder = getRecorder();
      const report = await runLights({ sessionId: place.sessionId, deviceClass: () => deviceFactsFromUserAgent(globalThis.navigator.userAgent, globalThis.navigator.maxTouchPoints ?? 0).deviceClass, events: () => recorder.snapshot().events, recorderStatus: () => recorder.status(), failed: () => failedFromCase(frozenRef.current ?? request.frozen ?? null) ?? failedFromSituation(request.situation ?? engineRef.current?.situation, recorder.status().state === 'off', Date.now()), fromFailure: () => Boolean(frozenRef.current ?? request.frozen) || request.source === 'error_card' || request.source === 'mini_button', situation: () => engineRef.current?.situation ?? request.situation });
      setLights(report);
      if (filedRef.current && ctxRef.current) deliver('enrich', ctxRef.current.code, { lights: { at: report.at, sentence: report.sentence, lights: report.lights, failed: report.failed } });
      return report;
    } finally {
      setChecking(false);
    }
  }, [deliver, place.sessionId]);

  // ---- "Send it": the person confirmed what will be sent; it goes where it belongs ----
  const sentOnce = useRef(false);
  useEffect(() => {
    if (!engine?.sent || sentOnce.current || !ctxRef.current) return;
    sentOnce.current = true;
    setTold(true);
    const code = ctxRef.current.code;
    afterFiling(async () => {
      try {
        const r = await helpApi.send(code);
        setSendResult(r.result);
      } catch (err) {
        // The case is filed with "sent by the person"; Halley sends it on its own when it can
        console.warn('[halley] help: sending to the developer waits for Halley', err);
      }
    });
  }, [engine?.sent, afterFiling]);

  // The short path says "I've told the developer": a known problem goes on at once (not confirmed by the person)
  const toldOnce = useRef(false);
  useEffect(() => {
    if (toldOnce.current || !ctxRef.current || (engine?.cardId !== 'short' && engine?.cardId !== 'known')) return;
    toldOnce.current = true;
    setTold(true);
    const code = ctxRef.current.code;
    afterFiling(async () => {
      try {
        const r = await helpApi.send(code, { confirmed: false });
        setSendResult(r.result);
      } catch (err) {
        console.warn('[halley] help: telling the developer waits for Halley', err);
      }
    });
  }, [engine?.cardId, afterFiling]);

  // ---- opening ----

  useEffect(() => {
    let cancelled = false;
    void prepare(request, place, status, alongside)
      .then(async (p) => {
        // When Help is genuinely unsure, the agent writes the first card (or the scripted brain does)
        const agent = agentRef.current;
        if (agent && agentStarts(p.ctx)) await agent.next(p.ctx.code, p.ctx, null, getRecorder().snapshot().events, 'start', 4_000);
        return p;
      })
      .then((p) => {
        if (cancelled) return;
        setPrepared(p);
        setFrozen(p.frozen);
        frozenRef.current = p.frozen;
        ctxRef.current = { ...p.ctx, goal: goalRef.current };
        const r = startEngine(brain, ctxRef.current);
        let state = r.state;
        // Back from "Try it while I watch": straight to what will be sent
        if (request.startAt && brain.card(request.startAt, ctxRef.current)) state = step(brain, ctxRef.current, state, { type: 'goto', id: request.startAt }).state;
        engineRef.current = state;
        setEngine(state);
        // Decision 49: when Help can't tell the goal, the one extra question comes first, before anything
        // is sent (so the first report is complete); the undo starts once it is answered
        const startUndo = () => {
          if (request.source !== 'mini_button') return;
          const wait = undoMs();
          let release: () => void = () => {};
          const held = new Promise<void>((resolve) => (release = resolve));
          const runOut = () => {
            clearTimeout(timer);
            forget();
            holdRef.current = null;
            setUndo(null);
            release();
          };
          const timer = setTimeout(runOut, wait);
          const forget = trackUndo(runOut);
          holdRef.current = () => {
            clearTimeout(timer);
            forget();
            holdRef.current = null;
            release();
          };
          queue.current = queue.current.then(() => held);
          setUndo({ until: Date.now() + wait, left: Math.ceil(wait / 1000) });
        };
        if (filesOnOpen(ctxRef.current) && !goalKnownAtOpen({ goal: request.goal ?? null, situation: ctxRef.current.situation }, p.frozen, goalRef.current)) {
          let answered: () => void = () => {};
          const asked = new Promise<void>((resolve) => (answered = resolve));
          goalFirstRef.current = () => {
            goalFirstRef.current = null;
            setGoalFirst(false);
            startUndo();
            answered();
          };
          queue.current = queue.current.then(() => asked);
          setGoalFirst('open');
        } else startUndo();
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

  // Where Help is (so if Help itself fails, the case can say "help failed at step X")
  useEffect(() => {
    setHelpStep(engine ? { id: engine.cardId, code: ctxRef.current?.code ?? null, filed: filedRef.current } : null);
  }, [engine]);
  useEffect(() => () => setHelpStep(null), []);
  const tray = useTray();

  const card = ctx && engine ? currentCard(brain, ctx, engine) : null;
  // While the undo counts down nothing says it went (fix round 3)
  const cardCtx = ctx && engine ? { ...ctx, situation: engine.situation, sendingIn: undo ? Math.max(1, undo.left) : null, askingFirst: Boolean(goalFirst) } : null;
  const allAnswers = card && cardCtx ? answersOf(card, cardCtx) : [];
  // One way to a person per card: while the waiting box offers "Email … now", no "Ask … now" link too (fix round 5)
  const footerAnswers = allAnswers.filter((a) => a.footer && !(a.id === ASK_PERSON_ID && (delivery === 'waiting' || tray.length > 0)));
  const answers = allAnswers.filter((a) => !a.footer);
  const footer: CardFooter = card && cardCtx && engine ? footerOf(card, cardCtx, engine) : { send: null, sent: false, quiet: false };
  const wrong = cardCtx && engine ? somethingWrong(cardCtx, engine) : false;
  const cardLine = card && cardCtx ? card.line(cardCtx) : null;
  cardLineRef.current = cardLine;

  // Replay A: the person's own words read back on the card ("So: … Right?") get a frame of their own
  useEffect(() => {
    if (engine?.reflect) captureReplayFrame('help');
  }, [engine?.reflect]);

  // Replay B: the Help card on screen is part of what the person saw
  useEffect(() => {
    if (card) setReplayState({ help: { card: card.id.slice(0, 80), rhythm: card.rhythm, line: cardLine } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card?.id, cardLine]);
  // When Help closes: the screen no longer shows a card, and the replay of this Help goes with the case
  useEffect(
    () => () => {
      setReplayState({ help: null });
      const c = ctxRef.current;
      if (c && filedRef.current) void queue.current.then(() => (withdrawnRef.current ? undefined : sendReplay(c.code, frozenRef.current)));
    },
    [],
  );

  // What the person thinks happened, beside what the evidence shows, once clarifying is over
  useEffect(() => {
    if (!engine || engine.cardId !== 'send' || clarify.asked.length === 0 || !cardCtx) return;
    deliver('enrich', cardCtx.code, { clarify: clarifySummary(cardCtx, frozen?.events ?? getRecorder().snapshot().events) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine?.cardId === 'send', clarify.asked.length]);
  const now = () => Date.now();
  const phase = card ? RHYTHM_PHASE[card.rhythm] : 'gathering';
  // Any card about a failure, chosen ("Publish → it stopped") or detected, never says "everything is
  // fine", and the sentence doesn't repeat a headline that already names the failure (fix round 5)
  const shownLights =
    lights && engine
      ? {
          ...lights,
          sentence: lightsSentence({
            ...lights,
            fromFailure: Boolean(frozen ?? request.frozen) || request.source === 'error_card' || request.source === 'mini_button' || engine.moment === 'broken' || engine.moment === 'most_broken',
            situation: engine.situation,
            headlineNamesIt: engine.situation !== 'general',
          }),
        }
      : lights;
  // One look in every layer, with an honest status line when Help runs without its AI
  const simple = simpleModeLine({ aiAway: Boolean(agentRef.current?.aiAway), assistantDown: ['down', 'no_answer'].includes(lights?.byLens.assistant?.state ?? ''), helpCapped: Boolean(allowance?.help.capped), practiceAi: status?.practice?.state === 'ai_529', sent: sendResult === 'sent' || sendResult === 'folded' || sendResult === 'already', contact: cardCtx?.contact ?? null, developer: cardCtx?.developer ?? 'the developer' });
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

  // Decision 49's one question. On the stuck path it stands alone before anything is sent (fix round 5:
  // it sat above "Noted" and a ticket saying "Received"); on a failure card it sits above the card
  const goalQuestion = (
    <div data-testid="help-goal-first" className="mb-3 rounded-2xl border bg-white p-3" style={{ borderColor: C.border }}>
      <p className="text-base font-medium">One thing first, so the report is complete: what were you hoping to do?</p>
      <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {HELP_GOAL_IDS.map((g) => (
          <button key={g} type="button" data-testid={`help-goal-first-${g}`} className="min-h-11 rounded-xl border bg-white px-3 text-left text-sm font-medium" style={{ borderColor: C.border }} onClick={() => {
            pinGoal(g, HELP_GOALS[g].title, 'confirmed');
            if (pendingFile.current && !pendingFile.current.goal) pendingFile.current.goal = { words: HELP_GOALS[g].title, confirmed: true };
            goalFirstRef.current?.();
          }}>
            {HELP_GOALS[g].title}
          </button>
        ))}
        <button type="button" data-testid="help-goal-first-skip" className="min-h-11 rounded-xl px-3 text-left text-sm underline underline-offset-4" style={{ color: C.soft }} onClick={() => goalFirstRef.current?.()}>
          I'm not sure
        </button>
      </div>
    </div>
  );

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
          {/* Decision 40: a status line, where the problem is (not a count of cards) */}
          {/* Wraps rather than cut off on a phone (fix round 3) */}
          <p data-testid="help-status" role="status" aria-live="polite" className="line-clamp-2 min-w-0 flex-1 text-sm leading-tight" style={{ color: C.soft }}>
            {engine
              ? statusLine(phase, engine.situation, goal, {
                  told: told && !goalFirst,
                  asking: Boolean(goalFirst),
                  ended: Boolean(card && cardCtx && isEnding(card, cardCtx)),
                  sendingIn: undo ? Math.max(1, undo.left) : null,
                  withdrawn,
                  developer: ctx?.developer ?? status?.developerName ?? 'the developer',
                  kept: engine.moment === 'stuck',
                  asked: engine.cardId === 'asked' ? (cardCtx?.contact ? `On ${cardCtx.contact}'s Help board` : 'On the Help board') : null,
                })
              : ''}
          </p>
          <button type="button" aria-label="Close Help" data-testid="help-close" onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/70">
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 pb-5 pt-3">
          {withdrawn ? (
            <div data-testid="help-withdrawn" className="halley-help-card">
              <p className="text-xl font-semibold leading-snug">Canceled. Nothing was sent.</p>
              <p className="mt-1 text-base" style={{ color: C.soft }}>
                Only an anonymous usage note was recorded.
              </p>
              <div className="mt-5">
                <BigButton testId="help-withdrawn-done" icon="check" onClick={onClose}>
                  Done
                </BigButton>
              </div>
            </div>
          ) : goalFirst === 'send' ? (
            <div className="halley-help-card" data-testid="help-card" data-card="goal_first">
              {goalQuestion}
            </div>
          ) : !card || !cardCtx || !engine ? (
            <p className="py-8 text-base" style={{ color: C.soft }}>
              One moment…
            </p>
          ) : (
            <div key={engine.cardId} className="halley-help-card" data-testid="help-card" data-card={engine.cardId} data-brain={engine.cardId.startsWith('ai.') ? 'agent' : 'scripted'}>
              {goalFirst === 'open' && goalQuestion}
              {undo && (
                <div data-testid="help-undo" role="status" className="mb-3 flex items-center justify-between gap-3 rounded-2xl border bg-white px-3 py-2 text-sm" style={{ borderColor: C.border }}>
                  <span>Sending to {cardCtx.developer} in {Math.max(1, undo.left)} s. Tapped it by mistake?</span>
                  <button type="button" data-testid="help-undo-button" onClick={takeBack} className="min-h-10 shrink-0 rounded-xl border px-3 font-semibold" style={{ borderColor: C.accent, color: C.accent }}>
                    Undo
                  </button>
                </div>
              )}
              {/* Not on a card that just opened for a failure: the dot on the tab carries it (fix round 4) */}
              {(status?.news ?? 0) > 0 && engine.history.length === 0 && !(ctx && filesOnOpen(ctx)) && (
                // Fix round 3: news is a dot on the tab, and said here in words, with the way to it
                <p data-testid="help-sheet-news" className="mb-3 flex items-center justify-between gap-3 rounded-2xl border bg-white px-3 py-2 text-sm" style={{ borderColor: C.border }}>
                  <span>Something new in My help.</span>
                  <button type="button" data-testid="help-news" className="min-h-10 shrink-0 font-semibold underline underline-offset-4" style={{ color: C.accent }} onClick={() => {
                    onClose();
                    navigator()?.openMyHelp();
                  }}>
                    Open My help
                  </button>
                </p>
              )}
              {simple && (
                <p data-testid="help-status-line" className="mb-3 rounded-2xl px-3 py-2 text-sm" style={{ background: C.accentSoft, color: C.ink }}>
                  {simple}
                </p>
              )}
              {/* The goal strip parks while a failure card or an ending card shows (fix round 4); it comes back after */}
              {/* Fix round 5: a card about a failure the person chose ("it stopped") parks it too */}
              {goal && !isEnding(card, cardCtx) && !(filesOnOpen(cardCtx) && engine.history.length === 0) && !(engine.moment !== 'stuck' && engine.moment !== 'idea' && phase === 'understanding') && (
                <div data-testid="help-goal-card" className="mb-3 flex items-center justify-between gap-3 rounded-2xl border bg-white px-3 py-2" style={{ borderColor: C.border }}>
                  <span className="flex min-w-0 items-center gap-2 text-sm font-semibold" style={{ color: C.accent }}>
                    {goal.achievedAt && <Check className="h-4 w-4 shrink-0" />}
                    <span className="truncate">{goalCardLine(goal)}</span>
                  </span>
                  {!goal.achievedAt && (
                    <button type="button" data-testid="help-goal-not-now" className="shrink-0 text-sm underline underline-offset-4" style={{ color: C.soft }} onClick={() => {
                      alongside.pauseGoal(cardCtx.code, goal);
                      onClose();
                    }}>
                      Not now
                    </button>
                  )}
                </div>
              )}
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
                  <LightsView lights={shownLights} checking={checking} onCheckAgain={() => void checkLights()} />
                </div>
              )}
              {card.rhythm === 'found' && card.special !== 'disabled' && <OwnReplay code={cardCtx.code} frozen={frozen} onOpenFull={filedRef.current && navigator()?.openCase ? () => {
                navigator()?.openCase?.(cardCtx.code);
                onClose();
              } : null} />}
              {card.special === 'disabled' && cardCtx.disabled?.doc && (
                <p className="mt-2 text-sm" style={{ color: C.soft }}>
                  From the help page “{cardCtx.disabled.doc.title}”.
                </p>
              )}
              {card.special === 'thinking' && (
                <p data-testid="help-thinking" className="mt-3 text-base" style={{ color: C.soft }}>
                  Looking at what Halley saw…
                </p>
              )}
              {card.special === 'rescue' && cardCtx.rescue && (
                <p data-testid="help-rescued" className="mt-3 whitespace-pre-wrap rounded-2xl border bg-white p-3 text-base" style={{ borderColor: C.border }}>
                  {cardCtx.rescue.text.slice(0, 600)}
                </p>
              )}
              {card.special === 'repair' && <RepairProof repairs={cardCtx.repairs} />}
              {card.special === 'send' && (
                <Receipt
                  code={cardCtx.code}
                  developer={cardCtx.developer}
                  sent={cardCtx.told}
                  fallback={sendLines(cardCtx, engine, known.map((k) => k.text))}
                  load={() => new Promise((resolve, reject) => afterFiling(async () => helpApi.receipt(cardCtx.code).then(resolve, reject)))}
                />
              )}
              {card.special === 'sent' && <Ticket code={cardCtx.code} delivery={delivery} waitWhy={waitWhy} developer={cardCtx.developer} sent={sendResult} />}

              {engine.reflect ? (
                <div data-testid="help-reflect" className="mt-5 rounded-2xl border bg-white p-4" style={{ borderColor: C.border }}>
                  {/* Her own words come back, never a category in their place (fix round 3); the category is said quietly under them */}
                  <p className="text-lg font-semibold" data-testid="help-reflect-line">
                    Use “{tidyTyped(engine.reflect.text)}” as your answer?
                  </p>
                  {engine.reflect.answer && (
                    <p className="mt-1 text-sm" style={{ color: C.soft }} data-testid="help-reflect-means">
                      I'll look at it as: {engine.reflect.answer.label.replace(/\.$/, '').toLowerCase()}.
                    </p>
                  )}
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <BigButton onClick={() => dispatch({ type: 'reflect_yes', at: now() })} icon="check">
                      Yes
                    </BigButton>
                    <BigButton onClick={() => dispatch({ type: 'reflect_no' })} icon="pencil" quiet>
                      No, change it
                    </BigButton>
                  </div>
                </div>
              ) : (
                <>
                  <div className={`mt-5 grid gap-2.5 ${card.special === 'areas' || card.special === 'goals' ? 'grid-cols-2' : card.special === 'thumbs' ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-1'}`}>
                    {mainAnswers.map((a) =>
                      a.thumb ? (
                        <button
                          key={a.id}
                          type="button"
                          data-testid={`help-answer-${a.id}`}
                          onClick={() => dispatch({ type: 'answer', answerId: a.id, at: now() })}
                          className={`flex min-h-14 w-full gap-3 rounded-2xl border bg-white p-2.5 text-left text-base font-medium hover:brightness-[0.98] ${card.special === 'goals' ? 'flex-col items-start' : 'items-center sm:flex-col sm:items-start'}`}
                          style={{ borderColor: a.label === 'Yes' ? C.accent : C.border, color: C.ink }}
                        >
                          <Thumb area={a.thumb} />
                          <span>{a.label}</span>
                        </button>
                      ) : (
                        <BigButton key={a.id} testId={`help-answer-${a.id}`} icon={a.icon} tall={card.special === 'areas'} quiet={a.id === 'something_else' ? false : undefined} onClick={() => dispatch({ type: 'answer', answerId: a.id, at: now() })}>
                          {a.label}
                        </BigButton>
                      ),
                    )}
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

              {footer.send === 'pair' && (
                <div className="mt-5 grid grid-cols-2 gap-2 border-t pt-3" style={{ borderColor: C.border }}>
                  <button type="button" data-testid="help-send-now" className="min-h-12 rounded-2xl px-3 text-base font-semibold text-white" style={{ background: C.accent }} onClick={() => dispatch({ type: 'send_now', at: now() })}>
                    Send it
                  </button>
                  <button type="button" data-testid="help-tell-more" className="min-h-12 rounded-2xl border bg-white px-3 text-base font-medium" style={{ borderColor: C.border }} onClick={() => dispatch({ type: 'tell_more', at: now() })}>
                    Walk me through it
                  </button>
                </div>
              )}
              {footer.sent && (
                <p data-testid="help-sent-note" className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" style={{ color: C.soft }}>
                  {goalFirst ? (
                    <span data-testid="help-sending-in" className="font-semibold" style={{ color: C.accent }}>
                      Not sent yet: one question first
                    </span>
                  ) : undo ? null : (
                    <span className="flex items-center gap-1 font-semibold" style={{ color: C.accent }}>
                      <Check className="h-4 w-4" /> Sent to {cardCtx.developer}
                    </span>
                  )}
                  {engine.cardId !== 'send' && (
                    <button type="button" data-testid="help-tell-dev-more" className="min-h-10 underline underline-offset-4" onClick={() => dispatch({ type: 'goto', id: 'send' })}>
                      {goalFirst || undo ? "See what I'll send" : 'See what I sent'}
                    </button>
                  )}
                </p>
              )}
              {(footer.quiet || footer.send === 'one') && (
                <div data-testid="help-footer" className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-sm ${footer.send === 'pair' || footer.sent ? 'mt-2' : 'mt-4 border-t pt-2'}`} style={{ borderColor: C.border }}>
                  {footer.send === 'one' && (
                    <button type="button" data-testid="help-send-now" className="min-h-10 font-semibold underline underline-offset-4" style={{ color: C.accent }} onClick={() => dispatch({ type: 'send_now', at: now() })}>
                      Send it
                    </button>
                  )}
                  {footer.quiet &&
                    footerAnswers.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        data-testid={`help-answer-${a.id}`}
                        className="min-h-10 font-medium underline underline-offset-4"
                        style={{ color: a.id === ASK_PERSON_ID ? C.accent : C.soft }}
                        onClick={() => dispatch({ type: 'answer', answerId: a.id, at: now() })}
                      >
                        {a.label}
                      </button>
                    ))}
                  {footer.quiet && (
                    <button type="button" data-testid="help-known-toggle" aria-expanded={showKnown} className="min-h-10 font-medium underline underline-offset-4" style={{ color: C.soft }} onClick={() => setShowKnown((v) => !v)}>
                      {showKnown ? 'Less' : 'What I know so far'}
                    </button>
                  )}
                </div>
              )}
              {cardCtx.signedIn && !wrong && card.special !== 'disabled' && (engine.history.length === 0 || engine.cardId === 'hoping' || engine.cardId === 'goal_guess' || engine.cardId === 'goal_grid') && engine.cardId !== 'show_me' && (
                <button type="button" data-testid="help-show-me-how" className="mt-1 min-h-10 text-sm font-medium underline underline-offset-4" style={{ color: C.soft }} onClick={() => dispatch({ type: 'goto', id: 'show_me' })}>
                  Show me how to do something
                </button>
              )}
              {showKnown && footer.quiet && (
                <div className="mt-2 rounded-2xl border bg-white/70 p-3" style={{ borderColor: C.border }}>
                  <ul data-testid="help-known" className="flex flex-col gap-1.5">
                    {known.map((k) => (
                      <li key={k.id} className="flex items-start justify-between gap-3 text-sm">
                        <span>{k.text}</span>
                        <button type="button" className="shrink-0 underline underline-offset-2" style={{ color: C.soft }} onClick={() => dispatch({ type: 'correct', fact: k.id, label: `Not right: ${k.text}`, at: now() })}>
                          Not right
                        </button>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-sm" style={{ color: C.soft }}>
                    Your code: <span className="font-mono font-semibold" style={{ color: C.ink }}>{cardCtx.code}</span>
                  </p>
                </div>
              )}
              {(delivery === 'waiting' || tray.length > 0) && (
                <TellSomeone code={cardCtx.code} at={prepared?.ctx.frozen?.createdAt ?? openedAt.current} verdict={delivery === 'waiting' && waitWhy === 'away' ? 'halley_not_answering' : 'halley_answering'} situation={engine.situation} doing={engine.goal?.words ?? null} />
              )}
              {/* The code: on the receipt, in My help and behind "What I know so far"; read by tests and screen readers here */}
              <p className={delivery === 'waiting' ? 'mt-3 text-sm' : 'sr-only'} style={{ color: C.soft }}>
                Your code: <span data-testid="help-sheet-code" className="font-mono font-semibold" style={{ color: C.ink }}>{cardCtx.code}</span>
                {delivery === 'waiting' && <span data-testid="help-waiting"> · {waitingWords(waitWhy)}</span>}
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

/** What the device knows, shown while the receipt loads (or when Halley can't be reached). */
function sendLines(ctx: HelpCtx, engine: EngineState, known: string[]): string[] {
  const situation = SITUATIONS[engine.situation];
  const lines = [
    `What it's about: ${HELP_SITUATIONS[situation.id].title}.`,
    ...(engine.goal?.words ? [`What you wanted: ${engine.goal.words}.`] : []),
    ...engine.answers.filter((a) => a.answer !== 'not_sure' && a.answer !== MYSELF_ID).map((a) => `You said: ${a.typed ?? a.label}.`),
    ...ctx.repairs.filter((r) => r.outcome !== 'running').map((r) => `Already tried: ${repairLine(r)}`),
    ...known.filter((k) => !k.startsWith('You wanted') && !k.startsWith('It looks like')),
  ];
  return lines.slice(0, 12);
}

/** Actions and situations whose goal Help knows without asking (decision 49: then the question is skipped). */
const GOAL_OF_ACTION: Array<[RegExp, HelpGoalId]> = [
  [/^publish\./, 'publish'],
  [/^(image\.|change\.|draft\.(sync|save))/, 'change_words'],
  [/^assistant\./, 'ask_assistant'],
  [/^page\.create/, 'add_page'],
  [/^draft\.(create|wake|duplicate)/, 'start_draft'],
];
const GOAL_OF_SITUATION: Record<string, HelpGoalId> = { publish_failed: 'publish', upload_failed: 'change_words', save_failed: 'change_words', assistant_not_answering: 'ask_assistant', new_page_failed: 'add_page', draft_wont_open: 'start_draft', allowance_used: 'ask_assistant' };

/** Halley itself didn't answer or let them in: the goal is to reach Halley, and nothing more is asked. */
const REACHING_HALLEY = new Set(['server_unreachable', 'signed_out', 'cannot_sign_in', 'connection_dropped', 'slow']);

export function goalKnownAtOpen(request: Pick<HelpOpenRequest, 'goal' | 'situation'>, frozen: FrozenCase | null, pinned: HelpGoalState | null): boolean {
  if (request.goal || pinned) return true;
  if (request.situation && (GOAL_OF_SITUATION[request.situation] || REACHING_HALLEY.has(request.situation))) return true;
  const action = frozen?.trigger.action ?? '';
  return GOAL_OF_ACTION.some(([re]) => re.test(action));
}

/** Why a step waits on the device, in plain words. */
export function waitingWords(why: 'away' | 'full'): string {
  return why === 'full' ? "Halley's server is out of room just now. This waits on your phone and goes when it can." : "Halley's server didn't answer. I'll send this when it's back.";
}

function Ticket({ code, delivery, waitWhy, developer, sent }: { code: string; delivery: 'none' | 'sending' | 'sent' | 'waiting'; waitWhy: 'away' | 'full'; developer: string; sent: string | null }) {
  return (
    // Decision 41: the ticket stub, Help's signature, with the code
    <TicketStub
      code={code}
      testId="help-ticket"
      codeTestId="help-ticket-code"
      caption={
        delivery === 'waiting'
          ? waitingWords(waitWhy)
          : delivery === 'sending'
            ? 'Sending…'
            : sent === 'stuck_note'
              ? // The card above already says it stays in Halley (fix round 8: said once)
                null
              : sent === 'sent' || sent === 'folded' || sent === 'already'
                ? `Sent to ${developer}. You'll see it move in My help.`
                : sent === 'held'
                  ? `Kept safe in Halley for ${developer}.`
                  : 'Received.'
      }
    />
  );
}

async function navigator_clipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard) await navigator.clipboard.writeText(text);
}

function navigator_language(): string {
  return typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-GB';
}

/** A repair's proof: what the check said before and after, with timings. */
function RepairProof({ repairs }: { repairs: HelpRepairRecord[] }) {
  const r = repairs.at(-1);
  if (!r) return null;
  return (
    <div data-testid="help-repair" data-outcome={r.outcome} className="mt-3 rounded-2xl border bg-white p-3 text-sm" style={{ borderColor: C.border }}>
      {r.outcome === 'running' ? (
        <p className="flex items-center gap-2">
          <RefreshCw className="h-4 w-4 animate-spin" style={{ color: C.accent }} /> Checking before and after…
        </p>
      ) : (
        <p data-testid="help-repair-line">{repairLine(r)}</p>
      )}
    </div>
  );
}

/** Rescued words back into the field they came from (as if typed, so the app sees them). */
function putBack(key: string, text: string): void {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-help-id="${CSS.escape(key)}"], [data-testid="${CSS.escape(key)}"]`);
  if (!el) return;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
}
