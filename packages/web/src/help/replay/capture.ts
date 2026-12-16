/**
 * Replay capture on the device (slice 6, owner decision 5: B first, then A), into the flight recorder
 * as ordinary events of the one schema:
 *
 * - **B, rebuilt from state** (`state` events): the screen and route, the draft's state, the Help card
 *   shown, which of Halley's own controls are on screen and greyed out, notices, scroll. Words (the
 *   draft's title, the latest chat turns, the Help card's line) go only in `inside`. Screens report
 *   their part with `setReplayState()`.
 * - **A, a masked recording of the Halley page** (`dom` events): each visible element's box and kind,
 *   text as a length (its words only in `inside.texts`), inputs never with their value, images grey,
 *   frames as labelled boxes. The site preview is an iframe and can't be recorded.
 *
 * Captures happen at moments that matter (a new screen, after a tap, a failure, Help opening) and
 * when the page settles after changes, never more than about once a second. Their cost counts toward
 * the recorder's budget; under pressure the recorder sheds A, then B (the step strip keeps going).
 */
import type { HelpDomNode, HelpEvent, HelpEventInput, InsideText } from '@halley/shared';
import type { FlightRecorder } from '../recorder.js';

const FIXED_LABEL = /^[a-z0-9][a-z0-9_.:-]{0,79}$/;
const CODE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const ROLE_BY_TAG: Record<string, string> = { BUTTON: 'button', A: 'link', INPUT: 'textbox', TEXTAREA: 'textbox', SELECT: 'listbox', SUMMARY: 'button', NAV: 'navigation', DIALOG: 'dialog' };
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'HEAD']);
const OPAQUE = new Set(['IMG', 'PICTURE', 'VIDEO', 'CANVAS', 'SVG', 'svg', 'AUDIO']);
export const MAX_DOM_NODES = 800;
const MAX_TEXT = 300;

/** What screens tell the replay about themselves (all optional; merged into the current state). */
export interface ReplayStatePart {
  draft?: { status?: string | null; preview?: 'ready' | 'starting' | 'stopped' | 'unknown'; changes?: number; publish?: string | null; busy?: boolean; mode?: string | null } | null;
  help?: { card: string; rhythm?: string | null; line?: string | null } | null;
  panel?: string | null;
  /** The draft's title (inside only). */
  title?: string | null;
  /** The latest chat turns (inside only). */
  turns?: Array<{ who: 'person' | 'assistant'; text: string }> | null;
}

interface CaptureState {
  screen: string;
  route: string;
  part: ReplayStatePart;
}

export interface ReplayCaptureOptions {
  doc?: Document;
  win?: Window;
  /** Delays (tests pass 0). */
  stateDelayMs?: number;
  frameDelayMs?: number;
  /** At most one masked frame this often (failures excepted). */
  minFrameGapMs?: number;
  now?: () => number;
  perfNow?: () => number;
}

let active: ReplayCapture | null = null;

/** A screen reports its state for replay B (the editor: the draft; Help: the card shown). */
export function setReplayState(part: ReplayStatePart): void {
  active?.set(part);
}

/** Asks for a masked frame now (Help opening, a failure shown). */
export function captureReplayFrame(cause: 'help' | 'failure'): void {
  active?.frameSoon(cause, 0);
}

export class ReplayCapture {
  private state: CaptureState = { screen: 'unknown', route: '/', part: {} };
  private lastStateJson = '';
  private lastFrameJson = '';
  private lastFrameAt = 0;
  private stateTimer: ReturnType<typeof setTimeout> | null = null;
  private frameTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingCause: 'screen' | 'tap' | 'failure' | 'help' | 'change' = 'change';
  private observer: MutationObserver | null = null;
  private unsubscribe: (() => void) | null = null;
  readonly doc: Document;
  readonly win: Window;
  private readonly o: Required<Omit<ReplayCaptureOptions, 'doc' | 'win'>>;

  constructor(
    private readonly recorder: FlightRecorder,
    opts: ReplayCaptureOptions = {},
  ) {
    this.doc = opts.doc ?? document;
    this.win = opts.win ?? window;
    this.o = {
      stateDelayMs: opts.stateDelayMs ?? 250,
      frameDelayMs: opts.frameDelayMs ?? 400,
      minFrameGapMs: opts.minFrameGapMs ?? 1000,
      now: opts.now ?? Date.now,
      perfNow: opts.perfNow ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now())),
    };
  }

  start(): void {
    this.unsubscribe = this.recorder.onEvent((ev) => this.onEvent(ev));
    if (typeof MutationObserver !== 'undefined' && this.doc.body) {
      this.observer = new MutationObserver(() => {
        this.stateSoon(this.o.stateDelayMs * 2);
        this.frameSoon('change', this.o.frameDelayMs * 3);
      });
      this.observer.observe(this.doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'data-testid', 'role'] });
    }
  }

  stop(): void {
    this.unsubscribe?.();
    this.observer?.disconnect();
    if (this.stateTimer) clearTimeout(this.stateTimer);
    if (this.frameTimer) clearTimeout(this.frameTimer);
  }

  set(part: ReplayStatePart): void {
    this.state = { ...this.state, part: { ...this.state.part, ...part } };
    this.stateSoon(this.o.stateDelayMs);
    if (part.help !== undefined) this.frameSoon('help', this.o.frameDelayMs);
  }

  private onEvent(ev: HelpEvent): void {
    if (ev.kind === 'screen') {
      this.state = { ...this.state, screen: ev.screen, route: ev.route };
      this.stateSoon(this.o.stateDelayMs);
      this.frameSoon('screen', this.o.frameDelayMs);
    } else if (ev.kind === 'tap' || (ev.kind === 'intent' && /^(assistant\.send|page\.create|draft\.create|publish\.start)$/.test(ev.action))) {
      // Typing and sending keep a frame of their own, so "Show words" has the words (fix round 1)
      this.stateSoon(this.o.stateDelayMs);
      this.frameSoon('tap', this.o.frameDelayMs);
    } else if ((ev.kind === 'request' && ev.outcome !== 'ok' && ev.outcome !== 'aborted') || ev.kind === 'error') {
      this.stateSoon(this.o.stateDelayMs);
      this.frameSoon('failure', this.o.frameDelayMs);
    }
  }

  private stateSoon(ms: number): void {
    if (this.stateTimer) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      this.captureState();
    }, ms);
  }

  frameSoon(cause: 'screen' | 'tap' | 'failure' | 'help' | 'change', ms: number): void {
    // A moment that matters wins over a quiet change
    if (cause !== 'change' || !this.frameTimer) this.pendingCause = cause;
    if (this.frameTimer) return;
    this.frameTimer = setTimeout(() => {
      this.frameTimer = null;
      const cause = this.pendingCause;
      this.pendingCause = 'change';
      const gap = this.o.now() - this.lastFrameAt;
      if (cause !== 'failure' && gap < this.o.minFrameGapMs) {
        this.frameSoon(cause, this.o.minFrameGapMs - gap);
        return;
      }
      this.captureFrame(cause);
    }, ms);
  }

  /** Replay B: records the current state (when it changed). Never throws into the page. */
  captureState(): boolean {
    if (!this.recorder.mediumAllowed('b')) return false;
    const t0 = this.o.perfNow();
    try {
      const ev = this.stateEvent();
      const json = JSON.stringify(ev);
      if (json === this.lastStateJson) return false;
      this.lastStateJson = json;
      return this.recorder.record(ev);
    } catch (err) {
      console.warn('[halley] help replay: a state could not be recorded', err);
      return false;
    } finally {
      this.recorder.noteWork(this.o.perfNow() - t0);
    }
  }

  stateEvent(): HelpEventInput {
    const { screen, route, part } = this.state;
    const controls: Array<{ label: string; disabled?: boolean }> = [];
    const seen = new Set<string>();
    for (const el of this.doc.querySelectorAll('[data-help-id], [data-testid]')) {
      if (controls.length >= 40) break;
      if (!isControl(el) || !this.visible(el)) continue;
      const label = labelOf(el);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      controls.push({ label, ...(isDisabled(el) ? { disabled: true } : {}) });
    }
    const notices: string[] = [];
    for (const el of this.doc.querySelectorAll('[role="alert"], [role="status"]')) {
      const label = labelOf(el);
      if (label && !notices.includes(label) && this.visible(el)) notices.push(label);
      if (notices.length >= 8) break;
    }
    const dialogs = [...this.doc.querySelectorAll('[role="dialog"]')].filter((el) => this.visible(el));
    const panel = part.panel ?? (dialogs.length ? labelOf(dialogs[dialogs.length - 1]!) : null);
    const scrollMax = Math.max(1, (this.doc.documentElement?.scrollHeight ?? 0) - (this.win.innerHeight ?? 0));
    const draft = part.draft
      ? {
          ...(part.draft.status && CODE.test(part.draft.status) ? { status: part.draft.status } : {}),
          ...(part.draft.preview ? { preview: part.draft.preview } : {}),
          ...(typeof part.draft.changes === 'number' ? { changes: Math.max(0, Math.round(part.draft.changes)) } : {}),
          ...(part.draft.publish && CODE.test(part.draft.publish) ? { publish: part.draft.publish } : {}),
          ...(typeof part.draft.busy === 'boolean' ? { busy: part.draft.busy } : {}),
          ...(part.draft.mode && CODE.test(part.draft.mode) ? { mode: part.draft.mode } : {}),
        }
      : null;
    const inside: InsideText = {
      ...(part.title ? { title: part.title.slice(0, 300) } : {}),
      ...(part.turns?.length ? { turns: part.turns.slice(-12).map((x) => ({ who: x.who, text: x.text.slice(0, 1000) })) } : {}),
      ...(part.help?.line ? { detail: part.help.line.slice(0, 2000) } : {}),
    };
    return {
      kind: 'state',
      screen: /^[a-z][a-z0-9_-]{0,39}$/.test(screen) ? screen : 'unknown',
      route,
      ...(panel && FIXED_LABEL.test(panel) ? { panel } : {}),
      ...(draft ? { draft } : {}),
      ...(part.help && FIXED_LABEL.test(part.help.card) ? { help: { card: part.help.card, ...(part.help.rhythm && CODE.test(part.help.rhythm) ? { rhythm: part.help.rhythm } : {}) } } : {}),
      ...(controls.length ? { controls } : {}),
      ...(notices.length ? { notices } : {}),
      ...(part.turns ? { turns: part.turns.length } : {}),
      scrollPct: Math.max(0, Math.min(100, Math.round(((this.win.scrollY ?? 0) / scrollMax) * 100))),
      vw: Math.round(this.win.innerWidth ?? 0),
      vh: Math.round(this.win.innerHeight ?? 0),
      ...(Object.keys(inside).length ? { inside } : {}),
    } as HelpEventInput;
  }

  /** Replay A: records a masked frame of the page (when it changed). Never throws into the page. */
  captureFrame(cause: 'screen' | 'tap' | 'failure' | 'help' | 'change'): boolean {
    if (!this.recorder.mediumAllowed('a')) return false;
    const t0 = this.o.perfNow();
    try {
      const frame = this.frameEvent(cause);
      const json = JSON.stringify(frame.nodes);
      if (json === this.lastFrameJson) return false;
      this.lastFrameJson = json;
      this.lastFrameAt = this.o.now();
      return this.recorder.record(frame as HelpEventInput);
    } catch (err) {
      console.warn('[halley] help replay: a frame could not be recorded', err);
      return false;
    } finally {
      this.recorder.noteWork(this.o.perfNow() - t0);
    }
  }

  frameEvent(cause: 'screen' | 'tap' | 'failure' | 'help' | 'change'): { kind: 'dom'; cause: typeof cause; vw: number; vh: number; scrollY: number; nodes: HelpDomNode[]; truncated?: boolean; inside?: InsideText } {
    const vw = Math.round(this.win.innerWidth ?? 0);
    const vh = Math.round(this.win.innerHeight ?? 0);
    const nodes: HelpDomNode[] = [];
    const texts: string[] = [];
    let truncated = false;
    let styled = 0;
    const walk = (el: Element, parent: number) => {
      if (nodes.length >= MAX_DOM_NODES) {
        truncated = true;
        return;
      }
      if (SKIP.has(el.tagName)) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0 && el.getClientRects().length === 0) return;
      // Off screen by more than a screen: not in the frame
      if (rect.bottom < -vh || rect.top > vh * 2 || rect.right < 0 || rect.left > vw) return;
      const tag = el.tagName.toLowerCase();
      const node: HelpDomNode = {
        p: parent,
        tag: /^[a-z][a-z0-9-]{0,15}$/.test(tag) ? tag : 'el',
        x: clampPx(rect.left),
        y: clampPx(rect.top),
        w: clampPx(rect.width),
        h: clampPx(rect.height),
      };
      const label = labelOf(el);
      if (label) node.label = label;
      const role = roleOf(el);
      if (role) node.role = role;
      if (isDisabled(el)) node.disabled = true;
      const index = nodes.length;
      nodes.push(node);
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        node.frame = isPreviewFrame(el) ? 'preview' : 'other';
        return;
      }
      if (OPAQUE.has(el.tagName)) {
        node.img = true;
        return;
      }
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
        // Never the value: only that something is there
        node.input = true;
        const value = (el as HTMLInputElement).value ?? '';
        if (value.length) node.text = Math.min(value.length, 100_000);
        return;
      }
      // The element's own words (direct text), as a length; the words only inside
      let own = '';
      for (const child of el.childNodes) if (child.nodeType === 3) own += child.textContent ?? '';
      own = own.replace(/\s+/g, ' ').trim();
      if (own) {
        node.text = Math.min(own.length, 100_000);
        if (texts.length < 800) {
          node.ti = texts.length;
          texts.push(own.slice(0, MAX_TEXT));
        }
      }
      // Halley's own colours, for the big pieces and the controls (computed styles cost: at most 150)
      if (styled < 150 && (label || rect.width * rect.height > vw * vh * 0.01)) {
        styled++;
        const bg = hexColour(this.win.getComputedStyle?.(el).backgroundColor ?? '');
        if (bg) node.bg = bg;
      }
      for (const child of el.children) walk(child, index);
    };
    if (this.doc.body) walk(this.doc.body, -1);
    return {
      kind: 'dom',
      cause,
      vw,
      vh,
      scrollY: clampPx(this.win.scrollY ?? 0),
      nodes,
      ...(truncated ? { truncated: true } : {}),
      ...(texts.length ? { inside: { texts } } : {}),
    };
  }

  private visible(el: Element): boolean {
    const r = el.getBoundingClientRect();
    return (r.width > 0 && r.height > 0) || el.getClientRects().length > 0;
  }
}

/** Starts replay capture for the page's recorder (from `installHelpRecorder`). */
export function installReplayCapture(recorder: FlightRecorder, opts: ReplayCaptureOptions = {}): ReplayCapture {
  active?.stop();
  active = new ReplayCapture(recorder, opts);
  active.start();
  return active;
}

export function stopReplayCapture(): void {
  active?.stop();
  active = null;
}

function labelOf(el: Element): string | null {
  const raw = el.getAttribute('data-help-id') ?? el.getAttribute('data-testid') ?? '';
  return FIXED_LABEL.test(raw) ? raw : null;
}

function roleOf(el: Element): string | null {
  const r = el.getAttribute('role');
  if (r && /^[a-z]{1,24}$/.test(r)) return r;
  return ROLE_BY_TAG[el.tagName] ?? null;
}

function isControl(el: Element): boolean {
  return /^(BUTTON|A|INPUT|TEXTAREA|SELECT|SUMMARY)$/.test(el.tagName) || el.getAttribute('role') === 'button' || el.hasAttribute('disabled');
}

function isDisabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
}

function isPreviewFrame(el: Element): boolean {
  const src = el.getAttribute('src') ?? '';
  return src.includes('/p/') || /preview/.test(`${el.getAttribute('data-testid') ?? ''} ${el.getAttribute('title') ?? ''}`.toLowerCase());
}

function clampPx(n: number): number {
  return Math.max(-100_000, Math.min(100_000, Math.round(n)));
}

/** `rgb(47, 93, 74)` → `#2f5d4a`; transparent → null. */
export function hexColour(css: string): string | null {
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(css.trim());
  if (!m) return null;
  if (m[4] !== undefined && Number(m[4]) < 0.5) return null;
  return `#${[m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('')}`;
}
