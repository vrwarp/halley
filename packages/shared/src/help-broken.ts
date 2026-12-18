/**
 * Halley Help's practice switch (decision 11): an admin breaks Halley on purpose, for a while, to
 * rehearse Help. Shared by the control plane and the app.
 */
import { z } from 'zod';

/** On the fake answers of the practice switch: which practice state made them. */
export const HALLEY_PRACTICE_HEADER = 'X-Halley-Practice';

/** "9:10" in the church's local time as the server knows it (a plain clock time, no seconds). */
export function clockTime(iso: string, timeZone?: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: false, ...(timeZone ? { timeZone } : {}) }).replace(/^0(\d)/, '$1');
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
 * when it knows (the banner); the server stamps it from its own switch.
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

/** "Practice: Halley's server answers with an error page (502). The practice ends at 10:42." */
export function practiceLine(p: HelpPractice, timeZone?: string, nowMs = Date.now()): string {
  // The real stop: Halley stops in a few seconds and is back later; "turns itself off at …" read as
  // Halley switching off then (fix round 4)
  // Fix round 5: once the announced moment has passed, it has stopped
  if (p.state === 'real_stop')
    return nowMs - Date.parse(p.since) > 10_000
      ? `Practice: Halley is stopped on purpose and is back by about ${clockTime(p.until, timeZone)}.`
      : `Practice: Halley stops in a few seconds and is back by about ${clockTime(p.until, timeZone)}.`;
  return `Practice: ${p.label}. The practice ends at ${clockTime(p.until, timeZone)}.`;
}

export const HelpPracticeResponseSchema = z.object({ practice: HelpPracticeSchema.nullable() });
