/**
 * Halley Help: the one event format for evidence.
 *
 * The device's flight recorder writes these events, the server stores the ones a case carries, the
 * export gate reads them, and replay rebuilds a timeline from them. Every event carries
 * `v` (the schema version) so old cases keep parsing when Halley changes.
 *
 * Two zones, by construction:
 *  - Every field at the top level of an event is **exportable**: ids, codes, enums, numbers, route
 *    templates, Halley's own labels and stack frames. The schemas below only accept values of
 *    those shapes (patterns and enums), so free text cannot sneak into them.
 *  - Free text (an error message, a raw stack, a page path, a console line) may only live in the
 *    optional `inside` object. It stays inside the church. `toExportableEvent` drops it, and the
 *    exportable schemas are strict, so nothing else gets through.
 */
import { z } from 'zod';

export const HELP_EVENT_SCHEMA_VERSION = 1 as const;

// ---------------------------------------------------------------------------------------------
// Value shapes that are safe to export
// ---------------------------------------------------------------------------------------------

/** Request, run, message and session ids: short, no spaces. Matches the server's accepted ids. */
export const HelpIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);

/** A route template: `/api/sessions/:id/publish`, `/?session=:id`. No real ids, no page names. */
export const RouteTemplateSchema = z
  .string()
  .max(200)
  .regex(/^\/[A-Za-z0-9/:._*?=&-]*$/);

/** Halley's own action names at the point of intent: `publish.start`, `image.replace.open`. */
export const IntentActionSchema = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,3}$/).max(64);

/** Codes: `PREVIEW_READY_TIMEOUT`, `TypeError`, `ws_reconnect`. Letters, digits and `_.-` only. */
export const HelpCodeSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/);

/**
 * A fixed label Halley itself gave a control (its test id or `data-help-id`), never text a person
 * typed: `publish-button`, `composer.send`.
 */
export const FixedLabelSchema = z.string().regex(/^[a-z0-9][a-z0-9_.:-]{0,79}$/);

/** An element role: `button`, `link`, `menuitem`, `tab`, `textbox` … */
export const ElementRoleSchema = z.string().regex(/^[a-z]{1,24}$/);

const ms = z.number().finite().min(0).max(24 * 3600_000);
const count = z.number().int().min(0).max(1_000_000_000);

/**
 * One stack frame from Halley's own code, normalised so it carries no host, user path or query:
 * `{ file: 'assets/index-C3x9.js', line: 1, col: 2345, fn: 'publishNow' }` or
 * `{ file: 'control-plane/dist/routes/publish.js', … }`. Frames from anywhere else are `{ file: '<external>' }`.
 */
export const HelpStackFrameSchema = z
  .object({
    file: z.string().regex(/^(<external>|[A-Za-z0-9_./@-]{1,160})$/),
    line: z.number().int().min(0).optional(),
    col: z.number().int().min(0).optional(),
    fn: z.string().regex(/^[A-Za-z0-9_$.<>]{1,80}$/).optional(),
  })
  .strict();
export type HelpStackFrame = z.infer<typeof HelpStackFrameSchema>;

/** Free text that stays inside the church. Every field is optional and bounded. */
export const InsideTextSchema = z
  .object({
    message: z.string().max(2000).optional(),
    stack: z.string().max(8000).optional(),
    /** The real path or address (a page of the site, a query string). */
    path: z.string().max(500).optional(),
    detail: z.string().max(2000).optional(),
    /** A draft's or page's title (a replay's rebuilt screen). */
    title: z.string().max(300).optional(),
    /** The latest chat turns with the assistant, as the person saw them (replay B). */
    turns: z
      .array(z.object({ who: z.enum(['person', 'assistant']), text: z.string().max(1000) }).strict())
      .max(12)
      .optional(),
    /** The words on the page, in the order a masked recording points at them (replay A). */
    texts: z.array(z.string().max(300)).max(800).optional(),
  })
  .strict();
export type InsideText = z.infer<typeof InsideTextSchema>;

// ---------------------------------------------------------------------------------------------
// Event kinds
// ---------------------------------------------------------------------------------------------

const base = {
  v: z.literal(HELP_EVENT_SCHEMA_VERSION),
  /** Device clock, epoch ms. Lined up with server time by the recorded clock offset. */
  t: z.number().int().min(0),
  /** Order within one recorder session (ties on `t`). */
  seq: count,
};

/** A screen was shown (`screen` names it; `route` is its template). */
const ScreenEvent = z.object({
  ...base,
  kind: z.literal('screen'),
  screen: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
  route: RouteTemplateSchema,
});

/** Halley's name for what the person set out to do: `publish.start`, `draft.save.retry`. */
const IntentEvent = z.object({
  ...base,
  kind: z.literal('intent'),
  action: IntentActionSchema,
  /** A request or run id this intent started, when known. */
  ref: HelpIdSchema.optional(),
});

/** A tap on a control, by role and Halley's own fixed label. */
const TapEvent = z.object({
  ...base,
  kind: z.literal('tap'),
  role: ElementRoleSchema,
  label: FixedLabelSchema.optional(),
  disabled: z.boolean().optional(),
});

export const REQUEST_OUTCOMES = ['ok', 'http_error', 'network_error', 'timeout', 'aborted', 'hanging'] as const;

/** One HTTP request the app made, from the browser's side of the trace. */
const RequestEvent = z.object({
  ...base,
  kind: z.literal('request'),
  /** The id the browser sent (`b-<session>-<counter>`). */
  requestId: HelpIdSchema,
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
  route: RouteTemplateSchema,
  outcome: z.enum(REQUEST_OUTCOMES),
  status: z.number().int().min(0).max(999).optional(),
  ms: ms.optional(),
  /** The id the server echoed in `X-Request-Id` (normally the same as `requestId`). */
  echoedId: HelpIdSchema.optional(),
  /** Server clock (from the `Date` header), epoch ms. */
  serverTime: z.number().int().min(0).optional(),
  /** Server time minus device time at the response midpoint, ms (can be negative). */
  clockOffsetMs: z.number().int().optional(),
});

/** One message on the live connection. */
const LiveMessageEvent = z.object({
  ...base,
  kind: z.literal('live_message'),
  dir: z.enum(['out', 'in']),
  type: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/),
  msgId: HelpIdSchema.optional(),
});

/** The live connection opened, dropped or came back. */
const LiveConnectionEvent = z.object({
  ...base,
  kind: z.literal('live_connection'),
  state: z.enum(['open', 'drop', 'reconnect', 'close']),
  code: z.number().int().min(0).max(9999).optional(),
  attempt: z.number().int().min(0).max(10_000).optional(),
});

/**
 * Why the site preview loaded a page: opened, asked for by the person or by the editor, or by the page
 * itself (`file_change` … `edit_conflict`). `dev_server`: astro dev asked, without a change we know of.
 * `unexplained`: nothing in Halley asked for it.
 */
export const PREVIEW_LOAD_CAUSES = [
  'open',
  'navigate',
  'button',
  'undo',
  'site_update',
  'page_action',
  'turn_end',
  'checkpoint',
  'resumed',
  'reconnect',
  'recovery',
  'starting',
  'server_ready',
  'file_change',
  'missed_change',
  'server_restart',
  'dev_server',
  'edit',
  'edit_conflict',
  'other',
  'unexplained',
] as const;
export type PreviewLoadCause = (typeof PREVIEW_LOAD_CAUSES)[number];

/** The site preview loaded a page (again). Which files changed is inside-only. */
const PreviewLoadEvent = z.object({
  ...base,
  kind: z.literal('preview_load'),
  cause: z.enum(PREVIEW_LOAD_CAUSES),
  /** Time since the load before. */
  sinceMs: ms.optional(),
});

/** An assistant run started or ended. */
const AssistantRunEvent = z.object({
  ...base,
  kind: z.literal('assistant_run'),
  phase: z.enum(['start', 'end']),
  runId: HelpIdSchema.optional(),
  outcome: z.enum(['ok', 'error', 'aborted']).optional(),
});

export const ERROR_SOURCES = ['boundary', 'unhandled_rejection', 'window_error', 'caught'] as const;

/** An error in the app. The message and raw stack are inside-only. */
const ErrorEvent = z.object({
  ...base,
  kind: z.literal('error'),
  source: z.enum(ERROR_SOURCES),
  /** `TypeError`, `ChunkLoadError`, or a Halley code. */
  name: HelpCodeSchema,
  code: HelpCodeSchema.optional(),
  frames: z.array(HelpStackFrameSchema).max(20),
});

/** The page froze (a long task over 2 s). */
const FreezeEvent = z.object({
  ...base,
  kind: z.literal('freeze'),
  ms,
});

/** A `console.error` call. Its text is inside-only. */
const ConsoleErrorEvent = z.object({
  ...base,
  kind: z.literal('console_error'),
  name: HelpCodeSchema.optional(),
});

/** Something the Service Worker did. */
const ServiceWorkerEvent = z.object({
  ...base,
  kind: z.literal('service_worker'),
  event: z.enum(['registered', 'update_found', 'installed', 'controller_change', 'error', 'unsupported']),
  version: HelpCodeSchema.optional(),
});

export const EFFECTIVE_CONNECTION_TYPES = ['slow-2g', '2g', '3g', '4g', 'unknown'] as const;

/** The device went online or offline, or the connection type changed. */
const NetworkEvent = z.object({
  ...base,
  kind: z.literal('network'),
  online: z.boolean(),
  effectiveType: z.enum(EFFECTIVE_CONNECTION_TYPES).optional(),
  rttMs: ms.optional(),
  downlinkMbps: z.number().min(0).max(100_000).optional(),
  saveData: z.boolean().optional(),
});

/** Facts about the device and the app build, recorded once per recorder session. */
const DeviceEvent = z.object({
  ...base,
  kind: z.literal('device'),
  os: z.enum(['ios', 'ipados', 'android', 'macos', 'windows', 'linux', 'chromeos', 'other']),
  browser: z.enum(['safari', 'chrome', 'firefox', 'edge', 'samsung', 'other']),
  browserMajor: z.number().int().min(0).max(10_000).optional(),
  deviceClass: z.enum(['phone', 'tablet', 'desktop']),
  screenW: z.number().int().min(0).max(100_000),
  screenH: z.number().int().min(0).max(100_000),
  dpr: z.number().min(0).max(16),
  memoryGb: z.number().min(0).max(1024).optional(),
  cores: z.number().int().min(0).max(1024).optional(),
  standalone: z.boolean(),
  appBuild: HelpCodeSchema.optional(),
  swVersion: HelpCodeSchema.optional(),
  /** Short random id for this device (not tied to the person), as used in reference codes. */
  deviceId: z.string().regex(/^[A-Z2-9]{2,8}$/),
  storagePersisted: z.boolean().optional(),
});

export const RECORDER_STATES = ['on', 'memory_only', 'off'] as const;
export const RECORDER_REASONS = [
  'started',
  'indexeddb_unavailable',
  'quota_exceeded',
  'storage_evicted',
  'memory_pressure',
  'stalled_frames',
  'own_errors',
  'overhead_budget',
  // Accepted from older devices only: decision 65 removed the switch, so it is never written now
  'kill_switch',
  'resumed',
  /** High-detail capture (try it while I watch) started or ended. */
  'high_detail_on',
  'high_detail_off',
  /** Under pressure the replay's medium layers stop first: the masked recording (A), then the rebuilt screens (B). */
  'medium_shed_a',
  'medium_shed_b',
] as const;

/** The recorder reporting on itself. */
const RecorderEvent = z.object({
  ...base,
  kind: z.literal('recorder'),
  state: z.enum(RECORDER_STATES),
  reason: z.enum(RECORDER_REASONS),
  /** Recorder writes dropped while it could not keep up or store. */
  dropped: count.optional(),
});

/**
 * A summary of a repeated silent failure (a save retried in the background): how many times it
 * happened between the first and last instance, which were recorded in full.
 */
const RepeatEvent = z.object({
  ...base,
  kind: z.literal('repeat'),
  key: z.string().regex(/^[A-Za-z0-9_.:/*?=&-]{1,200}$/),
  count,
  firstT: z.number().int().min(0),
  lastT: z.number().int().min(0),
});

// ---------------------------------------------------------------------------------------------
// Replay, medium fidelity (owner decision 5): B rebuilt from state first, then A masked recording.
// Both are ordinary events of this one schema, so the step strip, the storyboard and both medium
// layers are read from the same log. They are the first thing shed under pressure.
// ---------------------------------------------------------------------------------------------

/** Event kinds that make up the medium layers of a replay (kept apart on the server as `replay*` files). */
export const HELP_MEDIUM_EVENT_KINDS = ['state', 'dom'] as const;

const screenName = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
const px = z.number().int().min(-100_000).max(100_000);

/**
 * Replay B: Halley's own state at one moment, enough to rebuild the screen with Halley's own parts:
 * which screen and panel, the draft's state, the Help card shown, which of Halley's controls were
 * there and whether they were greyed out, notices, scroll. Words (the draft's title, the chat turns,
 * the Help card's line) are inside-only.
 */
const StateEvent = z.object({
  ...base,
  kind: z.literal('state'),
  screen: screenName,
  route: RouteTemplateSchema,
  /** The dialog or panel open, by Halley's own fixed label (`publish-modal`, `help-sheet`). */
  panel: FixedLabelSchema.optional(),
  draft: z
    .object({
      /** The draft's session status (`running`, `starting`, `error`). */
      status: HelpCodeSchema.optional(),
      preview: z.enum(['ready', 'starting', 'stopped', 'unknown']).optional(),
      changes: count.optional(),
      /** The publish progress state (`idle`, `building`, `failed_checks`). */
      publish: HelpCodeSchema.optional(),
      /** The assistant is working. */
      busy: z.boolean().optional(),
      /** `edit` or `browse`. */
      mode: HelpCodeSchema.optional(),
    })
    .strict()
    .optional(),
  /** The Help card shown, by its id (`short`, `server_unreachable.found`, `ai.2`). */
  help: z
    .object({ card: FixedLabelSchema, rhythm: HelpCodeSchema.optional() })
    .strict()
    .optional(),
  /** Halley's own controls on screen, by fixed label, and whether each was greyed out. */
  controls: z
    .array(z.object({ label: FixedLabelSchema, disabled: z.boolean().optional() }).strict())
    .max(40)
    .optional(),
  /** Notices and alerts on screen, by fixed label. */
  notices: z.array(FixedLabelSchema).max(8).optional(),
  /** How many chat turns there were (their words are inside-only). */
  turns: count.optional(),
  scrollPct: z.number().int().min(0).max(100).optional(),
  vw: z.number().int().min(0).max(100_000).optional(),
  vh: z.number().int().min(0).max(100_000).optional(),
});

/**
 * One element of a masked recording (replay A): its box and kind only. Text is a length (`text`),
 * pointing at `inside.texts[ti]` for the people allowed to see words inside the church; inputs are
 * never recorded with their value; images are grey; frames (the site preview) are a labelled box.
 */
export const HelpDomNodeSchema = z
  .object({
    /** The parent's index in `nodes` (-1 for the top). */
    p: z.number().int().min(-1).max(2000),
    tag: z.string().regex(/^[a-z][a-z0-9-]{0,15}$/),
    x: px,
    y: px,
    w: px,
    h: px,
    label: FixedLabelSchema.optional(),
    role: ElementRoleSchema.optional(),
    /** Length of the element's own text (masked as same-length blocks). */
    text: z.number().int().min(0).max(100_000).optional(),
    /** Where its words are in `inside.texts` (inside only). */
    ti: z.number().int().min(0).max(2000).optional(),
    input: z.boolean().optional(),
    img: z.boolean().optional(),
    /** An embedded frame: the site preview can't be recorded and shows as a labelled box. */
    frame: z.enum(['preview', 'other']).optional(),
    disabled: z.boolean().optional(),
    /** Background colour of Halley's own interface (`#2f5d4a`). */
    bg: z.string().regex(/^#[0-9a-f]{6}$/).optional(),
  })
  .strict();
export type HelpDomNode = z.infer<typeof HelpDomNodeSchema>;

export const DOM_FRAME_CAUSES = ['screen', 'tap', 'failure', 'help', 'change'] as const;

/** Replay A: one masked frame of the Halley page itself (not the preview inside it). */
const DomEvent = z.object({
  ...base,
  kind: z.literal('dom'),
  cause: z.enum(DOM_FRAME_CAUSES),
  vw: z.number().int().min(0).max(100_000),
  vh: z.number().int().min(0).max(100_000),
  scrollY: px,
  nodes: z.array(HelpDomNodeSchema).max(800),
  /** More elements were on screen than a frame keeps. */
  truncated: z.boolean().optional(),
});

const EVENT_SCHEMAS = [
  ScreenEvent,
  IntentEvent,
  TapEvent,
  RequestEvent,
  LiveMessageEvent,
  LiveConnectionEvent,
  PreviewLoadEvent,
  AssistantRunEvent,
  ErrorEvent,
  FreezeEvent,
  ConsoleErrorEvent,
  ServiceWorkerEvent,
  NetworkEvent,
  DeviceEvent,
  RecorderEvent,
  RepeatEvent,
  StateEvent,
  DomEvent,
] as const;

type WithInside<T extends z.AnyZodObject> = z.ZodObject<
  T['shape'] & { inside: z.ZodOptional<typeof InsideTextSchema> },
  'strict'
>;

function withInside<T extends z.AnyZodObject>(s: T): WithInside<T> {
  return s.extend({ inside: InsideTextSchema.optional() }).strict() as unknown as WithInside<T>;
}

/** Any evidence event, as the recorder keeps it (may carry `inside`). */
export const HelpEventSchema = z.discriminatedUnion(
  'kind',
  EVENT_SCHEMAS.map(withInside) as unknown as [WithInside<typeof ScreenEvent>, ...WithInside<z.AnyZodObject>[]],
);

/** The same events with no `inside` field allowed at all: what the export gate lets out. */
export const ExportableHelpEventSchema = z.discriminatedUnion(
  'kind',
  EVENT_SCHEMAS.map((s) => s.strict()) as unknown as [typeof ScreenEvent, ...z.AnyZodObject[]],
);

type Inside = { inside?: InsideText };
export type HelpScreenEvent = z.infer<typeof ScreenEvent> & Inside;
export type HelpIntentEvent = z.infer<typeof IntentEvent> & Inside;
export type HelpTapEvent = z.infer<typeof TapEvent> & Inside;
export type HelpRequestEvent = z.infer<typeof RequestEvent> & Inside;
export type HelpLiveMessageEvent = z.infer<typeof LiveMessageEvent> & Inside;
export type HelpLiveConnectionEvent = z.infer<typeof LiveConnectionEvent> & Inside;
export type HelpPreviewLoadEvent = z.infer<typeof PreviewLoadEvent> & Inside;
export type HelpAssistantRunEvent = z.infer<typeof AssistantRunEvent> & Inside;
export type HelpErrorEvent = z.infer<typeof ErrorEvent> & Inside;
export type HelpFreezeEvent = z.infer<typeof FreezeEvent> & Inside;
export type HelpConsoleErrorEvent = z.infer<typeof ConsoleErrorEvent> & Inside;
export type HelpServiceWorkerEvent = z.infer<typeof ServiceWorkerEvent> & Inside;
export type HelpNetworkEvent = z.infer<typeof NetworkEvent> & Inside;
export type HelpDeviceEvent = z.infer<typeof DeviceEvent> & Inside;
export type HelpRecorderEvent = z.infer<typeof RecorderEvent> & Inside;
export type HelpRepeatEvent = z.infer<typeof RepeatEvent> & Inside;
export type HelpStateEvent = z.infer<typeof StateEvent> & Inside;
export type HelpDomEvent = z.infer<typeof DomEvent> & Inside;

export type HelpEvent =
  | HelpScreenEvent
  | HelpIntentEvent
  | HelpTapEvent
  | HelpRequestEvent
  | HelpLiveMessageEvent
  | HelpLiveConnectionEvent
  | HelpPreviewLoadEvent
  | HelpAssistantRunEvent
  | HelpErrorEvent
  | HelpFreezeEvent
  | HelpConsoleErrorEvent
  | HelpServiceWorkerEvent
  | HelpNetworkEvent
  | HelpDeviceEvent
  | HelpRecorderEvent
  | HelpRepeatEvent
  | HelpStateEvent
  | HelpDomEvent;

export type HelpEventKind = HelpEvent['kind'];
export const HELP_EVENT_KINDS = EVENT_SCHEMAS.map((s) => s.shape.kind.value) as HelpEventKind[];

/** An event without the bookkeeping the recorder fills in (`v`, `t`, `seq`). */
export type HelpEventInput = HelpEvent extends infer E
  ? E extends HelpEvent
    ? Omit<E, 'v' | 't' | 'seq'> & { t?: number }
    : never
  : never;

export type ExportableHelpEvent = HelpEvent extends infer E ? (E extends HelpEvent ? Omit<E, 'inside'> : never) : never;

/** True for the medium layers of a replay (`state`, `dom`): kept apart, shed first. */
export function isMediumEvent(ev: { kind: string }): boolean {
  return ev.kind === 'state' || ev.kind === 'dom';
}

/** Parses an event (returns null when it does not match the schema). */
export function parseHelpEvent(raw: unknown): HelpEvent | null {
  const r = HelpEventSchema.safeParse(raw);
  return r.success ? (r.data as HelpEvent) : null;
}

/**
 * The exportable part of an event: `inside` removed, then checked against the strict exportable
 * schema. Returns null if anything else would not pass (it then must not leave).
 */
export function toExportableEvent(ev: HelpEvent): ExportableHelpEvent | null {
  const { inside: _inside, ...rest } = ev as HelpEvent & { inside?: unknown };
  const r = ExportableHelpEventSchema.safeParse(rest);
  return r.success ? (r.data as ExportableHelpEvent) : null;
}

// ---------------------------------------------------------------------------------------------
// Helpers shared by the recorder, the server and the gate
// ---------------------------------------------------------------------------------------------

/**
 * Literal words of Halley's own HTTP routes. Any other path segment becomes `:x` in a route
 * template, so ids, file names and page names never reach a template. A control-plane test checks
 * every registered route's words are listed here.
 */
export const HALLEY_ROUTE_WORDS: ReadonlySet<string> = new Set(
  (
    'activate admin ai-estimate answering-again ai-review aliases allowance allowlist anthropic api apply-advanced archive ' +
    'assistant assistant-chat attachments audit auth callback cap cases catalog cert cert.cer changes choose claim ' +
    'close comments confirm create-draft debug-trace delete dev-login diagnostics dismiss diverged doctor draft ' +
    'duplicate earlier-edit earlier-edits email email-aliases emails enrich escalate estimate-escalation events ' +
    'files fix-with-pi fixture follow-ups generate git github google grant-extra heads-ups health held help ' +
    'history html inspect internal latest ledger.csv lens llm log logout logs me messages models ' +
    'notes notifications opencode-go optimization-settled optimize overview p page-options pages pending people ' +
    'poll preferences preview promote prompt proposal publish publish-snapshot ready recent-errors refresh-browse ' +
    'rename repo.git request-changes request-history restart retry retry-deploy revert revert-file review role ' +
    'routes scan screenshot screenshots search selftest session session-exited sessions settings setup-report ' +
    'setup-script sleep staff-editor status submit summary sync takeover test title transcript undo uploads ' +
    'upstream-status users verify visibility waiting wake withdraw workflow-branch workspaces ws ' +
    'agent goal live repairs steps watch ' +
    'answer approve board card check developer issues outbox people receipt reply retention send sync ' +
    'ping ' +
    'replay repro'
  ).split(' '),
);

/**
 * Turns a real request path into a route template: `/api/sessions/7f3c…/publish` →
 * `/api/sessions/:x/publish`. The query string is dropped. Preview paths (`/p/<id>/…`) keep only
 * `/p/:x/*`, because the rest names a page of the site.
 */
export function routeTemplate(pathOrUrl: string): string {
  let path = pathOrUrl;
  const schemeAt = path.indexOf('://');
  if (schemeAt !== -1) {
    const slash = path.indexOf('/', schemeAt + 3);
    path = slash === -1 ? '/' : path.slice(slash);
  }
  path = path.split(/[?#]/, 1)[0] || '/';
  if (!path.startsWith('/')) path = `/${path}`;
  const segs = path.split('/').slice(1);
  if (segs[0] === 'p') return segs.length > 1 ? '/p/:x/*' : '/p';
  const out = segs.map((s) => (s === '' ? '' : HALLEY_ROUTE_WORDS.has(s) ? s : ':x'));
  const t = `/${out.join('/')}`;
  return t.length > 200 ? t.slice(0, 200) : t;
}

/**
 * Normalises a JavaScript stack (browser or Node) to Halley's own frames. Frames outside Halley's
 * code (other origins, `node_modules`, Node internals) become one `<external>` frame each; the
 * result is capped at `max` frames. Hosts, user directories and query strings never survive.
 */
export function normalizeStack(stack: string | undefined, opts: { max?: number } = {}): HelpStackFrame[] {
  if (!stack) return [];
  const max = opts.max ?? 12;
  const frames: HelpStackFrame[] = [];
  for (const raw of stack.split('\n')) {
    if (frames.length >= max) break;
    const line = raw.trim();
    // V8: "at fn (file:line:col)" / "at file:line:col"; Safari/Firefox: "fn@file:line:col"
    const v8 = /^at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    const gecko = v8 ? null : /^(.*?)@(.+?):(\d+):(\d+)$/.exec(line);
    const m = v8 ?? gecko;
    if (!m) continue;
    const fnRaw = (m[1] ?? '').replace(/^async\s+/, '').trim();
    const file = normalizeFramePath(m[2] ?? '');
    if (file === null) {
      if (frames[frames.length - 1]?.file !== '<external>') frames.push({ file: '<external>' });
      continue;
    }
    const frame: HelpStackFrame = { file, line: Number(m[3]), col: Number(m[4]) };
    const fn = fnRaw.replace(/[^A-Za-z0-9_$.<>]/g, '').slice(0, 80);
    if (fn) frame.fn = fn;
    frames.push(frame);
  }
  return frames;
}

/** Halley's own file, as a short relative path; null when the file is not Halley's. */
function normalizeFramePath(rawPath: string): string | null {
  let p = rawPath.replace(/^file:\/\//, '');
  if (/node_modules|^node:|^internal\//.test(p)) return null;
  const urlMatch = /^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/[^?#]*)/i.exec(p);
  if (urlMatch) p = urlMatch[1] ?? '';
  // Server: …/packages/<pkg>/(dist|src)/… → <pkg>/(dist|src)/…
  const server = /packages\/((?:control-plane|workspace-runner|shared|web|astro-dev-edit)\/(?:dist|src)\/[A-Za-z0-9_./-]+)$/.exec(p);
  if (server) return server[1] ?? null;
  // Built web app: /assets/index-Abc123.js; source during development: /src/…
  const web = /^\/(assets\/[A-Za-z0-9_.-]+\.js)$/.exec(p) ?? /^\/(src\/[A-Za-z0-9_./-]+\.[cm]?[jt]sx?)$/.exec(p);
  if (web) return web[1] ?? null;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Frozen cases: what the device keeps when something fails, before anyone asks for help
// ---------------------------------------------------------------------------------------------

export const FROZEN_CASE_TRIGGERS = [
  'http_5xx',
  'network_error',
  'request_hanging',
  'error_boundary',
  'unhandled_rejection',
  'window_error',
  'manual',
] as const;
export type FrozenCaseTrigger = (typeof FROZEN_CASE_TRIGGERS)[number];

export const FrozenCaseTriggerSchema = z
  .object({
    kind: z.enum(FROZEN_CASE_TRIGGERS),
    requestId: HelpIdSchema.optional(),
    route: RouteTemplateSchema.optional(),
    method: z.string().regex(/^[A-Z]{3,7}$/).optional(),
    status: z.number().int().min(0).max(999).optional(),
    /** Error name or Halley code. */
    name: HelpCodeSchema.optional(),
    /** The intent in progress when it failed (`publish.start`), if any. */
    action: IntentActionSchema.optional(),
  })
  .strict();
export type FrozenCaseTriggerInfo = z.infer<typeof FrozenCaseTriggerSchema>;

/** A frozen case as the device keeps it (events may carry inside-only text). */
export const FrozenCaseSchema = z.object({
  v: z.literal(HELP_EVENT_SCHEMA_VERSION),
  /** The reference code, also the case's id on the device: `HLP-7K2Q-M4XA`. */
  code: z.string().regex(/^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/),
  createdAt: z.number().int().min(0),
  expiresAt: z.number().int().min(0),
  deviceId: z.string().regex(/^[A-Z2-9]{2,8}$/),
  trigger: FrozenCaseTriggerSchema,
  events: z.array(HelpEventSchema).max(20_000),
});
export type FrozenCase = Omit<z.infer<typeof FrozenCaseSchema>, 'events'> & { events: HelpEvent[] };
