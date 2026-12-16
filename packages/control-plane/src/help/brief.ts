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
  HELP_COMPLETENESS_ITEMS,
  HELP_RECEIPT_NOTHING_TO_REFLECT,
  HELP_CONFIDENCE_WORDS,
  HELP_EVENT_SCHEMA_VERSION,
  HELP_GOALS,
  HELP_ISSUE_AREAS,
  HELP_ISSUE_TITLES,
  HELP_PRACTICE_LABELS,
  HELP_REPAIR_LABELS,
  completenessLine,
  deviceStorageLine,
  helpSituationTitle,
  isHelpGoalId,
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
  type HelpGoalState,
  type HelpLights,
  type HelpRecorderStatus,
  type HelpRepairRecord,
  type HelpStackFrame,
} from '@halley/shared';
import { toExportableCrashNote, toExportableLogLine, type CollectedEvidence, type EvidenceLine } from './evidence.js';
import { caseFingerprint, stableFile, type Fingerprint } from './fingerprint.js';
import { ExportGate, GateRefusal, exportableFrame, findLeak } from './gate.js';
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
const failedRequest = (f: CaseFile) => [...requests(f)].reverse().find((e) => e.outcome !== 'ok' && e.outcome !== 'aborted') ?? null;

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
  for (const e of f.events) {
    if (isMediumEvent(e)) continue;
    const ex = toExportableEvent(e);
    if (!ex) continue;
    const line = stepStripLine(ex, (kind, value) => gate.maybe(kind, value));
    if (line && line !== out[out.length - 1]) out.push(line);
  }
  return out.slice(-max);
}

function goalTitle(f: CaseFile): string | null {
  if (f.goalState && isHelpGoalId(f.goalState.goalId)) return HELP_GOALS[f.goalState.goalId].title;
  return null;
}

/** "Here's what I'll send: …" — the person's own rendering, with their words (inside). */
export function personSentence(f: CaseFile): string {
  const parts: string[] = [];
  const goalWords = f.goalState?.words ?? f.goal?.words ?? null;
  if (goalWords) parts.push(`You were trying to ${lowerFirst(goalWords.replace(/\.$/, ''))}.`);
  else {
    const t = helpSituationTitle(f.row.situation);
    if (t && f.row.situation !== 'general') parts.push(`${t}.`);
  }
  const step = actionWords(failingStep(f));
  const failed = requests(f).filter((r) => r.outcome !== 'ok' && r.outcome !== 'aborted');
  if (f.row.moment === 'broken' || f.row.moment === 'most_broken') {
    if (step) parts.push(`When you ${step}, it stopped${failed.length > 0 && (failed.at(-1)!.outcome === 'hanging' || failed.at(-1)!.outcome === 'timeout') ? ' (Halley didn\'t answer)' : ''}.`);
    else if (failed.length > 0 || f.frozen) parts.push('Something stopped working.');
    if (failed.length >= 2) parts.push(`You tried ${failed.length === 2 ? 'twice' : `${failed.length} times`}.`);
  }
  if (f.row.moment === 'idea') {
    const what = f.answers.find((a) => a.card === 'idea.what');
    const often = f.answers.find((a) => a.card === 'idea.often');
    if (what) parts.push(`It would let you: ${what.typed ?? what.label.toLowerCase()}.`);
    if (often) parts.push(`How often: ${often.label.toLowerCase()}.`);
  }
  const tried = f.repairs.filter((r) => r.outcome !== 'running').map((r) => HELP_REPAIR_LABELS[r.repair].toLowerCase());
  if (tried.length > 0) parts.push(`Help tried: ${tried.join(', ')}.`);
  if (f.row.words?.trim()) parts.push(`In your words: “${f.row.words.trim().slice(0, 300)}”`);
  const voice = f.attachments.find((a) => a.kind === 'voice' && a.transcript);
  if (voice?.transcript) parts.push(`Your voice note: “${voice.transcript.slice(0, 300)}”`);
  return parts.length > 0 ? parts.join(' ') : HELP_RECEIPT_NOTHING_TO_REFLECT;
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
        if (serverDown || kind === 'most_broken') return no('Server logs: will be added when Halley is back', null);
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
        return wentDarkAt(f) || f.answers.some((a) => a.card === 'dark_when') ? ok() : no('When it stopped working', 'dark_when');
      case 'last_good':
        return requests(f).some((r) => r.outcome === 'ok') || f.lastGoodAt ? ok() : no('Nothing worked in the last few minutes on this device', null);
      case 'how_often':
        return f.answers.some((a) => a.card === 'idea.often') ? ok() : no('How often it would help', 'idea.often');
    }
  };
  const items: HelpCompletenessItem[] = ITEMS_FOR[kind].map((id) => {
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

export function wentDarkAt(f: CaseFile): number | null {
  const off = f.events.find((e) => (e.kind === 'network' && !e.online) || (e.kind === 'live_connection' && e.state === 'drop') || (e.kind === 'request' && (e.outcome === 'network_error' || e.outcome === 'hanging')));
  return off?.t ?? null;
}

// ---------------------------------------------------------------------------------------------
// The hypothesis and the developer brief
// ---------------------------------------------------------------------------------------------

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
  const errLines = serverErrorLines(f);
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
  const err = [...f.events].reverse().find((e): e is Extract<HelpEvent, { kind: 'error' }> => e.kind === 'error');
  if (err) {
    const frame = err.frames.map(exportableFrame).find((x) => x) ?? null;
    return {
      text: `app error ${err.name}${frame?.fn ? ` in ${frame.fn}` : ''}`,
      confidence: raise(frame ? 'likely' : 'possible'),
      component: 'web',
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
  const workaround = Boolean(f.row.workaround);
  if (f.row.moment === 'most_broken') return { level: 'critical', words: 'Blocks: everyone using Halley while it lasted.' };
  if (f.row.moment === 'broken' && fixedByRepair) return { level: 'low', words: `Blocks nothing now: a repair fixed it. Workaround given: ${workaround ? 'yes' : 'no'}.` };
  if (f.row.moment === 'broken') return { level: workaround ? 'medium' : 'high', words: `Blocks: ${blocks}. Workaround given: ${workaround ? 'yes' : 'no'}.` };
  return { level: 'low', words: f.row.moment === 'idea' ? 'An idea: nothing is blocked.' : `Slows down: ${blocks}.` };
}

/** "Since last good": when this step last worked for anyone (from the server's access lines). */
export function sinceLastGoodLine(f: CaseFile): string | null {
  return f.lastGoodAt ? `This step last worked for anyone at ${f.lastGoodAt}.` : null;
}

export function buildBrief(f: CaseFile, opts: { summary?: string | null; sameCauseTraces?: number; writtenAfterRecovery?: boolean } = {}): HelpBrief {
  const h = hypothesis(f, opts);
  const fp = f.row.moment === 'broken' || f.row.moment === 'most_broken' ? fingerprintOf(f) : null;
  const step = failingStep(f);
  const failed = failedRequest(f);
  const goalT = goalTitle(f);
  const facts: HelpBriefFact[] = [];
  requests(f)
    .filter((r) => r.outcome !== 'ok')
    .slice(-5)
    .forEach((r) => facts.push({ text: `${r.method} ${r.route} → ${r.status ?? r.outcome}${r.ms !== undefined ? ` in ${Math.round(r.ms)} ms` : ''} (request ${r.requestId})`, seen: 'live', ref: `evidence.requests[${requests(f).indexOf(r)}]` }));
  (f.server?.lines ?? [])
    .filter((l) => l.level === 'error' || l.level === 'warn')
    .slice(0, 5)
    .forEach((l) => facts.push({ text: `${l.component} ${l.level} ${l.code ?? ''}${l.requestId ? ` for ${l.requestId}` : ''}`.trim(), seen: 'afterwards', ref: `evidence.serverLines[${f.server!.lines.indexOf(l)}]` }));
  (f.server?.crashNotes ?? []).slice(0, 2).forEach((n, i) => facts.push({ text: `${n.component} exited (${n.exitCode ?? n.signal ?? '?'}${n.oom ? ', out of memory' : ''})`, seen: 'afterwards', ref: `evidence.crashNotes[${i}]` }));
  const questions: string[] = [];
  for (const item of completeness(f).items) if (!item.ok && item.required) questions.push(`${item.label}: ${item.why}`);
  if (f.clarify && f.clarify.standing.length > 1) questions.push(`Help could not tell apart: ${f.clarify.standing.join(', ')}.`);
  if (failed && !f.server?.lines.length) questions.push('Did the request reach Halley at all?');
  const triage = `Likely cause (${HELP_CONFIDENCE_WORDS[h.confidence]}): ${h.text} · Evidence: ${h.refs[0] ?? 'the step strip'} · Reproduced: not attempted`;
  return {
    code: f.row.code as HelpBrief['code'],
    moment: f.row.moment,
    triage,
    goal: { text: f.goalState?.words ?? f.goal?.words ?? goalT ?? 'Not known', confidence: f.goalState?.confidence === 'confirmed' || f.goal?.confirmed ? 'confirmed' : f.goalState || f.goal ? 'guessed' : 'unknown' },
    whatHappened: failed
      ? `${failed.method} ${failed.route} → ${failed.status ?? failed.outcome}${step ? ` during ${step}` : ''}.`
      : f.frozen
        ? `${f.frozen.trigger.kind}${step ? ` during ${step}` : ''}.`
        : (helpSituationTitle(f.row.situation) ?? 'Something went wrong.'),
    expected: step ? `${step} completes.` : f.row.moment === 'idea' ? 'Something Halley could do.' : 'The step completes without trouble.',
    steps: plainSteps(f, 15),
    evidence: facts,
    alreadyTried: f.repairs.filter((r) => r.outcome !== 'running').map((r) => repairLine(r)),
    component: h.component,
    likelyCause: { text: h.text, confidence: h.confidence, refs: h.refs, codeArea: h.codeArea },
    questions,
    personThinks: f.clarify?.personThinks ?? null,
    confirmedBy: f.row.confirmed_at ? 'reporter' : 'agent',
    wouldProve: h.wouldProve,
    severity: severityOf(f),
    sinceLastGood: sinceLastGoodLine(f),
    summary: opts.summary ?? null,
    writtenAfterRecovery: opts.writtenAfterRecovery ?? false,
    fingerprint: fp ? { v: fp.v, hash: fp.hash } : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Outward: the issue, +1 comments and the JSON bundle (everything through the gate)
// ---------------------------------------------------------------------------------------------

export interface IssueContext {
  /** "Person #7 (volunteer, iPad)". */
  reporter: string;
  people: number;
  times: number;
  firstAt: string | null;
  lastAt: string | null;
  fingerprint: Fingerprint;
  labels: string[];
  similar: Array<{ number: number; state: string; fixCommit: string | null }>;
  versions: Record<string, string | null>;
  summary: string | null;
  sameCauseTraces: number;
  groupedByRootCause: boolean;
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
    `- Window: \`${gate.v('iso', o.from)}\` to \`${o.to ? gate.v('iso', o.to) : 'not known'}\` (from the earliest queued case's device time, corrected by its clock offset, and the restart counter)`,
    `- Reports folded in so far: ${o.cases} from ${o.people} ${o.people === 1 ? 'person' : 'people'}`,
    `- Restarts in the window: ${Object.entries(o.restarts).map(([k, v]) => `${gate.v('label', k)} ${v}`).join(', ') || 'none recorded'}`,
    `- **Server snapshot taken after recovery** (at \`${gate.v('iso', o.takenAt)}\`, covering the window): ${o.lines} log lines${o.partial ? ' (partial)' : ''}, error codes ${o.errorCodes.map((c) => `\`${gate.maybe('code', c) ?? 'held back'}\``).join(', ') || '_none_'}, crash notes ${o.crashNotes}`,
    `- Outbox history: ${o.outbox.map((x) => `${gate.v('label', x.kind)} ${gate.v('label', x.state)} after ${x.attempts} ${x.attempts === 1 ? 'try' : 'tries'}${x.reason ? ` (\`${gate.maybe('label', x.reason) ?? 'reason held back'}\`)` : ''}`).join('; ') || '_nothing waited_'}`,
  ];
}

export function momentLabel(m: HelpCaseRecord['moment']): string {
  return m === 'most_broken' ? 'most-broken' : m;
}

export function areaOf(f: CaseFile): string {
  const s = f.row.situation ?? 'general';
  if (s !== 'general') return HELP_ISSUE_AREAS[s] ?? 'app';
  const r = caseRoute(f) ?? '';
  if (r.includes('/publish')) return 'publish';
  if (r.includes('/uploads')) return 'uploads';
  if (r.startsWith('/p/')) return 'preview';
  if (r.includes('/sessions')) return 'editor';
  return 'app';
}

export function issueTitle(f: CaseFile, gate: ExportGate, times: number): string {
  const base = gate.v('fixed', HELP_ISSUE_TITLES[f.row.situation ?? 'general'] ?? HELP_ISSUE_TITLES.general!, 'title');
  const step = gate.maybe('label', failingStep(f) ?? '');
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
  const window = p.since ? ` from ${gate.maybe('iso', p.since.replace(/\.\d{3}Z$/, 'Z')) ?? '?'}${p.until ? ` to ${gate.maybe('iso', p.until.replace(/\.\d{3}Z$/, 'Z')) ?? '?'}` : ''}` : '';
  return `> **Practice:** This was a practice run of "${label}", switched on by an admin${window}. Nothing was really down.`;
}

export function issueLabels(f: CaseFile, flags: { offlineCaptured: boolean; serverDown: boolean; replayAttached: boolean; writtenAfterRecovery: boolean }): string[] {
  const sev = severityOf(f).level;
  return [
    'help',
    `help:${momentLabel(f.row.moment)}`,
    `area:${areaOf(f)}`,
    `severity:${sev}`,
    ...(flags.offlineCaptured ? ['help:offline-captured'] : []),
    ...(flags.serverDown ? ['help:server-down'] : []),
    ...(flags.replayAttached ? ['help:replay-attached'] : []),
    ...(flags.writtenAfterRecovery ? ['brief:written-after-recovery'] : []),
    ...(f.row.practice_json ? ['help:practice'] : []),
  ];
}

export function caseFlags(f: CaseFile, writtenAfterRecovery: boolean) {
  const frozenAt = f.frozen?.createdAt ?? null;
  const filedAt = Date.parse(f.row.created_at);
  return {
    // Kept on the device while Halley was out of reach, sent later
    offlineCaptured: Boolean(frozenAt && filedAt - frozenAt > 2 * 60_000) || f.events.some((e) => e.kind === 'network' && !e.online),
    serverDown: f.row.moment === 'most_broken' || (f.lights?.lights.some((l) => l.lens === 'server' && (l.state === 'down' || l.state === 'no_answer')) ?? false),
    replayAttached: Boolean(f.replay && (f.replay.a > 0 || f.replay.b > 0)),
    writtenAfterRecovery,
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
  for (const l of f.server?.lines ?? []) {
    const ex = toExportableLogLine(l);
    out.push(ex.code ?? '', ex.errName ?? '', ex.errCode ?? '', ex.requestId ?? '', ex.runId ?? '');
    for (const fr of ex.frames ?? []) out.push(fr.file, fr.fn ?? '');
  }
  return out.filter(Boolean);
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
    .map(clean)
    .filter((e): e is NonNullable<typeof e> => e !== null)
    .slice(-200);
  const reqs = events.filter((e) => e.kind === 'request');
  const lines = (f.server?.lines ?? []).slice(0, 150).map((l) => clean(toExportableLogLine(l))).filter((x) => x !== null);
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
      partial: (f.server?.partial ?? []).map((p) => ({ component: p.component, reason: p.reason, dropped: p.dropped ?? null })),
      requests: reqs,
      events,
      serverLines: lines,
      crashNotes,
      restarts: f.server ? Object.fromEntries(Object.entries(f.server.restarts).map(([k, r]) => [k, { starts: r.starts, restartsInWindow: r.restartsInWindow }])) : {},
      sinceLastGood: f.lastGoodAt,
    },
    device: dev ? { os: dev.os, browser: dev.browser, browserMajor: dev.browserMajor ?? null, deviceClass: dev.deviceClass, appBuild: dev.appBuild ?? null, swVersion: dev.swVersion ?? null, standalone: dev.standalone } : null,
    alreadyTried: f.repairs.map((r) => ({ repair: r.repair, outcome: r.outcome, before: r.before, after: r.after, note: r.note })),
    clarify: f.clarify ? { standing: f.clarify.standing } : null,
    hypothesis: { component: h.component, confidence: h.confidence, codeArea: h.codeArea, refs: h.refs },
    completeness: completeness(f).items.map((i) => ({ id: i.id, ok: i.ok, required: i.required })),
    versions: ctx.versions,
    replay: { strip: true, rebuilt: f.replay?.b ?? 0, masked: f.replay?.a ?? 0, inHalley: replayLink(f.row.code) },
    reproduction,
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
  for (const e of events) {
    if (e.kind === 'screen') {
      const route = gate.maybe('route', String(e.route));
      if (!route || `${e.screen}${route}` === lastScreen) continue;
      lastScreen = `${e.screen}${route}`;
      steps.push({ do: 'open', screen: String(e.screen), route });
    } else if (e.kind === 'tap' && e.label) {
      const label = gate.maybe('label', String(e.label));
      if (label) steps.push({ do: 'tap', label, ...(e.disabled ? { disabled: true } : {}) });
    } else if (e.kind === 'intent') {
      const action = gate.maybe('label', String(e.action));
      if (!action) continue;
      if (TYPED_ACTIONS.has(action)) steps.push({ do: 'type', text: `<typed text ${++typedN}>` });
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
  const out = { command: `pnpm repro --case ${f.row.code}`, steps: leading.slice(-80), failing: expect };
  try {
    gate.seal({ body: JSON.stringify(out) });
    return out;
  } catch (err) {
    if (!(err instanceof GateRefusal)) throw err;
    return { command: out.command, steps: [], failing: null, heldBack: `The export gate held back the reproduction: ${err.why}` };
  }
}

type ExportableHelpEventLike = Record<string, unknown> & { kind: string };

function table(rows: Array<Record<string, unknown>>, cols: string[]): string {
  if (rows.length === 0) return '_none_';
  const esc = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/\|/g, '/');
  return [`| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${cols.map((c) => esc(r[c])).join(' | ')} |`)].join('\n');
}

/** The GitHub issue: the developer brief through the export gate, plus everything a coding agent needs. */
export function composeIssue(f: CaseFile, gate: ExportGate, ctx: IssueContext): { title: string; body: string; labels: string[]; bundle: Record<string, unknown> } {
  const brief = buildBrief(f, { summary: ctx.summary, sameCauseTraces: ctx.sameCauseTraces });
  const h = hypothesis(f, { sameCauseTraces: ctx.sameCauseTraces });
  const bundle = composeBundle(f, gate, ctx);
  const ev = bundle.evidence as { requests: Array<Record<string, unknown>>; serverLines: Array<Record<string, unknown>>; crashNotes: Array<Record<string, unknown>> };
  const code = f.row.code;
  const fp = ctx.fingerprint;
  const step = gate.maybe('label', failingStep(f) ?? '');
  const route = gate.maybe('route', caseRoute(f) ?? '');
  const goal = f.goalState && isHelpGoalId(f.goalState.goalId) ? gate.v('fixed', HELP_GOALS[f.goalState.goalId].title) : null;
  const failed = failedRequest(f);
  const hypText = hypothesisOutward(h, gate);
  const codeArea = h.codeArea ? gate.maybe('version', h.codeArea) : null;
  const facts = brief.evidence
    .map((fact) => {
      const req = requests(f).find((r) => fact.text.includes(r.requestId));
      if (req) return `- (seen live) ${req.method} \`${gate.maybe('route', req.route)}\` → ${req.status ?? req.outcome} [\`${gate.maybe('id', req.requestId)}\`] → \`${fact.ref}\``;
      return fact.ref ? `- (filled in afterwards) server evidence → \`${fact.ref}\`` : null;
    })
    .filter(Boolean);
  const tried = f.repairs
    .filter((r) => r.outcome !== 'running')
    .map((r) => `- ${repairLine(r)}${r.before ? ` Before: ${r.before.state} \`${gate.maybe('label', r.before.code) ?? '?'}\` ${Math.round(r.before.ms)} ms.` : ''}${r.after ? ` After: ${r.after.state} \`${gate.maybe('label', r.after.code) ?? '?'}\` ${Math.round(r.after.ms)} ms.` : ''}${r.reportQuietly ? ' (it worked; reported quietly)' : ''}`);
  const questions = completeness(f)
    .items.filter((i) => !i.ok)
    .map((i) => `- ${i.label}: ${i.why}`);
  if (f.clarify && f.clarify.standing.length > 1) questions.push(`- Help could not tell apart: ${f.clarify.standing.map((s) => `\`${gate.maybe('label', s) ?? '?'}\``).join(', ')}`);
  const versions = Object.entries(ctx.versions)
    .map(([k, v]) => `- ${k}: ${v ? `\`${gate.maybe('version', v) ?? 'held back'}\`` : 'unknown'}`)
    .join('\n');
  const similar = ctx.similar.map((s) => `- #${s.number} (${s.state}${s.fixCommit ? `, fixed in \`${gate.maybe('version', s.fixCommit.slice(0, 12))}\`` : ''})`).join('\n') || '_none found_';
  const summary = ctx.summary ? gate.summary(ctx.summary) : null;
  const bundleJson = JSON.stringify(bundle, null, 1);
  const paste = [
    `You are fixing a bug in Halley (this repository), reported by a person through Halley Help.`,
    `Case ${code} · fingerprint ${fp.hash} (v${fp.v}) · ${brief.triage}`,
    `Failing step: ${step ?? 'unknown'} on ${route ?? 'an unknown route'}${failed ? `; ${failed.method} ${gate.maybe('route', failed.route)} answered ${failed.status ?? failed.outcome}` : ''}.`,
    `Suspected component: ${h.component}${codeArea ? `; start at ${codeArea}` : ''}.`,
    `Evidence is in the JSON bundle below (schemaVersion ${HELP_EVENT_SCHEMA_VERSION}); evidence links name its fields.`,
    `Reproduce: pnpm repro --case ${code}  (the reproduction script comes from the case's replay).`,
    `What would prove it: ${hypothesisProof(h, gate)}`,
    `Write a failing test first, then fix. Reference "Fixes #<this issue>" in the pull request.`,
  ].join('\n');
  const practice = practiceLine(f, gate);
  const body = [
    `<!-- halley-help case=${code} fingerprint=${fp.hash} v=${fp.v} -->`,
    ...(practice ? [practice, ''] : []),
    `**Triage:** Likely cause (${HELP_CONFIDENCE_WORDS[h.confidence]}): ${hypText} · Evidence: \`${h.refs[0] ?? 'stepStrip'}\` · Reproduced: not attempted (Halley Help does not reproduce problems itself yet)`,
    '',
    `**Reporter:** ${ctx.reporter} · Full story in Halley: case \`${code}\``,
    `**Seen:** ${ctx.people} ${ctx.people === 1 ? 'person' : 'people'}, ${ctx.times} ${ctx.times === 1 ? 'time' : 'times'}${ctx.firstAt ? `, first ${ctx.firstAt}` : ''}${ctx.lastAt ? `, last ${ctx.lastAt}` : ''}`,
    `**Fingerprint:** \`${fp.hash}\` (v${fp.v}) · code \`${gate.maybe('code', fp.parts.code) ?? 'held back'}\` · route \`${gate.maybe('route', fp.parts.route) ?? '-'}\` · step \`${gate.maybe('label', fp.parts.step) ?? '-'}\` · frames ${fp.parts.frames.map((x) => `\`${x}\``).join(', ') || '-'}${ctx.groupedByRootCause ? ' · grouped by root cause' : ''}`,
    '',
    '### Goal',
    `${goal ?? 'Not known'} · goal confidence: ${brief.goal.confidence === 'confirmed' ? 'confirmed by the reporter' : brief.goal.confidence === 'guessed' ? 'guessed by Help' : 'unknown'}`,
    '### What happened',
    failed ? `${failed.method} \`${gate.maybe('route', failed.route)}\` answered ${failed.status ?? failed.outcome}${failed.ms !== undefined ? ` after ${Math.round(failed.ms)} ms` : ''}${step ? ` during \`${step}\`` : ''}.` : f.frozen ? `Trigger \`${f.frozen.trigger.kind}\`${step ? ` during \`${step}\`` : ''}.` : `${gate.v('fixed', HELP_ISSUE_TITLES[f.row.situation ?? 'general'] ?? 'Problem')}.`,
    '### Expected',
    step ? `\`${step}\` completes.` : f.row.moment === 'idea' ? 'See the idea below.' : 'The step completes without trouble.',
    '### Steps (masked step strip)',
    stepStrip(f, gate).map((s, i) => `${i + 1}. ${s}`).join('\n') || '_none recorded_',
    '### Replay',
    `The full replay stays in Halley: the steps, ${f.replay?.b ? `${f.replay.b} rebuilt ${f.replay.b === 1 ? 'screen' : 'screens'}` : 'no rebuilt screens'}, ${f.replay?.a ? `${f.replay.a} masked ${f.replay.a === 1 ? 'frame' : 'frames'}` : 'no masked recording'} and the server's lines on one scrubber.`,
    `Admins open it in Halley at ${replayLink(code)} (only the reporter, the office and admins can see it there).`,
    '### Evidence',
    `- Request ids: ${ev.requests.slice(-8).map((r) => `\`${r.requestId as string}\``).join(', ') || '_none_'} → \`evidence.requests\``,
    `- Server lines (${f.server?.matchedBy ?? 'not collected'}${f.server?.partial.length ? ', partial' : ''}): ${ev.serverLines.length} → \`evidence.serverLines\``,
    '',
    table(ev.serverLines.slice(0, 25), ['ts', 'component', 'level', 'code', 'requestId', 'status', 'durations']),
    '',
    `- Crash notes: ${ev.crashNotes.length ? ev.crashNotes.map((n, i) => `${String(n.component)} exit ${String(n.exitCode ?? n.signal)}${n.oom ? ' (oom)' : ''} → \`evidence.crashNotes[${i}]\``).join('; ') : '_none_'}`,
    `- Since last good: ${f.lastGoodAt ? `this step last worked for anyone at ${f.lastGoodAt}` : 'not known'}`,
    `- Device notes: ${gate.v('fixed', deviceStorageLine(parseJson<HelpRecorderStatus | null>(f.row.recorder_json, null)) ?? 'kept as usual')}`,
    ...facts,
    ...(ctx.outage ? outageLines(ctx.outage, gate) : []),
    '### Stitched trace (device and server, by request id)',
    stitchedTrace(f, gate).join('\n') || '_nothing to stitch_',
    '### Already tried',
    tried.join('\n') || '_nothing_',
    '### Suspected component',
    `\`${h.component}\``,
    `### Likely cause (${HELP_CONFIDENCE_WORDS[h.confidence]})`,
    `${hypText} · log lines: ${h.refs.map((r) => `\`${r}\``).join(', ') || '-'} · code area: ${codeArea ? `\`${codeArea}\`` : 'not known'}`,
    '### Questions Help could not answer',
    questions.join('\n') || '_none_',
    '### What the person thinks happened',
    f.clarify ? `Summarised as Help's hypotheses: ${f.clarify.standing.map((s) => `\`${gate.maybe('label', s) ?? '?'}\``).join(', ') || '-'} (their words stay in Halley)` : '_not asked_',
    '### Brief',
    `${brief.confirmedBy === 'reporter' ? 'Confirmed by the reporter' : 'Agent-written, not confirmed'}${ctx.labels.includes('brief:written-after-recovery') ? ' · written after recovery' : ''}`,
    '### What would prove it',
    hypothesisProof(h, gate),
    '### Severity',
    brief.severity.words.replace(/Blocks: .*?\./, goal ? `Blocks: ${goal}.` : 'Blocks: the step above.'),
    '### Versions',
    versions,
    '### Similar past issues',
    similar,
    '### Suggested code area',
    codeArea ? `\`${codeArea}\`` : '_not known yet_',
    ...(summary ? ['### Agent’s technical summary', summary] : []),
    '### Paste this to your coding agent',
    '```text',
    paste,
    '```',
    '### Reproduce',
    `\`pnpm repro --case ${code}\` finds this issue's JSON bundle (with \`GITHUB_TOKEN\`, or \`--bundle case-${code}.json\`), writes \`repro/out/case-${code}.mjs\` (a Playwright script built from the replay's steps; typed text is replaced by placeholders) and runs it against your own Halley (\`--base <address>\` or \`HALLEY_REPRO_BASE\`; \`--email\` signs in with dev login; \`--session <draft id>\` for draft screens).`,
    `After the fix: \`pnpm repro --case ${code} --report\` comments \`/replay passes\` here, and Halley shows "Replay now passes ✓" before the "fixed" message is approved.`,
    '### JSON bundle',
    `<details><summary>case-${code}.json (schemaVersion ${HELP_EVENT_SCHEMA_VERSION})</summary>`,
    '',
    '```json',
    bundleJson.length > 40_000 ? JSON.stringify({ ...bundle, evidence: { ...(bundle.evidence as object), events: '(trimmed: open the case in Halley)' } }) : bundleJson,
    '```',
    '</details>',
    '',
    '---',
    'Was this brief useful? Add the label `brief:useful` 👍 or `brief:not-useful` 👎. Comment `/ask <question>` to ask the reporter one question (`/ask via contact …` to go through the office); `/fixed-message ok` approves the "fixed" message.',
  ].join('\n');
  const title = issueTitle(f, gate, ctx.times);
  const sealed = gate.seal({ title, body, labels: ctx.labels });
  const replay = bundle.replay as Record<string, unknown> | undefined;
  return {
    title: sealed.title,
    body: withFullReplayLink(sealed.body, code, ctx.appUrl),
    labels: sealed.labels,
    bundle: replay ? { ...bundle, replay: { ...replay, inHalley: replayUrl(code, ctx.appUrl) } } : bundle,
  };
}

/** Device requests (on the server's clock) and the server's lines, by time, exportable fields only. */
export function stitchedTrace(f: CaseFile, gate: ExportGate, max = 30): string[] {
  const rows: Array<{ at: number; text: string }> = [];
  for (const r of requests(f)) {
    if (r.outcome === 'ok' && !/^(POST|PUT|PATCH|DELETE)$/.test(r.method)) continue;
    const at = r.serverTime ?? r.t + (r.clockOffsetMs ?? 0);
    rows.push({ at, text: `device ${r.method} \`${gate.maybe('route', r.route) ?? '?'}\` → ${r.status ?? r.outcome}${r.ms !== undefined ? ` (${Math.round(r.ms)} ms)` : ''} [\`${gate.maybe('id', r.requestId) ?? '?'}\`]` });
  }
  for (const l of f.server?.lines ?? []) {
    const ex = toExportableLogLine(l);
    rows.push({ at: Date.parse(ex.ts), text: `${ex.component} ${ex.level}${ex.code ? ` \`${gate.maybe('code', ex.code) ?? 'held'}\`` : ''}${ex.status ? ` ${ex.status}` : ''}${ex.requestId ? ` [\`${gate.maybe('id', ex.requestId) ?? '?'}\`]` : ''}${ex.durations ? ` ${Object.entries(ex.durations).map(([k, v]) => `${k}=${v}`).join(' ')}` : ''}` });
  }
  return rows
    .sort((a, b) => a.at - b.at)
    .slice(-max)
    .map((r) => `- ${new Date(r.at).toISOString().slice(11, 23)} ${r.text}`);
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
  ctx: { reporter: string; people: number; times: number; firstAt: string | null; lastAt: string | null; seen: SeenEvidence; previous: { text: string; confidence: HelpConfidence } | null; sameCauseTraces: number; groupedByRootCause: boolean; quiet: boolean },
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
    `**+1** · ${ctx.reporter} · case \`${f.row.code}\`${ctx.groupedByRootCause ? ' · grouped by root cause' : ''}`,
    `**Seen:** ${ctx.people} ${ctx.people === 1 ? 'person' : 'people'}, ${ctx.times} times${ctx.firstAt ? `, first ${ctx.firstAt}` : ''}${ctx.lastAt ? `, last ${ctx.lastAt}` : ''}`,
    ...(changed ? [`**Confidence ${confidenceRank(h.confidence) > confidenceRank(ctx.previous!.confidence) ? 'raised' : 'changed'}:** ${HELP_CONFIDENCE_WORDS[ctx.previous!.confidence]} → ${HELP_CONFIDENCE_WORDS[h.confidence]}: ${hText} (${ctx.sameCauseTraces} traces share it)`] : []),
    lines.length > 0 ? `New evidence:\n${lines.join('\n')}` : 'No new evidence: the same as before.',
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

/** The person's device as said in a pseudonym: "iPad", "iPhone", "Windows PC". */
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
  for (const a of f.answers) if (a.typed) out.push(a.typed);
  for (const e of f.events) {
    const inside = (e as { inside?: Record<string, string | undefined> }).inside;
    if (inside) for (const v of Object.values(inside)) if (v) out.push(v);
  }
  if (f.clarify?.personThinks) out.push(f.clarify.personThinks);
  for (const a of f.attachments) if (a.transcript) out.push(a.transcript);
  out.push(...f.notes);
  for (const l of f.server?.lines ?? []) {
    const msg = l.raw.msg;
    if (typeof msg === 'string') out.push(msg);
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
