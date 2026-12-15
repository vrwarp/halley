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
import type { EditorSessionDto, FrozenCase, HelpSituationId, HelpSource, HelpStatus, HelpSubject } from '@halley/shared';
import { Component, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { helpApi } from './api.js';
import { disabledAnswer } from './brain/disabled.js';
import type { DisabledAnswer } from './engine/types.js';
import { installPressGestures, type PressTarget } from './gestures/press.js';
import { setStruggleWatcher, StruggleWatcher, type StruggleSignal } from './gestures/struggle.js';
import { getRecorder } from './instance.js';
import { halfFinishedDraft, markNudged } from './nudge.js';
import { HelpSheet } from './sheet/HelpSheet.js';
import { flushTray } from './tray.js';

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
}

export interface HelpNavigator {
  openMyHelp: () => void;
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
};

export const HelpContext = createContext<HelpApi>(OFF);

export function useHelp(): HelpApi {
  return useContext(HelpContext);
}

/** Tells Help where the person is (call from each screen; only the given fields change). */
export function useHelpPlace(place: Partial<HelpPlace>): void {
  const { setPlace } = useHelp();
  const key = JSON.stringify({ ...place, drafts: place.drafts?.map((d) => `${d.id}:${d.lastActiveAt}:${d.changedFilesCount}`) });
  useEffect(() => {
    setPlace(place);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, setPlace]);
}

/** If Help's own code fails, it falls back to the plainest possible card. */
class HelpBoundary extends Component<{ children: ReactNode; code: string | null; onClose: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('[halley] Halley Help failed', error, info.componentStack);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div data-help-ui role="dialog" aria-label="Halley Help" className="fixed inset-x-0 bottom-0 z-[400] rounded-t-3xl border-t p-6" style={{ background: HELP_COLORS.sheet, borderColor: HELP_COLORS.border, color: HELP_COLORS.ink }}>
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

const PULSE_MS = 12_000;

export function HelpProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<(HelpOpenRequest & { key: number }) | null>(null);
  const [place, setPlaceState] = useState<HelpPlace>(OFF.place);
  const [status, setStatus] = useState<HelpStatus | null>(null);
  const [pulse, setPulse] = useState<StruggleSignal | null>(null);
  const [nudge, setNudge] = useState<{ sessionId: string; title: string } | null>(null);
  const navRef = useRef<HelpNavigator | null>(null);
  const openRef = useRef(false);
  const placeRef = useRef(place);
  placeRef.current = place;
  const keyRef = useRef(0);

  const open = useCallback((req: HelpOpenRequest) => {
    setPulse(null);
    setNudge(null);
    keyRef.current += 1;
    setRequest({ ...req, key: keyRef.current });
  }, []);
  const close = useCallback(() => setRequest(null), []);
  openRef.current = request !== null;

  const setPlace = useCallback((p: Partial<HelpPlace>) => {
    setPlaceState((prev) => {
      const next = { ...prev, ...p };
      return JSON.stringify(next) === JSON.stringify(prev) ? prev : next;
    });
  }, []);

  // Who the person is to Help (and how the developer is named); refreshed on sign-in and sign-out
  useEffect(() => {
    let cancelled = false;
    helpApi
      .status()
      .then((s) => {
        if (!cancelled) setStatus(s);
      })
      .catch((err) => console.warn('[halley] help: status unavailable; Help works without it', err));
    void flushTray().catch((err) => console.warn('[halley] help: the waiting tray could not be sent yet', err));
    return () => {
      cancelled = true;
    };
  }, [place.signedIn]);

  useEffect(() => {
    const onOnline = () => void flushTray().catch((err) => console.warn('[halley] help: the waiting tray could not be sent yet', err));
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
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

  // One nudge about a half-finished draft at the next visit (decision 2)
  useEffect(() => {
    if (!place.signedIn || place.screen !== 'dashboard' || !place.drafts || !place.userId) return;
    const draft = halfFinishedDraft(place.drafts, place.userId);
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
    }),
    [open, close, request, setPlace, place, status],
  );

  const dismissNudge = (go: boolean) => {
    if (!nudge || !place.userId) return;
    markNudged(place.userId, nudge.sessionId);
    if (go) navRef.current?.openDraft(nudge.sessionId);
    setNudge(null);
  };

  return (
    <HelpContext.Provider value={value}>
      {children}
      <div data-help-ui className="pointer-events-none fixed left-0 z-[300] flex items-center gap-2" style={{ top: '62dvh' }}>
        <button
          type="button"
          data-testid="help-button"
          data-help-pulse={pulse ? pulse.kind : undefined}
          aria-label="Help"
          onClick={() => open({ source: pulse ? 'struggle' : 'button' })}
          className={`pointer-events-auto min-h-11 rounded-r-2xl border border-l-0 px-3.5 text-sm font-semibold shadow-md transition ${pulse ? 'halley-help-pulse' : ''}`}
          style={{ background: HELP_COLORS.accent, borderColor: HELP_COLORS.accent, color: 'white' }}
        >
          Help
        </button>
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
      {request && (
        <HelpBoundary code={request.code ?? null} onClose={close}>
          <HelpSheet
            key={request.key}
            request={request}
            place={place}
            status={status}
            onClose={close}
            navigator={() => navRef.current}
          />
        </HelpBoundary>
      )}
    </HelpContext.Provider>
  );
}
