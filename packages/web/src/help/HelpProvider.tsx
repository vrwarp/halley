/**
 * Halley Help on every screen. The Help sheet opens from the account menu's **Help**, an error
 * card's **Get help**, and the chat's **Open Help** card; it slides up over the current screen so
 * the person keeps their place. A tap on a greyed-out control shows its one-line answer beside it.
 *
 * The provider sits above the app's own error boundary (see `main.tsx`), with a boundary of its
 * own, so Help keeps working when the rest of the app has failed.
 */
import type { FrozenCase, HelpSituationId, HelpStatus } from '@halley/shared';
import { X } from 'lucide-react';
import { Component, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { helpApi } from './api.js';
import { installDisabledTaps, type DisabledAnswer } from './disabled.js';
import { getRecorder } from './instance.js';
import { HelpSheet } from './sheet/HelpSheet.js';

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
  source: 'menu' | 'error_card' | 'chat';
  /** The reference code of the problem (a frozen case's code). */
  code?: string | null;
  frozen?: FrozenCase | null;
  situation?: HelpSituationId;
  /** From the chat's Open Help card: what the editing assistant wrote about what went wrong. */
  summary?: string | null;
}

/** Where the person is, told by the app as it changes. */
export interface HelpPlace {
  screen: string | null;
  route: string | null;
  sessionId: string | null;
  signedIn: boolean;
}

export interface HelpNavigator {
  openMyHelp: () => void;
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
/** The context's value when no Help is there. */
export const HELP_OFF: HelpApi = OFF;

export function useHelp(): HelpApi {
  return useContext(HelpContext);
}

const placeKey = (p: Partial<HelpPlace>) => `${p.screen ?? ''}|${p.route ?? ''}|${p.sessionId ?? ''}|${p.signedIn ? 1 : 0}`;

/** Tells Help where the person is (call from each screen; only the given fields change). */
export function useHelpPlace(place: Partial<HelpPlace>): void {
  const { setPlace } = useHelp();
  const key = placeKey(place);
  useEffect(() => {
    setPlace(place);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, setPlace]);
}

/** If Help's own code fails, Help says so plainly instead of taking the screen with it. */
class HelpBoundary extends Component<{ children: ReactNode; onClose: () => void }, { failed: boolean }> {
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
      <div data-help-ui role="dialog" aria-label="Halley Help" data-testid="help-plain-fallback" className="fixed inset-x-0 bottom-0 z-[400] rounded-t-3xl border-t p-6" style={{ background: HELP_COLORS.sheet, borderColor: HELP_COLORS.border, color: HELP_COLORS.ink }}>
        <p className="text-lg font-semibold">Help stopped on this screen.</p>
        <p className="mt-2 text-base">You didn't break anything. Reloading the page brings Help back.</p>
        <div className="mt-4 flex flex-wrap gap-3">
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

/** A greyed-out control's one-line answer, beside it. */
function DisabledNote({ note, onClose }: { note: { answer: DisabledAnswer; x: number; y: number }; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const width = 288;
  const left = Math.max(8, Math.min(note.x - width / 2, (typeof window === 'undefined' ? 1024 : window.innerWidth) - width - 8));
  return (
    <div data-help-ui className="fixed inset-0 z-[310]" onPointerDown={onClose}>
      <div
        role="status"
        data-testid="help-disabled-note"
        className="absolute rounded-2xl border p-3 text-sm shadow-lg"
        style={{ left, top: Math.max(8, note.y + 16), width, background: HELP_COLORS.sheet, borderColor: HELP_COLORS.border, color: HELP_COLORS.ink }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-2">
          <p className="flex-1 font-medium" data-testid="help-disabled-line">
            {note.answer.line}
          </p>
          <button type="button" aria-label="Close" onClick={onClose} className="-m-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-white/70">
            <X className="h-4 w-4" />
          </button>
        </div>
        {note.answer.doc && (
          <p className="mt-1 text-xs" style={{ color: HELP_COLORS.soft }}>
            From the help page "{note.answer.doc.title}."
          </p>
        )}
      </div>
    </div>
  );
}

/** A closed Help carries on when opened again from the menu within this long. */
export const HELP_RESUME_MS = 30 * 60_000;

export function HelpProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<(HelpOpenRequest & { key: number }) | null>(null);
  // Closing hides Help and keeps its conversation: doing what it says means leaving it for a moment
  const [shown, setShown] = useState(false);
  const closedAt = useRef<number | null>(null);
  const done = useRef(false);
  const [place, setPlaceState] = useState<HelpPlace>(OFF.place);
  const [status, setStatus] = useState<HelpStatus | null>(null);
  const [note, setNote] = useState<{ answer: DisabledAnswer; x: number; y: number } | null>(null);
  const navRef = useRef<HelpNavigator | null>(null);
  const keyRef = useRef(0);

  const fresh = useCallback((req: HelpOpenRequest) => {
    setNote(null);
    keyRef.current += 1;
    done.current = false;
    closedAt.current = null;
    setShown(true);
    // The recorder freezes what happened now (unless Help opened from a failure it already froze)
    const recorder = getRecorder();
    const frozen = req.frozen ?? recorder.freezeCase({ kind: 'manual' });
    setRequest({ ...req, frozen, code: frozen?.code ?? req.code ?? recorder.newReferenceCode(), key: keyRef.current });
  }, []);
  const open = useCallback(
    (req: HelpOpenRequest) => {
      // From the menu, a Help closed a moment ago carries on; a new failure or the chat's card starts fresh
      const resumable = req.source === 'menu' && !req.frozen && request && !done.current && closedAt.current !== null && Date.now() - closedAt.current < HELP_RESUME_MS;
      if (resumable) {
        setNote(null);
        closedAt.current = null;
        setShown(true);
        return;
      }
      fresh(req);
    },
    [fresh, request],
  );
  const close = useCallback(() => {
    closedAt.current = Date.now();
    setShown(false);
  }, []);

  const setPlace = useCallback((p: Partial<HelpPlace>) => {
    setPlaceState((prev) => {
      const next = { ...prev, ...p };
      return placeKey(next) === placeKey(prev) ? prev : next;
    });
  }, []);

  // Who the person is to Help (and how the developer is named); refreshed on sign-in and sign-out,
  // and on every move to another screen, so the dot on My help goes once a report has been read
  useEffect(() => {
    let cancelled = false;
    helpApi
      .status(place.sessionId)
      .then((s) => {
        if (!cancelled) setStatus(s);
      })
      .catch((err) => console.warn('[halley] help: status unavailable; Help works without it', err));
    return () => {
      cancelled = true;
    };
  }, [place.signedIn, place.sessionId, place.screen]);

  // A tap on a greyed-out control: its answer, beside it
  useEffect(() => installDisabledTaps((answer, at) => setNote({ answer, ...at })), []);

  const value = useMemo<HelpApi>(
    () => ({
      open,
      close,
      isOpen: request !== null && shown,
      setPlace,
      place,
      status,
      setNavigator: (nav) => {
        navRef.current = nav;
      },
    }),
    [open, close, request, shown, setPlace, place, status],
  );

  return (
    <HelpContext.Provider value={value}>
      {children}
      {note && !shown && <DisabledNote note={note} onClose={() => setNote(null)} />}
      {request && (
        <HelpBoundary onClose={close}>
          <HelpSheet
            key={request.key}
            request={request}
            place={place}
            status={status}
            onClose={close}
            navigator={() => navRef.current}
            hidden={!shown}
            onStartOver={() => fresh({ source: 'menu' })}
            onDone={() => {
              done.current = true;
            }}
          />
        </HelpBoundary>
      )}
    </HelpContext.Provider>
  );
}
