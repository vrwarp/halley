/**
 * Halley Help on every screen: one button labelled **Help**, always in the same place (the left
 * edge), on the sign-in screen, error screens and the editor alike. It opens the Help sheet, which
 * slides up over the current screen so the person keeps their place.
 *
 * Other ways in: a long-press on any control ("This isn't working"), a tap on a disabled control
 * (its one-line answer), the "That didn't work" mini-buttons, and every error card's **Get help**.
 * When someone struggles, the button pulses gently ("Looks fiddly. Want a hand?"), never a pop-up,
 * and a quiet "people get stuck here" note is filed. One nudge about a half-finished draft is
 * offered at the next visit.
 *
 * The provider sits above the app's own error boundary (see `main.tsx`), with a boundary of its
 * own, so Help keeps working when the rest of the app has failed.
 */
import { HELP_GOALS, goalCardLine, type EditorSessionDto, type FrozenCase, type HelpGoalId, type HelpGoalState, type HelpMe, type HelpSituationId, type HelpSource, type HelpStatus, type HelpSubject } from '@halley/shared';
import { beginWatch, markHelped, startHelpedStream, TogetherStrip, WatchStrip, type Together, type Watching } from './Alongside.js';
import { installRescue } from './rescue.js';
import { Component, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { helpApi } from './api.js';
import { disabledAnswer } from './brain/disabled.js';
import type { DisabledAnswer } from './engine/types.js';
import { installPressGestures, type PressTarget } from './gestures/press.js';
import { setStruggleWatcher, StruggleWatcher, struggleQuietHere, type StruggleSignal } from './gestures/struggle.js';
import { getRecorder } from './instance.js';
import { overlapsContent } from './tuck.js';
import { halfFinishedDraft, markNudged } from './nudge.js';
import { GoalOffer } from './sheet/GoalOffer.js';
import { HelpSheet } from './sheet/HelpSheet.js';
import { deviceEvidence } from './case-payload.js';
import { helpStep, openLiteHelp } from './lite-loader.js';
import { flushTrayAfterJitter, notifyTrayChanged, onTrayChange, rememberClockOffset, rememberIdentity, sentSinceLastLook, trayItems } from './tray.js';
import { refreshConfig, rememberPractice } from './broken/config.js';
import { practiceLine } from '@halley/shared';
import { helpSafe, noteHelpFailed, placeKey, saneDrafts } from './safe.js';

export const HELP_COLORS = {
  sheet: '#F3F8F5',
  card: '#FFFFFF',
  border: '#CFE0D5',
  ink: '#1F3A2E',
  soft: '#4B6B5C',
  accent: '#2F5D4A',
  accentSoft: '#E3EEE7',
};

/** What Help is opened with. */
export interface HelpOpenRequest {
  source: HelpSource;
  /** The reference code of the problem (a frozen case's code). */
  code?: string | null;
  frozen?: FrozenCase | null;
  subject?: HelpSubject | null;
  disabled?: DisabledAnswer | null;
  situation?: HelpSituationId;
  /** What "Try again" does, when Help was opened from a failure that can be retried. */
  retry?: (() => void | Promise<void>) | null;
  /** Whether the person's work is known to be saved. */
  workSaved?: boolean | null;
  /** Open on this card (after "Try it while I watch", Help comes back to sending). */
  startAt?: string;
  /** A goal resumed from the badge (on any device). */
  goal?: HelpGoalState | null;
  /** Help opened while a goal is paused: offer "Carry on with: …" and "Something new" first. */
  offerGoal?: { code: string; state: HelpGoalState } | null;
}

/** What the sheet can ask of Help outside it: the ghost hand, the goal badge, watching. */
export interface HelpAlongside {
  /** The ghost hand and the do-it-together strip for a goal. */
  point: (goalId: HelpGoalId, words: string, code: string | null, opts?: { showMe?: boolean; step?: number; since?: number }) => void;
  /** "I'll do it myself": Help closes; the next step (the goal's, or these words) stays visible. */
  myself: (next: { goal: HelpGoalState | null; code: string | null; note: string; target?: string | null }) => void;
  /** "Not now": the goal card becomes the badge on the Help button. */
  pauseGoal: (code: string, state: HelpGoalState) => void;
  /** The goal is ticked off. */
  clearGoal: () => void;
  /** Try it while I watch. */
  watch: (code: string) => Promise<void>;
  /** A person has the case: the device sends its live steps for a while. */
  helped: (code: string) => void;
  me: HelpMe | null;
}

/** Where the person is, told by the app as it changes. */
export interface HelpPlace {
  screen: string | null;
  route: string | null;
  sessionId: string | null;
  signedIn: boolean;
  /** The person's drafts, for the half-finished-draft nudge. */
  drafts?: EditorSessionDto[];
  userId?: string | null;
}

export interface HelpApi {
  open: (req: HelpOpenRequest) => void;
  close: () => void;
  isOpen: boolean;
  setPlace: (place: Partial<HelpPlace>) => void;
  place: HelpPlace;
  status: HelpStatus | null;
  /** Opens My help (set by the app; Help itself doesn't know the app's addresses). */
  setNavigator: (nav: HelpNavigator | null) => void;
  /**
   * Walks a goal from a step without opening the sheet: the strip and the outline on the button
   * ("Try again" after a fix points at the step that failed).
   */
  walk: (goalId: HelpGoalId, step: number, code: string | null) => void;
  /**
   * Decision 27: the action that just failed (`publish.start`), while its "That didn't work" pill and
   * the Help button pulse. Nothing opens by itself.
   */
  failed: string | null;
}

export interface HelpNavigator {
  openMyHelp: () => void;
  /** Opens one case's page (the person's own replay is a tap away from Help). */
  openCase?: (idOrCode: string) => void;
  openDashboard: () => void;
  openDraft: (sessionId: string) => void;
}

const noop = () => {};
const OFF: HelpApi = {
  open: noop,
  close: noop,
  isOpen: false,
  setPlace: noop,
  place: { screen: null, route: null, sessionId: null, signedIn: false },
  status: null,
  setNavigator: noop,
  walk: noop,
  failed: null,
};

export const HelpContext = createContext<HelpApi>(OFF);
/** The context's value when no Help is there (the error boundary then opens Help's own bundle). */
export const HELP_OFF: HelpApi = OFF;
export { noAlongside };

export function useHelp(): HelpApi {
  return useContext(HelpContext);
}

/** Tells Help where the person is (call from each screen; only the given fields change). */
export function useHelpPlace(place: Partial<HelpPlace>): void {
  const { setPlace } = useHelp();
  // Help never breaks the screen it sits on (fix round 3): odd data from the server is cleaned, never thrown on
  const safe = helpSafe('useHelpPlace', () => ({ ...place, ...('drafts' in place ? { drafts: saneDrafts(place.drafts) } : {}) }), {} as Partial<HelpPlace>);
  const key = helpSafe('useHelpPlace', () => placeKey({ ...safe, drafts: safe.drafts?.map((d) => `${d.id}:${d.lastActiveAt}:${d.changedFilesCount}`) }), '');
  useEffect(() => {
    helpSafe('useHelpPlace', () => setPlace(safe), undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, setPlace]);
}

/**
 * Around Help's own pieces on a Halley screen (the tab, its badges, the nudge): if one of them fails,
 * it is noted and a plain Help tab stays (it opens Help's own small page). Never the host's error screen.
 */
class QuietBoundary extends Component<{ children: ReactNode; at: string; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    noteHelpFailed(this.props.at, error);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** The Help tab at its plainest, when Help's own tab could not be drawn. */
function PlainHelpTab({ signedIn }: { signedIn: boolean }) {
  return (
    <div data-help-ui className="fixed left-0 z-[300]" style={{ top: '62dvh' }}>
      <button
        type="button"
        data-testid="help-button"
        aria-label="Help"
        className="min-h-11 rounded-r-2xl border border-l-0 px-3.5 text-sm font-semibold text-white shadow-md"
        style={{ background: HELP_COLORS.accent, borderColor: HELP_COLORS.accent }}
        onClick={() => void openLiteHelp({ mode: 'help_failed', code: null, filed: false, helpFailedAt: 'tab', evidence: deviceEvidence(getRecorder(), null), signedIn })}
      >
        Help
      </button>
    </div>
  );
}

/**
 * If Help's own code fails, Help falls to the layer below: its own small bundle (the same sheet, with
 * Copy report and Text …), which logs "help failed at step X" into the case. If even that can't
 * load, the plainest possible card.
 */
class HelpBoundary extends Component<{ children: ReactNode; code: string | null; signedIn: boolean; onClose: () => void }, { failed: boolean; lite: 'opening' | 'open' | 'failed' }> {
  state = { failed: false, lite: 'opening' as 'opening' | 'open' | 'failed' };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('[halley] Halley Help failed', error, info.componentStack);
    const recorder = getRecorder();
    const at = helpStep();
    void openLiteHelp({
      mode: 'help_failed',
      code: this.props.code ?? at?.code ?? null,
      filed: Boolean(at?.filed && at.code),
      helpFailedAt: at?.id ?? 'open',
      evidence: deviceEvidence(recorder, null),
      signedIn: this.props.signedIn,
    }).then((ok) => {
      this.setState({ lite: ok ? 'open' : 'failed' });
      if (ok) this.props.onClose();
    });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    if (this.state.lite !== 'failed') return null;
    return (
      <div data-help-ui role="dialog" aria-label="Halley Help" data-testid="help-plain-fallback" className="fixed inset-x-0 bottom-0 z-[400] rounded-t-3xl border-t p-6" style={{ background: HELP_COLORS.sheet, borderColor: HELP_COLORS.border, color: HELP_COLORS.ink }}>
        <p className="text-lg font-semibold">Help stopped on this screen.</p>
        <p className="mt-2 text-base">You didn't break anything. Reloading the page brings Help back.</p>
        {this.props.code && (
          <p className="mt-2 text-base">
            Your code is <span className="font-mono font-semibold">{this.props.code}</span>. Read it to whoever helps you.
          </p>
        )}
        <div className="mt-4 flex gap-3">
          <button type="button" className="min-h-12 rounded-2xl px-5 font-semibold text-white" style={{ background: HELP_COLORS.accent }} onClick={() => window.location.reload()}>
            Reload the page
          </button>
          <button type="button" className="min-h-12 rounded-2xl px-5 font-medium" onClick={this.props.onClose}>
            Close
          </button>
        </div>
      </div>
    );
  }
}

/**
 * The pill after a report that waited on this phone went (fix round 3): "reached Sam" only when it did;
 * a stuck note stays in Halley for the office, and says so.
 */
export function trayPillWords(fate: 'kept' | 'sent' | 'with_help' | null, item: { code: string; at: number }, developer: string, contact: string | null): string {
  const when = new Date(item.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (fate === 'kept') return `Saved. Your note from ${when} (${item.code}) is in Halley for ${contact ?? 'the office'}. It didn't go to ${developer}.`;
  if (fate === 'sent') return `Sent. Your report from ${when} (${item.code}) reached ${developer}.`;
  return `Sent. Your report from ${when} (${item.code}) is with Halley Help.`;
}

const PULSE_MS = 12_000;
/** How often a phone showing the rehearsal banner asks whether it is still on. */
export const PRACTICE_RECHECK_MS = 15_000;
/** How often an open phone asks whether a rehearsal (a real stop's announcement) has begun. */
export const PRACTICE_ANNOUNCE_POLL_MS = 5_000;

const noAlongside: HelpAlongside = { point: noop, myself: noop, pauseGoal: noop, clearGoal: noop, watch: async () => {}, helped: noop, me: null };

export function HelpProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<(HelpOpenRequest & { key: number }) | null>(null);
  const [place, setPlaceState] = useState<HelpPlace>(OFF.place);
  const [status, setStatus] = useState<HelpStatus | null>(null);
  const [pulse, setPulse] = useState<StruggleSignal | null>(null);
  /** The Help tab sits over the page's content: it tucks away to a small "?" (fix round 1 leftover). */
  const [tucked, setTucked] = useState(false);
  const [tabHeld, setTabHeld] = useState(false);
  const tabRef = useRef<HTMLButtonElement | null>(null);
  /** Decision 27: a failure the person just caused only pulses (the button and the pill), for a while. */
  const [failed, setFailed] = useState<string | null>(null);
  const [nudge, setNudge] = useState<{ sessionId: string; title: string } | null>(null);
  const navRef = useRef<HelpNavigator | null>(null);
  const openRef = useRef(false);
  const placeRef = useRef(place);
  placeRef.current = place;
  const keyRef = useRef(0);
  const [me, setMe] = useState<HelpMe | null>(null);
  const [together, setTogether] = useState<Together | null>(null);
  const [watching, setWatching] = useState<Watching | null>(null);
  const [paused, setPaused] = useState<{ code: string; state: HelpGoalState } | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  /** Cancels a waiting-tray send that is waiting for its random moment. */
  const stopFlush = useRef<(() => void) | null>(null);

  const open = useCallback((req: HelpOpenRequest) => {
    setPulse(null);
    setFailed(null);
    setNudge(null);
    keyRef.current += 1;
    setRequest({ ...req, key: keyRef.current });
  }, []);
  const close = useCallback(() => setRequest(null), []);
  openRef.current = request !== null;

  const setPlace = useCallback((p: Partial<HelpPlace>) => {
    setPlaceState((prev) => {
      const next = { ...prev, ...p };
      return placeKey(next) === placeKey(prev) ? prev : next;
    });
  }, []);

  // Who the person is to Help (and how the developer is named); refreshed on sign-in and sign-out
  useEffect(() => {
    let cancelled = false;
    helpApi
      .status(place.sessionId)
      .then((s) => {
        if (cancelled) return;
        setStatus(s);
        // An admin is listening closer to this person or this draft: capture in high detail
        if (s.highDetailUntil) getRecorder().setHighDetail(Date.parse(s.highDetailUntil));
        // How much this device keeps (an admin setting, decision 10)
        if (s.device) getRecorder().setLimits({ windowMs: s.device.minutes * 60_000, maxBytes: s.device.mb * 1024 * 1024, frozenCaseTtlMs: s.device.frozenDays * 86_400_000 });
        // Kept for broken days: who is signed in, Halley's clock, the contacts (with the help bundle)
        if (s.me) rememberIdentity({ ...s.me, role: s.role });
        const offset = [...getRecorder().snapshot().events].reverse().find((e) => e.kind === 'request' && typeof (e as { clockOffsetMs?: number }).clockOffsetMs === 'number') as { clockOffsetMs?: number } | undefined;
        if (offset?.clockOffsetMs !== undefined) rememberClockOffset(offset.clockOffsetMs);
        return refreshConfig();
      })
      .then(async (cfg) => {
        // Halley answered: what waited on this device goes, after this phone's own random moment
        if (!cancelled && cfg && (await trayItems()).length > 0) {
          stopFlush.current?.();
          stopFlush.current = flushTrayAfterJitter(cfg.jitterMs);
        }
      })
      .catch((err) => console.warn('[halley] help: status unavailable; Help works without it', err));
    return () => {
      cancelled = true;
    };
  }, [place.signedIn, place.sessionId]);

  // Decision 47: a real stop is announced ("practice stop in 10 s") at the address practice never breaks;
  // an open phone asks now and then, remembers it, and keeps the banner until Halley is back
  useEffect(() => {
    if (!place.signedIn || status?.practice) return;
    const t = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void helpApi
        .practiceNow()
        .then((p) => {
          if (!p) return;
          rememberPractice(p);
          setStatus((prev) => (prev ? { ...prev, practice: p } : prev));
        })
        .catch((err) => console.warn('[halley] help: could not ask whether a rehearsal is on', err));
    }, PRACTICE_ANNOUNCE_POLL_MS);
    return () => clearInterval(t);
  }, [place.signedIn, status?.practice]);

  // A rehearsal is on: ask now and then whether it still is, so its banner goes when it ends (fix round 3)
  useEffect(() => {
    if (!status?.practice) return;
    const t = setInterval(() => {
      void helpApi
        .status(placeRef.current.sessionId)
        .then((s) => {
          rememberPractice(s.practice ?? null);
          setStatus((prev) => (prev ? { ...prev, practice: s.practice ?? null } : s));
        })
        .catch((err) => console.warn('[halley] help: could not ask whether the rehearsal is still on', err));
    }, PRACTICE_RECHECK_MS);
    return () => clearInterval(t);
  }, [status?.practice]);

  // A "Next: …" strip belongs to the screen it was for: it goes when the screen changes (fix round 3)
  const stripScreen = useRef<string | null>(null);
  useEffect(() => {
    if (!together || together.goalId) {
      stripScreen.current = null;
      return;
    }
    if (stripScreen.current === null) stripScreen.current = place.screen;
    else if (stripScreen.current !== place.screen) {
      stripScreen.current = null;
      setTogether(null);
    }
  }, [together, place.screen]);

  // The person's paused goal (the badge, on any device) and what Help remembers, quietly
  const loadMe = useCallback(() => {
    helpApi
      .me()
      .then((m) => {
        setMe(m);
        setPaused(m.activeGoal);
        // A helper opened a case for this person ("New case for…"): this device adds its recent trail
        for (const code of m.attachTrail) {
          void helpApi
            .enrichCase(code, { events: getRecorder().snapshot().events.slice(-2000) })
            .catch((err) => console.warn('[halley] help: the trail could not be added to the case', err));
        }
      })
      .catch((err) => console.warn('[halley] help: the paused goal could not be read', err));
  }, []);
  useEffect(() => {
    if (place.signedIn) loadMe();
    else {
      setMe(null);
      setPaused(null);
    }
  }, [place.signedIn, loadMe]);

  // Rescue (what the person types, kept on this device) and a helper's live view of the steps
  useEffect(() => {
    installRescue();
    return startHelpedStream();
  }, []);

  // Back online: the waiting tray goes after this phone's own random moment (the reconnect storm)
  useEffect(() => {
    const onOnline = () => {
      void refreshConfig().then((cfg) => {
        stopFlush.current?.();
        stopFlush.current = flushTrayAfterJitter(cfg.jitterMs);
      });
    };
    const onSw = (e: MessageEvent) => {
      if ((e.data as { type?: string } | null)?.type === 'HELP_TRAY_SENT') notifyTrayChanged();
    };
    window.addEventListener('online', onOnline);
    navigator.serviceWorker?.addEventListener?.('message', onSw);
    return () => {
      window.removeEventListener('online', onOnline);
      navigator.serviceWorker?.removeEventListener?.('message', onSw);
      stopFlush.current?.();
    };
  }, []);

  // A report that waited on this phone went (by the page or the Service Worker): say so once (fix round 1)
  const [traySent, setTraySent] = useState<{ code: string; at: number }[]>([]);
  /** Where the last report that waited ended up (fix round 3: a stuck note never "reached Sam"). */
  const [trayFate, setTrayFate] = useState<'kept' | 'sent' | 'with_help' | null>(null);
  const lastTray = traySent.at(-1)?.code ?? null;
  useEffect(() => {
    setTrayFate(null);
    if (!lastTray) return;
    let gone = false;
    helpApi
      .tracker(lastTray)
      .then((t) => !gone && setTrayFate(t.outcome === 'stuck_note' ? 'kept' : t.stage === 'received' || t.stage === 'understood' ? 'with_help' : 'sent'))
      .catch((err) => {
        console.warn('[halley] help: could not see where the waiting report went', err);
        if (!gone) setTrayFate('with_help');
      });
    // The pill goes by itself after a while, so it never sits over the page for long
    const t = setTimeout(() => setTraySent([]), 20_000);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [lastTray]);
  useEffect(() => {
    const check = () =>
      void trayItems()
        .then((items) => {
          const gone = sentSinceLastLook(items);
          if (gone.length > 0) setTraySent((prev) => [...prev, ...gone].slice(-3));
        })
        .catch((err) => console.warn('[halley] help: the waiting tray could not be read', err));
    check();
    return onTrayChange(check);
  }, []);

  // Long-press → "This isn't working"; a tap on a disabled control → its answer
  const [bubble, setBubble] = useState<PressTarget | null>(null);
  useEffect(
    () =>
      installPressGestures({
        onLongPress: (t) => {
          if (openRef.current) return;
          const answer = t.disabled ? disabledAnswer(t.subject.helpId, t.subject.reason) : null;
          if (answer) open({ source: 'disabled', subject: t.subject, disabled: answer });
          else setBubble(t);
        },
        onDisabledTap: (t) => {
          if (openRef.current) return;
          const answer = disabledAnswer(t.subject.helpId, t.subject.reason);
          if (answer) open({ source: 'disabled', subject: t.subject, disabled: answer });
        },
      }),
    [open],
  );

  // Struggle: a gentle pulse and a quiet note, never a pop-up
  useEffect(() => {
    const watcher = new StruggleWatcher((signal) => {
      // Stepping through a replay or working the Help board is not struggling
      if (struggleQuietHere(placeRef.current.screen)) return;
      if (!openRef.current) setPulse(signal);
      void helpApi
        .note({ kind: signal.kind, ...(signal.route ? { route: signal.route } : {}), ...(signal.helpId ? { helpId: signal.helpId } : {}) })
        .catch((err) => console.warn('[halley] help: the quiet note could not be filed', err));
    });
    setStruggleWatcher(watcher);
    const off = getRecorder().onEvent((ev) => watcher.noteEvent(ev));
    return () => {
      off();
      setStruggleWatcher(null);
    };
  }, []);
  useEffect(() => {
    if (!pulse) return;
    const t = setTimeout(() => setPulse(null), PULSE_MS);
    return () => clearTimeout(t);
  }, [pulse]);
  // The tab tucks away while it covers the page's content (checked on scroll, resize and every few seconds)
  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = () => {
      timer = null;
      const el = tabRef.current;
      if (!el) return;
      // Measured at full size, so tucking never decides itself (and a failure here only leaves the tab as it is)
      helpSafe(
        'tuck',
        () => {
          const r = el.getBoundingClientRect();
          setTucked(overlapsContent({ left: r.left, top: r.top, width: Math.max(r.width, 64), height: r.height }, (x, y) => document.elementsFromPoint(x, y)));
        },
        undefined,
      );
    };
    const soon = () => {
      if (!timer) timer = setTimeout(check, 250);
    };
    window.addEventListener('scroll', soon, true);
    window.addEventListener('resize', soon);
    const every = setInterval(soon, 3_000);
    soon();
    return () => {
      window.removeEventListener('scroll', soon, true);
      window.removeEventListener('resize', soon);
      clearInterval(every);
      if (timer) clearTimeout(timer);
    };
  }, []);

  // A failure the person just caused: the button (and the action's pill) pulse; nothing opens by itself
  useEffect(
    () =>
      getRecorder().onFrozen((c) => {
        if (c.trigger.kind === 'manual' || openRef.current) return;
        setFailed(c.trigger.action ?? 'unknown');
      }),
    [],
  );
  useEffect(() => {
    if (!failed) return;
    const t = setTimeout(() => setFailed(null), PULSE_MS);
    return () => clearTimeout(t);
  }, [failed]);

  // One nudge about a half-finished draft at the next visit (decision 2)
  useEffect(() => {
    if (!place.signedIn || place.screen !== 'dashboard' || !Array.isArray(place.drafts) || !place.userId) return;
    const draft = helpSafe('nudge', () => halfFinishedDraft(place.drafts!, place.userId!), null);
    if (draft) setNudge({ sessionId: draft.id, title: draft.title });
  }, [place.signedIn, place.screen, place.drafts, place.userId]);

  const value = useMemo<HelpApi>(
    () => ({
      open,
      close,
      isOpen: request !== null,
      setPlace,
      place,
      status,
      setNavigator: (nav) => {
        navRef.current = nav;
      },
      walk: (goalId, step, code) => {
        setRequest(null);
        setTogether({ goalId, words: HELP_GOALS[goalId].title.toLowerCase(), code, step, since: Date.now(), hand: true, showMe: false, sessionId: placeRef.current.sessionId });
      },
      failed,
    }),
    [open, close, request, setPlace, place, status, failed],
  );

  const alongside = useMemo<HelpAlongside>(
    () => ({
      point: (goalId, words, code, opts = {}) => {
        // One goal on screen at a time: a new goal replaces the paused one (fix round 1)
        const p = pausedRef.current;
        if (p && p.state.goalId !== goalId) void helpApi.setGoal(p.code, { ...p.state, paused: false }).catch((err) => console.warn('[halley] help: the earlier goal could not be put aside', err));
        setPaused(null);
        setTogether({ goalId, words, code, step: opts.step ?? 0, since: opts.since ?? Date.now(), hand: true, showMe: Boolean(opts.showMe), sessionId: placeRef.current.sessionId });
      },
      myself: ({ goal, code, note, target }) =>
        setTogether(
          goal
            ? { goalId: goal.goalId, words: goal.words, code, step: goal.step, since: goal.since, hand: false, showMe: false, sessionId: goal.sessionId }
            : { goalId: null, words: '', code, step: 0, since: Date.now(), hand: Boolean(target), showMe: false, note, sessionId: placeRef.current.sessionId, target: target ?? null },
        ),
      pauseGoal: (code, state) => {
        setTogether(null);
        setPaused({ code, state: { ...state, paused: true } });
        void helpApi.setGoal(code, { ...state, paused: true }).catch((err) => console.warn('[halley] help: the goal could not be kept for later', err));
      },
      clearGoal: () => setPaused(null),
      watch: async (code) => {
        try {
          setWatching(await beginWatch(code));
        } catch (err) {
          console.warn('[halley] help: watching could not start; Help carries on without it', err);
          getRecorder().setHighDetail(0);
        }
      },
      helped: (code) => markHelped(code),
      me,
    }),
    [me],
  );

  const finishWatch = (finished: boolean) => {
    const w = watching;
    setWatching(null);
    getRecorder().setHighDetail(0);
    if (!w) return;
    void helpApi.watch(w.code, 'done').catch((err) => console.warn('[halley] help: could not say the watch ended', err));
    // Back to Help, with what it saw, ready to send
    if (finished) open({ source: 'button', code: w.code, startAt: 'send' });
  };

  const dismissNudge = (go: boolean) => {
    if (!nudge || !place.userId) return;
    markNudged(place.userId, nudge.sessionId);
    if (go) navRef.current?.openDraft(nudge.sessionId);
    setNudge(null);
  };

  /**
   * Small ("?") while it sits over the page's content, unless the pointer or focus is on it. Pulsing
   * no longer keeps it full size (fix round 3: it covered the error card's Try again): the small "?"
   * pulses instead.
   */
  const small = tucked && !tabHeld;

  return (
    <HelpContext.Provider value={value}>
      {children}
      <QuietBoundary at="practice-banner" fallback={null}>
      {status?.practice && (
        <div data-help-ui role="note" data-testid="help-practice-banner" className="fixed inset-x-0 top-0 z-[450] flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-sm font-semibold" style={{ background: '#FFF7E6', borderColor: '#F2D49B', color: '#6B4A10' }}>
          <span>{practiceLine(status.practice)} This is a rehearsal.</span>
          {status.role === 'admin' && (
            <button
              type="button"
              data-testid="help-practice-off"
              className="underline underline-offset-2"
              onClick={() =>
                void helpApi
                  .practiceOff()
                  .then(() => setStatus((st) => (st ? { ...st, practice: null } : st)))
                  .catch((err) => console.warn('[halley] help: the practice switch could not be turned off', err))
              }
            >
              Turn it off
            </button>
          )}
        </div>
      )}
      </QuietBoundary>
      <QuietBoundary at="help-tab" fallback={<PlainHelpTab signedIn={place.signedIn} />}>
      <div data-help-ui className="pointer-events-none fixed left-0 z-[300] flex items-center gap-2" style={{ top: '62dvh' }}>
        <button
          type="button"
          data-testid="help-button"
          ref={tabRef}
          data-help-pulse={pulse ? pulse.kind : failed ? 'failure' : undefined}
          data-tucked={tucked ? 'true' : undefined}
          onMouseEnter={() => setTabHeld(true)}
          onMouseLeave={() => setTabHeld(false)}
          onFocus={() => setTabHeld(true)}
          onBlur={() => setTabHeld(false)}
          aria-label={(status?.news ?? 0) > 0 ? 'Help (something new in My help)' : 'Help'}
          onClick={() => {
            if (paused) return open({ source: 'button', offerGoal: paused });
            // A failure that just happened (the tab pulses for it): its case and code, never a second code
            const recent = failed ? getRecorder().latestFrozenCase(PULSE_MS + 5_000) : null;
            const theFailure = recent && recent.trigger.kind !== 'manual' ? recent : null;
            open(theFailure ? { source: 'button', frozen: theFailure, code: theFailure.code } : { source: pulse ? 'struggle' : 'button' });
          }}
          className={`pointer-events-auto relative min-h-11 rounded-r-2xl border border-l-0 text-sm font-semibold shadow-md transition-all ${small ? 'px-1.5' : 'px-3.5'} ${small && !pulse && !failed ? 'opacity-80' : ''} ${pulse || failed ? 'halley-help-pulse' : ''}`}
          style={{ background: HELP_COLORS.accent, borderColor: HELP_COLORS.accent, color: 'white' }}
        >
          {/* Tucked away over the page's content: a small "?" (fix round 1 leftover); full size again when held, pulsing or clear */}
          {/* The same nodes either way (never swapped while a finger is on it, or the tap would be lost) */}
          <span aria-hidden className={`pointer-events-none ${small ? '' : 'hidden'}`}>
            {small ? '?' : ''}
          </span>
          <span className={`pointer-events-none ${small ? 'sr-only' : ''}`}>Help</span>
          {/* News is a dot on the tab itself, never a badge beside it over the page (fix round 3) */}
          {(status?.news ?? 0) > 0 && !request && (
            <span data-testid="help-news-dot" aria-hidden className="pointer-events-none absolute -right-1 -top-1 h-3 w-3 rounded-full border-2 border-white" style={{ background: '#D97706' }} />
          )}
        </button>
        {/* "Something new in My help" is in the sheet's first card and the dot on the tab (fix round 3) */}
        {paused && !request && !pulse && !together && (
          <button
            type="button"
            data-testid="help-goal-badge"
            title={goalCardLine(paused.state)}
            onClick={() => open({ source: 'button', code: paused.code, goal: paused.state })}
            className="pointer-events-auto max-w-[12rem] truncate rounded-full border px-2.5 py-1 text-xs font-semibold shadow-sm"
            style={{ background: HELP_COLORS.sheet, borderColor: HELP_COLORS.border, color: HELP_COLORS.ink }}
          >
            {HELP_GOALS[paused.state.goalId]?.title ?? 'Your goal'} · {Math.min(paused.state.step + 1, paused.state.steps)}/{paused.state.steps}
          </button>
        )}
        {traySent.length > 0 && !request && (
          <button
            type="button"
            data-testid="help-tray-sent"
            onClick={() => setTraySent([])}
            className="pointer-events-auto max-w-[16rem] rounded-2xl border px-2.5 py-1 text-left text-xs font-semibold shadow-sm"
            style={{ background: HELP_COLORS.accentSoft, borderColor: HELP_COLORS.border, color: HELP_COLORS.accent }}
          >
            {trayPillWords(trayFate, traySent.at(-1)!, status?.developerName ?? 'the developer', status?.contactName ?? null)}
          </button>
        )}
        {pulse && !request && (
          <button
            type="button"
            data-testid="help-pulse-note"
            onClick={() => open({ source: 'struggle' })}
            className="pointer-events-auto rounded-2xl border px-3 py-2 text-sm shadow-sm"
            style={{ background: HELP_COLORS.sheet, borderColor: HELP_COLORS.border, color: HELP_COLORS.ink }}
          >
            Looks fiddly. Want a hand?
          </button>
        )}
        {nudge && !pulse && !request && (
          <div data-testid="help-nudge" className="pointer-events-auto max-w-[16rem] rounded-2xl border px-3 py-2 text-sm shadow-sm" style={{ background: HELP_COLORS.sheet, borderColor: HELP_COLORS.border, color: HELP_COLORS.ink }}>
            <p>
              You were working on “{nudge.title}”. Pick up where you left off?
            </p>
            <div className="mt-1.5 flex gap-3">
              <button type="button" className="font-semibold underline underline-offset-2" onClick={() => dismissNudge(true)}>
                Open it
              </button>
              <button type="button" className="underline underline-offset-2" onClick={() => dismissNudge(false)}>
                Not now
              </button>
            </div>
          </div>
        )}
      </div>
      </QuietBoundary>
      {bubble && !request && (
        <div data-help-ui className="fixed inset-0 z-[310]" onClick={() => setBubble(null)}>
          <button
            type="button"
            data-testid="help-not-working"
            className="absolute rounded-2xl border px-4 py-2.5 text-base font-semibold shadow-lg"
            style={{
              left: Math.max(8, Math.min(bubble.x - 80, window.innerWidth - 200)),
              top: Math.max(8, bubble.y - 64),
              background: HELP_COLORS.accent,
              borderColor: HELP_COLORS.accent,
              color: 'white',
            }}
            onClick={(e) => {
              e.stopPropagation();
              const t = bubble;
              setBubble(null);
              open({ source: 'long_press', subject: t.subject, situation: 'control_not_working' });
            }}
          >
            This isn't working
          </button>
        </div>
      )}
      {together && !request && (
        <HelpBoundary code={together.code} signedIn={place.signedIn} onClose={() => setTogether(null)}>
          <TogetherStrip
            together={together}
            onClose={() => setTogether(null)}
            onToggleHand={() => setTogether((t) => (t ? { ...t, hand: !t.hand } : t))}
            onNotNow={(state) => {
              if (together.code) alongside.pauseGoal(together.code, state);
              else setTogether(null);
            }}
            onAchieved={(state) => {
              setPaused(null);
              if (together.code) void helpApi.setGoal(together.code, state).catch((err) => console.warn('[halley] help: the goal could not be ticked on the case', err));
            }}
          />
        </HelpBoundary>
      )}
      {watching && !request && <WatchStrip watching={watching} onDone={finishWatch} />}
      {request && (
        <HelpBoundary code={request.code ?? null} signedIn={place.signedIn} onClose={close}>
          {request.offerGoal ? (
            <GoalOffer
              key={request.key}
              goal={request.offerGoal.state}
              onClose={close}
              onCarryOn={() => open({ source: 'button', code: request.offerGoal!.code, goal: request.offerGoal!.state })}
              onSomethingNew={() => open({ source: 'button' })}
            />
          ) : (
          <HelpSheet
            key={request.key}
            request={request}
            place={place}
            status={status}
            onClose={close}
            navigator={() => navRef.current}
            alongside={alongside}
          />
          )}
        </HelpBoundary>
      )}
    </HelpContext.Provider>
  );
}
