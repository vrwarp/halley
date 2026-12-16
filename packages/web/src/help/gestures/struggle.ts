/**
 * Struggle detection (concept §1, decision 2): repeated taps on the same thing, undo loops, going
 * back and forth between two screens, a disabled control tapped, the same question asked to the
 * assistant three times (decision 17 lets Help read what was typed to the assistant; it stays on
 * this device). Help answers with a gentle pulse of its button ("Looks fiddly. Want a hand?"),
 * never a pop-up, and files a quiet "people get stuck here" note (codes only).
 */
import type { HelpEvent, HelpStruggleKind } from '@halley/shared';

export interface StruggleSignal {
  kind: HelpStruggleKind;
  route: string | null;
  helpId: string | null;
}

export const STRUGGLE_LIMITS = {
  repeatTaps: 4,
  repeatWindowMs: 6_000,
  disabledTaps: 2,
  disabledWindowMs: 30_000,
  undos: 3,
  undoWindowMs: 90_000,
  /** A → B → A → B: this many screen changes between the same two screens. */
  backAndForth: 4,
  backAndForthWindowMs: 60_000,
  sameQuestions: 3,
  sameQuestionWindowMs: 30 * 60_000,
  /** The same kind of struggle is reported at most this often. */
  quietMs: 5 * 60_000,
};

/** Lower case, no punctuation, single spaces. */
export function normaliseQuestion(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** How alike two questions are: shared words over all words (0 to 1). */
export function questionSimilarity(a: string, b: string): number {
  const wa = new Set(normaliseQuestion(a).split(' ').filter(Boolean));
  const wb = new Set(normaliseQuestion(b).split(' ').filter(Boolean));
  if (wa.size === 0 || wb.size === 0) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / (wa.size + wb.size - shared);
}

/**
 * Places where repeated taps are the work, not struggle (fix round 1): watching a replay (stepping
 * through it), the Help board, a case page and the admin screens. No pulse and no note there.
 */
export function struggleQuietHere(screen: string | null, doc: Document | null = typeof document !== 'undefined' ? document : null): boolean {
  if (screen === 'help' || screen === 'help-admin' || screen === 'admin') return true;
  return Boolean(doc?.querySelector('[data-testid="replay"], [data-help-quiet]'));
}

export class StruggleWatcher {
  private taps: Array<{ t: number; key: string }> = [];
  private disabledTaps: Array<{ t: number; key: string }> = [];
  private undos: number[] = [];
  private screens: Array<{ t: number; route: string }> = [];
  private questions: Array<{ t: number; text: string }> = [];
  private lastFired = new Map<HelpStruggleKind, number>();
  private route: string | null = null;

  constructor(
    private readonly onStruggle: (s: StruggleSignal) => void,
    private readonly now: () => number = Date.now,
    readonly limits = STRUGGLE_LIMITS,
  ) {}

  private fire(kind: HelpStruggleKind, helpId: string | null): void {
    const t = this.now();
    const last = this.lastFired.get(kind);
    if (last !== undefined && t - last < this.limits.quietMs) return;
    this.lastFired.set(kind, t);
    this.onStruggle({ kind, route: this.route, helpId });
  }

  /** Feeds one flight-recorder event. */
  noteEvent(ev: HelpEvent): void {
    const t = ev.t;
    if (ev.kind === 'screen') {
      this.route = ev.route;
      this.screens = [...this.screens.filter((s) => t - s.t <= this.limits.backAndForthWindowMs), { t, route: ev.route }];
      const routes = this.screens.map((s) => s.route);
      const distinct = new Set(routes);
      if (routes.length >= this.limits.backAndForth + 1 && distinct.size === 2) {
        let alternating = true;
        for (let i = 1; i < routes.length; i++) if (routes[i] === routes[i - 1]) alternating = false;
        if (alternating) {
          this.screens = [];
          this.fire('back_and_forth', null);
        }
      }
    } else if (ev.kind === 'tap') {
      const key = ev.label ?? null;
      if (!key) return;
      if (ev.disabled) {
        this.disabledTaps = [...this.disabledTaps.filter((x) => t - x.t <= this.limits.disabledWindowMs), { t, key }];
        if (this.disabledTaps.filter((x) => x.key === key).length >= this.limits.disabledTaps) {
          this.disabledTaps = [];
          this.fire('disabled_tapped', key);
        }
        return;
      }
      this.taps = [...this.taps.filter((x) => t - x.t <= this.limits.repeatWindowMs), { t, key }];
      if (this.taps.filter((x) => x.key === key).length >= this.limits.repeatTaps) {
        this.taps = [];
        this.fire('repeated_taps', key);
      }
    } else if (ev.kind === 'intent' && ev.action === 'change.undo') {
      this.undos = [...this.undos.filter((u) => t - u <= this.limits.undoWindowMs), t];
      if (this.undos.length >= this.limits.undos) {
        this.undos = [];
        this.fire('undo_loop', 'chat.undo');
      }
    }
  }

  /** What the person typed to the assistant (kept only in memory, on this device). */
  noteAssistantQuestion(text: string, t = this.now()): void {
    if (!normaliseQuestion(text)) return;
    this.questions = [...this.questions.filter((q) => t - q.t <= this.limits.sameQuestionWindowMs), { t, text }];
    const alike = this.questions.filter((q) => questionSimilarity(q.text, text) >= 0.7);
    if (alike.length >= this.limits.sameQuestions) {
      this.questions = [];
      this.fire('same_question', 'composer-send');
    }
  }
}

/** The page's watcher (set by Help's provider); the composer tells it what was asked. */
let current: StruggleWatcher | null = null;
export function setStruggleWatcher(w: StruggleWatcher | null): void {
  current = w;
}
export function noteAssistantQuestion(text: string): void {
  try {
    current?.noteAssistantQuestion(text);
  } catch (err) {
    console.warn('[halley] help: struggle detection failed', err);
  }
}
