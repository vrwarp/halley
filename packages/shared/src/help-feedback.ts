/**
 * Halley Help, feedback and GitHub (slice 4): one case file with three renderings (for the person,
 * for the contact who helps people, for the developer), completeness checked by code, the export
 * gate's "what leaves" note, the tracker both ways, `/ask`, the "fixed" message, Joy's board, the
 * developer's issue health board and Help's retention settings.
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
  /** `live`: seen as it happened; `afterwards`: filled in later (server logs, a write-up after recovery). */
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
  expected: z.string(),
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
  /** The agent's technical summary (passes the gate before it leaves), or null. */
  summary: z.string().nullable(),
  writtenAfterRecovery: z.boolean(),
  fingerprint: z.object({ v: z.number().int(), hash: z.string() }).nullable(),
});
export type HelpBrief = z.infer<typeof HelpBriefSchema>;

// ---------------------------------------------------------------------------------------------
// For the person: "Here's what I'll send", the meter, the "what leaves" note, attachments
// ---------------------------------------------------------------------------------------------

export const HELP_ATTACHMENT_KINDS = ['voice', 'screenshot'] as const;
export const HelpAttachmentSchema = z.object({
  id: z.string(),
  kind: z.enum(HELP_ATTACHMENT_KINDS),
  mime: z.string(),
  bytes: z.number().int(),
  at: z.string(),
  /** A voice note's words as the device heard them (they go into the brief; the recording is kept). */
  transcript: z.string().nullable(),
});
export type HelpAttachment = z.infer<typeof HelpAttachmentSchema>;

/** `POST /cases/:code/attachments`: a voice note or a screenshot with a scribble. Stays inside the church. */
export const HelpAttachmentRequestSchema = z
  .object({
    kind: z.enum(HELP_ATTACHMENT_KINDS),
    mime: z.string().regex(/^(audio|image)\/[a-z0-9.+-]{1,40}(;.{0,60})?$/),
    /** Base64 of the file: at most about 6 MB. */
    data: z.string().max(8_000_000),
    transcript: z.string().max(5000).optional(),
  })
  .strict();
export type HelpAttachmentRequest = z.infer<typeof HelpAttachmentRequestSchema>;

/** What will leave (or left) for GitHub: the exact text, after the export gate. */
export const HelpOutwardSchema = z.object({
  /** One line for the receipt: "Going to GitHub: steps, codes, timings. Staying in Halley: your words, your voice note." */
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
  /**
   * Fix round 3: the goal Help is fairly sure of (from the step that failed, or a guess), when nobody
   * confirmed it: the receipt asks "You were publishing your changes. Right?" with one tap, and the
   * six-way list only after "No, something else".
   */
  likelyGoal: z.object({ id: z.string(), title: z.string() }).nullable().default(null),
});
export type HelpReceipt = z.infer<typeof HelpReceiptSchema>;

/**
 * `POST /cases/:code/send`: "Send it" (`confirmed`: the person confirmed what will be sent), or the
 * short path telling them "I've told the developer" (`confirmed: false`: the brief is agent-written).
 */
export const HelpSendRequestSchema = z.object({ confirmed: z.boolean(), change: z.string().max(2000).optional() }).strict();

// ---------------------------------------------------------------------------------------------
// The tracker as the person sees it: the fixed message, Try again, Still happening?, /ask
// ---------------------------------------------------------------------------------------------

export const HelpAskSchema = z.object({
  id: z.string(),
  code: HelpCaseCodeSchema,
  /** The developer's question (written for the person). */
  question: z.string(),
  choices: z.array(z.object({ id: z.string(), label: z.string() })).min(2).max(4),
  /** Routed through the contact (Joy asks it) rather than shown on the person's device. */
  viaContact: z.boolean(),
  state: z.enum(['open', 'answered', 'closed']),
  answer: z.string().nullable(),
  createdAt: z.string(),
});
export type HelpAsk = z.infer<typeof HelpAskSchema>;
export const HelpAskAnswerRequestSchema = z.object({ choice: z.string().regex(/^[a-z0-9_]{1,24}$/) }).strict();

export const HelpFixedMessageSchema = z.object({
  /** "The photo problem you found on Thursday is fixed. Thank you for spotting it." */
  text: z.string(),
  /** "Your report helped fix this for 6 people." */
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
});
export type HelpFixedMessage = z.infer<typeof HelpFixedMessageSchema>;

export const HelpTrackerSchema = z.object({
  stage: HelpStageSchema,
  stageLabel: z.string(),
  /** The plain line under the tracker ("Sent to the developer. You'll see here when it moves."). */
  line: z.string(),
  outcome: HelpOutcomeSchema.nullable(),
  outcomeLabel: z.string().nullable(),
  /** Sent: the fixed message, once approved (with Try again). */
  fixed: HelpFixedMessageSchema.nullable(),
  /** "Still happening?" one tap, a week after sending while the issue is open. */
  stillHappening: z.boolean(),
  /** The developer's question for this person, when one is open. */
  ask: HelpAskSchema.nullable(),
  /** People on the same problem (no names): "You're the 5th." */
  people: z.number().int(),
});
export type HelpTracker = z.infer<typeof HelpTrackerSchema>;

export const HelpStillRequestSchema = z.object({ still: z.boolean() }).strict();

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
      return "It's fixed. You can try again.";
    case 'told':
      // "It's fixed" first (fix round 1: not system-speak)
      return "It's fixed. Thank you for spotting it.";
  }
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
  replies: z.object({ text: z.string(), email: z.string() }),
  /** Others hit by the same problem (names listed for Joy), for one reply for everyone. */
  same: z.array(z.object({ caseId: z.string(), code: HelpCaseCodeSchema, who: z.string() })),
  issue: z.object({ id: z.string(), people: z.number().int(), times: z.number().int() }).nullable(),
  ask: HelpAskSchema.nullable(),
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

/** `POST /cases/:id/same-as`: "This is the same as…" (attach this call to an open case). */
export const HelpSameAsRequestSchema = z.object({ code: HelpCaseCodeSchema }).strict();

/** `GET /board/person?email=`: New case for… (their recent cases and the failures Halley saw). */
export const HelpPersonFailuresSchema = z.object({
  person: z.object({ email: z.string(), name: z.string() }),
  cases: z.array(z.object({ id: z.string(), code: HelpCaseCodeSchema, summary: z.string(), createdAt: z.string() })),
  /** Failures Halley's server logged for them lately ("iPad, 10:04, preview didn't answer"). */
  failures: z.array(z.object({ at: z.string(), line: z.string(), requestId: z.string().nullable() })),
});
export type HelpPersonFailures = z.infer<typeof HelpPersonFailuresSchema>;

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
});
export type HelpReplayCheck = z.infer<typeof HelpReplayCheckSchema>;

const shortSha = (c: string) => c.slice(0, 12);

/** Why a passing replay check doesn't prove the fix (fix round 3), or null when it does. */
export function replayCheckNotProof(check: HelpReplayCheck | null | undefined): string | null {
  if (!check || check.state !== 'passes' || !check.failedBefore) return null;
  if (check.inFront) return "it came from in front of Halley, so this can't show a code fix";
  // Decision 42: a simulated "before" counts only for a failure in Halley's own code
  if (check.failedBefore.commit === 'recorded' && check.ownCode !== true) return "the failure was simulated and wasn't in Halley's own code (no stack frame or server error line), so only a run on the reported build can show it";
  if (check.onFix === false) return check.commit && check.reported && check.commit.startsWith(check.reported.slice(0, 7)) ? `it passed on the reported build ${shortSha(check.commit)}, not on the fix` : `it passed on ${check.commit ? shortSha(check.commit) : 'a build that did not say'}, which doesn't contain the fix`;
  if (check.onFix === null) return check.commit ? `Halley couldn't tell whether ${shortSha(check.commit)} contains the fix` : "the Halley it passed on didn't say its build";
  return null;
}

/** The words shown for a replay check, before the "fixed" message is approved: exactly what was run. */
export function replayCheckLine(check: HelpReplayCheck | null, code: string): string {
  const on = (c: string | null | undefined) => (c === 'recorded' ? " (simulated: the recorded failure was replayed; the reported build wasn't run)" : c ? ` (on ${shortSha(c)})` : '');
  if (!check) return `Replay not rerun since the fix. Run \`pnpm repro --case ${code} --report\` on the reported build, then on the fix.`;
  // Fix round 3: replaying the recorded failure only shows the replay reaches the failing step
  if (check.state === 'fails') return check.commit === 'recorded' ? 'The recorded failure was replayed (simulated: the reported build wasn\'t run).' : `Replay still fails${on(check.commit)}.`;
  if (check.failedBefore) {
    const why = replayCheckNotProof(check);
    return `failed before ✓${on(check.failedBefore.commit)} · passes after ✓${on(check.commit)}${why ? `. Not proof: ${why}.` : ''}`;
  }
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
 * with no replay check; it is not the "fixed" message.
 */
export const HELP_ANSWERING_AGAIN_MESSAGE = 'Halley is answering again; please try once more.';

/** Whether an issue's failure was in front of Halley (no server line) or Halley was down: decision 43 applies. */
export function inFrontOfHalley(issue: { hypothesis: { text: string } | null; labels?: string[]; title?: string }): boolean {
  const t = issue.hypothesis?.text ?? '';
  return /in front of Halley|was stopped on purpose|restarted .* in the window|Halley was not running/.test(t) || (issue.labels ?? []).includes('help:most-broken') || /\[most-broken\]/.test(issue.title ?? '');
}

/** The one reason "Can't be replayed, send anyway" records (one tap, no typing: nothing free leaves). */
export const HELP_SEND_ANYWAY_REASON = "Can't be replayed";
/** The plain line shown beside a disabled Approve and send. */
export const HELP_APPROVE_WAITS_LINE = 'Approve and send waits for the replay check: "failed before ✓ · passes after ✓".';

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
  rootKey: z.string().nullable(),
  labels: z.array(z.string()),
  people: z.number().int(),
  times: z.number().int(),
  firstAt: z.string().nullable(),
  lastAt: z.string().nullable(),
  stage: HelpStageSchema,
  hypothesis: z.object({ text: z.string(), confidence: HelpConfidenceSchema }).nullable(),
  /** Still happening: a case with this fingerprint in the last 24 hours. */
  stillHappening: z.boolean(),
  prNumber: z.number().int().nullable(),
  fixCommit: z.string().nullable(),
  fixLiveAt: z.string().nullable(),
  confirmedFixed: z.object({ fingerprintV: z.number().int(), fixCommit: z.string(), at: z.string() }).nullable(),
  fixedMessage: HelpFixedMessageSchema.nullable(),
  useful: z.enum(['up', 'down']).nullable(),
  cases: z.array(z.object({ id: z.string(), code: HelpCaseCodeSchema })),
  /**
   * The reproduction rerun after the fix (`pnpm repro --case <code> --report` comments `/replay passes`
   * on the issue): "Replay now passes ✓" shows before the developer approves the "fixed" message.
   */
  replayCheck: HelpReplayCheckSchema.nullable().default(null),
});
export type HelpIssue = z.infer<typeof HelpIssueSchema>;

/** Help's retention and disk cap (decision 10): admin settings with these defaults. */
export const HelpRetentionSchema = z.object({
  deviceMinutes: z.number().int().min(1).max(120).default(10),
  deviceMb: z.number().min(1).max(100).default(5),
  frozenCaseDays: z.number().int().min(1).max(90).default(7),
  logDays: z.number().int().min(1).max(365).default(14),
  logMb: z.number().int().min(20).max(10_000).default(200),
  caseDays: z.number().int().min(7).max(3650).default(90),
  caseDaysAfterClose: z.number().int().min(1).max(3650).default(30),
  replayDays: z.number().int().min(1).max(3650).default(90),
  /** The most one case's replay may keep on the server (the masked recording is trimmed first). */
  replayCaseMb: z.number().int().min(1).max(200).default(4),
  helpCapMb: z.number().int().min(100).max(100_000).default(2048),
});
export type HelpRetention = z.infer<typeof HelpRetentionSchema>;
export const DEFAULT_HELP_RETENTION: HelpRetention = HelpRetentionSchema.parse({});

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
  /** Whether new replays are kept in full now, or their medium layers shed (decision 10's cap, load). */
  replayShedding: z.enum(['none', 'a', 'ab']).default('none'),
  retention: HelpRetentionSchema,
  /** Examples of good and bad briefs the developer marked (👍/👎). */
  briefExamples: z.object({ up: z.number().int(), down: z.number().int() }),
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
  asks: z.array(HelpAskSchema),
  /** "Copy everything for my coding agent": the brief, the bundle and how to reproduce, as one text. */
  forCodingAgent: z.string(),
  attachments: z.array(HelpAttachmentSchema),
});
export type HelpDeveloperCase = z.infer<typeof HelpDeveloperCaseSchema>;

/** Clarifying by email: the questions as numbered choices ("Reply 1, 2 or 3"). */
export const HELP_EMAIL_QUESTIONS: ReadonlyArray<{ id: string; question: string; choices: ReadonlyArray<{ id: string; label: string }> }> = [
  {
    id: 'what',
    question: 'What were you trying to do?',
    choices: [
      { id: 'publish', label: 'Publish my changes' },
      { id: 'change_words', label: 'Change some words or a picture' },
      { id: 'ask_assistant', label: 'Ask the assistant to change something' },
      { id: 'sign_in', label: 'Sign in' },
    ],
  },
  {
    id: 'what_happened',
    question: 'What happened?',
    choices: [
      { id: 'nothing', label: 'Nothing happened, it just waited' },
      { id: 'message', label: 'A message said something went wrong' },
      { id: 'wrong', label: 'It finished, but the result looked wrong' },
    ],
  },
];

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
  draft_wont_open: 'Draft does not open',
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
export const HelpAskResponseSchema = z.object({ ask: HelpAskSchema });
export const HelpPeopleSchema = z.object({ people: z.array(z.object({ email: z.string(), name: z.string() })) });
export const HelpFixedApproveResponseSchema = z.object({ fixedMessage: HelpFixedMessageSchema });
/** `POST /issues/:id/fixed-message/approve`: `anyway` is the one-tap "Can't be replayed, send anyway". */
export const HelpFixedApproveRequestSchema = z.object({ anyway: z.boolean().optional() });
