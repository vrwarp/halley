/**
 * Walking alongside, outside the Help sheet: the ghost hand and the "do it together" strip that
 * ticks steps off as the recorder sees them happen, the goal kept as a badge on the Help button
 * ("Not now"), the ending card, "Try it while I watch" with live narration, and, for a case handed
 * to a person, the person's live steps sent so the helper can tick them off too.
 */
import { HELP_GOALS, HELP_WATCH_MS, goalCardLine, goalProgress, type HelpEvent, type HelpGoalId, type HelpGoalState } from '@halley/shared';
import { Check, Eye, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { helpApi } from './api.js';
import { GhostHand, stripLift, stripPlacement, useFirstTarget, useTargetBox } from './ghost/GhostHand.js';
import { narrate } from './ghost/narrate.js';
import { getRecorder } from './instance.js';

const C = { sheet: '#F3F8F5', border: '#CFE0D5', ink: '#1F3A2E', soft: '#4B6B5C', accent: '#2F5D4A', accentSoft: '#E3EEE7' };

/** The do-it-together strip (with or without the ghost hand). */
export interface Together {
  goalId: HelpGoalId | null;
  words: string;
  code: string | null;
  /** Steps done when the strip opened. */
  step: number;
  since: number;
  /** The ghost hand shows; false after "I'll do it myself" (the next step stays visible). */
  hand: boolean;
  /** "Show me how": nothing is filed; a step that takes long becomes a quiet "hard to find" note. */
  showMe: boolean;
  /** The next step in words when there is no goal ("I'll do it myself" on a card). */
  note?: string;
  /** With no goal: the control to outline (a greyed-out button's answer, "Show me where"). */
  target?: string | null;
  sessionId: string | null;
}

export interface Watching {
  code: string;
  since: number;
  until: number;
}

/** A case handed to a person: the device sends its live steps for an hour. */
const HELPED_KEY = 'halley.help.helped';
const HELPED_MS = 60 * 60_000;
/** A step not done after this long, while showing how, is "hard to find". */
export const HARD_TO_FIND_MS = 60_000;

export function markHelped(code: string): void {
  try {
    window.localStorage.setItem(HELPED_KEY, JSON.stringify({ code, until: Date.now() + HELPED_MS, sentT: Date.now() - 10 * 60_000 }));
  } catch (err) {
    console.warn('[halley] help: could not remember the case a person is helping with', err);
  }
}

function helped(): { code: string; until: number; sentT: number } | null {
  try {
    const raw = window.localStorage.getItem(HELPED_KEY);
    const h = raw ? (JSON.parse(raw) as { code: string; until: number; sentT: number }) : null;
    return h && h.until > Date.now() ? h : null;
  } catch (err) {
    console.warn('[halley] help: could not read the case a person is helping with', err);
    return null;
  }
}

/** Events worth a helper's eye: what the person did and whether it worked. */
const liveKinds = new Set<HelpEvent['kind']>(['intent', 'tap', 'screen', 'request', 'live_message', 'assistant_run', 'error']);

/**
 * Sends the person's new steps on a case a person is helping with, every few seconds while it lasts.
 * Returns the stop function.
 */
export function startHelpedStream(everyMs = 5_000): () => void {
  const tick = () => {
    const h = helped();
    if (!h) return;
    const events = getRecorder()
      .snapshot()
      .events.filter((e) => e.t > h.sentT && liveKinds.has(e.kind) && !(e.kind === 'request' && e.route.startsWith('/api/help')));
    if (events.length === 0) return;
    const last = events.at(-1)!.t;
    void helpApi
      .enrichCase(h.code, { events: events.slice(-500) })
      .then(() => window.localStorage.setItem(HELPED_KEY, JSON.stringify({ ...h, sentT: last })))
      .catch((err) => console.warn('[halley] help: the live steps could not be sent yet', err));
  };
  const timer = setInterval(tick, everyMs);
  return () => clearInterval(timer);
}

/** The step's words when Help points at the way to its control (the phone's closed chat). */
const FALLBACK_LINES: Record<string, (line: string) => string> = {
  'chat.open': (line) => `Open the chat with the round button, then: ${line.charAt(0).toLowerCase()}${line.slice(1)}`,
};

/** How long the "Done" strip stays before it goes by itself (tests may shorten it). */
let doneStripMs = 6_000;
export function setDoneStripMs(ms: number): void {
  doneStripMs = ms;
}

/** The together strip: the goal, its steps ticking off, the next step, and the ghost hand. */
export function TogetherStrip({
  together,
  onClose,
  onNotNow,
  onToggleHand,
  onAchieved,
}: {
  together: Together;
  onClose: () => void;
  onNotNow: (state: HelpGoalState) => void;
  onToggleHand: () => void;
  onAchieved: (state: HelpGoalState) => void;
}) {
  const goal = together.goalId ? HELP_GOALS[together.goalId] : null;
  const [events, setEvents] = useState<HelpEvent[]>([]);
  const achievedRef = useRef(false);
  useEffect(() => {
    const rec = getRecorder();
    setEvents(rec.snapshot().events.filter((e) => e.t >= together.since));
    return rec.onEvent((e) => setEvents((prev) => [...prev, e].slice(-500)));
  }, [together.since]);
  const progress = together.goalId ? goalProgress(together.goalId, events, together.since, together.step) : null;
  const next = goal && progress && !progress.achieved ? goal.steps[progress.next]! : null;
  // The step's own control, or where to go for it (a phone's closed chat: the chat button)
  const { target, box } = useFirstTarget(together.hand && next?.target ? [next.target, ...(next.fallback ?? [])] : together.hand && !goal && together.target ? [together.target] : []);
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
  // Done: up out of the way at the top, where it never covers a reply arriving below (fix round 3)
  const place = progress?.achieved ? 'top' : stripPlacement(box, vh);
  // Never over the chat button (it may be what Help points at next)
  const chatBox = useTargetBox('chat.open');
  const lift = place === 'bottom' ? stripLift(chatBox, vh) : 0;
  const state = (over: Partial<HelpGoalState> = {}): HelpGoalState | null =>
    together.goalId && progress
      ? {
          goalId: together.goalId,
          words: together.words,
          confidence: 'confirmed',
          step: progress.next,
          steps: goal!.steps.length,
          since: together.since,
          achievedAt: progress.achieved ? new Date().toISOString() : null,
          paused: false,
          sessionId: together.sessionId,
          ...over,
        }
      : null;

  // The ending card, once the goal is ticked; it goes by itself after a few seconds (fix round 3)
  useEffect(() => {
    if (progress?.achieved && !achievedRef.current) {
      achievedRef.current = true;
      const s = state();
      if (s) onAchieved(s);
    }
    if (!progress?.achieved) return;
    const t = setTimeout(onClose, doneStripMs);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress?.achieved]);

  // Showing how: a step that takes long is quietly noted as hard to find (once per step)
  const noted = useRef(new Set<number>());
  useEffect(() => {
    if (!together.showMe || !progress || progress.achieved || !next) return;
    const i = progress.next;
    const t = setTimeout(() => {
      if (noted.current.has(i)) return;
      noted.current.add(i);
      void helpApi
        .note({ kind: 'hard_to_find', ...(next.target ? { helpId: next.target } : {}), route: window.location.pathname || '/' })
        .catch((err) => console.warn('[halley] help: the quiet note could not be filed', err));
    }, HARD_TO_FIND_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [together.showMe, progress?.next, progress?.achieved]);

  return (
    <>
      {target && together.hand && <GhostHand target={target} box={box} />}
      <div
        data-help-ui
        data-testid="help-together"
        data-place={place}
        role="status"
        className={`fixed inset-x-2 z-[395] mx-auto max-w-xl rounded-2xl border px-4 py-3 shadow-lg sm:inset-x-auto sm:left-1/2 sm:w-[36rem] sm:-translate-x-1/2 ${place === 'top' ? 'top-2' : 'bottom-2'}`}
        data-lift={lift || undefined}
        style={{ background: C.sheet, borderColor: C.border, color: C.ink, paddingBottom: place === 'bottom' ? 'max(0.75rem, env(safe-area-inset-bottom))' : undefined, ...(lift ? { bottom: lift } : {}) }}
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            {goal && progress ? (
              <>
                <p data-testid="help-goal-card" className="text-xs font-semibold" style={{ color: C.accent }}>
                  {goalCardLine(state()!)}
                </p>
                {progress.achieved ? (
                  <p data-testid="help-goal-done" className="mt-1 text-base font-semibold">
                    Done: {goal.doneLine}. Thanks for sticking with it.
                  </p>
                ) : (
                  <p data-testid="help-together-next" className="mt-1 text-base font-semibold">
                    {target && next?.target && target !== next.target ? (FALLBACK_LINES[target]?.(next.line) ?? next!.line) : next!.line}
                  </p>
                )}
                <ol className="mt-2 flex gap-1.5" aria-label="Steps">
                  {goal.steps.map((s, i) => (
                    <li key={s.id} data-done={progress.done[i] ? 'true' : 'false'} className="flex items-center gap-1 text-xs" style={{ color: progress.done[i] ? C.accent : C.soft }}>
                      <span className="flex h-4 w-4 items-center justify-center rounded-full border" style={{ borderColor: C.accent, background: progress.done[i] ? C.accent : 'transparent' }}>
                        {progress.done[i] && <Check className="h-3 w-3 text-white" />}
                      </span>
                      <span className="hidden sm:inline">Step {i + 1}</span>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <p data-testid="help-together-next" className="text-base font-semibold">
                Next: {together.note}
              </p>
            )}
          </div>
          <button type="button" aria-label="Close" data-testid="help-together-close" onClick={onClose} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full hover:bg-white/70">
            <X className="h-4 w-4" />
          </button>
        </div>
        {goal && progress && !progress.achieved && (
          <div className="mt-2 flex flex-wrap gap-3 text-sm">
            {next?.target && (
              <button type="button" data-testid="help-together-hand" className="inline-flex items-center gap-1 font-medium underline underline-offset-4" onClick={onToggleHand}>
                <Eye className="h-4 w-4" />
                {together.hand ? "I'll find it myself" : 'Show me where'}
              </button>
            )}
            <button type="button" data-testid="help-together-not-now" className="font-medium underline underline-offset-4" onClick={() => onNotNow(state({ paused: true })!)}>
              Not now
            </button>
          </div>
        )}
        {progress?.achieved && (
          <button type="button" className="mt-2 min-h-11 rounded-2xl px-4 text-sm font-semibold text-white" style={{ background: C.accent }} onClick={onClose}>
            Done
          </button>
        )}
      </div>
    </>
  );
}

/** Try it while I watch: high-detail capture for 2 minutes, with live narration. */
export function WatchStrip({ watching, onDone }: { watching: Watching; onDone: (finished: boolean) => void }) {
  const [events, setEvents] = useState<HelpEvent[]>([]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const rec = getRecorder();
    setEvents(rec.snapshot().events.filter((e) => e.t >= watching.since));
    const off = rec.onEvent((e) => setEvents((prev) => [...prev, e].slice(-300)));
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      off();
      clearInterval(t);
    };
  }, [watching.since]);
  const left = Math.max(0, Math.round((watching.until - now) / 1000));
  useEffect(() => {
    if (left === 0) onDone(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left === 0]);
  const lines = narrate(events);
  return (
    <div data-help-ui data-testid="help-watch" role="status" className="fixed inset-x-2 bottom-2 z-[395] mx-auto max-w-xl rounded-2xl border px-4 py-3 shadow-lg" style={{ background: C.sheet, borderColor: C.border, color: C.ink }}>
      <p className="text-xs font-semibold" style={{ color: C.accent }}>
        I'm watching · {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} left
      </p>
      <p className="mt-1 text-base font-semibold">{lines.length === 0 ? 'Try it now, the same way as before.' : lines.at(-1)}</p>
      {lines.length > 1 && (
        <ul data-testid="help-watch-lines" className="mt-1 text-sm" style={{ color: C.soft }}>
          {lines.slice(0, -1).map((l, i) => (
            <li key={`${i}-${l}`}>{l}</li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex gap-3">
        <button type="button" data-testid="help-watch-done" className="min-h-10 rounded-2xl px-4 text-sm font-semibold text-white" style={{ background: C.accent }} onClick={() => onDone(true)}>
          That's it
        </button>
        <button type="button" className="text-sm underline underline-offset-4" onClick={() => onDone(false)}>
          Stop watching
        </button>
      </div>
    </div>
  );
}

/** Starts watching a case: the server logs the device's request ids at debug level for 2 minutes. */
export async function beginWatch(code: string): Promise<Watching> {
  const rec = getRecorder();
  const since = Date.now();
  rec.setHighDetail(since + HELP_WATCH_MS);
  await helpApi.watch(code, 'running', rec.requestIdPrefix());
  return { code, since, until: since + HELP_WATCH_MS };
}

export function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return useCallback(() => ref.current, []);
}
