/**
 * Halley Help: replay (R10, owner decision 5), rebuilt from the one event format in `help-events.ts`.
 *
 * One builder, used on the device (the person's own short replay, even with Halley's server away)
 * and on the server (the full replay with the server's lines):
 *
 * - **the step strip** (low fidelity): one line per meaningful event, in plain words inside the
 *   church and as a masked line (ids, Halley's own labels, route templates, statuses) for anything
 *   that leaves;
 * - **the storyboard** (low-plus): a thumbnail per step, with a ring where they tapped;
 * - **medium fidelity B** (rebuilt from state, `state` events) and **A** (a masked recording of the
 *   Halley page, `dom` events), stepped on the same scrubber;
 * - **the server's replay**: its log lines on the same scrubber, joined to the device's steps by
 *   request id (`b-<session>-<counter>`), run id and message id, on one clock: the device's times are
 *   moved by the offset it measured from `X-Halley-Time`.
 */
import { z } from 'zod';
import {
  HelpEventSchema,
  isMediumEvent,
  toExportableEvent,
  type ExportableHelpEvent,
  type HelpDomEvent,
  type HelpDomNode,
  type HelpEvent,
  type HelpStateEvent,
  type PreviewLoadCause,
} from './help-events.js';

export const HELP_REPLAY_VERSION = 1 as const;

export const HELP_REPLAY_LAYER_STATES = ['present', 'none', 'shed', 'evicted'] as const;
export type HelpReplayLayerState = (typeof HELP_REPLAY_LAYER_STATES)[number];

export const HelpReplayLayerSchema = z.object({
  state: z.enum(HELP_REPLAY_LAYER_STATES),
  count: z.number().int().min(0),
  /** Why it isn't there (plain words), when it isn't. */
  why: z.string().nullable(),
});
export type HelpReplayLayer = z.infer<typeof HelpReplayLayerSchema>;

export const HelpReplayServerLineSchema = z.object({
  /** On Halley's clock, epoch ms. */
  at: z.number(),
  component: z.string(),
  level: z.string(),
  code: z.string().nullable(),
  requestId: z.string().nullable(),
  runId: z.string().nullable(),
  status: z.number().nullable(),
  ms: z.number().nullable(),
  /** The line's own words (inside only; null when masked). */
  text: z.string().nullable(),
  /** The device step this line belongs to (joined by id), or null. */
  step: z.number().int().nullable(),
});
export type HelpReplayServerLine = z.infer<typeof HelpReplayServerLineSchema>;

export const HelpReplayStepSchema = z.object({
  i: z.number().int(),
  /** On Halley's clock (device time moved by the measured offset), epoch ms. */
  at: z.number(),
  /** The device's own time, epoch ms. */
  t: z.number(),
  kind: z.string(),
  /** In plain words, from Halley's own labels (never words the person typed). */
  line: z.string(),
  /** The masked step-strip line (what may leave the church, before the export gate checks it). */
  masked: z.string(),
  failed: z.boolean(),
  requestId: z.string().nullable(),
  /** The control tapped, by Halley's fixed label. */
  label: z.string().nullable(),
  /** The rebuilt screen (B) and masked frame (A) at this step: indexes into `states` / `frames`. */
  state: z.number().int().nullable(),
  frame: z.number().int().nullable(),
  /** Server lines joined to this step by id. */
  server: z.array(z.number().int()),
  /** One of Help's own steps (its sheet, cards, calls): folded away in the storyboards (fix round 1). */
  help: z.boolean().default(false),
  /** The step in the person's words ("You pressed Publish"), for their own replay. */
  person: z.string().nullable().default(null),
});
export type HelpReplayStep = z.infer<typeof HelpReplayStepSchema>;

export const HelpReplaySchema = z.object({
  v: z.literal(HELP_REPLAY_VERSION),
  code: z.string(),
  /** True when every word is masked (inside-only fields removed). */
  masked: z.boolean(),
  clock: z.object({ offsetMs: z.number(), source: z.enum(['requests', 'none']), samples: z.number().int() }),
  start: z.number(),
  end: z.number(),
  steps: z.array(HelpReplayStepSchema),
  /** The step where it failed, if one did. */
  failure: z.number().int().nullable(),
  states: z.array(z.object({ at: z.number(), ev: HelpEventSchema })),
  frames: z.array(z.object({ at: z.number(), ev: HelpEventSchema })),
  server: z.array(HelpReplayServerLineSchema),
  layers: z.object({ strip: HelpReplayLayerSchema, b: HelpReplayLayerSchema, a: HelpReplayLayerSchema, server: HelpReplayLayerSchema }),
  /** Plain lines shown with the replay ("The site preview can't be recorded …"). */
  notes: z.array(z.string()),
});
export type HelpReplay = Omit<z.infer<typeof HelpReplaySchema>, 'states' | 'frames'> & {
  states: Array<{ at: number; ev: HelpStateEvent }>;
  frames: Array<{ at: number; ev: HelpDomEvent }>;
};

/** A server log line as the replay takes it (the control plane maps its evidence lines to this). */
export interface HelpReplayServerInput {
  ts: string;
  component: string;
  level: string;
  code?: string | null;
  requestId?: string | null;
  runId?: string | null;
  status?: number | null;
  ms?: number | null;
  /** The line's own words (stays inside). */
  msg?: string | null;
}

export const PREVIEW_NOT_RECORDED_NOTE = "The site preview inside the editor can't be recorded. It shows as a gray box.";

// ---------------------------------------------------------------------------------------------
// The step strip: one line per event, plain and masked
// ---------------------------------------------------------------------------------------------

/** Admits a value of a kind for a masked line (the export gate's `maybe` on the server). */
export type StripCheck = (kind: 'label' | 'route' | 'id' | 'code', value: string) => string | null;

const identity: StripCheck = (_k, v) => v;

/**
 * The masked step-strip line for one exportable event, or null when the event is not a step
 * (`stepStrip` in the control plane runs this through the export gate).
 */
export function stepStripLine(ex: ExportableHelpEvent, v: StripCheck = identity): string | null {
  if (ex.kind === 'screen') return `screen \`${v('label', ex.screen) ?? '?'}\` \`${v('route', ex.route) ?? '?'}\``;
  if (ex.kind === 'intent') return `intent \`${v('label', ex.action) ?? '?'}\``;
  if (ex.kind === 'tap') return `tap ${ex.role}${ex.label ? ` \`${v('label', ex.label) ?? '?'}\`` : ''}${ex.disabled ? ' (disabled)' : ''}`;
  if (ex.kind === 'request' && (ex.outcome !== 'ok' || /^(POST|PUT|PATCH|DELETE)$/.test(ex.method)))
    return `${ex.method} \`${v('route', ex.route) ?? '?'}\` → ${ex.status ?? ex.outcome}${ex.ms !== undefined ? ` (${Math.round(ex.ms)} ms)` : ''} [\`${v('id', ex.requestId) ?? '?'}\`]`;
  if (ex.kind === 'error') return `error \`${v('code', ex.name) ?? 'Error'}\``;
  if (ex.kind === 'live_connection' && ex.state !== 'open') return `live connection ${ex.state}`;
  if (ex.kind === 'preview_load') return previewLoadLine(ex.cause, ex.sinceMs);
  if (ex.kind === 'network') return `network ${ex.online ? 'online' : 'offline'}`;
  if (ex.kind === 'freeze') return `page froze ${Math.round(ex.ms)} ms`;
  return null;
}

/** Opening another page is a `screen` step already. */
function previewLoadLine(cause: PreviewLoadCause, sinceMs?: number): string | null {
  if (cause === 'navigate') return null;
  if (cause === 'open') return 'preview opened';
  return `preview reloaded: ${cause}${sinceMs === undefined ? '' : ` (${(sinceMs / 1000).toFixed(1)} s after the previous load)`}`;
}

const PREVIEW_CAUSE_WORDS: Record<Exclude<PreviewLoadCause, 'open' | 'navigate'>, string> = {
  button: 'someone asked for it',
  undo: 'a change was undone',
  site_update: 'updates from the live website were added',
  page_action: 'a page was changed or finished',
  turn_end: 'the assistant finished',
  checkpoint: 'a change was saved',
  resumed: 'the preview had been paused',
  reconnect: 'the connection came back',
  recovery: 'the page had not loaded properly',
  starting: 'the preview was still starting',
  server_ready: 'the preview had started',
  file_change: 'a site file changed',
  missed_change: 'a change was noticed late',
  server_restart: 'the preview server had restarted',
  dev_server: 'the preview server asked for it, with no known file change',
  edit: 'an edit needed it',
  edit_conflict: 'the text had changed in the meantime',
  other: 'the editor asked for it',
  unexplained: 'Halley does not know why',
};

const SCREEN_WORDS: Record<string, string> = {
  dashboard: 'the list of drafts',
  editor: 'the editor',
  signin: 'the sign-in page',
  'sign-in': 'the sign-in page',
  admin: 'the admin screen',
  help: 'My help',
  'help-admin': 'the Help board',
};

const LABEL_WORDS: Record<string, string> = {
  'help-button': 'Help',
  'editor.publish': 'Publish',
  'publish-confirm': 'Publish (confirm)',
  'publish-button': 'Publish',
  'composer-input': 'the assistant box',
  'composer.send': 'Send',
  'chat.undo': 'Undo',
  'chat.add': 'Add',
  'page.new': 'New page',
  'page.create': 'Create page',
  'dashboard.new-edit': 'New edit',
  'dashboard.title': 'the box for what to change',
  'preview.edit-mode': 'Edit',
  'preview.edit-done': 'Done editing',
  'chat.edit-yourself': 'Edit it yourself',
  'page.switcher': 'the page list',
  'chat.open': 'the chat button',
  'editor.more': 'More actions',
  'composer-send': 'Send',
  'error-card.get-help': 'Get help',
  'error-card.try-again': 'Try again',
  'help-send-now': 'Send it',
  'help-tell-more': 'Walk me through it',
  'help-card': 'a Help card',
  'help-close': 'Close Help',
  'help-type-instead': 'Type or say it instead',
  'help-show-me-how': 'Show me how to do something',
  'help-own-replay': 'Want to see what happened?',
  'didnt-work.publish': "That didn't work",
  'didnt-work.upload': "That didn't work",
  'didnt-work.assistant': "Didn't work",
  'didnt-work.save': "That didn't work",
  'error-card.carry-on': 'Carry on',
};

/**
 * Help's own steps: its sheet, cards and lights (taps on `help-…` controls, the error card's and
 * "That didn't work" buttons), its own intents (`help.open`) and its own calls (`/api/help/…`). They
 * stay in Halley's replay, folded into one line; the GitHub step strip, the fingerprint and the
 * reproduction leave them out or collapse them (fix round 1: the person's steps, not Help's).
 */
export function isHelpOwnEvent(ev: { kind: string; action?: string; label?: string; route?: string }): boolean {
  if (ev.kind === 'intent') return typeof ev.action === 'string' && ev.action.startsWith('help.');
  if (ev.kind === 'tap') return typeof ev.label === 'string' && /^(help[-.]|didnt-work[-.]|error-card\.)/.test(ev.label);
  if (ev.kind === 'request') return typeof ev.route === 'string' && ev.route.startsWith('/api/help');
  return false;
}

/** Routine background calls (status, polling): counted, not listed, beside a failure. */
export function isRoutineRequest(r: { method?: string; route?: string; outcome?: string; status?: number }): boolean {
  if (r.outcome !== undefined && r.outcome !== 'ok') return false;
  if (r.method && r.method !== 'GET') return false;
  return typeof r.route === 'string' && /^\/api\/(help\/|email\/waiting|history|sessions$|auth\/me$|health)/.test(r.route);
}

/** Halley has its own words for this label (a person's picture shows no other name, decision 78). */
export function labelKnown(label: string): boolean {
  return label in LABEL_WORDS || /error-card$/.test(label);
}

/** Halley's own label in words: `editor.publish` → "Publish", `page.switcher` → "page switcher". */
export function labelWords(label: string): string {
  // An error card is "That didn't work", its own title, never its internal name (fix round 5: "publish error card")
  if (/error-card$/.test(label)) return "That didn't work";
  return LABEL_WORDS[label] ?? label.replace(/^help-answer-/, 'answer ').replace(/[._:-]+/g, ' ').trim();
}

const ACTION_WORDS: Record<string, string> = {
  'publish.start': 'Pressed Publish',
  'publish.open': 'Opened Publish',
  'image.upload': 'Added a picture',
  'page.create': 'Added a page',
  'page.create.open': 'Started a new page',
  'draft.create': 'Started a new draft',
  'draft.sync': 'Saved changes',
  'assistant.send': 'Asked the assistant',
  'change.undo': 'Undid a change',
  'preview.restart': 'Restarted the preview',
};

function withIndefiniteArticle(noun: string): string {
  return /^[aeiou]/i.test(noun.trim()) ? `an ${noun}` : `a ${noun}`;
}

/** One event in plain words (inside the church; never words the person typed), or null. */
export function stepPlainLine(ev: HelpEvent): string | null {
  switch (ev.kind) {
    case 'screen':
      return `Opened ${SCREEN_WORDS[ev.screen] ?? ev.screen.replace(/[-_]/g, ' ')}.`;
    case 'intent':
      if (ev.action.startsWith('help.')) return null;
      return `${ACTION_WORDS[ev.action] ?? `Started ${ev.action.replace(/[._]/g, ' ')}`}.`;
    case 'tap':
      // Help's own controls in Help's words ("In Help: Close Help"), never as ids
      if (ev.label && isHelpOwnEvent(ev)) return `In Help: ${ev.label.startsWith('help-answer-') ? 'chose an answer' : labelWords(ev.label)}.`;
      return `Tapped ${ev.label ? labelWords(ev.label) : withIndefiniteArticle(ev.role)}${ev.disabled ? ' (it was grayed out)' : ''}.`;
    case 'request':
      if (ev.outcome === 'ok') return /^(POST|PUT|PATCH|DELETE)$/.test(ev.method) && !isHelpOwnEvent(ev) ? `Halley received it (${ev.status ?? 200}).` : null;
      if (ev.outcome === 'hanging' || ev.outcome === 'timeout') return "Halley didn't answer.";
      if (ev.outcome === 'network_error') return "The device couldn't reach Halley.";
      if (ev.outcome === 'aborted') return null;
      return `It failed (${ev.status ?? ev.outcome}).`;
    case 'error':
      return 'Halley stopped on the screen.';
    case 'live_connection':
      return ev.state === 'drop' ? 'The live connection dropped.' : ev.state === 'reconnect' ? 'The live connection came back.' : null;
    case 'preview_load':
      if (ev.cause === 'navigate') return null;
      return ev.cause === 'open' ? 'The preview opened.' : `The preview reloaded: ${PREVIEW_CAUSE_WORDS[ev.cause]}.`;
    case 'network':
      return ev.online ? 'The device was online.' : 'The device went offline.';
    case 'freeze':
      return `The page froze for ${Math.round(ev.ms / 100) / 10} s.`;
    case 'assistant_run':
      return ev.phase === 'start' ? 'The assistant started.' : ev.outcome === 'ok' ? 'The assistant finished.' : 'The assistant stopped with a problem.';
    default:
      return null;
  }
}

/**
 * The step in the person's own words, for their replay (fix round 1): no codes, no times, no Help.
 * "You opened the editor", "You pressed Publish", "This is where Halley stopped. Not you."
 */
export function personStepLine(ev: HelpEvent, failed: boolean): string | null {
  if (isHelpOwnEvent(ev)) return null;
  if (failed) return 'This is where Halley stopped. Not you.';
  switch (ev.kind) {
    case 'screen':
      return `You opened ${SCREEN_WORDS[ev.screen] ?? ev.screen.replace(/[-_]/g, ' ')}.`;
    case 'tap':
      return ev.label ? `You pressed ${labelWords(ev.label)}${ev.disabled ? ' (it was grayed out)' : ''}.` : null;
    case 'intent': {
      const w = ACTION_WORDS[ev.action];
      return w ? `You ${w.charAt(0).toLowerCase()}${w.slice(1)}.` : null;
    }
    case 'network':
      return ev.online ? null : 'Your device went offline.';
    default:
      return null;
  }
}

function isFailed(ev: HelpEvent): boolean {
  if (ev.kind === 'request') return ev.outcome !== 'ok' && ev.outcome !== 'aborted';
  if (ev.kind === 'error') return ev.source !== 'caught';
  if (ev.kind === 'assistant_run') return ev.phase === 'end' && ev.outcome === 'error';
  return false;
}

// ---------------------------------------------------------------------------------------------
// The replay
// ---------------------------------------------------------------------------------------------

/** The device clock's offset from Halley's (median of the requests' measured offsets). */
export function clockOffset(events: HelpEvent[]): HelpReplay['clock'] {
  const samples = events.flatMap((e) => (e.kind === 'request' && typeof e.clockOffsetMs === 'number' ? [e.clockOffsetMs] : []));
  if (samples.length > 0) {
    const sorted = [...samples].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
    return { offsetMs: median, source: 'requests', samples: samples.length };
  }
  return { offsetMs: 0, source: 'none', samples: 0 };
}

export interface BuildReplayInput {
  code: string;
  /** Every event the case has (core and medium), in any order. */
  events: HelpEvent[];
  server?: HelpReplayServerInput[];
  /** What the server knows about layers it could not keep (shed under pressure, evicted by retention). */
  layers?: Partial<Record<'b' | 'a' | 'server', Pick<HelpReplayLayer, 'state' | 'why'>>>;
  /** Extra plain notes (the device trail was partial …). */
  notes?: string[];
  /** Mask every word (for anyone not allowed to see them, and the outward step strip). */
  masked?: boolean;
  /** Steps at most (the newest kept). */
  maxSteps?: number;
}

/** Builds the replay: the step strip, both medium layers and the server's lines on one scrubber. */
export function buildHelpReplay(input: BuildReplayInput): HelpReplay {
  const all = [...input.events].sort((a, b) => a.t - b.t || a.seq - b.seq);
  const seen = new Set<string>();
  const events = all.filter((e) => {
    const k = `${e.t}:${e.seq}:${e.kind}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const core = events.filter((e) => !isMediumEvent(e));
  const clock = clockOffset(core);
  const on = (t: number) => t + clock.offsetMs;
  const masked = input.masked === true;

  const states = events
    .filter((e): e is HelpStateEvent => e.kind === 'state')
    .map((ev) => ({ at: on(ev.t), ev: masked ? stripInside(ev) : ev }));
  const frames = events
    .filter((e): e is HelpDomEvent => e.kind === 'dom')
    .map((ev) => ({ at: on(ev.t), ev: masked ? stripInside(ev) : ev }));

  // Steps
  let steps: HelpReplayStep[] = [];
  let lastScreen = '';
  for (const ev of core) {
    if (ev.kind === 'screen') {
      if (ev.screen === lastScreen) continue;
      lastScreen = ev.screen;
    }
    const line = stepPlainLine(ev);
    if (!line) continue;
    const ex = toExportableEvent(ev);
    const maskedLine = (ex && stepStripLine(ex)) ?? `${ev.kind}`;
    const at = on(ev.t);
    steps.push({
      i: 0,
      at,
      t: ev.t,
      kind: ev.kind,
      line,
      masked: maskedLine,
      failed: isFailed(ev),
      requestId: ev.kind === 'request' ? ev.requestId : ev.kind === 'assistant_run' ? (ev.runId ?? null) : null,
      label: ev.kind === 'tap' ? (ev.label ?? null) : null,
      help: isHelpOwnEvent(ev),
      person: personStepLine(ev, isFailed(ev)),
      // A failure's own frame is taken just after it (the screen showing it): use that one, not the
      // keyframe before (fix round 1: "It failed (502)" showed an earlier screen)
      state: isFailed(ev) ? (firstIndexWithin(states, at, at + FAILURE_FRAME_MS) ?? lastIndexAtOrBefore(states, at + 50)) : lastIndexAtOrBefore(states, at + 50),
      frame: isFailed(ev) ? (firstIndexWithin(frames, at, at + FAILURE_FRAME_MS) ?? lastIndexAtOrBefore(frames, at + 50)) : lastIndexAtOrBefore(frames, at + 50),
      server: [],
    });
  }
  // The tap already said what was pressed: the intent it started isn't told again, nor as done when it
  // failed (fix round 6: "You pressed Publish (confirm)." then "You pressed Publish."; "You started a new
  // draft." before "That didn't work")
  for (let i = 1; i < steps.length; i++) {
    const s = steps[i]!;
    if (s.kind !== 'intent' || !s.person) continue;
    const before = steps.slice(0, i).reverse().find((x) => x.person && !x.help);
    if (before?.kind === 'tap' && s.at - before.at < 5_000) s.person = null;
  }
  const max = input.maxSteps ?? 300;
  if (steps.length > max) steps = steps.slice(-max);
  steps.forEach((s, i) => (s.i = i));

  // The server's lines, on Halley's clock, joined to steps by id
  const byId = new Map<string, number>();
  for (const s of steps) if (s.requestId) byId.set(s.requestId, s.i);
  for (const ev of core) {
    // echoed ids and live-connection messages point at the step of the same moment
    if (ev.kind === 'request' && ev.echoedId && ev.echoedId !== ev.requestId) {
      const step = byId.get(ev.requestId);
      if (step !== undefined) byId.set(ev.echoedId, step);
    }
    if (ev.kind === 'live_message' && ev.msgId) {
      const near = lastIndexAtOrBefore(steps, on(ev.t) + 50);
      if (near !== null) byId.set(ev.msgId, near);
    }
  }
  const server: HelpReplayServerLine[] = (input.server ?? [])
    .map((l) => {
      const at = Date.parse(l.ts);
      const step = (l.requestId ? byId.get(l.requestId) : undefined) ?? (l.runId ? byId.get(l.runId) : undefined) ?? null;
      return {
        at: Number.isFinite(at) ? at : 0,
        component: l.component,
        level: l.level,
        code: l.code ?? null,
        requestId: l.requestId ?? null,
        runId: l.runId ?? null,
        status: l.status ?? null,
        ms: l.ms ?? null,
        text: masked ? null : (l.msg ?? null),
        step,
      };
    })
    .sort((a, b) => a.at - b.at);
  server.forEach((l, i) => {
    if (l.step !== null) steps[l.step]?.server.push(i);
  });

  const failure = steps.find((s) => s.failed)?.i ?? null;
  const times = [...steps.map((s) => s.at), ...states.map((s) => s.at), ...frames.map((f) => f.at), ...server.map((l) => l.at)].filter((x) => x > 0);
  const layer = (key: 'b' | 'a' | 'server', count: number): HelpReplayLayer => {
    const given = input.layers?.[key];
    if (count > 0) return { state: 'present', count, why: null };
    if (given && given.state !== 'present') return { state: given.state, count: 0, why: given.why ?? null };
    return { state: 'none', count: 0, why: null };
  };
  const notes = [...(input.notes ?? [])];
  if (frames.some((f) => f.ev.nodes.some((n) => n.frame === 'preview'))) notes.push(PREVIEW_NOT_RECORDED_NOTE);
  return {
    v: HELP_REPLAY_VERSION,
    code: input.code,
    masked,
    clock,
    start: times.length ? Math.min(...times) : 0,
    end: times.length ? Math.max(...times) : 0,
    steps,
    failure,
    states,
    frames,
    server,
    layers: {
      strip: { state: steps.length ? 'present' : 'none', count: steps.length, why: null },
      b: layer('b', states.length),
      a: layer('a', frames.length),
      server: layer('server', server.length),
    },
    notes,
  };
}

/** The same replay with every word removed (the default for the masked recording, and for export). */
export function maskReplay(r: HelpReplay): HelpReplay {
  return {
    ...r,
    masked: true,
    states: r.states.map((s) => ({ ...s, ev: stripInside(s.ev) })),
    frames: r.frames.map((f) => ({ ...f, ev: stripInside(f.ev) })),
    server: r.server.map((l) => ({ ...l, text: null })),
  };
}

function stripInside<E extends HelpEvent>(ev: E): E {
  const { inside: _inside, ...rest } = ev as E & { inside?: unknown };
  return rest as E;
}

/** How long after a failure its own frame may come (the recorder takes it a moment later). */
const FAILURE_FRAME_MS = 3000;

/** The first item strictly after `from` and at or before `to`, or null. */
function firstIndexWithin(list: Array<{ at: number }>, from: number, to: number): number | null {
  for (let i = 0; i < list.length; i++) {
    const t = list[i]!.at;
    if (t > from && t <= to) return i;
    if (t > to) break;
  }
  return null;
}

function lastIndexAtOrBefore(list: Array<{ at: number }>, at: number): number | null {
  let found: number | null = null;
  for (let i = 0; i < list.length; i++) {
    if (list[i]!.at <= at) found = i;
    else break;
  }
  return found;
}

/** Where the replay's scrubber is: the step at or before a time. */
export function stepAt(r: Pick<HelpReplay, 'steps'>, at: number): number | null {
  return lastIndexAtOrBefore(r.steps, at);
}

// ---------------------------------------------------------------------------------------------
// The storyboard: a thumbnail per step, a ring where they tapped
// ---------------------------------------------------------------------------------------------

export interface HelpStoryboardPanel {
  step: number;
  line: string;
  failure: boolean;
  /** Where they tapped, in the frame's coordinates, when the masked recording shows it. */
  ring: { x: number; y: number; w: number; h: number } | null;
  frame: number | null;
  state: number | null;
}

/** The box of the control with Halley's `label` in a masked frame, or null. */
export function ringFor(frame: HelpDomEvent | null | undefined, label: string | null): HelpStoryboardPanel['ring'] {
  if (!frame || !label) return null;
  const n = frame.nodes.find((x: HelpDomNode) => x.label === label);
  return n ? { x: n.x, y: n.y, w: n.w, h: n.h } : null;
}

/**
 * The storyboard: screens, taps and the failure, at most `max` panels, always keeping the failure
 * and what led to it.
 */
export function storyboard(r: HelpReplay, max = 8, opts: { person?: boolean } = {}): HelpStoryboardPanel[] {
  // Help's own steps never make a panel; the person's storyboard keeps only steps with their words
  const picked = r.steps.filter((s) => !s.help && (s.kind === 'screen' || s.kind === 'tap' || s.kind === 'intent' || s.failed) && (!opts.person || s.person));
  let panels = picked;
  // One rule on every day (fix round 8): where Halley stopped is the first failed step the storyboard
  // shows (the failure itself may be one of Help's own steps, which are never drawn)
  const failure = r.failure !== null && !picked.some((s) => s.i === r.failure) ? (picked.find((s) => s.failed)?.i ?? r.failure) : r.failure;
  if (panels.length > max) {
    const failAt = failure === null ? panels.length - 1 : Math.max(0, panels.findIndex((p) => p.i === failure));
    const end = Math.min(panels.length, failAt + 2);
    panels = panels.slice(Math.max(0, end - max), end);
  }
  return panels.map((s) => ({
    step: s.i,
    // "This is where Halley stopped" once, on the failing step only (fix round 4)
    line: opts.person ? (s.failed && s.i !== failure ? "That didn't go through." : s.i === failure ? 'This is where Halley stopped. Not you.' : (s.person ?? s.line)) : s.line,
    failure: s.i === failure,
    ring: s.kind === 'tap' ? ringFor(s.frame !== null ? r.frames[s.frame]?.ev : null, s.label) : null,
    frame: s.frame,
    state: s.state,
  }));
}

// ---------------------------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------------------------

/** `POST /api/help/cases/:code/replay`: the medium layers follow the core case (concept §4 size budget). */
export const HelpReplayUploadRequestSchema = z.object({
  events: z.array(HelpEventSchema).max(5000),
});
export type HelpReplayUploadRequest = { events: HelpEvent[] };

export const HELP_REPLAY_SHEDDING = ['none', 'a', 'ab'] as const;
export type HelpReplayShedding = (typeof HELP_REPLAY_SHEDDING)[number];

export const HelpReplayUploadResponseSchema = z.object({
  kept: z.object({ a: z.number().int(), b: z.number().int() }),
  /** What was shed: nothing, the masked recording (A), or both medium layers. */
  shed: z.enum(HELP_REPLAY_SHEDDING),
  why: z.string().nullable(),
});
export type HelpReplayUploadResponse = z.infer<typeof HelpReplayUploadResponseSchema>;

/** `GET /api/help/cases/:id/repro` (admins): the gated bundle and how to run the reproduction. */
export const HelpReproResponseSchema = z.object({
  code: z.string(),
  command: z.string(),
  bundle: z.record(z.unknown()),
});
export type HelpReproResponse = z.infer<typeof HelpReproResponseSchema>;
