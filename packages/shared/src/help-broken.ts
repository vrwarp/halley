/**
 * Halley Help on broken days (requirement R8, concept §7): what the device layer, the Service
 * Worker, the layer-2 help page and the control plane share.
 *
 * - **Halley's mark**: every response from Halley carries `X-Halley: 1`. A navigation that answers
 *   5xx, or HTML without the mark (a router's or a NAS's own error page), counts as down.
 * - **The help bundle** (`/help-lite/help.js`): Help's error card and device layer as a small bundle
 *   of its own, precached by the Service Worker next to the offline page. Its settings
 *   (`/help-lite/config.json`: the admin-configured contacts, the developer's name, the waiting
 *   tray's jitter) are cached with it.
 * - **The digest**: a one-line, non-personal summary of a problem (`HLPD1 …`) that Copy report and
 *   the QR carry; email intake links it back to the full case later.
 * - **The practice switch** (decision 11): an admin breaks Halley on purpose, for a while.
 */
import { z } from 'zod';
import { HELP_SITUATIONS, isHelpSituationId } from './help-situations.js';

const HelpCaseCodeSchema = z.string().regex(/^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/);

/** Every Halley response carries this header (value `1`). */
export const HALLEY_MARK_HEADER = 'X-Halley';
/** On the fake answers of the practice switch: which practice state made them. */
export const HALLEY_PRACTICE_HEADER = 'X-Halley-Practice';

/** Where the help bundle and its settings are served (and precached by the Service Worker). */
export const HELP_LITE_BASE = '/help-lite';
export const HELP_LITE_SCRIPT = '/help-lite/help.js';
export const HELP_LITE_CONFIG = '/help-lite/config.json';
/** The layer-2 help page (served by the Service Worker when Halley is down). */
export const HELP_OFFLINE_PAGE = '/offline.html';
/** The tiny standalone help page for a device that never opened Halley (decision 19: the control plane serves it). */
export const HELP_PAGE_PATH = '/help';

/** The waiting tray sends after an outage with a random wait up to this long (the reconnect storm). */
export const HELP_TRAY_JITTER_MS = 60_000;

// ---------------------------------------------------------------------------------------------
// Contacts (the help bundle's settings, `HelpLiteConfigSchema`, are in help-api.ts)
// ---------------------------------------------------------------------------------------------

/** A phone number as people write it: digits, spaces, +, dashes, brackets. */
export function phoneOf(contact: { phone?: string | null; how?: string | null }): string | null {
  const raw = (contact.phone ?? '').trim() || (/(\+?\d[\d\s().-]{6,}\d)/.exec(contact.how ?? '')?.[1] ?? '');
  const digits = raw.replace(/[^\d+]/g, '');
  return digits.replace(/\+/g, '').length >= 6 ? digits : null;
}


// ---------------------------------------------------------------------------------------------
// The verdict: one link at a time
// ---------------------------------------------------------------------------------------------

/**
 * What the layer-2 help page concluded, checking one link at a time (the phone online? Halley's
 * address reachable? Halley answering?).
 */
export const HELP_VERDICTS = [
  'phone_offline',
  'halley_unreachable',
  'halley_not_answering',
  'halley_slow',
  'halley_answering',
  /** Halley answers, but this draft's preview stopped. */
  'preview_stopped',
  /**
   * The phone says it is online, but neither the outside check nor Halley answered: a church Wi-Fi
   * filter or a sign-in page can look like that, so Help doesn't guess which (fix round 1).
   */
  'cant_tell',
  'app_failed',
  'help_failed',
] as const;
export const HelpVerdictSchema = z.enum(HELP_VERDICTS);
export type HelpVerdict = z.infer<typeof HelpVerdictSchema>;

/** The plain verdict, in Help's voice. `contact` is the first contact's name, or null. */
export function verdictLine(v: HelpVerdict): string {
  switch (v) {
    case 'phone_offline':
      return "Your phone isn't connected to the internet. Halley is probably fine.";
    case 'halley_unreachable':
      return "Your internet is fine. Halley's server can't be reached. That isn't your fault.";
    case 'halley_not_answering':
      return "Your internet is fine. Halley's server isn't answering. That isn't your fault.";
    case 'halley_slow':
      return "Your internet is fine. Halley's server is answering very slowly. That isn't your fault.";
    case 'halley_answering':
      return 'Halley is answering again.';
    case 'preview_stopped':
      return "Halley is fine. Your draft's preview stopped. That isn't your fault.";
    case 'app_failed':
      return "Halley didn't open on this phone. You didn't break anything.";
    case 'help_failed':
      return "Help stopped on this screen. You didn't break anything.";
    case 'cant_tell':
      return "I can't tell whether it's your internet or Halley's server. That isn't your fault.";
  }
}

/** True when the verdict means Halley's server is the problem (an outage, not the phone). */
export function verdictIsOutage(v: HelpVerdict | null | undefined): boolean {
  return v === 'halley_unreachable' || v === 'halley_not_answering' || v === 'halley_slow' || v === 'cant_tell';
}

// ---------------------------------------------------------------------------------------------
// The digest: Copy report and the QR
// ---------------------------------------------------------------------------------------------

export const HELP_DIGEST_PREFIX = 'HLPD1';
const DIGEST_DEVICES = ['phone', 'tablet', 'desktop', 'unknown'] as const;
export type HelpDigestDevice = (typeof DIGEST_DEVICES)[number];

/** A problem in one line, with nothing personal in it: the code, when, what, the verdict, where, which device. */
export interface HelpDigest {
  code: string;
  /** Device time, epoch ms (written to the minute, UTC). */
  at: number;
  situation: string;
  verdict: HelpVerdict;
  /** A route template (`/p/:x/*`) or null. */
  route: string | null;
  device: HelpDigestDevice;
}

function minuteStamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}Z`;
}

/** `HLPD1 HLP-7K2Q-M4XA 20261215T0914Z server_unreachable halley_not_answering / phone` */
export function encodeHelpDigest(d: HelpDigest): string {
  const situation = isHelpSituationId(d.situation) ? d.situation : 'general';
  const route = d.route && /^\/[A-Za-z0-9/:*_.-]{0,120}$/.test(d.route) ? d.route : '-';
  return [HELP_DIGEST_PREFIX, d.code, minuteStamp(d.at), situation, d.verdict, route, d.device].join(' ');
}

/** Finds and reads a digest anywhere in a text (an email, a pasted report). Null when there is none. */
export function parseHelpDigest(text: string): HelpDigest | null {
  const m = /HLPD1\s+(HLP-[2-9A-Y]{4}-[2-9A-Y]{4})\s+(\d{8}T\d{4}Z)\s+([a-z_]{1,40})\s+([a-z_]{1,40})\s+(\S{1,121})\s+(phone|tablet|desktop|unknown)\b/.exec(text);
  if (!m) return null;
  const [, code, stamp, situation, verdict, route, device] = m;
  if (!HelpCaseCodeSchema.safeParse(code).success || !HelpVerdictSchema.safeParse(verdict).success) return null;
  const at = Date.UTC(Number(stamp!.slice(0, 4)), Number(stamp!.slice(4, 6)) - 1, Number(stamp!.slice(6, 8)), Number(stamp!.slice(9, 11)), Number(stamp!.slice(11, 13)));
  return {
    code: code!,
    at,
    situation: isHelpSituationId(situation!) ? situation! : 'general',
    verdict: verdict as HelpVerdict,
    route: route === '-' || !/^\/[A-Za-z0-9/:*_.-]{0,120}$/.test(route!) ? null : route!,
    device: device as HelpDigestDevice,
  };
}

/** The plain title of a digest's situation. */
export function digestTitle(d: HelpDigest): string {
  return isHelpSituationId(d.situation) ? HELP_SITUATIONS[d.situation].title : 'Something else';
}

// ---------------------------------------------------------------------------------------------
// The waiting tray: what a queued case carries
// ---------------------------------------------------------------------------------------------

/**
 * A case that waited on the device (Halley was away): when it happened by the device's clock, the
 * clock's offset from Halley's (from the last answer Halley gave), the tray item's id (so a step sent
 * twice, by the page and by Background Sync, is taken once), and the identity last known on the
 * device when the sign-in had expired meanwhile (filed under it and confirmed later).
 */
export const HelpQueuedSchema = z
  .object({
    trayId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
    /** Device time when it happened, epoch ms. */
    at: z.number().int().min(0),
    /** Device time when it was sent, epoch ms. */
    sentAt: z.number().int().min(0),
    /** Halley's clock minus the device's, ms (0 when unknown). */
    clockOffsetMs: z.number().int().min(-7 * 86_400_000).max(7 * 86_400_000).default(0),
    /** The verdict the device reached when it was left with Halley. */
    verdict: HelpVerdictSchema.optional(),
    /** The person the device last knew (sign-in expired meanwhile): filed under them, confirmed later. */
    identity: z.string().trim().email().max(200).optional(),
  })
  .strict();
export type HelpQueued = z.infer<typeof HelpQueuedSchema>;

// ---------------------------------------------------------------------------------------------
// Outages: queued cases fold into one outage issue (decision 18: no watchdog)
// ---------------------------------------------------------------------------------------------

export const HelpOutageSchema = z.object({
  id: z.string(),
  /** When it started (the earliest queued case, by its device clock corrected to Halley's). */
  from: z.string(),
  /** When Halley was back (the restart counter, or the first queued case that arrived). */
  to: z.string().nullable(),
  cases: z.number().int(),
  people: z.number().int(),
  issueId: z.string().nullable(),
  /** The one message everyone affected gets ("Halley was down from 9:10 to 9:40. It's fixed. Your report helped."). */
  message: z.string(),
  /** When it went out to everyone affected (null: not yet; the outage is still settling). */
  toldAt: z.string().nullable(),
  /** Who it goes to, by name (office-log callers included), for Joy to tell the ones she speaks to. */
  who: z.array(z.string()).default([]),
  /** A rehearsal: the practice switch was on (nothing was really down). */
  practice: z.boolean().default(false),
});
export type HelpOutage = z.infer<typeof HelpOutageSchema>;

/** "9:10" in the church's local time as the server knows it (a plain clock time, no seconds). */
export function clockTime(iso: string, timeZone?: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: false, ...(timeZone ? { timeZone } : {}) }).replace(/^0(\d)/, '$1');
}

/**
 * How long it was down, the way people say it (fix round 1: never "from 23:59 to 23:59"): "for about
 * a minute around 23:59", "for a few minutes around 9:12", "from 9:10 to 9:40".
 */
export function outageSpan(from: string, to: string, timeZone?: string): string {
  const ms = Math.max(0, Date.parse(to) - Date.parse(from));
  if (ms < 2 * 60_000) return `for about a minute around ${clockTime(from, timeZone)}`;
  if (ms < 6 * 60_000) return `for a few minutes around ${clockTime(from, timeZone)}`;
  return `from ${clockTime(from, timeZone)} to ${clockTime(to, timeZone)}`;
}

/** The one outage message: "Halley was down from 9:10 to 9:40. It's fixed. Your report helped." */
export function outageMessage(from: string, to: string, timeZone?: string, opts: { practice?: boolean; developer?: string } = {}): string {
  // A rehearsal is never "fixed": nothing was really down (fix round 1)
  if (opts.practice) return `This was a practice run. Nothing was really down. Thank you, your report reached ${opts.developer ?? 'the developer'}.`;
  return `Halley was down ${outageSpan(from, to, timeZone)}. It's fixed. Your report helped.`;
}

// ---------------------------------------------------------------------------------------------
// The practice switch (decision 11)
// ---------------------------------------------------------------------------------------------

export const HELP_PRACTICE_STATES = ['preview_down', 'server_502', 'server_hang', 'ai_529', 'email_refused', 'github_401', 'disk_full', 'real_stop'] as const;
/**
 * The states the practice switch turns on and off. `real_stop` (decision 29) is not one of them: the
 * control plane really stops and comes back by itself, started from its own admin-only button.
 */
export const HELP_PRACTICE_SWITCH_STATES = HELP_PRACTICE_STATES.filter((s): s is Exclude<(typeof HELP_PRACTICE_STATES)[number], 'real_stop'> => s !== 'real_stop');
export const HelpPracticeStateSchema = z.enum(HELP_PRACTICE_STATES);
export type HelpPracticeState = z.infer<typeof HelpPracticeStateSchema>;

export const HELP_PRACTICE_LABELS: Record<HelpPracticeState, string> = {
  preview_down: 'The preview stops',
  server_502: "Halley's server answers with an error page (502)",
  server_hang: "Halley's server hangs for 60 seconds",
  ai_529: 'The AI is overloaded (529)',
  email_refused: 'Email is refused',
  github_401: 'GitHub refuses Halley (401)',
  disk_full: "The server's disk is full",
  real_stop: "Halley's server really stops, then starts again by itself",
};

/**
 * Decision 30: every rehearsed fault writes a server log line with its own practice code (and the
 * request's id, when there is one), so a rehearsal exercises the whole evidence chain.
 */
export const HELP_PRACTICE_CODES: Record<HelpPracticeState, string> = {
  preview_down: 'PRACTICE_PREVIEW_DOWN',
  server_502: 'PRACTICE_SERVER_502',
  server_hang: 'PRACTICE_SERVER_HANG',
  ai_529: 'PRACTICE_AI_529',
  email_refused: 'PRACTICE_EMAIL_REFUSED',
  github_401: 'PRACTICE_GITHUB_401',
  disk_full: 'PRACTICE_DISK_FULL',
  real_stop: 'PRACTICE_REAL_STOP',
};

/** Decision 29: how long the real stop lasts (minutes): the choices, and the default. */
export const HELP_REAL_STOP_MINUTES = [2, 5, 10] as const;
export const HELP_REAL_STOP_DEFAULT_MINUTES = 2;

/** `PUT /practice/real-stop`. `seconds` only where the server allows quick rehearsals (its own tests). */
export const PutHelpRealStopRequestSchema = z
  .object({
    minutes: z.number().int().min(1).max(10).default(HELP_REAL_STOP_DEFAULT_MINUTES),
    seconds: z.number().int().min(1).max(600).optional(),
  })
  .strict();

/** Whether this Halley can really stop and come back (it needs something that starts it again). */
export const HelpRealStopStatusSchema = z.object({
  available: z.boolean(),
  /** Why not, in plain words, when it isn't. */
  why: z.string().nullable(),
  /** The last real stop: when it stopped and when it was back (null: never, or longer than a day ago). */
  last: z.object({ since: z.string(), until: z.string(), backAt: z.string().nullable() }).nullable(),
});
export type HelpRealStopStatus = z.infer<typeof HelpRealStopStatusSchema>;
export const HelpRealStopResponseSchema = z.object({ stopping: z.boolean(), until: z.string() });

/** How long a practice state stays on unless turned off (minutes): the choices, and the default. */
export const HELP_PRACTICE_MINUTES = [5, 15, 30] as const;
export const HELP_PRACTICE_DEFAULT_MINUTES = 15;
/** How long a request hangs in the `server_hang` state. */
export const HELP_PRACTICE_HANG_MS = 60_000;

export const HelpPracticeSchema = z.object({
  state: HelpPracticeStateSchema,
  label: z.string(),
  since: z.string(),
  /** Turns itself off then. */
  until: z.string(),
  /** Who turned it on (an admin's name). */
  by: z.string(),
});
export type HelpPractice = z.infer<typeof HelpPracticeSchema>;

/**
 * A case made while the practice switch was on (fix round 1): marked as a rehearsal everywhere (the
 * person's tracker, Joy's board, the issue's title and labels, the messages). The device stamps it
 * when it knows (the banner, the help page); the server stamps it from its own switch.
 */
export const HelpPracticeMarkSchema = z
  .object({
    state: HelpPracticeStateSchema,
    since: z.string().max(40).optional(),
    until: z.string().max(40).optional(),
    by: z.string().max(120).optional(),
  })
  .strict();
export type HelpPracticeMark = z.infer<typeof HelpPracticeMarkSchema>;

/** "This was a practice run of …": the first line of a rehearsal's issue, and what people are told. */
export const HELP_PRACTICE_TOLD = 'This was a practice run. Nothing was really down.';

export const PutHelpPracticeRequestSchema = z
  .object({
    state: z.enum(HELP_PRACTICE_SWITCH_STATES as unknown as [Exclude<HelpPracticeState, 'real_stop'>, ...Array<Exclude<HelpPracticeState, 'real_stop'>>]),
    minutes: z.number().int().min(1).max(60).default(HELP_PRACTICE_DEFAULT_MINUTES),
  })
  .strict();
export type PutHelpPracticeRequest = z.input<typeof PutHelpPracticeRequestSchema>;

/** "Practice: Halley's server answers with an error page (502). It turns itself off at 10:42." */
export function practiceLine(p: HelpPractice, timeZone?: string): string {
  return `Practice: ${p.label}. It turns itself off at ${clockTime(p.until, timeZone)}.`;
}

export const HelpPracticeResponseSchema = z.object({ practice: HelpPracticeSchema.nullable() });
export const HelpOutageListSchema = z.object({ outages: z.array(HelpOutageSchema) });

/** The office card: the contacts it was last printed for, and whether they changed since (offer a reprint). */
export const HelpOfficeCardSchema = z.object({ current: z.string(), printed: z.string().nullable(), stale: z.boolean(), helpPageUrl: z.string() });
export type HelpOfficeCard = z.infer<typeof HelpOfficeCardSchema>;
