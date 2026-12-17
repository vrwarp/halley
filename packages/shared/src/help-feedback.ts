/**
 * Halley Help, feedback and GitHub (slice 4): one case file with three renderings (for the person,
 * for the contact who helps people, for the developer), completeness checked by code, the export
 * gate's "what leaves" note, the tracker both ways, the ending message, Joy's board, the
 * developer's issue health board and Help's disk.
 *
 * Everything that leaves the church is composed on the server and passes the export gate there;
 * these are the shapes the app reads.
 */
import { z } from 'zod';
import { HelpCaseCodeSchema, HelpMomentSchema, HelpOutcomeSchema, HelpStageSchema } from './help-api.js';

// ---------------------------------------------------------------------------------------------
// Outcomes besides the tracker
// ---------------------------------------------------------------------------------------------

/** The fingerprint's version: a change to how fingerprints are made bumps it, so groups never split silently. */
/**
 * v2 (fix round 1): Help's own steps and calls are left out; a failed HTTP status beats the client
 * error that wraps it (`HTTP_502`, not `ApiError`); frames in the minified bundle are keyed by file
 * only (minified names change with every build).
 * v3 (decision 25): frames in the minified bundle are first mapped to Halley's real file and function
 * with the source maps the server keeps (`web/src/…:publishNow`); a frame no map covers is still keyed
 * by its file only.
 */
export const HELP_FINGERPRINT_VERSION = 3;

// ---------------------------------------------------------------------------------------------
// Completeness: "enough", per case type, checked by code
// ---------------------------------------------------------------------------------------------

export const HELP_CASE_KINDS = ['broken', 'stuck', 'most_broken', 'idea'] as const;
export type HelpCaseKind = (typeof HELP_CASE_KINDS)[number];

/**
 * What "enough" means for each kind of case (concept §3). `required` items are the gate: the issue
 * opens once they are there, or once Help has asked at most one more question and says why the rest
 * can't be had. The others are shown for context.
 */
export const HELP_COMPLETENESS_ITEMS = {
  route: { label: 'where it happened', required: ['broken'] },
  request_ids: { label: 'the trace', required: ['broken'] },
  server_lines: { label: 'server logs', required: ['broken'] },
  build: { label: "Halley's version", required: ['broken'] },
  failing_step: { label: 'the step that failed', required: ['broken'] },
  goal: { label: 'goal', required: ['stuck', 'idea'] },
  steps: { label: 'steps', required: ['stuck'] },
  screen: { label: 'the screen', required: ['stuck'] },
  device: { label: 'the device', required: ['most_broken'] },
  went_dark: { label: 'when it went dark', required: ['most_broken'] },
  last_good: { label: 'the last thing that worked', required: ['most_broken'] },
  how_often: { label: 'how often', required: ['idea'] },
} as const satisfies Record<string, { label: string; required: readonly HelpCaseKind[] }>;
export type HelpCompletenessItemId = keyof typeof HELP_COMPLETENESS_ITEMS;

/**
 * The same items in the person's words, for "What Sam will get" on their receipt (fix round 1: no
 * "the trace" or "server logs" in front of a volunteer; the developer's labels stay on the brief).
 */
export const HELP_COMPLETENESS_PERSON_LABELS: Record<HelpCompletenessItemId, string> = {
  route: 'which screen it was',
  request_ids: 'what your device did',
  server_lines: "what Halley's computer saw",
  build: 'which version of Halley',
  failing_step: 'the step that stopped',
  goal: 'what you were hoping to do',
  steps: 'your last few steps',
  screen: 'which screen it was',
  device: "your device's details",
  went_dark: 'when it stopped working',
  last_good: 'when it last worked',
  how_often: "how often you'd use it",
};

/**
 * The same, for the person's own case page, in their words and in the past tense once it went (fix
 * round 3): a hollow circle for "not yet", never a cross.
 */
export function personCompletenessLine(items: readonly Pick<HelpCompletenessItem, 'id' | 'ok'>[], developer: string, sent: boolean): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const i of items) {
    const label = HELP_COMPLETENESS_PERSON_LABELS[i.id as HelpCompletenessItemId] ?? i.id;
    if (seen.has(label)) continue;
    seen.add(label);
    parts.push(`${label} ${i.ok ? '✓' : '○'}`);
  }
  return `What ${developer} ${sent ? 'got' : 'will get'}: ${parts.join(' · ')}`;
}

/** The receipt's sentence when there is nothing of the person's to read back (no "Is that right?" then). */
export const HELP_RECEIPT_NOTHING_TO_REFLECT = "I've got what your device noticed in the last few minutes.";

export const HelpCompletenessItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  ok: z.boolean(),
  required: z.boolean(),
  /** Why it is missing ("Server logs: will be added when Halley is back"). */
  why: z.string().nullable(),
  /** The one card the device may ask to fill it (at most one more question). */
  fill: z.string().nullable(),
});
export type HelpCompletenessItem = z.infer<typeof HelpCompletenessItemSchema>;

export const HelpCompletenessSchema = z.object({
  kind: z.enum(HELP_CASE_KINDS),
  items: z.array(HelpCompletenessItemSchema),
  /** Every required item is there (or explained). */
  enough: z.boolean(),
  /** "What the developer will get: steps ✓ logs ✓ goal ✗". */
  line: z.string(),
});
export type HelpCompleteness = z.infer<typeof HelpCompletenessSchema>;

export function completenessLine(items: readonly Pick<HelpCompletenessItem, 'label' | 'ok'>[]): string {
  return `What the developer will get: ${items.map((i) => `${i.label} ${i.ok ? '✓' : '✗'}`).join(' ')}`;
}

// ---------------------------------------------------------------------------------------------
// The developer brief (inside rendering; the issue is the same brief through the export gate)
// ---------------------------------------------------------------------------------------------

export const HELP_CONFIDENCE = ['near_certain', 'likely', 'possible', 'guess'] as const;
export const HelpConfidenceSchema = z.enum(HELP_CONFIDENCE);
export type HelpConfidence = z.infer<typeof HelpConfidenceSchema>;
export const HELP_CONFIDENCE_WORDS: Record<HelpConfidence, string> = { near_certain: 'near certain', likely: 'likely', possible: 'possible', guess: 'guess' };

export const HelpBriefFactSchema = z.object({
  text: z.string(),
  /** `live`: seen as it happened; `afterwards`: filled in later (server logs collected after it). */
  seen: z.enum(['live', 'afterwards']),
  /** The field in the JSON bundle that backs it (`evidence.requests[2]`). */
  ref: z.string().nullable(),
  /** The request it is about (matched exactly, never as a substring). */
  requestId: z.string().nullable().optional(),
});
export type HelpBriefFact = z.infer<typeof HelpBriefFactSchema>;

export const HelpBriefSchema = z.object({
  code: HelpCaseCodeSchema,
  moment: HelpMomentSchema,
  /** One line, readable on a phone: "Likely cause (possible): … · Evidence: … · Reproduced: not attempted". */
  triage: z.string(),
  goal: z.object({ text: z.string(), confidence: z.enum(['confirmed', 'guessed', 'unknown']) }),
  whatHappened: z.string(),
  /** Null when there is no step to complete (fix round 10: as on the issue). */
  expected: z.string().nullable(),
  steps: z.array(z.string()),
  evidence: z.array(HelpBriefFactSchema),
  alreadyTried: z.array(z.string()),
  component: z.string(),
  likelyCause: z.object({ text: z.string(), confidence: HelpConfidenceSchema, refs: z.array(z.string()), codeArea: z.string().nullable() }),
  questions: z.array(z.string()),
  personThinks: z.string().nullable(),
  /** `reporter`: the person confirmed "Here's what I'll send"; `agent`: written by Help, not confirmed. */
  confirmedBy: z.enum(['reporter', 'agent']),
  wouldProve: z.string(),
  severity: z.object({ level: z.enum(['low', 'medium', 'high', 'critical']), words: z.string() }),
  sinceLastGood: z.string().nullable(),
  fingerprint: z.object({ v: z.number().int(), hash: z.string() }).nullable(),
});
export type HelpBrief = z.infer<typeof HelpBriefSchema>;

// ---------------------------------------------------------------------------------------------
// For the person: "Here's what I'll send", the meter, the "what leaves" note, attachments
// ---------------------------------------------------------------------------------------------

export const HELP_ATTACHMENT_KINDS = ['screenshot'] as const;
export const HelpAttachmentSchema = z.object({
  id: z.string(),
  kind: z.enum(HELP_ATTACHMENT_KINDS),
  mime: z.string(),
  bytes: z.number().int(),
  at: z.string(),
});
export type HelpAttachment = z.infer<typeof HelpAttachmentSchema>;

/** `POST /cases/:code/attachments`: a screenshot with a scribble. Stays inside the church. */
export const HelpAttachmentRequestSchema = z
  .object({
    kind: z.enum(HELP_ATTACHMENT_KINDS),
    mime: z.string().regex(/^image\/[a-z0-9.+-]{1,40}(;.{0,60})?$/),
    /** Base64 of the file: at most about 6 MB. */
    data: z.string().max(8_000_000),
  })
  .strict();
export type HelpAttachmentRequest = z.infer<typeof HelpAttachmentRequestSchema>;

/** What will leave (or left) for GitHub: the exact text, after the export gate. */
export const HelpOutwardSchema = z.object({
  /** One line for the receipt: "Going to GitHub: steps, codes, timings. Staying in Halley: your words, your screenshot." */
  line: z.string(),
  /** The exact title, labels and body (or +1 comment) that leave, as the gate let them out. */
  title: z.string().nullable(),
  labels: z.array(z.string()),
  body: z.string().nullable(),
  /** `will_send`, `sent`, `not_sent` (stuck moments and kept-back cases), `held` (the gate refused). */
  state: z.enum(['will_send', 'sent', 'not_sent', 'held']),
  /** Parts the export gate left out (the field and the reason class, never the words); the rest went. */
  held: z.array(z.object({ field: z.string(), reason: z.string() })).default([]),
});
export type HelpOutward = z.infer<typeof HelpOutwardSchema>;

/** `GET /cases/:code/receipt`: the case as the person sees it before and after sending. */
export const HelpReceiptSchema = z.object({
  code: HelpCaseCodeSchema,
  /** "Here's what I'll send: You were …; when you pressed …, it stopped; you tried twice." */
  sentence: z.string(),
  completeness: HelpCompletenessSchema,
  outward: HelpOutwardSchema,
  attachments: z.array(HelpAttachmentSchema),
  /** True once the person said "Send it". */
  confirmed: z.boolean(),
});
export type HelpReceipt = z.infer<typeof HelpReceiptSchema>;

/**
 * `POST /cases/:code/send`: "Send it" (`confirmed`: the person confirmed what will be sent), or the
 * short path telling them "I've told the developer" (`confirmed: false`: the brief is agent-written).
 */
export const HelpSendRequestSchema = z.object({ confirmed: z.boolean(), change: z.string().max(2000).optional() }).strict();

// ---------------------------------------------------------------------------------------------
// The tracker as the person sees it: the ending message, Try again
// ---------------------------------------------------------------------------------------------

export const HelpFixedMessageSchema = z.object({
  /** The one ending (decision 72): "Sam changed Halley because of what you told us. Please try it again." */
  text: z.string(),
  /** "Your report helped 6 people." (decision 72: never "fixed") */
  thanks: z.string(),
  draftedBy: z.enum(['agent', 'template']),
  draftedAt: z.string(),
  approvedAt: z.string().nullable(),
  approvedBy: z.string().nullable(),
  /** Try again: back to the exact draft and step. */
  tryAgain: z.object({ sessionId: z.string().nullable(), route: z.string().nullable(), goalId: z.string().nullable(), step: z.number().int().nullable() }).nullable(),
  /**
   * Decision 23: sent without "failed before ✓ · passes after ✓", with the one-tap "Can't be replayed,
   * send anyway". Who and why are recorded here and on the issue.
   */
  sentAnyway: z.object({ by: z.string(), at: z.string(), reason: z.string() }).nullable().default(null),
  /** Decision 91: Sam's optional one plain sentence of what changed, said under the ending (null: nothing shown). */
  changed: z.string().nullable().default(null),
});
export type HelpFixedMessage = z.infer<typeof HelpFixedMessageSchema>;

export const HelpTrackerSchema = z.object({
  stage: HelpStageSchema,
  stageLabel: z.string(),
  /** The plain line under the tracker ("Sent to the developer. You'll see here when it moves."). */
  line: z.string(),
  outcome: HelpOutcomeSchema.nullable(),
  outcomeLabel: z.string().nullable(),
  /** Sent: the ending message, once approved (with Try again). */
  fixed: HelpFixedMessageSchema.nullable(),
  /** People on the same problem (no names): "You're the 5th." */
  people: z.number().int(),
});
export type HelpTracker = z.infer<typeof HelpTrackerSchema>;


/**
 * Decision 73: a stuck note the office passed on stays quiet for the person: until the change is in
 * Halley, their tracker reads as received (nothing says it went to the developer, nothing false).
 */
export function personStage(moment: string, stage: z.infer<typeof HelpStageSchema>): z.infer<typeof HelpStageSchema> {
  return moment === 'stuck' && (stage === 'understood' || stage === 'sent' || stage === 'working' || stage === 'fixed') ? 'received' : stage;
}

/** The person-facing line for each stage (decision 1: `developer` is "the developer" or a first name). */
export function helpStageLine(stage: z.infer<typeof HelpStageSchema>, developer: string): string {
  switch (stage) {
    case 'received':
      return 'Received. Help has it.';
    case 'understood':
      return 'Understood. Help knows what went wrong.';
    case 'sent':
      return `Sent to ${developer}. You'll see here when it moves.`;
    case 'working':
      return `${capitalise(developer)} is working on it.`;
    case 'fixed':
      return "Fixed. It reaches Halley with the next update; you'll see here when it has.";
    case 'fixed_live':
      return 'The change is in Halley now.';
    case 'told':
      // Decision 72: one neutral ending from one function, never "fixed" (a stuck case never broke)
      return helpEndingMessage(developer);
  }
}

/**
 * Decision 72: the one ending message for every case, stuck or broken: "Sam changed Halley because of
 * what you told us. Please try it again." Decision 43's "Halley is answering again" keeps its own.
 */
export function helpEndingMessage(developer: string): string {
  return `${capitalise(developer)} changed Halley because of what you told us. Please try it again.`;
}

export function capitalise(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

// ---------------------------------------------------------------------------------------------
// For Joy: the 10-second card, replies, one reply for many, the board
// ---------------------------------------------------------------------------------------------

export const HelpJoyCardSchema = z.object({
  caseId: z.string(),
  code: HelpCaseCodeSchema,
  /** "Ruth couldn't post the announcement. Tried: refresh, retry. Sent to the developer.." */
  tenSeconds: z.string(),
  who: z.string(),
  steps: z.array(z.string()),
  tried: z.array(z.string()),
  stage: HelpStageSchema,
  stageLabel: z.string(),
  outcome: HelpOutcomeSchema.nullable(),
  /** Suggested replies in two lengths. */
  /** The suggested reply, as an email (decision 51: email only; no text-message version). */
  replies: z.object({ email: z.string() }),
  /** Others hit by the same problem (names listed for Joy), for one reply for everyone. */
  same: z.array(z.object({ caseId: z.string(), code: HelpCaseCodeSchema, who: z.string() })),
  issue: z.object({ id: z.string(), people: z.number().int(), times: z.number().int() }).nullable(),
  fixed: HelpFixedMessageSchema.nullable(),
  askedPerson: z.boolean(),
  /** When they asked for a person (the top row of Joy's board). */
  askedAt: z.string().nullable().default(null),
  /** A stuck moment that went nowhere: it belongs in "Where people get stuck", not in Received. */
  stuckOnly: z.boolean().default(false),
  /** A rehearsal (the practice switch was on): marked as practice everywhere. */
  practice: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type HelpJoyCard = z.infer<typeof HelpJoyCardSchema>;

export const HelpBoardSchema = z.object({
  /** Cases by stage, oldest first. */
  cards: z.array(HelpJoyCardSchema),
});
export type HelpBoard = z.infer<typeof HelpBoardSchema>;

/** `POST /board/reply`: one reply for one case or for everyone on the same problem. Stays in Halley. */
export const HelpReplyRequestSchema = z.object({ caseIds: z.array(z.string()).min(1).max(200), body: z.string().trim().min(1).max(5000) }).strict();

/** `POST /cases/:id/forward`: a text or email someone sent Joy, added to the case (inside only). */
export const HelpForwardRequestSchema = z.object({ kind: z.enum(['text', 'email', 'call']), body: z.string().trim().min(1).max(20_000) }).strict();




/** `POST /board/check`: Check now: the lights chain, one sentence, and others' trouble in the last hour. */
export const HelpCheckNowSchema = z.object({ sentence: z.string(), others: z.string(), lenses: z.array(z.object({ lens: z.string(), state: z.string(), code: z.string() })) });
export type HelpCheckNow = z.infer<typeof HelpCheckNowSchema>;

// ---------------------------------------------------------------------------------------------
// For the developer: issues, the outbox, the health board, retention
// ---------------------------------------------------------------------------------------------

export const HelpOutboxItemSchema = z.object({
  id: z.string(),
  kind: z.enum(['open_issue', 'comment', 'update_issue', 'reopen']),
  caseCode: z.string().nullable(),
  state: z.enum(['waiting', 'sent', 'held']),
  attempts: z.number().int(),
  /** "Waiting to reach the developer, tried 3 times — GitHub said 401: token expired". */
  reason: z.string().nullable(),
  nextAt: z.string().nullable(),
  createdAt: z.string(),
});
export type HelpOutboxItem = z.infer<typeof HelpOutboxItemSchema>;

export const HelpReplayCheckSchema = z.object({
  state: z.enum(['passes', 'fails']),
  at: z.string(),
  /** The commit of the Halley the reproduction ran against (read from that Halley), when it said. */
  commit: z.string().nullable(),
  by: z.string(),
  /**
   * The run that failed before (on the reported build): a pass only proves the fix after a recorded
   * failure (fix round 1: "failed before ✓ · passes after ✓", else "couldn't reproduce"). Its commit
   * `recorded` means the reported build wasn't run: the recorded failure was replayed (simulated).
   */
  failedBefore: z.object({ commit: z.string().nullable(), at: z.string() }).nullable().default(null),
  /**
   * Fix round 3: the failure came from in front of Halley (a proxy, a gateway, a moment's outage), so
   * a pass can't show a code fix. `pnpm repro` says so; Halley keeps it.
   */
  inFront: z.boolean().default(false),
  /**
   * Fix round 3: the pass ran on a build with the fix: not the reported build, and the fix's commit or
   * a later one. `null` when Halley couldn't tell (it doesn't know the reported build or the fix).
   */
  onFix: z.boolean().nullable().default(null),
  /** The reported build (the one the issue opened on), when Halley knows it. */
  reported: z.string().nullable().default(null),
  /**
   * Decision 42: the failure was in Halley's own code (a stack frame or a server error line). Only then
   * may a simulated "failed before" (the recorded failure replayed) count. `null`: not known.
   */
  ownCode: z.boolean().nullable().default(null),
  /**
   * Fix round 4: the replay passed on the reported build, so it doesn't catch this failure. A
   * simulated "before" never counts after that, until a run fails on a real build.
   */
  passedOnReported: z.boolean().default(false),
  /**
   * Decision 86: the reported build both failed and passed the replay (flaky), so no "failed before"
   * comes from it. Sending anyway stays possible (and is recorded).
   */
  flaky: z.boolean().default(false),
});
export type HelpReplayCheck = z.infer<typeof HelpReplayCheckSchema>;

const shortSha = (c: string) => c.slice(0, 12);

/** Why a passing replay check doesn't prove the fix (fix round 3), or null when it does. */
export function replayCheckNotProof(check: HelpReplayCheck | null | undefined): string | null {
  if (!check || check.state !== 'passes' || !check.failedBefore) return null;
  if (check.inFront) return "it came from in front of Halley, so this can't show a code fix";
  if (check.failedBefore.commit === 'recorded' && check.passedOnReported) return "the replay also passed on the reported build, so it doesn't catch this failure; only a run that fails on the reported build can show it";
  // Decision 42: a simulated "before" counts only for a failure in Halley's own code
  if (check.failedBefore.commit === 'recorded' && check.ownCode !== true) return "the failure was simulated and wasn't in Halley's own code (no stack frame or server error line), so only a run on the reported build can show it";
  if (check.onFix === false) return check.commit && check.reported && check.commit.startsWith(check.reported.slice(0, 7)) ? `it passed on the reported build ${shortSha(check.commit)}, not on the fix` : `it passed on ${check.commit ? shortSha(check.commit) : 'a build that did not say'}, which doesn't contain the fix`;
  if (check.onFix === null) return check.commit ? `Halley couldn't tell whether ${shortSha(check.commit)} contains the fix` : "the Halley it passed on didn't say its build";
  return null;
}

/** Decision 96: a broken case where nothing failed on the device waits at the normal gate, with this reason. */
export const HELP_NOTHING_FAILED_NO_CHECK = 'no replay check (nothing failed on this device)';
/** The same for a case with no device (the office log, an email): nothing came from a device to replay. */
export const HELP_NO_DEVICE_NO_CHECK = 'no replay check (no device came with it)';

/**
 * Decision 96's reasons (nothing failed on the device, or no device) as the line shown in place of an
 * instruction to run a replay (fix round 10); null for any other reason.
 */
export function noReplayLine(noCheck: string | null | undefined): string | null {
  return noCheck === HELP_NOTHING_FAILED_NO_CHECK || noCheck === HELP_NO_DEVICE_NO_CHECK ? `${noCheck.charAt(0).toUpperCase()}${noCheck.slice(1)}.` : null;
}

/**
 * The words shown for a replay check, before the ending message is approved: exactly what was run.
 * `noCheck` is the case's reason there is nothing to replay (see `noReplayLine`).
 */
export function replayCheckLine(check: HelpReplayCheck | null, code: string, noCheck?: string | null): string {
  const on = (c: string | null | undefined) => (c === 'recorded' ? " (simulated: the recorded failure was replayed; the reported build wasn't run)" : c ? ` (on ${shortSha(c)})` : '');
  if (!check && noReplayLine(noCheck)) return noReplayLine(noCheck)!;
  if (!check) return `Replay not rerun since the fix. Run \`pnpm repro --case ${code} --report\` on the reported build, then on the fix.`;
  // Fix round 3: replaying the recorded failure only shows the replay reaches the failing step
  const flaky = `the replay both failed and passed on the reported build (flaky), so it doesn't show a fix`;
  if (check.state === 'fails') {
    if (check.commit === 'recorded') return 'The recorded failure was replayed (simulated: the reported build wasn\'t run).';
    if (check.flaky && check.commit && check.reported && check.commit.startsWith(check.reported.slice(0, 7))) return `Failed on the reported build${on(check.commit)}. Not proof: ${flaky}.`;
    // Fix round 5: a fail on the reported build is the "before" half, not "still fails"
    if (check.commit && check.reported && check.commit.startsWith(check.reported.slice(0, 7))) return `Failed on the reported build${on(check.commit)}.`;
    return `Replay still fails${on(check.commit)}.`;
  }
  if (check.failedBefore) {
    const why = replayCheckNotProof(check);
    return `failed before ✓${on(check.failedBefore.commit)} · passes after ✓${on(check.commit)}${why ? `. Not proof: ${why}.` : ''}`;
  }
  if (check.flaky) return `Passes${on(check.commit)}. Not proof: ${flaky}.`;
  if (check.passedOnReported && check.commit && check.reported && check.commit.startsWith(check.reported.slice(0, 7)))
    return `Couldn't reproduce on the reported build${on(check.commit)}: the replay passes there too, so it doesn't catch this failure.`;
  return `Couldn't reproduce: the replay never failed, so passing${on(check.commit)} proves nothing yet. Run it on the reported build first.`;
}

/**
 * Decision 23: Approve and send waits until the replay check proves the fix: it failed before and
 * passes on a build with the fix ("failed before ✓ · passes after ✓"), and the failure was Halley's
 * own (fix round 3: not one from in front of Halley, and not a pass on the reported build).
 */
export function replayCheckProvesFix(check: HelpReplayCheck | null | undefined): boolean {
  return check?.state === 'passes' && Boolean(check.failedBefore) && replayCheckNotProof(check) === null;
}

/**
 * Decision 43: failures in front of Halley (a proxy 502, a server that was down) get their own message,
 * with no replay check; it is not the ending message.
 */
export const HELP_ANSWERING_AGAIN_MESSAGE = 'Halley is answering again. Please try once more.';

/** Whether an issue's failure was in front of Halley (no server line) or Halley was down: decision 43 applies. */
export function inFrontOfHalley(issue: { hypothesis: { text: string } | null; labels?: string[]; title?: string }): boolean {
  const t = issue.hypothesis?.text ?? '';
  return /in front of Halley|was stopped on purpose|restarted .* in the window|Halley was not running/.test(t) || (issue.labels ?? []).includes('help:most-broken') || /\[most-broken\]/.test(issue.title ?? '');
}

/** The one reason "Can't be replayed, send anyway" records (one tap, no typing: nothing free leaves). */
export const HELP_SEND_ANYWAY_REASON = "Can't be replayed";
/** The plain line shown beside a disabled Approve and send. */
export const HELP_APPROVE_WAITS_LINE = 'Approve and send waits for the replay check: "failed before ✓ · passes after ✓".';
/** In its place under decision 96's reasons: there is nothing to replay, so the way through (fix round 11). */
export const HELP_NO_REPLAY_SEND_LINE = `Nothing to replay, so send it with “${HELP_SEND_ANYWAY_REASON}, send anyway”.`;

export const HelpIssueSchema = z.object({
  id: z.string(),
  /** GitHub issue number: shown to the developer only (decision 16). */
  number: z.number().int().nullable(),
  url: z.string().nullable(),
  title: z.string(),
  state: z.enum(['pending', 'open', 'closed']),
  closedReason: z.string().nullable(),
  fingerprint: z.string(),
  fingerprintV: z.number().int(),
  labels: z.array(z.string()),
  people: z.number().int(),
  times: z.number().int(),
  firstAt: z.string().nullable(),
  lastAt: z.string().nullable(),
  stage: HelpStageSchema,
  hypothesis: z.object({ text: z.string(), confidence: HelpConfidenceSchema }).nullable(),
  /** Seen in the last hour: a case with this fingerprint in the last hour (decision 59 cut the question). */
  stillHappening: z.boolean(),
  prNumber: z.number().int().nullable(),
  fixCommit: z.string().nullable(),
  fixLiveAt: z.string().nullable(),
  fixedMessage: HelpFixedMessageSchema.nullable(),
  cases: z.array(z.object({ id: z.string(), code: HelpCaseCodeSchema })),
  /**
   * The reproduction rerun after the fix (`pnpm repro --case <code> --report` comments `/replay passes`
   * on the issue): "Replay now passes ✓" shows before the developer approves the ending message.
   */
  replayCheck: HelpReplayCheckSchema.nullable().default(null),
});
export type HelpIssue = z.infer<typeof HelpIssueSchema>;

/**
 * Decision 64: one disk cap replaces the ten retention settings (a plain setting, `disk_cap_mb`, in
 * Admin's Help settings). Over it, the oldest data goes first (masked recordings, then rebuilt
 * screens, then closed cases' attachments, then whole cases whose issue isn't open). How much a
 * device keeps and one replay's size are fixed.
 */
export const DEFAULT_HELP_DISK_CAP_MB = 2048;

export const HelpHealthBoardSchema = z.object({
  issues: z.array(HelpIssueSchema),
  outbox: z.array(HelpOutboxItemSchema),
  /** Where help issues go (`vrwarp/halley`) and whether Halley can reach it. */
  repo: z.string(),
  usage: z.object({
    bytes: z.number(),
    capBytes: z.number(),
    cases: z.number().int(),
    logsBytes: z.number(),
    replaysBytes: z.number(),
    /** The log files per part of Halley (fix round 1 leftover: "per-component file counts"). */
    logs: z.array(z.object({ component: z.string(), files: z.number().int(), bytes: z.number() })).default([]),
  }),
  /** Whether new replays are kept in full now, or their medium layers shed (the disk cap, load). */
  replayShedding: z.enum(['none', 'a', 'ab']).default('none'),
});
export type HelpHealthBoard = z.infer<typeof HelpHealthBoardSchema>;

/** `GET /cases/:id/developer`: the developer's case page (admins): the brief, the trace, everything. */
export const HelpDeveloperCaseSchema = z.object({
  brief: HelpBriefSchema,
  completeness: HelpCompletenessSchema,
  /** The stitched trace: browser and server lines on one timeline, by request id. */
  trace: z.array(z.object({ at: z.string(), side: z.enum(['device', 'server']), text: z.string(), requestId: z.string().nullable(), failed: z.boolean().optional() })),
  /** The unmasked trail: what the person did, with their words (inside only). */
  trail: z.array(z.string()),
  issue: HelpIssueSchema.nullable(),
  outward: HelpOutwardSchema,
  /** Why there is nothing to replay (a rehearsal, in front of Halley, stuck): no "Reproduce it" then. */
  noReplay: z.string().nullable().default(null),
  /** "Copy everything for my coding agent": the brief, the bundle and how to reproduce, as one text. */
  forCodingAgent: z.string(),
  attachments: z.array(HelpAttachmentSchema),
});
export type HelpDeveloperCase = z.infer<typeof HelpDeveloperCaseSchema>;

/** Issue titles in the developer's words, per situation (Halley's own fixed wording: they may leave). */
/** The title for one failed request while Halley answered (fix round 3: not "Halley unreachable"). */
export const HELP_ISSUE_TITLE_ONE_REQUEST = 'One request failed while Halley answered';

export const HELP_ISSUE_TITLES: Record<string, string> = {
  preview_not_loading: 'Preview never loads',
  publish_failed: 'Publish does not finish',
  publish_disabled: 'Publish stays disabled',
  upload_failed: 'Image upload fails',
  assistant_not_answering: 'Assistant does not answer',
  allowance_used: 'Assistant allowance used up',
  save_failed: 'Change does not save',
  signed_out: 'Unexpected sign-out',
  cannot_sign_in: 'Sign-in fails',
  email_not_arriving: 'Email to Halley not answered',
  page_missing: 'Expected page missing',
  image_wrong: 'Picture looks wrong',
  slow: 'Halley is slow',
  draft_wont_open: 'Draft does not open or start',
  server_unreachable: 'Halley unreachable',
  connection_dropped: 'Live connection keeps dropping',
  undo_confusion: 'Undo does not do what was expected',
  cant_edit_text: 'Text cannot be edited',
  new_page_failed: 'New page does not appear',
  site_checks_failed: 'Site checks fail',
  app_crashed: 'App stops on a screen',
  control_not_working: 'Button does not work',
  idea: 'Idea',
  general: 'Problem',
};

/** The area label an issue gets, per situation. */
export const HELP_ISSUE_AREAS: Record<string, string> = {
  preview_not_loading: 'preview',
  publish_failed: 'publish',
  publish_disabled: 'publish',
  upload_failed: 'uploads',
  image_wrong: 'uploads',
  assistant_not_answering: 'assistant',
  allowance_used: 'assistant',
  save_failed: 'editor',
  cant_edit_text: 'editor',
  undo_confusion: 'editor',
  new_page_failed: 'editor',
  page_missing: 'editor',
  signed_out: 'sign-in',
  cannot_sign_in: 'sign-in',
  email_not_arriving: 'email',
  server_unreachable: 'server',
  connection_dropped: 'server',
  slow: 'server',
  draft_wont_open: 'drafts',
  site_checks_failed: 'checks',
  app_crashed: 'app',
  control_not_working: 'app',
  idea: 'idea',
  general: 'app',
};

// Responses of the slice-4 routes (the app checks every answer against these)
export const HelpSendResponseSchema = z.object({ result: z.string(), receipt: HelpReceiptSchema, tracker: HelpTrackerSchema });
export const HelpAttachmentResponseSchema = z.object({ attachment: HelpAttachmentSchema });
export const HelpPeopleSchema = z.object({ people: z.array(z.object({ email: z.string(), name: z.string() })) });
export const HelpFixedApproveResponseSchema = z.object({ fixedMessage: HelpFixedMessageSchema });
/** Decision 91: "what changed" is one short plain sentence on one line, or nothing. */
export const HELP_CHANGED_MAX = 160;
/** `POST /issues/:id/fixed-message/approve`: `anyway` is the one-tap "Can't be replayed, send anyway". */
export const HelpFixedApproveRequestSchema = z.object({ anyway: z.boolean().optional(), changed: z.string().max(HELP_CHANGED_MAX).optional() });
export function helpChangedLine(text: string | null | undefined): string | null {
  const line = (text ?? '').replace(/\s+/g, ' ').trim().slice(0, HELP_CHANGED_MAX).trim();
  return line || null;
}
