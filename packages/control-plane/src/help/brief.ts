/**
 * One case file, three renderings (concept §3):
 *
 * - **for the person**: "Here's what I'll send: …" (`personSentence`) and the completeness meter;
 * - **for the contact** (Joy): the 10-second card, steps as plain sentences, what was already tried,
 *   suggested replies in two lengths (`joyCard` in the service builds on `joyLines`);
 * - **for the developer**: the brief in its fixed shape (`buildBrief`) and, through the export gate,
 *   the GitHub issue (`composeIssue`), the +1 comments (`composeFold`) and the JSON bundle
 *   (`composeBundle`).
 *
 * Completeness ("enough") is defined per case type and checked here by code (`completeness`).
 */
import {
  ticketStubText,
  HELP_NOTHING_FAILED_NO_CHECK,
  HELP_NO_DEVICE_NO_CHECK,
  noReplayLine,
  buildHelpReplay,
  storyboard,
  HELP_COMPLETENESS_ITEMS,
  HELP_RECEIPT_NOTHING_TO_REFLECT,
  HELP_CONFIDENCE_WORDS,
  HELP_EVENT_SCHEMA_VERSION,
  HELP_GOALS,
  HELP_GOAL_IDS,
  HELP_ISSUE_AREAS,
  HELP_ISSUE_TITLES,
  HELP_ISSUE_TITLE_ONE_REQUEST,
  HELP_PRACTICE_LABELS,
  HELP_REPAIR_LABELS,
  completenessLine,
  deviceStorageLine,
  helpSituationTitle,
  isHelpGoalId,
  isHelpOwnEvent,
  isRoutineRequest,
  repairLine,
  isMediumEvent,
  routeTemplate,
  stepStripLine,
  toExportableEvent,
  type FrozenCase,
  type HelpAnswer,
  type HelpAttachment,
  type HelpBrief,
  type HelpBriefFact,
  type HelpCaseKind,
  type HelpClarify,
  type HelpCompleteness,
  type HelpCompletenessItem,
  type HelpCompletenessItemId,
  type HelpConfidence,
  type HelpEvent,
  type HelpGoal,
  type HelpGoalId,
  type HelpGoalState,
  type HelpLights,
  type HelpRecorderStatus,
  type HelpRepairRecord,
  type HelpStackFrame,
  replayCheckNotProof,
  type HelpReplayCheck,
  HELP_WATCH_TRIED,
  type HelpWatchResult,
  repairFoundItWorking,
  HELP_FORM_LINES,
  HELP_OFFICE_HOW,
} from '@halley/shared';
import { LIFECYCLE_CODES, toExportableCrashNote, toExportableLogLine, type CollectedEvidence, type EvidenceLine, type ExportableLogLine } from './evidence.js';
import { caseFingerprint, isMinifiedFile, stableFile, type Fingerprint } from './fingerprint.js';
import { ExportGate, GateRefusal, exportableFrame, findLeak } from './gate.js';
import { ESTIMATED_SOURCES } from './outage.js';
import { parseJson, type HelpCaseRecord } from './store.js';

/** Everything Help knows about one case, read from its row and its folder. */
export interface CaseFile {
  row: HelpCaseRecord;
  events: HelpEvent[];
  frozen: FrozenCase | null;
  server: CollectedEvidence | null;
  answers: HelpAnswer[];
  goal: HelpGoal | null;
  goalState: HelpGoalState | null;
  repairs: HelpRepairRecord[];
  clarify: HelpClarify | null;
  lights: HelpLights | null;
  attachments: HelpAttachment[];
  /** Notes, forwards and messages on the case (inside only). */
  notes: string[];
  /** The person (inside only) and how Halley knows them. */
  person: { name: string; email: string } | null;
  role: 'contributor' | 'editor' | 'admin' | null;
  /** Halley's running build (`HALLEY_BUILD_SHA`), or null. */
  buildSha: string | null;
  /** The model route Help and the assistant run on (`anthropic/haiku-latest`). */
  modelRoute: string;
  /** "Since last good": when this step last worked for anyone, ISO, or null. */
  lastGoodAt: string | null;
  /** The replay's medium layers kept in Halley (B rebuilt screens, A masked frames), when any. */
  replay?: { b: number; a: number } | null;
}

export function caseKind(row: Pick<HelpCaseRecord, 'moment'>): HelpCaseKind {
  return row.moment;
}

const device = (f: CaseFile) => [...f.events].reverse().find((e): e is Extract<HelpEvent, { kind: 'device' }> => e.kind === 'device') ?? null;
const requests = (f: CaseFile) => f.events.filter((e): e is Extract<HelpEvent, { kind: 'request' }> => e.kind === 'request');
/** The request that failed (never one of Help's own calls). */
const failedRequest = (f: CaseFile) => [...requests(f)].reverse().find((e) => e.outcome !== 'ok' && e.outcome !== 'aborted' && !isHelpOwnEvent(e)) ?? null;

/** The failing request's id (never one of Help's own calls), or null. */
export function failedRequestId(f: CaseFile): string | null {
  return failedRequest(f)?.requestId ?? null;
}

/** True when the server has a line for this request id (exact match, never a substring). */
function hasServerLine(f: CaseFile, requestId: string): boolean {
  return (f.server?.lines ?? []).some((l) => l.requestId === requestId);
}

/** The goal a failing step belongs to, when nobody confirmed one ("from the failing step"). */
const STEP_GOALS: Array<[RegExp, HelpGoalId]> = [
  [/^publish\./, 'publish'],
  [/^page\.create/, 'add_page'],
  [/^assistant\./, 'ask_assistant'],
  [/^draft\.create/, 'start_draft'],
  [/^change\.undo/, 'undo_change'],
];

/**
 * The goal for the brief and the issue: the pinned goal (as the person confirmed or Help guessed it),
 * else the goal the failing step belongs to; "Not known" only when there is neither (fix round 1).
 */
export function briefGoal(f: CaseFile): { title: string | null; confidence: 'confirmed' | 'guessed' | 'from_step' | 'unknown' } {
  if (f.goalState && isHelpGoalId(f.goalState.goalId)) return { title: HELP_GOALS[f.goalState.goalId].title, confidence: f.goalState.confidence === 'confirmed' ? 'confirmed' : 'guessed' };
  const step = failingStep(f);
  const fromStep = step ? STEP_GOALS.find(([re]) => re.test(step))?.[1] : undefined;
  if (f.goal?.words) {
    // The goal the person picked or confirmed, by its id or its own title (fix round 3: a hand-sent
    // stuck case kept "start a new draft" in Halley but sent "Not known")
    const picked = [...f.answers].reverse().find((a) => /^goal\./.test(a.answer) && isHelpGoalId(a.answer.slice(5)))?.answer.slice(5);
    const said = f.goal.words.trim().replace(/\.$/, '').toLowerCase();
    const byWords = HELP_GOAL_IDS.find((id) => HELP_GOALS[id].title.toLowerCase() === said);
    const id = picked && isHelpGoalId(picked) ? picked : (byWords ?? fromStep);
    // Never "confirmed" beside a goal that isn't known
    return id ? { title: HELP_GOALS[id].title, confidence: f.goal.confirmed ? 'confirmed' : 'guessed' } : { title: null, confidence: 'unknown' };
  }
  if (fromStep) return { title: HELP_GOALS[fromStep].title, confidence: 'from_step' };
  return { title: null, confidence: 'unknown' };
}


/**
 * Whether Halley itself answered a failed request (fix round 4): no answer at all is never "something
 * answered", and a line Halley logged for that very request says Halley answered it itself.
 */
function halleysMark(f: CaseFile, r: Extract<HelpEvent, { kind: 'request' }>): string {
  if (r.echoedId) return "Halley's mark: yes";
  if (r.status === undefined || r.status === 0) return 'no answer (nothing reached Halley, or it never answered)';
  if (hasServerLine(f, r.requestId)) return "Halley's mark: no, but Halley logged this request itself (it answered)";
  return "Halley's mark: no (something in front of Halley answered)";
}

/** "the phone last got an answer from Halley at …": the device's last good answer, on Halley's clock. */
export function deviceLastGood(f: CaseFile): string | null {
  const failed = failedRequest(f);
  const before = failed ? failed.t : Number.POSITIVE_INFINITY;
  const ok = [...requests(f)].reverse().find((r) => r.outcome === 'ok' && r.t <= before);
  if (!ok) return null;
  return new Date(ok.serverTime ?? ok.t + (ok.clockOffsetMs ?? 0)).toISOString();
}

/**
 * "From the phones": the device's own facts from before and during an outage (exportable only):
 * its last good answer, each failed request (whether Halley's mark was on the answer), the help
 * page's verdict and the clock offset. Help's own taps are not listed.
 */
export function fromThePhones(f: CaseFile, gate: ExportGate): string[] {
  const q = parseJson<{ verdict?: string | null; clockOffsetMs?: number } | null>(f.row.queued_json, null);
  const failedOnes = requests(f).filter((r) => r.outcome !== 'ok' && r.outcome !== 'aborted').slice(-8);
  const last = deviceLastGood(f);
  const offset = q?.clockOffsetMs ?? [...requests(f)].reverse().find((r) => r.clockOffsetMs !== undefined)?.clockOffsetMs;
  return [
    '### From the phones',
    // Readable times, as the rest of the issue (fix round 6)
    // Which phone and which moment each time is (fix round 9: two "last good" and two "first failed" times read as one)
    `- Last good answer from Halley on this phone: ${last ? readableIso(gate.v('iso', last.replace(/\.\d{3}Z$/, 'Z'))) : 'not known on this phone'}`,
    ...(failedOnes.length
      ? failedOnes.map((r) => `- ${r.method} \`${gate.maybe('route', r.route) ?? '?'}\` → ${r.status ?? (r.outcome === 'network_error' ? 'no answer' : r.outcome)}${r.ms !== undefined ? ` after ${readableMs(r.ms)}` : ''} · ${halleysMark(f, r)}`)
      : ['- No failed request recorded on this phone']),
    ...darkWindowLine(f, gate),
    `- The help page's check: ${q?.verdict ? `\`${gate.maybe('label', q.verdict) ?? 'held back'}\`` : 'not run'}`,
    `- Clock offset (server minus phone): ${offset !== undefined ? `${offset} ms` : 'not known'}`,
  ];
}

/** "When it went dark: between 03:41:45Z (last good answer) and 03:41:49Z (first failed request), 4 s" (fix round 3). */
export function darkWindowLine(f: CaseFile, gate: ExportGate): string[] {
  const dark = wentDarkAt(f);
  if (dark === null) return [];
  const offset = [...requests(f)].reverse().find((r) => r.clockOffsetMs !== undefined)?.clockOffsetMs ?? 0;
  const darkIso = new Date(dark + offset).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const lastOk = [...requests(f)].reverse().find((r) => r.outcome === 'ok' && r.t <= dark);
  const lastIso = lastOk ? new Date(lastOk.serverTime ?? lastOk.t + (lastOk.clockOffsetMs ?? offset)).toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
  const gap = lastOk ? Math.max(0, Math.round((dark - lastOk.t) / 1000)) : null;
  return [
    `- When it went dark: ${lastIso ? `between ${readableIso(gate.v('iso', lastIso))} (last good answer) and ` : 'at '}${readableIso(gate.v('iso', darkIso))} (the first sign on this phone, when it was recorded)${gap !== null ? `, a gap of ${gap} s` : ''}`,
  ];
}

/**
 * Who confirmed the brief, never beside a goal that was only guessed (fix round 3): the reporter read
 * what was sent and sent it, but the goal itself may still be a guess.
 */
export function briefConfirmedWords(confirmedBy: string, goal: 'confirmed' | 'guessed' | 'from_step' | 'unknown'): string {
  if (confirmedBy !== 'reporter') return 'Agent-written, not confirmed';
  return goal === 'confirmed' ? 'Confirmed by the reporter' : 'Read and sent by the reporter; the goal was not confirmed';
}

/** "Reproduced: …" from the replay check on the issue (fix round 3: it moves after a replay). */
export function reproducedWords(check: HelpReplayCheck | null | undefined, code: string): string {
  if (!check) return `not attempted (run \`pnpm repro --case ${code}\`)`;
  const sha = (c: string | null | undefined) => (c && c !== 'recorded' ? ` on \`${c.slice(0, 12)}\`` : '');
  // Decision 86 first (fix round 6: it read "passed on <the fix> without failing first")
  if (check.flaky) return `flaky on the reported build${check.reported ? ` (\`${check.reported.slice(0, 12)}\`)` : ''}: it both failed and passed; not proof`;
  if (check.state === 'fails') return check.commit === 'recorded' ? 'the recorded failure was replayed (simulated)' : `yes, it still fails${sha(check.commit)}`;
  if (!check.failedBefore) return `not reproduced (it passed${sha(check.commit)} without failing first)`;
  const not = replayCheckNotProof(check);
  return not ? `failed before, passes after${sha(check.commit)} (not proof: ${not})` : `failed before, passes after${sha(check.commit)}`;
}

/**
 * Why there is nothing to replay (fix round 6: the case page and the paste block said "not attempted
 * (run pnpm repro)" where the issue said there is no check): a rehearsal, a failure from in front of
 * Halley (no server line for it), or a stuck case. Null for a case a replay can prove.
 */
export function noCheckWords(f: CaseFile): string | null {
  if (f.row.practice_json) return 'none (a rehearsal: nothing to prove)';
  // Fix round 7: an outage is Halley not answering, not something in front of it (decision 88 ends it)
  if (f.row.outage_id) return OUTAGE_NO_CHECK;
  const failed = failedRequest(f);
  const inFront = Boolean(failed && ((failed.status ?? 0) >= 500 || failed.outcome !== 'http_error') && !hasServerLine(f, failed.requestId)) && serverErrorLines(f).length === 0;
  if (inFront) return 'no replay check (in front of Halley)';
  if (f.row.moment === 'stuck') return 'no replay check (nothing broke)';
  // Nothing failed on this device (fix round 7: Ken's borrowed phone; fix round 8: any case, as Tomás's preview);
  // with no device at all (the office log, an email) "on this device" isn't true (fix round 10)
  if ((f.row.moment === 'most_broken' || f.row.moment === 'broken') && nothingFailed(f)) return noDeviceOf(f.row) ? NO_DEVICE_NO_CHECK : NOTHING_FAILED_NO_CHECK;
  return null;
}

/** No failed request, no screen that stopped, no device error and no server error: nothing to replay. */
export function nothingFailed(f: CaseFile): boolean {
  return !failedRequest(f) && !f.frozen && serverErrorLines(f).length === 0 && !f.events.some((e) => e.kind === 'error' || (e.kind === 'assistant_run' && e.phase === 'end' && e.outcome === 'error'));
}

/**
 * The goal card's goal, when it is what this case is about (fix round 8): not one already done, and not
 * the sitting's goal on a broken case where nothing failed and the person named the problem (Tomás's
 * preview case read "couldn't ask the assistant", which had worked).
 */
export function caseGoalState(f: CaseFile): HelpGoalState | null {
  const g = f.goalState;
  if (!g || g.achievedAt) return null;
  const named = Boolean(f.row.situation && f.row.situation !== 'general' && helpSituationTitle(f.row.situation));
  if ((f.row.moment === 'broken' || f.row.moment === 'most_broken') && named && nothingFailed(f)) return null;
  return g;
}

/** The goal's words for the case's sentences: the goal card's (when it is this case's), or the words they gave. */
export function caseGoalWords(f: CaseFile): string | null {
  const g = caseGoalState(f);
  if (g) return g.words;
  // The goal card's words are also kept as the goal: not when the card's goal was set aside above
  if (f.goalState && f.goal?.words === f.goalState.words) return null;
  return f.goal?.words ?? null;
}

export const NOTHING_FAILED_NO_CHECK = HELP_NOTHING_FAILED_NO_CHECK;
export const NO_DEVICE_NO_CHECK = HELP_NO_DEVICE_NO_CHECK;

/** Decision 96's one instruction where there is nothing to replay: the issue's footer and both comments (fix round 12). */
export const NO_REPLAY_SEND = 'Reply `/fixed-message ok anyway` to send it.';

export const OUTAGE_NO_CHECK = "no replay check (an outage: Halley wasn't answering)";

/** Why a failed request has no server line: nothing answered, or something in front of Halley did. */
export function noServerLineWhy(r: { status?: number }): string {
  return r.status === undefined || r.status === 0 ? 'no answer (nothing reached Halley, or it never answered)' : 'the answer came from in front of Halley, or Halley never logged it';
}

/** The reason Joy typed when she sent a stuck case by hand (decision 45), the latest. */
export function officeReason(f: Pick<CaseFile, 'answers'>): string | null {
  return [...f.answers].reverse().find((a) => a.card === 'office.reason' && a.typed)?.typed ?? null;
}

/**
 * The step to name in a title and in "Expected": not on a broken case where nothing failed (fix round
 * 12: "Expected: `draft.sync` completes." when the sync answered 200).
 */
export function stoppedStep(f: CaseFile): string | null {
  return (f.row.moment === 'broken' || f.row.moment === 'most_broken') && nothingFailed(f) ? null : failingStep(f);
}

export function failingStep(f: CaseFile): string | null {
  if (f.frozen?.trigger.action) return f.frozen.trigger.action;
  const intent = [...f.events].reverse().find((e): e is Extract<HelpEvent, { kind: 'intent' }> => e.kind === 'intent' && !e.action.startsWith('help.'));
  return intent?.action ?? null;
}

export function caseRoute(f: CaseFile): string | null {
  return f.frozen?.trigger.route ?? failedRequest(f)?.route ?? f.row.route ?? null;
}

export function serverErrorLines(f: CaseFile): EvidenceLine[] {
  return (f.server?.lines ?? []).filter((l) => l.level === 'error' || l.level === 'fatal');
}

export function fingerprintOf(f: CaseFile): Fingerprint {
  const serverFrames: HelpStackFrame[] = [];
  for (const l of serverErrorLines(f)) for (const fr of toExportableLogLine(l).frames ?? []) serverFrames.push(fr);
  return caseFingerprint({
    trigger: f.frozen?.trigger ?? null,
    events: f.events,
    serverErrorCodes: serverErrorLines(f).flatMap((l) => (l.code ? [l.code] : [])),
    serverFrames,
    situation: f.row.situation,
    route: f.row.route,
  });
}

// ---------------------------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------------------------

const ACTION_WORDS: Record<string, string> = {
  'publish.start': 'pressed Publish',
  'publish.open': 'opened Publish',
  'publish.retry_deploy': 'tried publishing again',
  'image.upload': 'added a picture',
  'page.create': 'added a page',
  'page.create.open': 'started a new page',
  'draft.create': 'started a new draft',
  'draft.sync': 'saved changes',
  'draft.rename': 'renamed a draft',
  'draft.wake': 'opened a draft',
  'preview.restart': 'restarted the preview',
  'change.undo': 'undid a change',
  'assistant.send': 'asked the assistant',
  'assistant.fix': 'asked the assistant to fix the checks',
  'site.verify': 'checked the site',
  'proposal.submit': 'sent the changes for review',
};

export function actionWords(action: string | null | undefined): string | null {
  if (!action) return null;
  return ACTION_WORDS[action] ?? null;
}

const SCREEN_WORDS: Record<string, string> = { dashboard: 'the list of drafts', editor: 'the editor', signin: 'the sign-in page', admin: 'the admin screen', help: 'My help' };

/** Steps as plain sentences (for Joy and the person; inside the church). */
export function plainSteps(f: CaseFile, max = 10): string[] {
  const out: string[] = [];
  let lastScreen = '';
  for (const e of f.events) {
    if (e.kind === 'screen' && e.screen !== lastScreen) {
      lastScreen = e.screen;
      out.push(`Opened ${SCREEN_WORDS[e.screen] ?? e.screen}.`);
    } else if (e.kind === 'intent' && !e.action.startsWith('help.')) {
      const w = actionWords(e.action);
      if (w) out.push(`${w[0]!.toUpperCase()}${w.slice(1)}.`);
    } else if (e.kind === 'request' && e.outcome !== 'ok' && e.outcome !== 'aborted') {
      // Help's own calls are not the person's steps
      if (e.route.startsWith('/api/help')) continue;
      out.push(e.outcome === 'hanging' || e.outcome === 'timeout' ? "Halley didn't answer." : e.outcome === 'network_error' ? "The phone couldn't reach Halley." : "It didn't go through.");
    } else if (e.kind === 'error') {
      // The screen showing the failure just after it is the same moment, not a later one (fix round 1)
      const prev = out.at(-1);
      if (prev !== "It didn't go through." && prev !== "Halley didn't answer." && prev !== "The phone couldn't reach Halley.") out.push('Halley stopped on the screen.');
    }
    else if (e.kind === 'live_connection' && e.state === 'drop') out.push('The connection dropped.');
    else if (e.kind === 'network' && !e.online) out.push('The device went offline.');
  }
  const dedup = out.filter((s, i) => s !== out[i - 1]);
  return dedup.slice(-max);
}

/**
 * The masked step strip (outward): ids, fixed labels, route templates and statuses only. The lines are
 * the replay's own (`stepStripLine` in `@halley/shared`), each value admitted by the export gate.
 */
export function stepStrip(f: CaseFile, gate: ExportGate, max = 20): string[] {
  const out: string[] = [];
  // Help's own steps (its sheet, cards, lights, polling) fold into one line; the replay in Halley has them
  let help = 0;
  const flush = () => {
    if (help > 0) out.push(`used Help (${help} ${help === 1 ? 'step' : 'steps'}; the replay in Halley shows them)`);
    help = 0;
  };
  for (const e of f.events) {
    if (isMediumEvent(e)) continue;
    if (isHelpOwnEvent(e)) {
      help++;
      continue;
    }
    const ex = toExportableEvent(e);
    if (!ex) continue;
    if (ex.kind === 'tap' && !ex.label) continue;
    const line = stepStripLine(ex, (kind, value) => gate.maybe(kind, value));
    if (!line) continue;
    flush();
    if (line !== out[out.length - 1]) out.push(line);
  }
  flush();
  return out.slice(-max);
}

function goalTitle(f: CaseFile): string | null {
  if (f.goalState && isHelpGoalId(f.goalState.goalId)) return HELP_GOALS[f.goalState.goalId].title;
  // A goal the person confirmed by words or a pick (fix round 3)
  const g = f.goal?.words ? briefGoal(f) : null;
  return g?.title ?? null;
}

/**
 * "Here's what I'll send: …" — the person's own rendering, with their words (inside). On a helper's
 * view, `they` names the person (fix round 12: Joy read "You rang the office" about Bea).
 */
export function personSentence(f: CaseFile, they?: string): string {
  const v = !they ? { Subj: 'You', subj: 'you', were: 'were', obj: 'you', poss: 'your' } : they === 'They' ? { Subj: 'They', subj: 'they', were: 'were', obj: 'them', poss: 'their' } : { Subj: they, subj: they, were: 'was', obj: they, poss: `${they}'s` };
  const parts: string[] = [];
  const goal = caseGoalState(f);
  const goalWords = caseGoalWords(f);
  const title = f.row.situation !== 'general' ? helpSituationTitle(f.row.situation) : null;
  // A goal they typed is quoted, not made into a verb (fix round 7: "You were trying to opening Halley")
  if (goal) parts.push(`${v.Subj} ${v.were} trying to ${lowerFirst(goal.words.replace(/\.$/, '')).replace(/\bmy\b/g, they ? 'their' : 'my')}.`);
  else if (goalWords) parts.push(`What ${v.subj} ${v.were} trying to do: “${goalWords.replace(/\.$/, '')}”.`);
  else if (title) parts.push(`${title}.`);
  const step = actionWords(failingStep(f));
  const failed = requests(f).filter((r) => r.outcome !== 'ok' && r.outcome !== 'aborted');
  if (f.row.moment === 'broken' || f.row.moment === 'most_broken') {
    // "It stopped" only when something did (fix round 8); otherwise the problem they named
    if (nothingFailed(f)) {
      if (title && goalWords) parts.push(`${title}.`);
    } else if (step) parts.push(`When ${v.subj} ${step}, it stopped${failed.length > 0 && (failed.at(-1)!.outcome === 'hanging' || failed.at(-1)!.outcome === 'timeout') ? ' (Halley didn\'t answer)' : ''}.`);
    else if (failed.length > 0 || f.frozen) parts.push('Something stopped working.');
    // Only the person's own tries: a failed request one of their actions started (fix round 7: not
    // Halley's own background requests or Help's checks)
    const failedIds = new Set(failed.map((r) => r.requestId));
    const tries = f.events.filter((e) => e.kind === 'intent' && !e.action.startsWith('help.') && Boolean(e.ref && failedIds.has(e.ref))).length;
    if (tries >= 2) parts.push(`${v.Subj} tried ${tries === 2 ? 'twice' : `${tries} times`}.`);
  }
  if (f.row.moment === 'idea') {
    const what = f.answers.find((a) => a.card === 'idea.what');
    const often = f.answers.find((a) => a.card === 'idea.often');
    if (what) parts.push(`It would let ${v.obj}: ${what.typed ?? what.label.toLowerCase()}.`);
    if (often) parts.push(`How often: ${often.label.toLowerCase()}.`);
  }
  // The watched try too, in the order it all happened (fix round 12: the receipt left it out)
  const tried = triedInOrder(f, (r) => HELP_REPAIR_LABELS[r.repair].toLowerCase());
  if (tried.length > 0) parts.push(`Help tried: ${tried.join(', ')}.`);
  // Only what was typed in the box is quoted, never the form's own lines (fix round 12: "In your
  // words: “Name given: …”"); the office log's notes are the office's, not the person's (fix round 5)
  const form = caseFormOf(f.row.words);
  if (f.row.source === 'office_log') {
    parts.push(
      ...[
        form.how ? `${v.Subj} ${form.how === 'came in' ? 'came into' : form.how} the office.` : '',
        form.doing ? `What ${v.subj} ${v.were} trying to do: “${form.doing.replace(/\.$/, '')}”.` : '',
        form.notes ? `The office wrote: “${form.notes.slice(0, 300)}”` : '',
      ].filter(Boolean),
    );
  } else if (form.notes) parts.push(`In ${v.poss} words: “${form.notes.slice(0, 300)}”`);
  return parts.length > 0 ? parts.join(' ') : HELP_RECEIPT_NOTHING_TO_REFLECT;
}

/**
 * The case form's lines read back out of a case's words: the one parser (fix round 12). Who (the name
 * typed on /help), how they reached the office (as Halley's verb), what they were doing, and what was
 * typed in the box.
 */
export function caseFormOf(words: string | null | undefined): { name: string | null; how: string | null; doing: string | null; notes: string } {
  const lines = (words ?? '').trim().split('\n');
  const isForm = (l: string) => Object.values(HELP_FORM_LINES).some((label) => l.startsWith(`${label}: `));
  const field = (label: string) => lines.find((l) => l.startsWith(`${label}: `))?.slice(label.length + 2).trim() || null;
  const how = field(HELP_FORM_LINES.how);
  return { name: field(HELP_FORM_LINES.name), how: how ? (HELP_OFFICE_HOW[how] ?? null) : null, doing: field(HELP_FORM_LINES.doing), notes: lines.filter((l) => !isForm(l)).join('\n').trim() };
}

/** The person's first name, as Joy's card and the helper's view say it: signed in, filed for, or typed on /help. */
export function firstNameOf(f: Pick<CaseFile, 'person' | 'row'>): string | null {
  const name = f.person?.name ?? f.row.on_behalf_of ?? caseFormOf(f.row.words).name;
  return name ? (name.split(/\s+/)[0] ?? name) : null;
}

// ---------------------------------------------------------------------------------------------
// Completeness
// ---------------------------------------------------------------------------------------------

const ITEMS_FOR: Record<HelpCaseKind, HelpCompletenessItemId[]> = {
  broken: ['route', 'request_ids', 'server_lines', 'build', 'failing_step', 'goal'],
  stuck: ['goal', 'steps', 'screen'],
  most_broken: ['device', 'went_dark', 'last_good', 'server_lines'],
  idea: ['goal', 'how_often'],
};

/** Whether the case's replay draws anything: the case page's rule (fix round 9), for the issue and the receipt too. */
export function replayDraws(f: CaseFile): boolean {
  return !noDeviceOf(f.row) && storyboard(buildHelpReplay({ code: f.row.code, events: f.events })).length > 0;
}

/** The triage's evidence when the cause names none: the step strip, or the office's account when no device came with it. */
export function evidenceFallback(row: Pick<HelpCaseRecord, 'source' | 'on_behalf_of'>): string {
  return noDeviceOf(row) ? "the office's account" : 'the step strip';
}

/** A case the office logged or an email made: no device of theirs was there (no trail, no device facts). */
export function noDeviceOf(row: Pick<HelpCaseRecord, 'source' | 'on_behalf_of'>): boolean {
  return row.source === 'office_log' || row.source === 'email' || Boolean(row.on_behalf_of);
}

export function completeness(f: CaseFile): HelpCompleteness {
  const kind = caseKind(f.row);
  const serverDown = f.lights?.lights.some((l) => l.lens === 'server' && (l.state === 'down' || l.state === 'no_answer')) ?? false;
  const goalConfirmed = Boolean(f.goalState?.confidence === 'confirmed' || f.goal?.confirmed);
  const check = (id: HelpCompletenessItemId): Omit<HelpCompletenessItem, 'id' | 'label' | 'required'> => {
    switch (id) {
      case 'route':
        return caseRoute(f) ? ok() : no("Help didn't see which screen it was", null);
      case 'request_ids':
        return requests(f).length > 0 ? ok() : no('No requests were recorded on this device', null);
      case 'server_lines':
        if ((f.server?.lines.length ?? 0) > 0) return ok();
        // Not for an office-log case: Halley was answering when it was written (fix round 9)
        if (serverDown || (kind === 'most_broken' && !noDeviceOf(f.row))) return no('Server logs: will be added when Halley is back', null);
        if (!f.server) return no('Server logs: being collected', null);
        return no('No server lines matched; the developer gets the time window', null);
      case 'build':
        return f.buildSha || device(f)?.appBuild ? ok() : no("This install doesn't name its build", null);
      case 'failing_step':
        return failingStep(f) || f.goalState ? ok() : no('Help could not tell which step failed', 'goal_grid');
      case 'goal':
        if (kind === 'idea') return f.answers.some((a) => a.card === 'idea.what') || goalConfirmed ? ok() : no('What it would let you do', 'idea.what');
        return goalConfirmed ? ok() : no(f.goalState || f.goal ? 'The goal was guessed, not confirmed' : 'The goal is not known', 'goal_grid');
      case 'steps':
        return f.events.filter((e) => e.kind === 'screen' || e.kind === 'intent' || e.kind === 'tap').length >= 3 ? ok() : no('Fewer than three steps were recorded', null);
      case 'screen':
        return f.row.route || f.events.some((e) => e.kind === 'screen') ? ok() : no("Help didn't see the screen", null);
      case 'device':
        return device(f) ? ok() : no("This device didn't send its facts", null);
      case 'went_dark':
        return wentDarkAt(f) || f.answers.some((a) => a.card === 'dark_when') ? ok() : no("This phone recorded no failed request, so when it stopped isn't known", 'dark_when');
      case 'last_good':
        return requests(f).some((r) => r.outcome === 'ok') || f.lastGoodAt ? ok() : no('Nothing worked in the last few minutes on this device', null);
      case 'how_often':
        return f.answers.some((a) => a.card === 'idea.often') ? ok() : no('How often it would help', 'idea.often');
    }
  };
  // Filed by the office or by email: their device wasn't there, so nothing is asked of it (fix round 6;
  // fix round 9: nor when it went dark on "this phone")
  // Fix round 11: no "the step that stopped" where nothing stopped
  const ids = (noDeviceOf(f.row) ? ITEMS_FOR[kind].filter((id) => id !== 'device' && id !== 'last_good' && id !== 'steps' && id !== 'went_dark') : ITEMS_FOR[kind]).filter((id) => id !== 'failing_step' || !nothingFailed(f));
  const items: HelpCompletenessItem[] = ids.map((id) => {
    const def = HELP_COMPLETENESS_ITEMS[id];
    return { id, label: def.label, required: (def.required as readonly string[]).includes(kind), ...check(id) };
  });
  // Enough: every required item is there, or can't be filled now (it says why, and no question can fill it)
  const enough = items.every((i) => !i.required || i.ok || i.fill === null);
  return { kind, items, enough, line: completenessLine(items) };
}

function ok() {
  return { ok: true, why: null, fill: null };
}
function no(why: string, fill: string | null) {
  return { ok: false, why, fill };
}

/**
 * When it went dark on this phone: the first sign Halley was gone (offline, a dropped live connection,
 * a request that got no answer, timed out, or a 5xx such as a failed check of the help page; fix round 3).
 */
export function wentDarkAt(f: CaseFile): number | null {
  const off = f.events.find(
    (e) =>
      (e.kind === 'network' && !e.online) ||
      (e.kind === 'live_connection' && e.state === 'drop') ||
      (e.kind === 'request' && (e.outcome === 'network_error' || e.outcome === 'hanging' || e.outcome === 'timeout' || (e.outcome === 'http_error' && (e.status ?? 0) >= 500))),
  );
  return off?.t ?? null;
}

// ---------------------------------------------------------------------------------------------
// What was tried and offered: one record, read by the receipt, Joy's panel, the brief and the issue
// (fix round 3: the four can never disagree)
// ---------------------------------------------------------------------------------------------

/** The cards where Help offered things to try. */
const TRY_CARD = /(^|\.)try$|^known$|^after_try$|^short\.try$/;
// The card's own controls, never something tried (fix round 5: the Skip this button's id is `skip_this`); opening "Try it while I watch" is not a try (fix round 6)
const NOT_A_TRY = /^(not_sure|something_else|myself|ask_person|ask_joy|send|send_it|send_now|what_now|walk|watch|next_time|skip|skip_this)$|^(repair|recent|goal)\./;

/** What the person tried from Help's cards ("Reload the preview"), in their words, once each. */
export function triedFromAnswers(answers: readonly HelpAnswer[]): string[] {
  const out: string[] = [];
  for (const a of answers) {
    if (!TRY_CARD.test(a.card) || NOT_A_TRY.test(a.answer)) continue;
    const w = lowerFirst(a.label.replace(/\.$/, ''));
    if (!out.includes(w)) out.push(w);
  }
  return out;
}

export interface TriedRecord {
  /** Repairs that ran, with their result ("Restart my draft's preview: it didn't help"). */
  repairs: string[];
  /** What the person tried from Help's cards, in Help's words. */
  fromCards: string[];
  /** The same, as the answers' ids (what may leave for GitHub). */
  fromCardIds: string[];
  /** The watched try and what the strip saw (decision 94): "try it while I watch — it went through". */
  watched: HelpWatchResult | null;
}

/** What the strip saw when "Try it while I watch" ended (decision 94), or null. */
export function watchedResult(row: Pick<HelpCaseRecord, 'watch_json'>): HelpWatchResult | null {
  return parseJson<{ state?: string; result?: HelpWatchResult | null } | null>(row.watch_json, null)?.result ?? null;
}

/** Repairs and the watched try in the order they happened (fix round 12: Joy read Tomás's tries backwards). */
export function triedInOrder(f: Pick<CaseFile, 'repairs' | 'row'>, repairWords: (r: HelpRepairRecord) => string): string[] {
  const watch = parseJson<{ startedAt?: string | null; result?: HelpWatchResult | null } | null>(f.row.watch_json, null);
  const at = (iso: string | null | undefined) => Date.parse(iso ?? '') || Number.MAX_SAFE_INTEGER;
  const items: Array<[number, string]> = f.repairs.filter((r) => r.outcome !== 'running').map((r) => [at(r.at), repairWords(r)]);
  if (watch?.result) items.push([at(watch.startedAt), HELP_WATCH_TRIED[watch.result]]);
  return items.sort((a, b) => a[0] - b[0]).map(([, w]) => w);
}

export function triedRecord(f: Pick<CaseFile, 'repairs' | 'answers' | 'row'>): TriedRecord {
  const ids: string[] = [];
  for (const a of f.answers) if (TRY_CARD.test(a.card) && !NOT_A_TRY.test(a.answer) && !ids.includes(a.answer)) ids.push(a.answer);
  return { repairs: f.repairs.filter((r) => r.outcome !== 'running').map((r) => repairLine(r)), fromCards: triedFromAnswers(f.answers), fromCardIds: ids, watched: watchedResult(f.row) };
}

/** "Already tried" in words, for Halley's own screens (the brief, the case page). */
export function triedLines(t: TriedRecord): string[] {
  return [...t.repairs, ...t.fromCards.map((w) => `Tried from Help: ${w}`), ...(t.watched ? [`Tried: ${HELP_WATCH_TRIED[t.watched]}`] : [])];
}

// ---------------------------------------------------------------------------------------------
// The hypothesis and the developer brief
// ---------------------------------------------------------------------------------------------

/** Server codes whose cause can be said plainly, for the brief's cause line. */
const PLAIN_CAUSES: Record<string, { text: string; codeArea: string; wouldProve: string }> = {
  WORKSPACE_HOST_UNREACHABLE: {
    text: "Halley couldn't reach the workspaces container: it gave no answer, so the draft could not start",
    codeArea: 'control-plane/src/drivers/workspace-host-driver.ts',
    wouldProve: "The workspaces container's own log for the same minutes (was it running, and on the address the control plane uses?), or its health answering again after a restart.",
  },
};

const CODE_AREAS: Array<[RegExp, string]> = [
  [/^PUBLISH_|^DEPLOY_/, 'control-plane/src/publish-service.ts'],
  [/^PREVIEW_|^ASTRO_/, 'workspace-runner/src/astro'],
  [/^SESSION_|^WORKSPACE_/, 'control-plane/src/session-factory.ts'],
  [/^RUNNER_|^SUPERVISOR_/, 'workspace-runner/src/supervisor.ts'],
  [/^WS_/, 'control-plane/src/ws-bridge.ts'],
  [/^EMAIL_/, 'control-plane/src/email/service.ts'],
  [/^HELP_/, 'control-plane/src/help'],
  [/^UPLOAD_|^IMAGE_/, 'workspace-runner/src/uploads'],
  [/^AUTH_/, 'control-plane/src/auth'],
  [/^LLM_|^AI_/, 'control-plane/src/proxy/llm-proxy.ts'],
];

export interface Hypothesis {
  text: string;
  confidence: HelpConfidence;
  component: string;
  codeArea: string | null;
  refs: string[];
  wouldProve: string;
}

export function hypothesis(f: CaseFile, opts: { sameCauseTraces?: number } = {}): Hypothesis {
  const raise = (c: HelpConfidence): HelpConfidence => ((opts.sameCauseTraces ?? 0) >= 3 && (c === 'likely' || c === 'possible') ? 'near_certain' : c);
  const crash = (f.server?.crashNotes ?? []).find((n) => n.oom || n.exitCode === 137 || n.signal === 'SIGKILL');
  const step = failingStep(f);
  if (crash) {
    return {
      text: `${crash.component} killed for memory${step ? ` during ${step}` : ''} (exit ${crash.exitCode ?? crash.signal})`,
      confidence: raise('likely'),
      component: crash.component,
      codeArea: 'workspace-runner/src/supervisor.ts',
      refs: ['evidence.crashNotes[0]'],
      wouldProve: 'A crash note with oom=true (exit 137) naming one of the case request ids.',
    };
  }
  // An outage carries its own story (fix round 3): Halley stopped and came back (on purpose, or not)
  const allLines = f.server?.lines ?? [];
  const stopLine = allLines.find((l) => l.code === 'PRACTICE_REAL_STOP') ?? allLines.find((l) => l.code === 'HELP_REAL_STOP_WAITING') ?? null;
  const cpRestarts = f.server?.restarts['control-plane']?.restartsInWindow ?? 0;
  if (f.row.moment === 'most_broken' && (stopLine || cpRestarts > 0)) {
    const idx = stopLine ? allLines.indexOf(stopLine) : allLines.findIndex((l) => l.code === 'CP_START');
    return {
      text: stopLine
        ? `control-plane was stopped on purpose (${stopLine.code}, a practice real stop) and started again${cpRestarts > 0 ? ` (${cpRestarts === 1 ? 'one restart' : `${cpRestarts} restarts`} in the window)` : ''}`
        : `control-plane restarted ${cpRestarts === 1 ? 'once' : `${cpRestarts} times`} in the window: Halley was not running for a while`,
      confidence: raise(stopLine ? 'near_certain' : 'likely'),
      component: 'control-plane',
      codeArea: stopLine ? 'control-plane/src/help/real-stop.ts' : null,
      refs: idx >= 0 ? [`evidence.serverLines[${idx}]`] : ['evidence.restarts'],
      wouldProve: stopLine ? 'The stop line and the restart counter in the same window as the phones\' failed checks.' : 'A crash note or the last lines before the restart, in the same window as the phones\' failed checks.',
    };
  }
  // Fix round 7: a real outage with no restart and no server error: Halley stopped answering
  if (f.row.outage_id && !f.row.practice_json && serverErrorLines(f).length === 0) {
    return {
      text: "Halley's server stopped answering and nothing restarted in the window: it hung, or something in front of it didn't pass the requests on",
      confidence: raise('possible'),
      component: 'control-plane',
      codeArea: null,
      refs: ['evidence.requests'],
      // Fix round 8: Halley's own side only (the paste block points there too), no proxy
      wouldProve: "The control-plane's last lines before the window, a crash note, or the server snapshot above.",
    };
  }
  const errLines = serverErrorLines(f);
  // A code that names its cause plainly counts on a warn line too: the restart that could not reach the
  // workspaces container warns, and the start that gave up errors (case HLP-37TN-36D7 read "not enough evidence")
  const plain = (f.server?.lines ?? []).find((l) => l.code && PLAIN_CAUSES[l.code] && (l.level === 'warn' || l.level === 'error' || l.level === 'fatal')) ?? null;
  if (plain?.code) {
    const known = PLAIN_CAUSES[plain.code]!;
    const idx = (f.server?.lines ?? []).indexOf(plain);
    return {
      text: `${known.text} (${plain.code}${step ? ` during ${step}` : ''})`,
      confidence: raise(f.server?.matchedBy === 'ids' ? 'likely' : 'possible'),
      component: plain.component,
      codeArea: known.codeArea,
      refs: [`evidence.serverLines[${Math.max(0, idx)}]`],
      wouldProve: known.wouldProve,
    };
  }
  const first = errLines.find((l) => l.code) ?? null;
  if (first?.code) {
    const ex = toExportableLogLine(first);
    const frame = ex.frames?.map(exportableFrame).find((x) => x) ?? null;
    const idx = (f.server?.lines ?? []).indexOf(first);
    return {
      text: `server error ${first.code} in ${first.component}${step ? ` during ${step}` : ''}`,
      confidence: raise(f.server?.matchedBy === 'ids' ? 'likely' : 'possible'),
      component: first.component,
      codeArea: frame ? stableFile(frame.file) : (CODE_AREAS.find(([re]) => re.test(first.code!))?.[1] ?? null),
      refs: [`evidence.serverLines[${Math.max(0, idx)}]`],
      wouldProve: `A test that drives ${step ?? 'the same step'} and gets ${first.code} on the server for the same request.`,
    };
  }
  // A failed HTTP status beats the client error that wraps it; a 5xx the server never logged came
  // from in front of Halley (a proxy or gateway), not from the web app (fix round 1)
  const failedFirst = failedRequest(f);
  // Decision 77: a rehearsal's 5xx is Halley's own (the practice switch), never "in front of Halley"
  if (f.row.practice_json && failedFirst && (failedFirst.status ?? 0) >= 500 && !hasServerLine(f, failedFirst.requestId)) {
    return {
      text: `${failedFirst.method} ${failedFirst.route} answered ${failedFirst.status}: a rehearsed fault (the practice switch was on)`,
      confidence: raise('likely'),
      component: 'control-plane',
      codeArea: 'control-plane/src/help/practice.ts',
      refs: ['evidence.requests'],
      wouldProve: 'Nothing to prove: this was a rehearsal.',
    };
  }
  if (failedFirst && (failedFirst.status ?? 0) >= 500 && !hasServerLine(f, failedFirst.requestId)) {
    const others = (f.server?.lines.length ?? 0) > 0 && f.server?.matchedBy === 'ids';
    return {
      text: `${failedFirst.method} ${failedFirst.route} answered ${failedFirst.status}${failedFirst.ms !== undefined ? ` in ${Math.round(failedFirst.ms)} ms` : ''} with no server line for its request id: the answer came from in front of Halley (a proxy or gateway), or Halley never logged it`,
      confidence: raise(others ? 'likely' : 'possible'),
      component: 'network / proxy in front of control-plane',
      codeArea: null,
      refs: ['evidence.requests'],
      wouldProve: `A proxy or gateway log for request ${failedFirst.requestId}, or a control-plane line for it (none was found).`,
    };
  }
  const err = [...f.events].reverse().find((e): e is Extract<HelpEvent, { kind: 'error' }> => e.kind === 'error');
  const wrapper = err && failedFirst && /^(ApiError|HelpApiError|HttpError|FetchError)$/.test(err.name);
  if (err && !wrapper) {
    const frame = err.frames.map(exportableFrame).find((x) => x) ?? null;
    // Minified names (`Te`) mean nothing: name the file instead
    const where = frame ? (isMinifiedFile(frame.file) || !frame.fn ? stableFile(frame.file) : frame.fn) : null;
    // Help's own code threw (fix round 3): say so, so nobody hunts the host screen for it
    const byHelp = helpCausedIt(f);
    return {
      text: `${byHelp ? 'Halley Help itself caused this: ' : ''}app error ${err.name}${where ? ` in ${where}` : ''}`,
      confidence: raise(frame ? 'likely' : 'possible'),
      component: byHelp ? 'web (Halley Help)' : 'web',
      codeArea: frame ? stableFile(frame.file) : null,
      refs: ['evidence.events (kind error)'],
      wouldProve: `The same ${err.name} with the same top frame when the step strip is replayed.`,
    };
  }
  const failed = failedRequest(f);
  if (failed) {
    const offline = f.events.some((e) => e.kind === 'network' && !e.online);
    if (offline && failed.outcome === 'network_error') {
      return { text: 'the device was offline', confidence: raise('possible'), component: 'device', codeArea: null, refs: ['evidence.requests'], wouldProve: 'A network offline event just before the failed request.' };
    }
    if (failed.outcome === 'hanging' || failed.outcome === 'timeout') {
      return {
        text: `${failed.method} ${failed.route} never answered (over 30 s)`,
        confidence: raise('possible'),
        component: 'control-plane',
        codeArea: null,
        refs: ['evidence.requests'],
        wouldProve: `A server access line for request ${failed.requestId}, or its absence.`,
      };
    }
    return {
      text: `${failed.method} ${failed.route} answered ${failed.status ?? failed.outcome} with no matching server line`,
      confidence: raise('guess'),
      component: 'control-plane',
      codeArea: null,
      refs: ['evidence.requests'],
      wouldProve: `A server line for request ${failed.requestId}; none was found, so the answer may have come from in front of Halley.`,
    };
  }
  if (f.row.moment === 'stuck') {
    return { text: 'nothing broke; the next step was hard to find', confidence: 'guess', component: 'web', codeArea: null, refs: [], wouldProve: 'Another person stuck at the same step (the "hard to find" notes).' };
  }
  return { text: 'not enough evidence for a cause yet', confidence: 'guess', component: 'unknown', codeArea: null, refs: [], wouldProve: 'One server line or device error at the time of the case.' };
}

function severityOf(f: CaseFile): HelpBrief['severity'] {
  const blocks = goalTitle(f) ?? helpSituationTitle(f.row.situation) ?? 'their work';
  const fixedByRepair = f.repairs.some((r) => r.outcome === 'fixed');
  // "Halley is down" only on evidence: an outage, the lights saying the server was down, or a crash
  if (f.row.moment === 'most_broken' && serverDownOnEvidence(f)) return { level: 'critical', words: 'Blocks: everyone using Halley while it lasted.' };
  if (f.row.moment === 'most_broken') return { level: 'high', words: `Blocks: ${blocks}${noDeviceOf(f.row) ? " for them, by the office's account" : ' on this device'}; nothing in this case shows Halley was down.` };
  if (oneRequestFailed(f)) return { level: 'medium', words: 'One request on one device failed; Halley answered the rest.' };
  if (f.row.moment === 'broken' && fixedByRepair) return { level: 'low', words: 'Blocks nothing now: a repair fixed it.' };
  // Fix round 12: the person got through while Help watched, or every repair found the part already
  // working where nothing failed; never "Blocks: …" against the case's own evidence
  const through = watchedResult(f.row) === 'went_through';
  const ran = f.repairs.filter((r) => r.outcome !== 'running');
  if (f.row.moment === 'broken' && (through || (nothingFailed(f) && ran.length > 0 && ran.every(repairFoundItWorking)))) return { level: 'low', words: `Blocks nothing now: ${through ? 'it went through while Help watched' : 'it was already working'}.` };
  if (f.row.moment === 'broken') return { level: 'high', words: `Blocks: ${blocks}.` };
  return { level: 'low', words: f.row.moment === 'idea' ? 'An idea: nothing is blocked.' : `Slows down: ${blocks}.` };
}

/** Evidence that Halley itself was down (not one request on one phone). */
export function serverDownOnEvidence(f: CaseFile): boolean {
  if (f.row.outage_id) return true;
  if (f.lights?.lights.some((l) => l.lens === 'server' && (l.state === 'down' || l.state === 'no_answer'))) return true;
  if ((f.server?.crashNotes.length ?? 0) > 0) return true;
  return Object.values(f.server?.restarts ?? {}).some((r) => r.restartsInWindow > 0);
}

/** "Since last good": when this step last worked for anyone (from the server's access lines). */
export function sinceLastGoodLine(f: CaseFile): string | null {
  // A readable time, as the issue has it (fix round 5: a raw ISO time on the case page)
  // Plain text on the case page (fix round 7: the issue's backticks showed there)
  return f.lastGoodAt ? `${lastGoodBasis(f, (r) => r).replace(/`/g, '')} last answered without an error for anyone at ${readableIso(f.lastGoodAt)}.` : null;
}

/**
 * What "since last good" is based on (fix round 1): the failing request's method and route, whose
 * last answer below 400 in the access lines gave the time. Never a guess about another step.
 */
function lastGoodBasis(f: CaseFile, route: (r: string) => string | null): string {
  const failed = [...requests(f)].reverse().find((e) => e.outcome !== 'ok' && e.outcome !== 'aborted');
  const r = failed ? route(failed.route) : null;
  return failed && r ? `${failed.method} \`${r}\`` : 'This step';
}

export function buildBrief(f: CaseFile, opts: { sameCauseTraces?: number } = {}): HelpBrief {
  const h = hypothesis(f, opts);
  const fp = f.row.moment === 'broken' || f.row.moment === 'most_broken' ? fingerprintOf(f) : null;
  const step = failingStep(f);
  const failed = failedRequest(f);
  const goalT = goalTitle(f);
  const facts: HelpBriefFact[] = [];
  // Refs point at the bundle's own arrays, found by the exact request id (fix round 1)
  const bundleIds = bundleRequestIds(f);
  requests(f)
    .filter((r) => r.outcome !== 'ok' && !isHelpOwnEvent(r))
    .slice(-5)
    .forEach((r) => {
      const i = bundleIds.indexOf(r.requestId);
      facts.push({ text: `${r.method} ${r.route} → ${r.status ?? r.outcome}${r.ms !== undefined ? ` in ${Math.round(r.ms)} ms` : ''} (request ${r.requestId})`, seen: 'live', ref: i >= 0 ? `evidence.requests[${i}]` : null, requestId: r.requestId });
    });
  (f.server?.lines ?? [])
    .filter((l) => l.level === 'error' || l.level === 'warn')
    .slice(0, 5)
    .forEach((l) => facts.push({ text: `${l.component} ${l.level} ${l.code ?? ''}${l.requestId ? ` for ${l.requestId}` : ''}`.trim(), seen: 'afterwards', ref: `evidence.serverLines[${f.server!.lines.indexOf(l)}]` }));
  (f.server?.crashNotes ?? []).slice(0, 2).forEach((n, i) => facts.push({ text: `${n.component} exited (${n.exitCode ?? n.signal ?? '?'}${n.oom ? ', out of memory' : ''})`, seen: 'afterwards', ref: `evidence.crashNotes[${i}]` }));
  const questions: string[] = [];
  // Every open question, as the issue lists them (fix round 3: the case page and the issue agree)
  for (const item of completeness(f).items) if (!item.ok) questions.push(`${item.label}: ${item.why}`);
  if (f.clarify && f.clarify.standing.length > 1) questions.push(`Help could not tell apart: ${f.clarify.standing.join(', ')}.`);
  if (failed && !f.server?.lines.length) questions.push('Did the request reach Halley at all?');
  const triage = `Cause (${HELP_CONFIDENCE_WORDS[h.confidence]}): ${h.text} · Evidence: ${h.refs[0] ?? evidenceFallback(f.row)} · Reproduced: not attempted`;
  return {
    code: f.row.code as HelpBrief['code'],
    moment: f.row.moment,
    triage,
    goal: (() => {
      const g = briefGoal(f);
      const text = f.goalState?.words ?? f.goal?.words ?? (g.title ? `${g.title}${g.confidence === 'from_step' ? ' (from the failing step)' : ''}` : (goalT ?? 'Not known'));
      return { text, confidence: g.confidence === 'confirmed' ? 'confirmed' : g.confidence === 'unknown' ? 'unknown' : 'guessed' };
    })(),
    whatHappened: failed
      ? `${failed.method} ${failed.route} → ${failed.status ?? failed.outcome}${step ? ` during ${step}` : ''}.`
      : f.frozen
        ? `${f.frozen.trigger.kind}${step ? ` during ${step}` : ''}.`
        : (helpSituationTitle(f.row.situation) ?? 'Something went wrong.'),
    // No "the step completes" when there is no step: the issue's own rule (fix round 10)
    expected: stoppedStep(f) ? `${stoppedStep(f)} completes.` : f.row.moment === 'idea' ? 'Something Halley could do.' : null,
    steps: plainSteps(f, 15),
    evidence: facts,
    alreadyTried: triedLines(triedRecord(f)),
    component: h.component,
    likelyCause: { text: h.text, confidence: h.confidence, refs: h.refs, codeArea: h.codeArea },
    questions,
    personThinks: f.clarify?.personThinks ?? null,
    confirmedBy: f.row.confirmed_at ? 'reporter' : 'agent',
    wouldProve: h.wouldProve,
    severity: severityOf(f),
    sinceLastGood: sinceLastGoodLine(f) ?? (deviceLastGood(f) ? `The phone last got an answer from Halley at ${readableIso(deviceLastGood(f)!)}.` : null),
    fingerprint: fp ? { v: fp.v, hash: fp.hash } : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Outward: the issue, +1 comments and the JSON bundle (everything through the gate)
// ---------------------------------------------------------------------------------------------

export interface IssueContext {
  /** Who reported it, with no name and no number: "volunteer, iPad". */
  reporter: string;
  people: number;
  times: number;
  firstAt: string | null;
  lastAt: string | null;
  fingerprint: Fingerprint;
  labels: string[];
  similar: Array<{ number: number; state: string; fixCommit: string | null }>;
  versions: Record<string, string | null>;
  sameCauseTraces: number;
  /** An outage issue: the server snapshot taken after recovery, restart counts and the outbox's history. */
  outage?: OutageSection | null;
  /**
   * Halley's own public address (`HALLEY_PUBLIC_URL`). The owner chose a full replay link in the
   * issue, so this one address is added after the gate has sealed the issue, and only as the
   * replay link: the gate still holds back the address anywhere else.
   */
  appUrl?: string | null;
}

/** What an outage issue adds (exportable only: times, counts, codes). */
export interface OutageSection {
  from: string;
  to: string | null;
  takenAt: string;
  cases: number;
  people: number;
  restarts: Record<string, number>;
  lines: number;
  errorCodes: string[];
  crashNotes: number;
  partial: boolean;
  outbox: Array<{ kind: string; state: string; attempts: number; reason: string | null }>;
}

/** The outage section of an outage issue, through the gate. */
export function outageLines(o: OutageSection, gate: ExportGate): string[] {
  return [
    '### Outage (known from the reports people left; no watchdog)',
    `- Window: ${readableIso(gate.v('iso', o.from))} to ${o.to ? readableIso(gate.v('iso', o.to)) : 'not known'} (from the phones' first failed request, corrected by their clock offset, and the restart counter; office-log and email times are estimates and never move it)`,
    `- Reports folded in so far: ${o.cases} from ${o.people} ${o.people === 1 ? 'person' : 'people'}`,
    `- Restarts in the window: ${Object.entries(o.restarts).map(([k, v]) => `${gate.v('label', k)} ${v}`).join(', ') || 'none recorded'}`,
    `- **Server snapshot taken after recovery** (at ${readableIso(gate.v('iso', o.takenAt))}, covering the window): ${o.lines} log lines${o.partial ? ' (partial)' : ''}, error codes ${o.errorCodes.map((c) => `\`${gate.maybe('code', c) ?? 'held back'}\``).join(', ') || '_none_'}, crash notes ${o.crashNotes}`,
    `- Outbox history: ${o.outbox.map((x) => `${gate.v('label', x.kind)} ${gate.v('label', x.state)} after ${x.attempts} ${x.attempts === 1 ? 'try' : 'tries'}${x.reason ? ` (\`${gate.maybe('label', x.reason) ?? 'reason held back'}\`)` : ''}`).join('; ') || '_nothing waited_'}`,
  ];
}

export function momentLabel(m: HelpCaseRecord['moment']): string {
  return m === 'most_broken' ? 'most-broken' : m;
}

/** A file of Halley Help's own web code (`web/src/help/…`, the broken-day page included). */
export function isHelpFile(file: string): boolean {
  return /(^|\/)src\/help\//.test(file);
}

/** The last app error's top real frame is in Help's own code: Help, not the screen, threw (fix round 3). */
export function helpCausedIt(f: CaseFile): boolean {
  const err = [...f.events].reverse().find((e): e is Extract<HelpEvent, { kind: 'error' }> => e.kind === 'error');
  const frame = err?.frames.map(exportableFrame).find((x) => x) ?? null;
  return Boolean(frame && isHelpFile(frame.file));
}

export function areaOf(f: CaseFile): string {
  if (helpCausedIt(f)) return 'help';
  const s = f.row.situation ?? 'general';
  if (s !== 'general' && !oneRequestFailed(f)) return HELP_ISSUE_AREAS[s] ?? 'app';
  const r = caseRoute(f) ?? '';
  if (r.includes('/publish')) return 'publish';
  if (r.includes('/uploads')) return 'uploads';
  if (r.startsWith('/p/')) return 'preview';
  if (r.includes('/sessions')) return 'editor';
  if (r.startsWith('/api/auth')) return 'auth';
  return 'app';
}

/** A server_unreachable case that turned out to be one failed request while Halley answered (fix round 3). */
export function oneRequestFailed(f: Pick<CaseFile, 'row'>): boolean {
  return f.row.situation === 'server_unreachable' && f.row.moment === 'broken';
}

export function issueTitle(f: CaseFile, gate: ExportGate, times: number): string {
  // A case with no situation of its own is named by the goal the person confirmed (fix round 3: never "Problem")
  const goal = (f.row.situation ?? 'general') === 'general' ? briefGoal(f) : null;
  const base = gate.v('fixed', oneRequestFailed(f) ? HELP_ISSUE_TITLE_ONE_REQUEST : goal?.title && goal.confidence === 'confirmed' ? goal.title : (HELP_ISSUE_TITLES[f.row.situation ?? 'general'] ?? HELP_ISSUE_TITLES.general!), 'title');
  const step = gate.maybe('label', stoppedStep(f) ?? '');
  // A rehearsal says so first, so nobody triages it as real (fix round 1)
  return `${f.row.practice_json ? '[practice]' : ''}[help][${momentLabel(f.row.moment)}][${areaOf(f)}] ${base}${step ? ` during ${step}` : ''}${times > 1 ? ` (x${times})` : ''}`;
}

/** A rehearsal's practice mark (the state and the window), or null. */
export function practiceOf(f: CaseFile): { state: string; since: string | null; until: string | null } | null {
  const p = parseJson<{ state?: string; since?: string | null; until?: string | null } | null>(f.row.practice_json ?? null, null);
  return p?.state ? { state: p.state, since: p.since ?? null, until: p.until ?? null } : null;
}

/** "> **Practice:** This was a practice run of …": the rehearsal's first line (no names: "an admin"). */
export function practiceLine(f: CaseFile, gate: ExportGate): string | null {
  const p = practiceOf(f);
  if (!p) return null;
  const label = HELP_PRACTICE_LABELS[p.state as keyof typeof HELP_PRACTICE_LABELS] ?? 'a broken state';
  const at = (iso: string) => {
    const ok = gate.maybe('iso', iso.replace(/\.\d{3}Z$/, 'Z'));
    return ok ? readableIso(ok) : '?';
  };
  const window = p.since ? ` from ${at(p.since)}${p.until ? ` to ${at(p.until)}` : ''}` : '';
  return `> **Practice:** This was a practice run of "${label}", switched on by an admin${window}. Nothing was really down.`;
}

export function issueLabels(f: CaseFile, flags: { offlineCaptured: boolean; serverDown: boolean; replayAttached: boolean }): string[] {
  const sev = severityOf(f).level;
  return [
    'help',
    `help:${momentLabel(f.row.moment)}`,
    `area:${areaOf(f)}`,
    `severity:${sev}`,
    ...(flags.offlineCaptured ? ['help:offline-captured'] : []),
    ...(flags.serverDown ? ['help:server-down'] : []),
    ...(flags.replayAttached ? ['help:replay-attached'] : []),
    ...(f.row.practice_json ? ['help:practice'] : []),
  ];
}

export function caseFlags(f: CaseFile) {
  const frozenAt = f.frozen?.createdAt ?? null;
  const filedAt = Date.parse(f.row.created_at);
  return {
    // Kept on the device while Halley was out of reach, sent later
    offlineCaptured: Boolean(frozenAt && filedAt - frozenAt > 2 * 60_000) || f.events.some((e) => e.kind === 'network' && !e.online),
    serverDown: serverDownOnEvidence(f),
    replayAttached: Boolean(f.replay && (f.replay.a > 0 || f.replay.b > 0)) && replayDraws(f),
  };
}

/** The tokens of a case's exportable values (so its own codes are not mistaken for inside words). */
export function exportTokensOf(f: CaseFile): string[] {
  const out: string[] = [];
  for (const e of f.events) {
    const ex = toExportableEvent(e);
    if (ex) out.push(...Object.values(ex).filter((v): v is string => typeof v === 'string'));
    if (e.kind === 'error') for (const fr of e.frames) out.push(fr.file, fr.fn ?? '');
  }
  // Halley's own words in the title (fix round 5: an error message saying "drafts" held "[drafts]")
  out.push(areaOf(f), momentLabel(f.row.moment), failingStep(f) ?? '');
  for (const l of f.server?.lines ?? []) {
    const ex = toExportableLogLine(l);
    out.push(ex.code ?? '', ex.errName ?? '', ex.errCode ?? '', ex.requestId ?? '', ex.runId ?? '');
    for (const fr of ex.frames ?? []) out.push(fr.file, fr.fn ?? '');
  }
  return out.filter(Boolean);
}

/** The session prefix of this case's own request ids (`b-oouqw7`), from the device's requests. */
function ownPrefixes(f: CaseFile): Set<string> {
  const out = new Set<string>();
  for (const r of requests(f)) {
    const m = /^(b-[a-z0-9]+)-\d+$/.exec(r.requestId);
    if (m) out.add(m[1]!);
  }
  return out;
}


/** The case's own line, by its request id's session prefix (exact prefix, never a substring). */
function ownLine(l: ExportableLogLine, prefixes: Set<string>): boolean {
  const m = l.requestId ? /^(b-[a-z0-9]+)-\d+$/.exec(l.requestId) : null;
  return Boolean(m && prefixes.has(m[1]!));
}

/**
 * The server lines that leave: the window around the failing request (so the failure is never cut
 * off). Matched only by time (decision 31), every line in the window goes in full (allowlisted fields
 * only, like any line), and each line from another session is marked `notMatchedById`.
 */
export function serverLinesOutward(f: CaseFile, max = 150): Array<ExportableLogLine & { notMatchedById?: true }> {
  let all: Array<ExportableLogLine & { notMatchedById?: true }> = (f.server?.lines ?? []).map((l) => toExportableLogLine(l));
  if (f.server?.matchedBy === 'time_window') {
    const prefixes = ownPrefixes(f);
    all = all.map((l) => (ownLine(l, prefixes) ? l : { ...l, notMatchedById: true as const }));
  }
  if (all.length <= max) return all;
  const failed = failedRequest(f);
  const at = failed ? (failed.serverTime ?? failed.t + (failed.clockOffsetMs ?? 0)) : Date.parse(all.at(-1)!.ts);
  let i = all.findIndex((l) => Date.parse(l.ts) >= at);
  if (i < 0) i = all.length - 1;
  const from = Math.max(0, Math.min(i - Math.floor(max * 0.7), all.length - max));
  return all.slice(from, from + max);
}

/** How many of the time window's lines came from other sessions (decision 31: they go in full, labelled). */
export function otherSessionLines(f: CaseFile): number {
  if (f.server?.matchedBy !== 'time_window') return 0;
  const prefixes = ownPrefixes(f);
  return (f.server?.lines ?? []).map((x) => toExportableLogLine(x)).filter((l) => !ownLine(l, prefixes)).length;
}

/** The request ids in the bundle's `evidence.requests`, in order (the same selection as the bundle). */
export function bundleRequestIds(f: CaseFile): string[] {
  return f.events
    .filter((e) => !isMediumEvent(e))
    .map(toExportableEvent)
    .filter((e): e is NonNullable<typeof e> => e !== null)
    .slice(-200)
    .flatMap((e) => (e.kind === 'request' ? [String(e.requestId)] : []));
}

/** The JSON bundle (`schemaVersion`): exportable fields only. Evidence links in the issue resolve here. */
export function composeBundle(f: CaseFile, gate: ExportGate, ctx: Pick<IssueContext, 'reporter' | 'fingerprint' | 'versions'>): Record<string, unknown> {
  const clean = <T>(v: T): T | null => {
    const s = JSON.stringify(v);
    return findLeak(s.replace(/[_.:/-]+/g, ' '), gate.needles, { nameTokensEverywhere: true }) ? null : v;
  };
  const events = f.events
    .filter((e) => !isMediumEvent(e))
    .map(toExportableEvent)
    .filter((e): e is NonNullable<typeof e> => e !== null)
    .map((e) => (e.kind === 'error' ? { ...e, frames: e.frames.map(exportableFrame).filter((x): x is HelpStackFrame => x !== null) } : e))
    .slice(-200)
    // Something the gate won't let leave keeps its place (so every evidence link still points at its record)
    .map((e) => clean(e) ?? ({ kind: e.kind, heldBack: true, ...(e.kind === 'request' ? { requestId: gate.maybe('id', String(e.requestId)) } : {}) } as unknown as typeof e));
  const reqs = events.filter((e) => e.kind === 'request');
  const lines = serverLinesOutward(f).map((l) => clean(l) ?? { ts: l.ts, component: l.component, level: l.level, heldBack: true });
  const crashNotes = (f.server?.crashNotes ?? []).slice(0, 5).map((n) => clean(toExportableCrashNote(n))).filter((x) => x !== null);
  const dev = device(f);
  const reproduction = reproductionOf(f, gate, events);
  const h = hypothesis(f);
  return {
    schemaVersion: HELP_EVENT_SCHEMA_VERSION,
    code: gate.v('id', f.row.code),
    fingerprint: { v: ctx.fingerprint.v, hash: ctx.fingerprint.hash, code: gate.maybe('code', ctx.fingerprint.parts.code), frames: ctx.fingerprint.parts.frames, route: gate.maybe('route', ctx.fingerprint.parts.route), step: gate.maybe('label', ctx.fingerprint.parts.step) },
    moment: f.row.moment,
    situation: f.row.situation ? gate.maybe('label', f.row.situation) : null,
    area: areaOf(f),
    reporter: ctx.reporter,
    goal: f.goalState ? { id: f.goalState.goalId, confidence: f.goalState.confidence, step: f.goalState.step, steps: f.goalState.steps } : null,
    stepStrip: stepStrip(f, gate),
    evidence: {
      matchedBy: f.server?.matchedBy ?? 'none',
      ...(f.server?.matchedBy === 'time_window' ? { notMatchedById: true, linesFromOtherSessions: otherSessionLines(f) } : {}),
      partial: (f.server?.partial ?? []).map((p) => ({ component: p.component, reason: p.reason, dropped: p.dropped ?? null })),
      requests: reqs,
      events,
      serverLines: lines,
      crashNotes,
      restarts: f.server ? Object.fromEntries(Object.entries(f.server.restarts).map(([k, r]) => [k, { starts: r.starts, restartsInWindow: r.restartsInWindow }])) : {},
      sinceLastGood: f.lastGoodAt,
      phoneLastAnswer: deviceLastGood(f),
    },
    device: dev ? { os: dev.os, browser: dev.browser, browserMajor: dev.browserMajor ?? null, deviceClass: dev.deviceClass, appBuild: dev.appBuild ?? null, swVersion: dev.swVersion ?? null, standalone: dev.standalone } : null,
    alreadyTried: f.repairs.map((r) => ({ repair: r.repair, outcome: r.outcome, before: r.before, after: r.after, note: r.note })),
    clarify: f.clarify ? { standing: f.clarify.standing } : null,
    hypothesis: { component: h.component, confidence: h.confidence, codeArea: h.codeArea, refs: h.refs },
    completeness: completeness(f).items.map((i) => ({ id: i.id, ok: i.ok, required: i.required })),
    versions: ctx.versions,
    // Only when there is a replay to draw (the issue's Replay section's rule, fix round 11)
    replay: replayDraws(f) ? { strip: true, inHalley: replayLink(f.row.code) } : { strip: false, inHalley: null },
    // Nothing a replay could show (an outage, decision 96's reasons): no command for a coding agent to
    // run (fix round 10). A failure in front of Halley keeps it: the replay check says why it proves nothing
    reproduction: [OUTAGE_NO_CHECK, NOTHING_FAILED_NO_CHECK, NO_DEVICE_NO_CHECK].includes(noCheckWords(f) ?? '') ? Object.fromEntries(Object.entries(reproduction).filter(([k]) => k !== 'command')) : reproduction,
  };
}

/** Where admins open the full replay inside Halley: the path the gate checks. */
export function replayLink(code: string): string {
  return `/?view=help&case=${code}#replay`;
}

/** The full replay link (owner decision): Halley's own address + the replay path. */
export function replayUrl(code: string, appUrl: string | null | undefined): string {
  const base = (appUrl ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(base) ? `${base}${replayLink(code)}` : replayLink(code);
}

/** After sealing: the replay path becomes the full link (the one place Halley's address may appear). */
function withFullReplayLink(text: string, code: string, appUrl: string | null | undefined): string {
  const full = replayUrl(code, appUrl);
  return full === replayLink(code) ? text : text.split(replayLink(code)).join(full);
}

/** Actions that typed text the person wrote (replaced by placeholders in the reproduction). */
const TYPED_ACTIONS = new Set(['assistant.send', 'page.create', 'draft.rename', 'draft.create', 'help.typed']);

/**
 * The reproduction (decision 4: the developer runs it, Halley doesn't): the replay's steps as data
 * for `pnpm repro --case <code>`, from exportable events only, typed text as `<typed text n>`, and the
 * failing request it expects. Sealed by the export gate as a whole; held back if the gate refuses.
 */
export function reproductionOf(f: CaseFile, gate: ExportGate, events: ExportableHelpEventLike[]): Record<string, unknown> {
  let typedN = 0;
  const steps: Array<Record<string, string | number | boolean>> = [];
  let lastScreen = '';
  /**
   * Where the words were typed: just after the last tap on a text box (fix round 4). The recorder never
   * keeps typed text, and the intent that used it (`draft.create`) is only known once its request goes,
   * after the button was tapped; the replay must type before that tap or the button is still grey.
   */
  let typedAt = -1;
  for (const e of events) {
    // The person's steps, not their steps inside Help (fix round 1)
    if (isHelpOwnEvent(e as { kind: string; action?: string; label?: string; route?: string })) continue;
    if (e.kind === 'screen') {
      const route = gate.maybe('route', String(e.route));
      if (!route || `${e.screen}${route}` === lastScreen) continue;
      lastScreen = `${e.screen}${route}`;
      steps.push({ do: 'open', screen: String(e.screen), route });
    } else if (e.kind === 'tap' && e.label) {
      const label = gate.maybe('label', String(e.label));
      if (label) {
        steps.push({ do: 'tap', label, ...(e.disabled ? { disabled: true } : {}) });
        if (e.role === 'textbox') typedAt = steps.length;
      }
    } else if (e.kind === 'intent') {
      const action = gate.maybe('label', String(e.action));
      if (!action) continue;
      if (TYPED_ACTIONS.has(action)) {
        const typed = { do: 'type', text: `<typed text ${++typedN}>` };
        if (typedAt >= 0) steps.splice(typedAt, 0, typed);
        else steps.push(typed);
        typedAt = -1;
      }
      steps.push({ do: 'intent', action });
    } else if (e.kind === 'request' && (e.outcome !== 'ok' || /^(POST|PUT|PATCH|DELETE)$/.test(String(e.method)))) {
      const route = gate.maybe('route', String(e.route));
      if (!route) continue;
      steps.push({ do: 'request', method: String(e.method), route, outcome: String(e.outcome), ...(typeof e.status === 'number' ? { status: e.status } : {}) });
    }
  }
  const failed = failedRequest(f);
  const failRoute = failed ? gate.maybe('route', failed.route) : null;
  const expect = failed && failRoute ? { method: failed.method, route: failRoute, outcome: failed.outcome, ...(failed.status !== undefined ? { status: failed.status } : {}) } : null;
  // The steps that led to the failure (what came after it doesn't reproduce it)
  const failAt = expect ? steps.findIndex((s) => s.do === 'request' && s.method === expect.method && s.route === expect.route && s.outcome === expect.outcome) : -1;
  const leading = failAt >= 0 ? steps.slice(0, failAt + 1) : steps;
  // Came from in front of Halley (no server line for a 5xx, or no answer): passing later shows no code fix
  const transient = Boolean(failed && ((failed.status ?? 0) >= 500 || failed.outcome !== 'http_error') && !hasServerLine(f, failed.requestId));
  const out = { command: `pnpm repro --case ${f.row.code}`, steps: leading.slice(-80), failing: expect, transient };
  try {
    gate.seal({ body: JSON.stringify(out) });
    return out;
  } catch (err) {
    if (!(err instanceof GateRefusal)) throw err;
    return { command: out.command, steps: [], failing: null, heldBack: `The export gate held back the reproduction: ${err.why}` };
  }
}

type ExportableHelpEventLike = Record<string, unknown> & { kind: string };


/** A field the export gate held back from GitHub: its name and the reason class, never the words. */
export interface HeldField {
  field: string;
  reason: string;
}

/** Durations read the way people read them: "11 ms", "1.2 s". */
export function readableMs(ms: number | undefined | null): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return '';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

/** A server line's duration (the access log's `durationMs`, else the first `…Ms`). */
function lineMs(l: ExportableLogLine): number | undefined {
  return l.durations?.durationMs ?? Object.values(l.durations ?? {})[0];
}

/**
 * The evidence table: centred on the failing request, which always has a row (an explicit "no server
 * line" row when the server never saw it); routine polling collapsed to one count line; durations in
 * words; empty columns left out (fix round 1).
 */
export function evidenceTable(f: CaseFile, gate: ExportGate, bundleLines: Array<Record<string, unknown>>, max = 25): string[] {
  const failed = failedRequest(f);
  const rows = bundleLines.map((l, i) => ({ l: l as unknown as ExportableLogLine & { heldBack?: boolean }, i }));
  const routine = (l: ExportableLogLine) => l.level === 'info' && !l.code?.startsWith('HELP_') && (l.status ?? 200) < 400 && (l.route ? isRoutineRequest({ method: l.method ?? 'GET', route: l.route, outcome: 'ok' }) : false);
  const failIdx = failed ? rows.findIndex((r) => r.l.requestId === failed.requestId) : -1;
  const at = failed ? (failed.serverTime ?? failed.t + (failed.clockOffsetMs ?? 0)) : null;
  let anchor = failIdx;
  if (anchor < 0 && at !== null) anchor = rows.findIndex((r) => Date.parse(r.l.ts) >= at);
  if (anchor < 0) anchor = rows.length - 1;
  // Decision 53: Help's own info lines (`/api/help/*`, `HELP_*`) fold into one count; the outage's story,
  // the failing request's line and anything warn or worse stay listed. Every line stays in the bundle.
  const helpOwn = (l: ExportableLogLine) =>
    l.level === 'info' && !(failed && l.requestId === failed.requestId) && !(l.code && LIFECYCLE_CODES.test(l.code)) && ((l.code ?? '').startsWith('HELP_') || (l.route ?? '').startsWith('/api/help'));
  const helpCount = rows.filter((r) => helpOwn(r.l)).length;
  const notRoutine = rows.filter((r) => !routine(r.l) && !helpOwn(r.l));
  const routineCount = rows.length - notRoutine.length - helpCount;
  // The lines nearest the failure, most before it
  const nearest = [...notRoutine].sort((a, b) => Math.abs(a.i - anchor) - Math.abs(b.i - anchor)).slice(0, max);
  // An outage's own story (a stop, a restart, a rehearsed fault) is always listed (fix round 3)
  const story = notRoutine.filter((r) => r.l.code && LIFECYCLE_CODES.test(r.l.code) && !nearest.includes(r)).slice(0, 8);
  const near = [...nearest, ...story].sort((a, b) => a.i - b.i);
  const cols = ['ts', 'component', 'level', 'code', 'request', 'route', 'status', 'time', 'ref'] as const;
  const cell = (r: { l: ExportableLogLine & { heldBack?: boolean }; i: number }): Record<(typeof cols)[number], string> => ({
    ts: r.l.ts.slice(11, 23),
    component: r.l.component,
    level: r.l.level,
    code: r.l.code ? `\`${gate.maybe('code', r.l.code) ?? 'held back'}\`` : '',
    request: r.l.requestId ? `${failed && r.l.requestId === failed.requestId ? '**→** ' : ''}\`${gate.maybe('id', r.l.requestId) ?? '?'}\`` : '',
    route: r.l.route ? `${r.l.method ?? ''} \`${gate.maybe('route', r.l.route) ?? '?'}\``.trim() : '',
    status: r.l.status ? String(r.l.status) : '',
    time: readableMs(lineMs(r.l)),
    ref: `\`evidence.serverLines[${r.i}]\``,
  });
  const body = near.map(cell);
  if (failed && failIdx < 0) {
    const id = gate.maybe('id', failed.requestId) ?? '?';
    const row = { ts: at ? new Date(at).toISOString().slice(11, 23) : '', component: '-', level: '-', code: '', request: `**→** \`${id}\``, route: `${failed.method} \`${gate.maybe('route', failed.route) ?? '?'}\``, status: String(failed.status ?? failed.outcome), time: readableMs(failed.ms), ref: `**no server line**: ${noServerLineWhy(failed)}` };
    const pos = body.findIndex((b) => at !== null && b.ts > row.ts);
    body.splice(pos < 0 ? body.length : pos, 0, row);
  }
  if (body.length === 0) return helpCount > 0 ? [`_+${helpCount} Help ${helpCount === 1 ? 'line' : 'lines'} (Halley Help's own requests and notes), in \`evidence.serverLines\`._`] : ['_none_'];
  const used = cols.filter((c) => body.some((b) => b[c] !== ''));
  const lines = [`| ${used.join(' | ')} |`, `| ${used.map(() => '---').join(' | ')} |`, ...body.map((b) => `| ${used.map((c) => b[c].replace(/\|/g, '/')).join(' | ')} |`)];
  if (routineCount > 0) lines.push('', `_${routineCount} routine ${routineCount === 1 ? 'request' : 'requests'} (status checks and polling, all answered) not listed; they are in \`evidence.serverLines\`._`);
  if (helpCount > 0) lines.push('', `_+${helpCount} Help ${helpCount === 1 ? 'line' : 'lines'} (Halley Help's own requests and notes) not listed; they are in \`evidence.serverLines\`._`);
  return lines;
}

/** The request ids worth naming: the failing one first, then the person's own around it (no polling, no Help). */
function namedRequestIds(f: CaseFile, gate: ExportGate, bundleIds: string[]): string[] {
  const failed = failedRequest(f);
  const own = requests(f).filter((r) => !isHelpOwnEvent(r) && !isRoutineRequest(r));
  const pick = [...(failed ? [failed] : []), ...own.filter((r) => r !== failed).slice(-7)];
  return pick.map((r) => {
    const i = bundleIds.indexOf(r.requestId);
    return `\`${gate.maybe('id', r.requestId) ?? '?'}\`${i >= 0 ? ` (\`evidence.requests[${i}]\`)` : ''}${r === failed ? ' (the failing request)' : ''}`;
  });
}

/** The GitHub issue: the developer brief through the export gate, plus everything a coding agent needs. */
export function composeIssue(
  f: CaseFile,
  gate: ExportGate,
  ctx: IssueContext & { policy?: 'open_without' | 'wait_for_admin' },
): { title: string; body: string; labels: string[]; bundle: Record<string, unknown>; held: HeldField[] } {
  const held: HeldField[] = [];
  const brief = buildBrief(f, { sameCauseTraces: ctx.sameCauseTraces });
  const h = hypothesis(f, { sameCauseTraces: ctx.sameCauseTraces });
  const bundle = composeBundle(f, gate, ctx);
  const ev = bundle.evidence as { requests: Array<Record<string, unknown>>; serverLines: Array<Record<string, unknown>>; crashNotes: Array<Record<string, unknown>>; linesFromOtherSessions?: number };
  const bundleIds = ev.requests.map((r) => String(r.requestId ?? ''));
  const code = f.row.code;
  const fp = ctx.fingerprint;
  const step = gate.maybe('label', failingStep(f) ?? '');
  const route = gate.maybe('route', caseRoute(f) ?? '');
  const g = briefGoal(f);
  const goal = g.title ? gate.v('fixed', g.title) : null;
  const failed = failedRequest(f);
  const hypText = hypothesisOutward(h, gate);
  const codeArea = h.codeArea ? gate.maybe('version', h.codeArea) : null;
  // Each fact links to the bundle record with the same request id (equality, never a substring)
  const facts = brief.evidence
    .map((fact) => {
      const req = fact.requestId ? requests(f).find((r) => r.requestId === fact.requestId) : undefined;
      if (req) {
        const i = bundleIds.indexOf(req.requestId);
        return `- (seen live) ${req.method} \`${gate.maybe('route', req.route)}\` → ${req.status ?? req.outcome}${req.ms !== undefined ? ` in ${readableMs(req.ms)}` : ''} [\`${gate.maybe('id', req.requestId)}\`]${i >= 0 ? ` → \`evidence.requests[${i}]\`` : ''}`;
      }
      return fact.ref ? `- (filled in afterwards) server evidence → \`${fact.ref}\`` : null;
    })
    .filter(Boolean);
  const tried = f.repairs
    .filter((r) => r.outcome !== 'running')
    .map((r) => `- ${repairLine(r)}${r.before ? ` Before: ${r.before.state} \`${gate.maybe('label', r.before.code) ?? '?'}\` ${readableMs(r.before.ms)}.` : ''}${r.after ? ` After: ${r.after.state} \`${gate.maybe('label', r.after.code) ?? '?'}\` ${readableMs(r.after.ms)}.` : ''}${r.reportQuietly ? ' (it worked; reported quietly)' : ''}`);
  // The same record Joy's panel and the case page read (fix round 3)
  const tr = triedRecord(f);
  for (const id of tr.fromCardIds) {
    const safe = gate.maybe('label', id);
    if (safe) tried.push(`- Tried from Help's cards: \`${safe}\``);
  }
  // Decision 94: the watched try, in Halley's own fixed words
  if (tr.watched) tried.push(`- ${HELP_WATCH_TRIED[tr.watched]}`);
  const questions = completeness(f)
    .items.filter((i) => !i.ok)
    .map((i) => `- ${i.label}: ${i.why}`);
  if (f.clarify && f.clarify.standing.length > 1) questions.push(`- Help could not tell apart: ${f.clarify.standing.map((s) => `\`${gate.maybe('label', s) ?? '?'}\``).join(', ')}`);
  const versions = Object.entries(ctx.versions)
    .map(([k, v]) => `- ${k}: ${v ? `\`${gate.maybe('version', v) ?? 'held back'}\`` : 'unknown'}`)
    .join('\n');
  const similar = ctx.similar.map((s) => `- #${s.number} (${s.state}${s.fixCommit ? `, fixed in \`${gate.maybe('version', s.fixCommit.slice(0, 12))}\`` : ''})`).join('\n') || '_none found_';
  const lastGood = f.lastGoodAt ? `${lastGoodBasis(f, (r) => gate.maybe('route', r))} last answered without an error for anyone at ${readableIso(f.lastGoodAt)}` : deviceLastGood(f) ? `the phone last got an answer from Halley at ${readableIso(deviceLastGood(f)!)}` : 'not known';
  const bundleJson = JSON.stringify(bundle);
  // Fix round 4 (decisions 24, 43): a rehearsal, or a failure from in front of Halley, has nothing to fix
  // in Halley's code; the coding agent is told so instead of being sent to "fix" it
  const noCheck = noCheckWords(f);
  const inFront = noCheck === 'no replay check (in front of Halley)';
  const outageCase = noCheck === OUTAGE_NO_CHECK;
  const noneFailed = noCheck === NOTHING_FAILED_NO_CHECK || noCheck === NO_DEVICE_NO_CHECK;
  const stuck = f.row.moment === 'stuck';
  const nothingToFix = f.row.practice_json
    ? "Nothing to fix in Halley's code: this was a rehearsal (an admin broke Halley on purpose with the practice switch)."
    : outageCase
      ? "Nothing to replay: Halley wasn't answering for a while (an outage). Its requests got no answer: Halley hung or stopped, or something in front of it didn't pass them on. The Outage section above has Halley's side of the window (restarts, crash notes, the server snapshot)."
    : noneFailed && noDeviceOf(f.row)
      ? "Nothing to replay: the office logged it, so no device evidence came with it. Check Halley's lines and restarts around the time the office gave (an estimate)."
    : noneFailed
      ? "Nothing to replay: no request failed on the device and Halley logged no error for it. Check Halley's lines at that time; the step strip shows what they did."
    : inFront
      ? "Nothing to fix in Halley's code: the failure came from in front of Halley (no server line for its request). Check the proxy or gateway; there is no replay check for it."
      : stuck
        ? 'Nothing broke: someone could not find how to do something. Make the next step easier to find; the step strip shows where they stopped. There is no replay check for it (decision 71).'
        : null;
  // Fix round 5: the triage, "What would prove it" and the footer say the same as the paste block
  const paste = nothingToFix
    ? [nothingToFix, `Case ${code} · fingerprint ${fp.hash} (v${fp.v}) · ${brief.triage.replace(/Reproduced: not attempted$/, `Reproduced: ${noCheck ?? 'not attempted'}`)}`, `Evidence is in the JSON bundle below (schemaVersion ${HELP_EVENT_SCHEMA_VERSION}).`].join('\n')
    : [
    `You are fixing a bug in Halley (this repository), reported by a person through Halley Help.`,
    `Case ${code} · fingerprint ${fp.hash} (v${fp.v}) · ${brief.triage}`,
    `Failing step: ${step ?? 'unknown'} on ${route ?? 'an unknown route'}${failed ? `; ${failed.method} ${gate.maybe('route', failed.route)} answered ${failed.status ?? failed.outcome}${hasServerLine(f, failed.requestId) ? '' : ' (no server line for it)'}` : ''}.`,
    `Suspected component: ${h.component}${codeArea ? `; start at ${codeArea}` : ''}.`,
    `Evidence is in the JSON bundle below (schemaVersion ${HELP_EVENT_SCHEMA_VERSION}); evidence links name its fields.`,
    `Reproduce: pnpm repro --case ${code}  (it runs against the reported build first and must fail there, then pass after your fix).`,
    `What would prove it: ${hypothesisProof(h, gate)}`,
    `Write a failing test first, then fix. Reference "Fixes #<this issue>" in the pull request.`,
  ].join('\n');
  const practice = practiceLine(f, gate);
  const sm = f.server?.matchedBy;
  // The body in sections: a section the gate distrusts is left out by name, never the whole issue (fix round 1)
  const sections: Array<{ field: string; lines: () => string[] }> = [
    {
      field: 'summary',
      lines: () => [
        ...(practice ? [practice, ''] : []),
        `**Triage:** Cause (${HELP_CONFIDENCE_WORDS[h.confidence]}): ${hypText} · Evidence: ${h.refs[0] ? `\`${h.refs[0]}\`` : evidenceFallback(f.row)} · Reproduced: ${noCheck ?? `not attempted (run \`pnpm repro --case ${code}\`)`}`,
        '',
        `**Reporter:** ${ctx.reporter} · Full story in Halley: case \`${code}\``,
        `**Seen:** ${seenLine(ctx.people, ctx.times, ctx.firstAt, ctx.lastAt)}${ctx.times === 1 && ESTIMATED_SOURCES.has(f.row.source) ? ' (an estimate)' : ''}`,
        `**Fingerprint:** \`${fp.hash}\` (v${fp.v}) · code ${fp.parts.code ? `\`${gate.maybe('code', fp.parts.code) ?? gate.maybe('label', fp.parts.code) ?? 'held back'}\`` : '-'} · route \`${gate.maybe('route', fp.parts.route) ?? '-'}\` · step \`${gate.maybe('label', fp.parts.step) ?? '-'}\`${fp.parts.frames.length ? ` · frames ${fp.parts.frames.map((x) => `\`${x}\``).join(', ')}` : ''}`,
      ],
    },
    // An outage: what the phones saw before and during it, at the top (fix round 1, blackout review)
    ...(ctx.outage ? [{ field: 'from the phones', lines: () => fromThePhones(f, gate) }] : []),
    {
      field: 'goal',
      // A goal the person typed stays in Halley (R11), but it is known (fix round 6: "Not known")
      lines: () => ['### Goal', `${goal ?? (f.goal?.words ? 'Typed by the person (their words stay in Halley)' : 'Not known')} · goal confidence: ${GOAL_CONFIDENCE_WORDS[g.confidence]}`],
    },
    {
      field: 'what happened',
      lines: () => [
        '### What happened',
        failed
          ? `${failed.method} \`${gate.maybe('route', failed.route)}\` answered ${failed.status ?? failed.outcome}${failed.ms !== undefined ? ` after ${readableMs(failed.ms)}` : ''}${step ? ` during \`${step}\`` : ''}${hasServerLine(f, failed.requestId) ? '.' : '; the server has no line for this request.'}`
          : f.frozen
            ? `Trigger \`${f.frozen.trigger.kind}\`${step ? ` during \`${step}\`` : ''}.`
            : goal && f.row.moment === 'stuck'
              ? `Stuck while trying to: ${goal}. Nothing failed that Halley could see.`
              : `${gate.v('fixed', HELP_ISSUE_TITLES[f.row.situation ?? 'general'] ?? 'Problem')}.`,
        // The help page's own check, when it disagrees with nothing but is all there is (fix round 6: a
        // borrowed phone's report read "Halley unreachable" with no word that the page found it answering)
        ...(() => {
          const v = [...f.answers].reverse().find((a) => a.card === 'help_page.verdict')?.answer;
          return v && !ctx.outage ? [`The help page's check: \`${gate.maybe('label', v) ?? 'held back'}\`${v === 'halley_answering' ? ' (Halley answered the page when this was sent)' : ''}.`] : [];
        })(),
        // No "the step completes" when there is no step (fix round 9)
        ...(step && stoppedStep(f) ? ['### Expected', `\`${step}\` completes.`] : f.row.moment === 'idea' ? ['### Expected', 'See the idea below.'] : []),
      ],
    },
    // A case the office logged has no device: no steps and nothing to replay (fix round 9, as on the person's page)
    ...(noDeviceOf(f.row) ? [] : [{ field: 'steps', lines: () => ['### Steps (masked step strip; Help\'s own steps folded into one line)', stepStrip(f, gate).map((s, i) => `${i + 1}. ${s}`).join('\n') || '_none recorded_'] }]),
    // A replay with nothing to draw isn't offered, as on the case page (fix round 10: Ken's borrowed phone)
    ...(!replayDraws(f) ? [] : [{
      field: 'replay',
      lines: () => [
        '### Replay',
        // No counts (fix round 8): the screens often arrive after the issue opens; the label says when they did
        "The full replay stays in Halley: the steps, the screens the device sent and the server's lines on one scrubber.",
        `Admins open it in Halley at ${replayLink(code)} (only the reporter, the office and admins can see it there).`,
      ],
    }]),
    // No device and nothing Halley kept: no empty Evidence or trace sections (fix round 10, as the Steps)
    ...(noDeviceOf(f.row) && ev.serverLines.length === 0 && ev.crashNotes.length === 0 ? [] : [{
      field: 'evidence',
      lines: () => [
        '### Evidence',
        `- Request ids: ${namedRequestIds(f, gate, bundleIds).join(', ') || '_none_'} → \`evidence.requests\``,
        sm === 'time_window'
          ? `- Server lines (**not matched by request id**: a time window around the case, every line in full; ${ev.linesFromOtherSessions ?? 0} from other sessions, each marked \`notMatchedById\`): ${ev.serverLines.length} → \`evidence.serverLines\``
          : `- Server lines (${sm ?? 'not collected'}${f.server?.partial.length ? ', partial' : ''}): ${ev.serverLines.length} → \`evidence.serverLines\``,
        '',
        ...evidenceTable(f, gate, ev.serverLines),
        '',
        `- Crash notes: ${ev.crashNotes.length ? ev.crashNotes.map((n, i) => `${String(n.component)} exit ${String(n.exitCode ?? n.signal)}${n.oom ? ' (oom)' : ''} → \`evidence.crashNotes[${i}]\``).join('; ') : '_none_'}`,
        `- Since last good: ${lastGood}`,
        ...(noDeviceOf(f.row) ? [] : [`- Device notes: ${gate.v('fixed', deviceStorageLine(parseJson<HelpRecorderStatus | null>(f.row.recorder_json, null)) ?? 'kept as usual')}`]),
        ...(facts as string[]),
      ],
    }]),
    ...(ctx.outage ? [{ field: 'outage', lines: () => outageLines(ctx.outage!, gate) }] : []),
    ...(noDeviceOf(f.row) && stitchedTrace(f, gate).length === 0 ? [] : [{ field: 'stitched trace', lines: () => ['### Stitched trace (device and server, by request id)', stitchedTrace(f, gate).join('\n') || '_nothing to stitch_'] }]),
    { field: 'already tried', lines: () => ['### Already tried', tried.join('\n') || '_nothing_'] },
    {
      field: 'cause',
      lines: () => [
        '### Suspected component',
        `\`${h.component}\``,
        `### Cause (${HELP_CONFIDENCE_WORDS[h.confidence]})`,
        `${hypText}${h.refs.length ? ` · evidence: ${h.refs.map((r) => `\`${r}\``).join(', ')}` : ''} · code area: ${codeArea ? `\`${codeArea}\`` : 'not known'}`,
      ],
    },
    // Decision 45: the office's own reason for sending a stuck case by hand, through the gate (held if distrusted)
    ...(officeReason(f) ? [{ field: 'office reason', lines: () => ['### Why the office sent it', gate.summary(officeReason(f)!, 'office reason')] }] : []),
    { field: 'questions', lines: () => ['### Questions Help could not answer', questions.join('\n') || '_none_'] },
    {
      field: 'what the person thinks',
      lines: () => ['### What the person thinks happened', f.clarify ? `Summarised as Help's hypotheses: ${f.clarify.standing.map((s) => `\`${gate.maybe('label', s) ?? '?'}\``).join(', ') || '-'} (their words stay in Halley)` : '_not asked_'],
    },
    { field: 'brief', lines: () => ['### Brief', briefConfirmedWords(brief.confirmedBy, g.confidence)] },
    { field: 'would prove', lines: () => ['### What would prove it', f.row.practice_json ? 'Nothing to prove: this was a rehearsal.' : hypothesisProof(h, gate)] },
    // The brief's own sentence unless there is a goal or a step to name (fix round 9: an outage read "the step above")
    { field: 'severity', lines: () => ['### Severity', goal ? brief.severity.words.replace(/Blocks: .*?\./, `Blocks: ${goal}.`) : step ? brief.severity.words.replace(/Blocks: .*?\./, 'Blocks: the step above.') : brief.severity.words] },
    { field: 'versions', lines: () => ['### Versions', versions] },
    { field: 'similar', lines: () => ['### Similar past issues', similar] },
    { field: 'code area', lines: () => ['### Suggested code area', codeArea ? `\`${codeArea}\`` : '_not known yet_'] },
    { field: 'paste', lines: () => ['### Paste this to your coding agent', '```text', paste, '```'] },
    // Nothing to reproduce on a stuck case, a rehearsal or a failure in front of Halley (decisions 71, 43; fix round 6)
    ...(nothingToFix ? [] : [{
      field: 'reproduce',
      lines: () => [
        '### Reproduce',
        `\`pnpm repro --case ${code}\` finds this issue's JSON bundle (with \`GITHUB_TOKEN\`, or \`--bundle case-${code}.json\`), writes \`repro/out/case-${code}.mjs\` (a Playwright script built from the person's steps, Help's own left out; typed text is replaced by placeholders) and runs it against your own Halley (\`--base <address>\` or \`HALLEY_REPRO_BASE\`; \`--email\` signs in with dev login; \`--session <draft id>\` for draft screens). It names the commit of the Halley it ran against, read from that Halley.`,
        `Run it on the reported build first (it must fail there), then after the fix: \`pnpm repro --case ${code} --report\` comments the pair here, and Halley shows "failed before ✓ · passes after ✓". A run that never saw it fail says "couldn't reproduce".`,
      ],
    }]),
    {
      field: 'bundle',
      lines: () => [
        '### JSON bundle',
        `<details><summary>case-${code}.json (schemaVersion ${HELP_EVENT_SCHEMA_VERSION}, ${Math.max(1, Math.round(bundleJson.length / 1024))} KB)</summary>`,
        '',
        '```json',
        bundleJson.length > 40_000 ? JSON.stringify({ ...bundle, evidence: { ...(bundle.evidence as object), events: '(trimmed: open the case in Halley)' } }) : bundleJson,
        '```',
        '</details>',
      ],
    },
  ];
  // Decision 41: Help's ticket stub with the reference code, small, as text
  const parts: string[] = [`<!-- halley-help case=${code} fingerprint=${fp.hash} v=${fp.v} -->`, ['```text', ticketStubText(code), '```'].join('\n')];
  for (const sec of sections) {
    let text: string;
    try {
      text = sec.lines().join('\n');
      const leak = findLeak(text, gate.needles);
      if (leak) throw new GateRefusal(sec.field, leak);
    } catch (err) {
      if (!(err instanceof GateRefusal)) throw err;
      held.push({ field: sec.field, reason: err.why });
      text = `### ${sec.field.charAt(0).toUpperCase()}${sec.field.slice(1)}\n_Held back by the export gate (${err.why}). It stays in Halley, where the case shows it._`;
    }
    parts.push(text);
  }
  parts.push(
    '',
    '---',
    f.row.practice_json
      ? 'A rehearsal: this issue closes itself when practice is switched off.'
      : outageCase
        ? 'No replay check and no message to approve: when the outage is over, Halley tells the people itself and closes this issue.'
      : inFront || (noneFailed && f.row.moment === 'most_broken')
        ? 'No replay check and no message to approve: an admin tells the people "Halley is answering again" in Halley.'
        : stuck
          ? 'Comment `/fixed-message ok` to approve the message to the people once the change is in Halley (no replay check: nothing broke).'
        : noneFailed
          ? `${noReplayLine(noCheck)} Once the change is in Halley, Halley drafts the message to the people. ${NO_REPLAY_SEND}`
          : 'Comment `/fixed-message ok` to approve the message to the people once the replay check reads "failed before ✓ · passes after ✓" (`/fixed-message ok anyway` if it can\'t be replayed).',
  );
  if (held.length > 0) parts.splice(2, 0, `> **Held back by the export gate:** ${held.map((x) => `${x.field} (${x.reason})`).join('; ')}. Those parts stay in Halley; the rest is below.`);
  if (held.length > 0 && ctx.policy === 'wait_for_admin') throw new GateRefusal(held[0]!.field, held[0]!.reason);
  // Fix round 4 (decision 26, 45): the whole is checked again below; a part that leaks only there is
  // held back on its own (with the reason the line above gives), never the whole issue
  for (let i = 0; i < parts.length; i++) {
    const leak = findLeak(parts[i]!, gate.needles);
    if (!leak) continue;
    held.push({ field: 'part of the body', reason: leak });
    parts[i] = `_Part of this issue was held back by the export gate (${leak}). It stays in Halley, where the case shows it._`;
  }
  const body = parts.join('\n');
  let title: string;
  try {
    title = gate.seal({ title: issueTitle(f, gate, ctx.times) }).title!;
  } catch (err) {
    if (!(err instanceof GateRefusal)) throw err;
    held.push({ field: 'title', reason: err.why });
    title = `${f.row.practice_json ? '[practice]' : ''}[help][${momentLabel(f.row.moment)}][${areaOf(f)}] ${HELP_ISSUE_TITLES[f.row.situation ?? 'general'] ?? HELP_ISSUE_TITLES.general!}`;
  }
  const labels = ctx.labels.filter((l) => {
    try {
      gate.seal({ labels: [l] });
      return true;
    } catch (err) {
      if (!(err instanceof GateRefusal)) throw err;
      held.push({ field: 'labels', reason: err.why });
      return false;
    }
  });
  // Decision 26: the issue opens without what the gate distrusts; a title still held is the case's code
  try {
    gate.seal({ title });
  } catch (err) {
    if (!(err instanceof GateRefusal)) throw err;
    if (!held.some((x) => x.field === 'title')) held.push({ field: 'title', reason: err.why });
    title = `[help] Case ${code}`;
  }
  const sealed = gate.seal({ title, body, labels });
  const replay = bundle.replay as Record<string, unknown> | undefined;
  return {
    title: sealed.title,
    body: withFullReplayLink(sealed.body, code, ctx.appUrl),
    labels: sealed.labels,
    bundle: replay?.strip ? { ...bundle, replay: { ...replay, inHalley: replayUrl(code, ctx.appUrl) } } : bundle,
    held,
  };
}

const GOAL_CONFIDENCE_WORDS: Record<ReturnType<typeof briefGoal>['confidence'], string> = {
  confirmed: 'confirmed by the reporter',
  guessed: 'guessed by Help, not confirmed',
  from_step: 'from the failing step',
  unknown: 'unknown',
};

/** "2 people, 3 times, first …, last …" (plurals right: "1 person, 1 time"). */
export function seenLine(people: number, times: number, firstAt: string | null, lastAt: string | null): string {
  return `${people} ${people === 1 ? 'person' : 'people'}, ${times} ${times === 1 ? 'time' : 'times'}${firstAt ? `, first ${readableIso(firstAt)}` : ''}${lastAt ? `, last ${readableIso(lastAt)}` : ''}`;
}

/** "16 Dec 03:35:26 UTC", not a raw ISO timestamp (fix round 3). */
export function readableIso(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.toISOString().slice(11, 19)} UTC`;
}

/** Device requests (on the server's clock) and the server's lines, by time, exportable fields only. */
export function stitchedTrace(f: CaseFile, gate: ExportGate, max = 30): string[] {
  const failed = failedRequest(f);
  const rows: Array<{ at: number; text: string; routine: boolean }> = [];
  for (const r of requests(f)) {
    if (r.outcome === 'ok' && !/^(POST|PUT|PATCH|DELETE)$/.test(r.method)) continue;
    if (isHelpOwnEvent(r)) continue;
    const at = r.serverTime ?? r.t + (r.clockOffsetMs ?? 0);
    const mark = r === failed ? '**→** ' : '';
    rows.push({ at, routine: false, text: `${mark}device ${r.method} \`${gate.maybe('route', r.route) ?? '?'}\` → ${r.status ?? r.outcome}${r.ms !== undefined ? ` (${readableMs(r.ms)})` : ''} [\`${gate.maybe('id', r.requestId) ?? '?'}\`]${r === failed && !hasServerLine(f, r.requestId) ? ` · no server line: ${noServerLineWhy(r)}` : ''}${r.outcome === 'aborted' && hasServerLine(f, r.requestId) ? ' · the browser gave up; the server finished it later (its line below)' : ''}` });
  }
  for (const l of serverLinesOutward(f)) {
    const routine = l.level === 'info' && (l.status ?? 200) < 400 && Boolean(l.route && isRoutineRequest({ method: l.method ?? 'GET', route: l.route, outcome: 'ok' }));
    rows.push({ at: Date.parse(l.ts), routine, text: `${failed && l.requestId === failed.requestId ? '**→** ' : ''}${l.notMatchedById ? '_(not matched by request id)_ ' : ''}${l.component} ${l.level}${l.code ? ` \`${gate.maybe('code', l.code) ?? 'held'}\`` : ''}${l.route ? ` ${l.method ?? ''} \`${gate.maybe('route', l.route) ?? '?'}\``.replace('  ', ' ') : ''}${l.status ? ` ${l.status}` : ''}${l.requestId ? ` [\`${gate.maybe('id', l.requestId) ?? '?'}\`]` : ''}${lineMs(l) !== undefined ? ` ${readableMs(lineMs(l))}` : ''}` });
  }
  rows.sort((a, b) => a.at - b.at);
  // Routine polling collapses to one count line between the lines that matter
  const out: string[] = [];
  const routine = { n: 0, from: 0 };
  const flush = () => {
    if (routine.n > 0) out.push(`- ${new Date(routine.from).toISOString().slice(11, 23)} … ${routine.n} routine ${routine.n === 1 ? 'request' : 'requests'} (status checks and polling), all answered`);
    routine.n = 0;
  };
  for (const r of rows) {
    if (r.routine) {
      if (routine.n === 0) routine.from = r.at;
      routine.n++;
      continue;
    }
    flush();
    out.push(`- ${new Date(r.at).toISOString().slice(11, 23)} ${r.text}`);
  }
  flush();
  return out.slice(-max);
}

function hypothesisOutward(h: Hypothesis, gate: ExportGate): string {
  // The hypothesis is built from codes, components, steps and routes: check it as a summary
  try {
    return gate.summary(h.text.replace(/[`]/g, ''), 'hypothesis');
  } catch (err) {
    if (err instanceof GateRefusal) return 'held back by the export gate';
    throw err;
  }
}

function hypothesisProof(h: Hypothesis, gate: ExportGate): string {
  try {
    return gate.summary(h.wouldProve, 'would prove');
  } catch (err) {
    if (err instanceof GateRefusal) return 'One server line for the failing request.';
    throw err;
  }
}

/**
 * A +1 comment: **new evidence only** (request ids, error codes, device kinds and crash notes the
 * issue has not seen), the counter line, and the rewritten hypothesis when its confidence changed.
 */
export function composeFold(
  f: CaseFile,
  gate: ExportGate,
  ctx: { reporter: string; people: number; times: number; firstAt: string | null; lastAt: string | null; seen: SeenEvidence; previous: { text: string; confidence: HelpConfidence } | null; sameCauseTraces: number; quiet: boolean },
): { body: string; seen: SeenEvidence; hypothesis: { text: string; confidence: HelpConfidence } } {
  const h = hypothesis(f, { sameCauseTraces: ctx.sameCauseTraces });
  const hText = hypothesisOutward(h, gate);
  const seen: SeenEvidence = { requestIds: [...ctx.seen.requestIds], codes: [...ctx.seen.codes], devices: [...ctx.seen.devices], crashes: ctx.seen.crashes };
  const lines: string[] = [];
  const newIds = requests(f)
    .filter((r) => r.outcome !== 'ok')
    .map((r) => gate.maybe('id', r.requestId))
    .filter((x): x is string => Boolean(x) && !seen.requestIds.includes(x!));
  if (newIds.length) {
    lines.push(`- New failing requests: ${newIds.slice(0, 8).map((x) => `\`${x}\``).join(', ')}`);
    seen.requestIds.push(...newIds);
  }
  const newCodes = [...new Set(serverErrorLines(f).flatMap((l) => (l.code ? [l.code] : [])))].filter((c) => !seen.codes.includes(c)).map((c) => gate.maybe('code', c)).filter((x): x is string => Boolean(x));
  if (newCodes.length) {
    lines.push(`- New server codes: ${newCodes.map((c) => `\`${c}\``).join(', ')}`);
    seen.codes.push(...newCodes);
  }
  const dev = device(f);
  const devKey = dev ? `${dev.os}/${dev.browser}/${dev.deviceClass}` : null;
  if (devKey && !seen.devices.includes(devKey)) {
    lines.push(`- New kind of device: \`${devKey}\``);
    seen.devices.push(devKey);
  }
  const crashes = (f.server?.crashNotes ?? []).length;
  if (crashes > 0) {
    lines.push(`- Crash notes: ${crashes} (${(f.server?.crashNotes ?? []).map((n) => `${n.component} exit ${n.exitCode ?? n.signal}${n.oom ? ' oom' : ''}`).join('; ')})`);
    seen.crashes += crashes;
  }
  const repaired = f.repairs.find((r) => r.outcome === 'fixed');
  if (repaired) lines.push(`- ${repairLine(repaired)} (reported quietly)`);
  const changed = ctx.previous && ctx.previous.confidence !== h.confidence;
  const body = [
    `<!-- halley-help case=${f.row.code} fold -->`,
    `**+1** · ${ctx.reporter} · case \`${f.row.code}\``,
    `**Seen:** ${seenLine(ctx.people, ctx.times, ctx.firstAt, ctx.lastAt)}`,
    ...(changed ? [`**Confidence ${confidenceRank(h.confidence) > confidenceRank(ctx.previous!.confidence) ? 'raised' : 'changed'}:** ${HELP_CONFIDENCE_WORDS[ctx.previous!.confidence]} → ${HELP_CONFIDENCE_WORDS[h.confidence]}: ${hText} (${ctx.sameCauseTraces} traces share it)`] : []),
    // Not "no new evidence" beside a confidence this trace raised (fix round 9)
    ...(lines.length > 0 ? [`New evidence:\n${lines.join('\n')}`] : changed ? [] : ['No new evidence: the same as before.']),
  ].join('\n');
  gate.seal({ body });
  return { body, seen, hypothesis: { text: hText, confidence: h.confidence } };
}

/** What a case shows the issue first (so a +1 only reports what is new). */
export function seenOf(f: CaseFile): SeenEvidence {
  const dev = device(f);
  return {
    requestIds: requests(f).filter((r) => r.outcome !== 'ok').map((r) => r.requestId),
    codes: [...new Set(serverErrorLines(f).flatMap((l) => (l.code ? [l.code] : [])))],
    devices: dev ? [`${dev.os}/${dev.browser}/${dev.deviceClass}`] : [],
    crashes: (f.server?.crashNotes ?? []).length,
  };
}

export function confidenceRank(c: HelpConfidence): number {
  return { guess: 0, possible: 1, likely: 2, near_certain: 3 }[c];
}

export interface SeenEvidence {
  requestIds: string[];
  codes: string[];
  devices: string[];
  crashes: number;
}

/** The person's device in plain words: "iPad", "iPhone", "Windows PC". */
export function deviceWords(f: CaseFile): string {
  const d = device(f);
  if (!d) return 'computer';
  if (d.os === 'ipados') return 'iPad';
  if (d.os === 'ios') return d.deviceClass === 'tablet' ? 'iPad' : 'iPhone';
  if (d.os === 'android') return d.deviceClass === 'tablet' ? 'Android tablet' : 'Android phone';
  if (d.os === 'macos') return 'Mac';
  if (d.os === 'windows') return 'Windows PC';
  if (d.os === 'chromeos') return 'Chromebook';
  if (d.os === 'linux') return 'Linux PC';
  return d.deviceClass === 'desktop' ? 'computer' : d.deviceClass;
}

export const ROLE_WORDS: Record<'contributor' | 'editor' | 'admin', string> = { contributor: 'volunteer', editor: 'editor', admin: 'admin' };

/** The words that live only inside the church, for the gate's needles. */
export function insideTextsOf(f: CaseFile): string[] {
  const out: string[] = [];
  if (f.row.words) out.push(f.row.words);
  if (f.row.on_behalf_of) out.push(f.row.on_behalf_of);
  if (f.goalState?.words) out.push(f.goalState.words);
  if (f.goal?.words) out.push(f.goal.words);
  // The office's reason (decision 45) is meant to leave: it is checked by the gate itself, never a needle
  for (const a of f.answers) if (a.typed && a.card !== 'office.reason') out.push(a.typed);
  for (const e of f.events) {
    const inside = (e as { inside?: Record<string, string | undefined> }).inside;
    if (inside) for (const v of Object.values(inside)) if (v) out.push(v);
  }
  if (f.clarify?.personThinks) out.push(f.clarify.personThinks);
  out.push(...f.notes);
  for (const l of f.server?.lines ?? []) {
    // A log line's `msg` is Halley's own fixed wording ("help: an outage is known from the reports
    // people left"); counting it as inside words held back issues whose templates repeat it (fix
    // round 1). Error messages can carry what people typed, so they stay needles.
    const err = l.raw.err as { message?: unknown } | undefined;
    if (err && typeof err.message === 'string') out.push(err.message);
  }
  return out;
}

/** Used by tests and the routes: the case's attachments as stored. */
export function attachmentsOf(row: HelpCaseRecord): HelpAttachment[] {
  return parseJson<HelpAttachment[]>(row.attachments_json, []);
}

/** "Publish my changes" → "publish my changes" (an answer's label inside a sentence). */
export function lowerFirst(s: string): string {
  return /^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s;
}

export function routeOf(path: string): string {
  return routeTemplate(path);
}
