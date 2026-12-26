/**
 * One case file, rendered for the developer: the brief (`buildBrief`) for the case page, and the
 * GitHub issue (`composeIssue`) with its JSON bundle (`composeBundle`, read by `pnpm repro` and the
 * replay). The issue is built from Halley's own wording, codes, routes and timings; the finished
 * text is scrubbed of names, emails and the person's typed words (`scrub.ts`).
 */
import {
  buildHelpReplay,
  clockOffset,
  storyboard,
  HELP_CONFIDENCE_WORDS,
  HELP_EVENT_SCHEMA_VERSION,
  HELP_ISSUE_AREAS,
  HELP_ISSUE_TITLES,
  HELP_ISSUE_TITLE_ONE_REQUEST,
  deviceStorageLine,
  helpSituationTitle,
  isHelpOwnEvent,
  isRoutineRequest,
  repairLine,
  isMediumEvent,
  stepStripLine,
  toExportableEvent,
  type FrozenCase,
  type HelpAnswer,
  type HelpBrief,
  type HelpBriefFact,
  type HelpConfidence,
  type HelpEvent,
  type HelpRecorderStatus,
  type HelpRepairRecord,
  type HelpStackFrame,
} from '@halley/shared';
import { toExportableCrashNote, toExportableLogLine, type CollectedEvidence, type EvidenceLine, type ExportableLogLine } from './evidence.js';
import { caseFingerprint, isMinifiedFile, stableFile, type Fingerprint } from './fingerprint.js';
import { exportableFrame } from './scrub.js';
import { parseJson, type HelpCaseRecord } from './store.js';

/** Everything Help knows about one case, read from its row and its folder. */
export interface CaseFile {
  row: HelpCaseRecord;
  events: HelpEvent[];
  frozen: FrozenCase | null;
  server: CollectedEvidence | null;
  answers: HelpAnswer[];
  repairs: HelpRepairRecord[];
  /** The person (inside only) and how Halley knows them. */
  person: { name: string; email: string } | null;
  role: 'contributor' | 'editor' | 'admin' | null;
  /** Halley's running build (`HALLEY_BUILD_SHA`), or null. */
  buildSha: string | null;
  /** The model route the assistant runs on (`provider/model`). */
  modelRoute: string;
  /** "Since last good": when this step last worked for anyone, ISO, or null. */
  lastGoodAt: string | null;
  /** The replay's medium layers kept in Halley (B rebuilt screens, A masked frames), when any. */
  replay?: { b: number; a: number } | null;
}

const device = (f: CaseFile) => [...f.events].reverse().find((e): e is Extract<HelpEvent, { kind: 'device' }> => e.kind === 'device') ?? null;
const requests = (f: CaseFile) => f.events.filter((e): e is Extract<HelpEvent, { kind: 'request' }> => e.kind === 'request');
/** The request that failed (never one of Help's own calls). A refused AI key fails no request. */
const failedRequest = (f: CaseFile) => aiKeyLine(f) ? null : [...requests(f)].reverse().find((e) => e.outcome !== 'ok' && e.outcome !== 'aborted' && !isHelpOwnEvent(e)) ?? null;

/** The failing request's id (never one of Help's own calls), or null. */
export function failedRequestId(f: CaseFile): string | null {
  return failedRequest(f)?.requestId ?? null;
}

/** True when the server has a line for this request id (exact match, never a substring). */
function hasServerLine(f: CaseFile, requestId: string): boolean {
  return (f.server?.lines ?? []).some((l) => l.requestId === requestId);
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
 * Why there is nothing to replay: a failure from in front of Halley (no server line for it), a stuck
 * case, or nothing failed. Null for a case a replay can reproduce.
 */
export function noCheckWords(f: CaseFile): string | null {
  if (aiKeyLine(f)) return AI_KEY_NO_CHECK;
  const failed = failedRequest(f);
  const inFront = Boolean(failed && ((failed.status ?? 0) >= 500 || failed.outcome !== 'http_error') && !hasServerLine(f, failed.requestId)) && serverErrorLines(f).length === 0;
  if (inFront) return 'no replay check (in front of Halley)';
  if (f.row.moment === 'stuck') return 'no replay check (nothing broke)';
  // Nothing failed on this device; with no device at all (an email, a case filed for someone) say so
  if ((f.row.moment === 'most_broken' || f.row.moment === 'broken') && nothingFailed(f)) return noDeviceOf(f.row) ? NO_DEVICE_NO_CHECK : NOTHING_FAILED_NO_CHECK;
  return null;
}

/** No failed request, no screen that stopped, no device error and no server error: nothing to replay. */
export function nothingFailed(f: CaseFile): boolean {
  return !aiKeyLine(f) && !failedRequest(f) && !f.frozen && serverErrorLines(f).length === 0 && !f.events.some((e) => e.kind === 'error' || (e.kind === 'assistant_run' && e.phase === 'end' && e.outcome === 'error'));
}

/** The AI service refused Halley's key: a setting, not code. */
export const AI_KEY_NO_CHECK = "no replay check (the AI service refused Halley's key)";
/** A broken case where nothing failed on the device: nothing to replay. */
export const NOTHING_FAILED_NO_CHECK = 'no replay check (nothing failed on this device)';
/** The same for a case with no device (an email, or filed for someone). */
export const NO_DEVICE_NO_CHECK = 'no replay check (no device came with it)';

/** Why a failed request has no server line: nothing answered, or something in front of Halley did. */
export function noServerLineWhy(r: { status?: number }): string {
  return r.status === undefined || r.status === 0 ? 'no answer (nothing reached Halley, or it never answered)' : 'the answer came from in front of Halley, or Halley never logged it';
}

/** The step to name in a title and in "Expected": not on a broken case where nothing failed. */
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

/** A crash or a restart that takes the blame before anything else. */
const memoryCrash = (f: CaseFile) => (f.server?.crashNotes ?? []).find((n) => n.oom || n.exitCode === 137 || n.signal === 'SIGKILL');
const restartIsTheCause = (f: CaseFile) => f.row.moment === 'most_broken' && (f.server?.restarts['control-plane']?.restartsInWindow ?? 0) > 0;

/** Lines about an assistant turn that failed for a reason other than the key. */
const OTHER_AI_FAILURE = /^(ASSISTANT_RUN_FAILED|AI_REQUEST_FAILED)$/;

/**
 * The line that says the AI service refused Halley's key, when that is why the assistant's last turn
 * failed: not an older refusal, and nothing else went wrong after it. Older evidence has only Help's
 * own call to the same service to show for it. Every part of the brief asks this one function.
 */
export function aiKeyLine(f: CaseFile): EvidenceLine | null {
  if (!failingStep(f)?.startsWith('assistant.') || memoryCrash(f) || restartIsTheCause(f)) return null;
  const lines = f.server?.lines ?? [];
  const sameService = f.modelRoute?.startsWith('anthropic/') && !lines.some((l) => l.code && OTHER_AI_FAILURE.test(l.code));
  const isKey = (l: EvidenceLine) =>
    l.code === 'AI_KEY_REJECTED' || (l.code === 'HELP_AGENT_AI_FAILED' && sameService && l.raw?.status === 401 && l.raw.provider === 'anthropic');
  const at = lines.findLastIndex(isKey);
  if (at < 0) return null;
  const line = lines[at]!;
  const asked = f.events.findLast((e) => e.kind === 'intent' && /^assistant\.(send|continue)$/.test(e.action));
  if (asked && Date.parse(line.ts) < asked.t + clockOffset(f.events).offsetMs - 1_000) return null;
  const other = lines.slice(at + 1).some((l) => l.level === 'error' || l.level === 'fatal' || (l.code && (OTHER_AI_FAILURE.test(l.code) || PLAIN_CAUSES[l.code])));
  return other ? null : line;
}

export function fingerprintOf(f: CaseFile): Fingerprint {
  const serverFrames: HelpStackFrame[] = [];
  for (const l of serverErrorLines(f)) for (const fr of toExportableLogLine(l).frames ?? []) serverFrames.push(fr);
  return caseFingerprint({
    trigger: f.frozen?.trigger ?? null,
    events: aiKeyLine(f) ? f.events.filter((e) => e.kind === 'intent') : f.events,
    serverErrorCodes: aiKeyLine(f) ? ['AI_KEY_REJECTED'] : serverErrorLines(f).flatMap((l) => (l.code ? [l.code] : [])),
    serverFrames: aiKeyLine(f) ? [] : serverFrames,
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

/** Steps as plain sentences (for the case page; inside Halley). */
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
      out.push(e.outcome === 'hanging' || e.outcome === 'timeout' ? "Halley didn't answer." : e.outcome === 'network_error' ? "The device couldn't reach Halley." : "It didn't go through.");
    } else if (e.kind === 'error') {
      // The screen showing the failure just after it is the same moment, not a later one
      const prev = out.at(-1);
      if (prev !== "It didn't go through." && prev !== "Halley didn't answer." && prev !== "The device couldn't reach Halley.") out.push('Halley stopped on the screen.');
    }
    else if (e.kind === 'live_connection' && e.state === 'drop') out.push('The connection dropped.');
    else if (e.kind === 'preview_load' && e.cause === 'unexplained') out.push('The preview reloaded by itself.');
    else if (e.kind === 'network' && !e.online) out.push('The device went offline.');
  }
  const dedup = out.filter((s, i) => s !== out[i - 1]);
  return dedup.slice(-max);
}

/**
 * The masked step strip (outward): ids, fixed labels, route templates and statuses only. The lines are
 * the replay's own (`stepStripLine` in `@halley/shared`).
 */
export function stepStrip(f: CaseFile, max = 20): string[] {
  const out: string[] = [];
  // Help's own steps (its sheet, cards, lights, polling) fold into one line; the replay in Halley has them
  let help = 0;
  let reloads = { cause: '', count: 0 };
  const flush = () => {
    if (help > 0) reloads = { cause: '', count: 0 };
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
    const line = stepStripLine(ex);
    if (!line) continue;
    flush();
    // Reloads in a row for the same reason are one step, or they would push the person's own out
    if (ex.kind === 'preview_load' && ex.cause === reloads.cause) {
      reloads.count++;
      out[out.length - 1] = `preview reloaded ${reloads.count} times: ${ex.cause}`;
      continue;
    }
    reloads = ex.kind === 'preview_load' && ex.cause !== 'open' ? { cause: ex.cause, count: 1 } : { cause: '', count: 0 };
    if (line !== out[out.length - 1]) out.push(line);
  }
  flush();
  return out.slice(-max);
}

/** Whether the case's replay draws anything: the case page's rule, for the issue too. */
export function replayDraws(f: CaseFile): boolean {
  return !noDeviceOf(f.row) && storyboard(buildHelpReplay({ code: f.row.code, events: f.events })).length > 0;
}

/** The triage's evidence when the cause names none: the step strip, or the office's account when no device came with it. */
export function evidenceFallback(row: Pick<HelpCaseRecord, 'source' | 'on_behalf_of'>): string {
  return noDeviceOf(row) ? "the office's account" : 'the step strip';
}

/** A case filed for someone or made from an email: no device of theirs was there (no trail, no device facts). */
export function noDeviceOf(row: Pick<HelpCaseRecord, 'source' | 'on_behalf_of'>): boolean {
  return row.source === 'email' || Boolean(row.on_behalf_of);
}

/** "Already tried" in words: the repair, if it ran, and how it went. */
export function triedLines(f: Pick<CaseFile, 'repairs'>): string[] {
  return f.repairs.filter((r) => r.outcome !== 'running').map((r) => repairLine(r));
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
  const crash = memoryCrash(f);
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
  // Halley not answering has its own story: Halley stopped and came back
  const allLines = f.server?.lines ?? [];
  const cpRestarts = f.server?.restarts['control-plane']?.restartsInWindow ?? 0;
  if (restartIsTheCause(f)) {
    const idx = allLines.findIndex((l) => l.code === 'CP_START');
    return {
      text: `control-plane restarted ${cpRestarts === 1 ? 'once' : `${cpRestarts} times`} in the window: Halley was not running for a while`,
      confidence: raise('likely'),
      component: 'control-plane',
      codeArea: null,
      refs: idx >= 0 ? [`evidence.serverLines[${idx}]`] : ['evidence.restarts'],
      wouldProve: "A crash note or the last lines before the restart, in the same window as the devices' failed checks.",
    };
  }
  const key = aiKeyLine(f);
  if (key) {
    return {
      text: `the AI service refused Halley's key (401)${step ? ` during ${step}` : ''}: the assistant can't answer until an admin puts in a working key`,
      confidence: raise(f.server?.matchedBy === 'ids' ? 'likely' : 'possible'),
      component: 'AI service (the key Halley uses)',
      codeArea: null,
      refs: [`evidence.serverLines[${allLines.indexOf(key) - outwardStart(f)}]`],
      wouldProve: "The assistant answering again after a new key was put in and the control plane was restarted.",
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
  // from in front of Halley (a proxy or gateway), not from the web app
  const failedFirst = failedRequest(f);
  if (failedFirst && (failedFirst.status ?? 0) >= 500 && !hasServerLine(f, failedFirst.requestId)) {
    const others = (f.server?.lines.length ?? 0) > 0 && f.server?.matchedBy === 'ids';
    return {
      text: `${failedFirst.method} ${failedFirst.route} answered ${failedFirst.status}${failedFirst.ms !== undefined ? ` in ${Math.round(failedFirst.ms)} ms` : ''} with no server line for its request id: the answer came from in front of Halley (a proxy or gateway), or Halley never logged it${cpRestarts > 0 ? '. Halley restarted in this window, which explains it' : ''}`,
      confidence: raise(others ? 'likely' : 'possible'),
      component: 'network / proxy in front of control-plane',
      codeArea: null,
      refs: ['evidence.requests'],
      wouldProve: `A proxy or gateway log for request ${failedFirst.requestId}, or a control-plane line for it (none was found).`,
    };
  }
  const run = step?.startsWith('assistant.') ? allLines.find((l) => l.code === 'ASSISTANT_RUN_FAILED') : undefined;
  if (run && !failedFirst) {
    return {
      text: `the assistant's turn failed during ${step}; the reason is in Halley's own log line`,
      confidence: raise(f.server?.matchedBy === 'ids' ? 'likely' : 'possible'),
      component: run.component,
      codeArea: 'workspace-runner/src/pi-runtime.ts',
      refs: [`evidence.serverLines[${allLines.indexOf(run)}]`],
      wouldProve: 'The `detail` of that line, or an AI_REQUEST_FAILED line of the control plane at the same moment.',
    };
  }
  const err = [...f.events].reverse().find((e): e is Extract<HelpEvent, { kind: 'error' }> => e.kind === 'error');
  const wrapper = err && failedFirst && /^(ApiError|HelpApiError|HttpError|FetchError)$/.test(err.name);
  if (err && !wrapper) {
    const frame = err.frames.map(exportableFrame).find((x) => x) ?? null;
    // Minified names (`Te`) mean nothing: name the file instead
    const where = frame ? (isMinifiedFile(frame.file) || !frame.fn ? stableFile(frame.file) : frame.fn) : null;
    // Help's own code threw: say so, so nobody hunts the host screen for it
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
    return { text: 'nothing broke; the next step was hard to find', confidence: 'guess', component: 'web', codeArea: null, refs: [], wouldProve: 'Another person stuck at the same step.' };
  }
  return { text: 'not enough evidence for a cause yet', confidence: 'guess', component: 'unknown', codeArea: null, refs: [], wouldProve: 'One server line or device error at the time of the case.' };
}

function severityOf(f: CaseFile): HelpBrief['severity'] {
  const blocks = helpSituationTitle(f.row.situation) ?? 'their work';
  const fixedByRepair = f.repairs.some((r) => r.outcome === 'fixed');
  // "Halley is down" only on evidence: a crash or a restart
  if (f.row.moment === 'most_broken' && serverDownOnEvidence(f)) return { level: 'critical', words: 'Blocks: everyone using Halley while it lasted.' };
  if (f.row.moment === 'most_broken') return { level: 'high', words: `Blocks: ${blocks}${noDeviceOf(f.row) ? " for them, by the office's account" : ' on this device'}; nothing in this case shows Halley was down.` };
  if (oneRequestFailed(f)) return { level: 'medium', words: 'One request on one device failed; Halley answered the rest.' };
  if (f.row.moment === 'broken' && fixedByRepair) return { level: 'low', words: 'Blocks nothing now: a repair fixed it.' };
  if (f.row.moment === 'broken') return { level: 'high', words: `Blocks: ${blocks}.` };
  return { level: 'low', words: f.row.moment === 'idea' ? 'An idea: nothing is blocked.' : `Slows down: ${blocks}.` };
}

/** Evidence that Halley itself was down (not one request on one phone). */
export function serverDownOnEvidence(f: CaseFile): boolean {
  if ((f.server?.crashNotes.length ?? 0) > 0) return true;
  return Object.values(f.server?.restarts ?? {}).some((r) => r.restartsInWindow > 0);
}

/** "Since last good": when this step last worked for anyone (from the server's access lines). */
export function sinceLastGoodLine(f: CaseFile): string | null {
  return f.lastGoodAt && !aiKeyLine(f) ? `${lastGoodBasis(f, (r) => r).replace(/`/g, '')} last answered without an error for anyone at ${readableIso(f.lastGoodAt)}.` : null;
}

/**
 * What "since last good" is based on: the failing request's method and route, whose last answer
 * below 400 in the access lines gave the time. Never a guess about another step.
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
  const facts: HelpBriefFact[] = [];
  // Refs point at the bundle's own arrays, found by the exact request id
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
  const triage = `Cause (${HELP_CONFIDENCE_WORDS[h.confidence]}): ${h.text} · Evidence: ${h.refs[0] ?? evidenceFallback(f.row)} · Reproduced: not attempted`;
  return {
    code: f.row.code as HelpBrief['code'],
    moment: f.row.moment,
    triage,
    whatHappened: aiKeyLine(f)
      ? `The AI service refused Halley's key${step ? ` during ${step}` : ''}.`
      : failed
      ? `${failed.method} ${failed.route} → ${failed.status ?? failed.outcome}${step ? ` during ${step}` : ''}.`
      : f.frozen
        ? `${f.frozen.trigger.kind}${step ? ` during ${step}` : ''}.`
        : (helpSituationTitle(f.row.situation) ?? "Something in Halley didn't work."),
    expected: stoppedStep(f) ? `${stoppedStep(f)} completes.` : f.row.moment === 'idea' ? 'Something Halley could do.' : null,
    steps: plainSteps(f, 15),
    evidence: facts,
    alreadyTried: triedLines(f),
    component: h.component,
    likelyCause: { text: h.text, confidence: h.confidence, refs: h.refs, codeArea: h.codeArea },
    wouldProve: h.wouldProve,
    severity: severityOf(f),
    sinceLastGood: sinceLastGoodLine(f) ?? (deviceLastGood(f) ? `The device last got an answer from Halley at ${readableIso(deviceLastGood(f)!)}.` : null),
    fingerprint: fp ? { v: fp.v, hash: fp.hash } : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Outward: the issue and the JSON bundle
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
  versions: Record<string, string | null>;
  sameCauseTraces: number;
  /** Halley's own public address (`HALLEY_PUBLIC_URL`), for the full replay link. */
  appUrl?: string | null;
}

export function momentLabel(m: HelpCaseRecord['moment']): string {
  return m === 'most_broken' ? 'most-broken' : m;
}

/** A file of Halley Help's own web code (`web/src/help/…`). */
export function isHelpFile(file: string): boolean {
  return /(^|\/)src\/help\//.test(file);
}

/** The last app error's top real frame is in Help's own code: Help, not the screen, threw. */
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

/** A server_unreachable case that turned out to be one failed request while Halley answered. */
export function oneRequestFailed(f: Pick<CaseFile, 'row'>): boolean {
  return f.row.situation === 'server_unreachable' && f.row.moment === 'broken';
}

export function issueTitle(f: CaseFile, times: number): string {
  const base = oneRequestFailed(f) ? HELP_ISSUE_TITLE_ONE_REQUEST : (HELP_ISSUE_TITLES[f.row.situation ?? 'general'] ?? HELP_ISSUE_TITLES.general!);
  const step = stoppedStep(f);
  return `[help][${momentLabel(f.row.moment)}][${areaOf(f)}] ${base}${step ? ` during ${step}` : ''}${times > 1 ? ` (x${times})` : ''}`;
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
 * off). Matched only by time, every line in the window goes in full (allowlisted fields
 * only, like any line), and each line from another session is marked `notMatchedById`.
 */
export function serverLinesOutward(f: CaseFile, max = 150): Array<ExportableLogLine & { notMatchedById?: true }> {
  let all: Array<ExportableLogLine & { notMatchedById?: true }> = (f.server?.lines ?? []).map((l) => toExportableLogLine(l));
  if (f.server?.matchedBy === 'time_window') {
    const prefixes = ownPrefixes(f);
    all = all.map((l) => (ownLine(l, prefixes) ? l : { ...l, notMatchedById: true as const }));
  }
  const from = outwardStart(f, max);
  return all.slice(from, from + max);
}

/** Where the window of server lines that leave starts. */
function outwardStart(f: CaseFile, max = 150): number {
  const all = f.server?.lines ?? [];
  if (all.length <= max) return 0;
  const failed = failedRequest(f);
  const key = aiKeyLine(f);
  const at = key ? Date.parse(key.ts) : failed ? (failed.serverTime ?? failed.t + (failed.clockOffsetMs ?? 0)) : Date.parse(all.at(-1)!.ts);
  let i = all.findIndex((l) => Date.parse(l.ts) >= at);
  if (i < 0) i = all.length - 1;
  return Math.max(0, Math.min(i - Math.floor(max * 0.7), all.length - max));
}

/** How many of the time window's lines came from other sessions (they go in full, labelled). */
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
export function composeBundle(f: CaseFile, ctx: Pick<IssueContext, 'reporter' | 'fingerprint' | 'versions'>): Record<string, unknown> {
  const events = f.events
    .filter((e) => !isMediumEvent(e))
    .map(toExportableEvent)
    .filter((e): e is NonNullable<typeof e> => e !== null)
    .map((e) => (e.kind === 'error' ? { ...e, frames: e.frames.map(exportableFrame).filter((x): x is HelpStackFrame => x !== null) } : e))
    .slice(-200);
  const reqs = events.filter((e) => e.kind === 'request');
  const lines = serverLinesOutward(f);
  const crashNotes = (f.server?.crashNotes ?? []).slice(0, 5).map((n) => toExportableCrashNote(n));
  const dev = device(f);
  const reproduction = reproductionOf(f, events);
  const h = hypothesis(f);
  return {
    schemaVersion: HELP_EVENT_SCHEMA_VERSION,
    code: f.row.code,
    fingerprint: { v: ctx.fingerprint.v, hash: ctx.fingerprint.hash, code: ctx.fingerprint.parts.code || null, frames: ctx.fingerprint.parts.frames, route: ctx.fingerprint.parts.route || null, step: ctx.fingerprint.parts.step || null },
    moment: f.row.moment,
    situation: f.row.situation,
    area: areaOf(f),
    reporter: ctx.reporter,
    stepStrip: stepStrip(f),
    evidence: {
      matchedBy: f.server?.matchedBy ?? 'none',
      ...(f.server?.matchedBy === 'time_window' ? { notMatchedById: true, linesFromOtherSessions: otherSessionLines(f) } : {}),
      partial: (f.server?.partial ?? []).map((p) => ({ component: p.component, reason: p.reason, dropped: p.dropped ?? null })),
      requests: reqs,
      events,
      serverLines: lines,
      crashNotes,
      restarts: f.server ? Object.fromEntries(Object.entries(f.server.restarts).map(([k, r]) => [k, { starts: r.starts, restartsInWindow: r.restartsInWindow }])) : {},
      sinceLastGood: aiKeyLine(f) ? null : f.lastGoodAt,
      phoneLastAnswer: deviceLastGood(f),
    },
    device: dev ? { os: dev.os, browser: dev.browser, browserMajor: dev.browserMajor ?? null, deviceClass: dev.deviceClass, appBuild: dev.appBuild ?? null, swVersion: dev.swVersion ?? null, standalone: dev.standalone } : null,
    alreadyTried: f.repairs.map((r) => ({ repair: r.repair, outcome: r.outcome, before: r.before, after: r.after, note: r.note })),
    hypothesis: { component: h.component, confidence: h.confidence, codeArea: h.codeArea, refs: h.refs },
    versions: ctx.versions,
    // Only when there is a replay to draw (the issue's Replay section's rule)
    replay: replayDraws(f) ? { strip: true, inHalley: replayLink(f.row.code) } : { strip: false, inHalley: null },
    // Nothing a replay could show: no command for a coding agent to run. A failure in front of
    // Halley keeps it: the replay check says why it proves nothing
    reproduction: [NOTHING_FAILED_NO_CHECK, NO_DEVICE_NO_CHECK].includes(noCheckWords(f) ?? '') ? Object.fromEntries(Object.entries(reproduction).filter(([k]) => k !== 'command')) : reproduction,
  };
}

/** Where admins open the full replay inside Halley. */
export function replayLink(code: string): string {
  return `/?view=help&case=${code}#replay`;
}

/** The full replay link: Halley's own address + the replay path. */
export function replayUrl(code: string, appUrl: string | null | undefined): string {
  const base = (appUrl ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(base) ? `${base}${replayLink(code)}` : replayLink(code);
}

/** The replay path becomes the full link (the one place Halley's address appears). */
function withFullReplayLink(text: string, code: string, appUrl: string | null | undefined): string {
  const full = replayUrl(code, appUrl);
  return full === replayLink(code) ? text : text.split(replayLink(code)).join(full);
}

/** Actions that typed text the person wrote (replaced by placeholders in the reproduction). */
const TYPED_ACTIONS = new Set(['assistant.send', 'page.create', 'draft.rename', 'draft.create', 'help.typed']);

/**
 * The reproduction (the developer runs it, Halley doesn't): the replay's steps as data for
 * `pnpm repro --case <code>`, from exportable events only, typed text as `<typed text n>`, and the
 * failing request it expects.
 */
export function reproductionOf(f: CaseFile, events: ExportableHelpEventLike[]): Record<string, unknown> {
  let typedN = 0;
  const steps: Array<Record<string, string | number | boolean>> = [];
  let lastScreen = '';
  /**
   * Where the words were typed: just after the last tap on a text box. The recorder never
   * keeps typed text, and the intent that used it (`draft.create`) is only known once its request goes,
   * after the button was tapped; the replay must type before that tap or the button is still grey.
   */
  let typedAt = -1;
  for (const e of events) {
    // The person's steps, not their steps inside Help
    if (isHelpOwnEvent(e as { kind: string; action?: string; label?: string; route?: string })) continue;
    if (e.kind === 'screen') {
      const route = String(e.route);
      if (`${e.screen}${route}` === lastScreen) continue;
      lastScreen = `${e.screen}${route}`;
      steps.push({ do: 'open', screen: String(e.screen), route });
    } else if (e.kind === 'tap' && e.label) {
      steps.push({ do: 'tap', label: String(e.label), ...(e.disabled ? { disabled: true } : {}) });
      if (e.role === 'textbox') typedAt = steps.length;
    } else if (e.kind === 'intent') {
      const action = String(e.action);
      if (TYPED_ACTIONS.has(action)) {
        const typed = { do: 'type', text: `<typed text ${++typedN}>` };
        if (typedAt >= 0) steps.splice(typedAt, 0, typed);
        else steps.push(typed);
        typedAt = -1;
      }
      steps.push({ do: 'intent', action });
    } else if (e.kind === 'request' && (e.outcome !== 'ok' || /^(POST|PUT|PATCH|DELETE)$/.test(String(e.method)))) {
      const route = String(e.route);
      steps.push({ do: 'request', method: String(e.method), route, outcome: String(e.outcome), ...(typeof e.status === 'number' ? { status: e.status } : {}) });
    }
  }
  const failed = failedRequest(f);
  const expect = failed ? { method: failed.method, route: failed.route, outcome: failed.outcome, ...(failed.status !== undefined ? { status: failed.status } : {}) } : null;
  // The steps that led to the failure (what came after it doesn't reproduce it)
  const failAt = expect ? steps.findIndex((s) => s.do === 'request' && s.method === expect.method && s.route === expect.route && s.outcome === expect.outcome) : -1;
  const leading = failAt >= 0 ? steps.slice(0, failAt + 1) : steps;
  // Came from in front of Halley (no server line for a 5xx, or no answer): passing later shows no code fix
  const transient = Boolean(failed && ((failed.status ?? 0) >= 500 || failed.outcome !== 'http_error') && !hasServerLine(f, failed.requestId));
  return { command: `pnpm repro --case ${f.row.code}`, steps: leading.slice(-80), failing: expect, transient };
}

type ExportableHelpEventLike = Record<string, unknown> & { kind: string };


/** Durations read the way people read them: "11 ms", "1.2 s". */
export function readableMs(ms: number | undefined | null): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return '';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

/** A server line's duration (the access log's `durationMs`, else the first `…Ms`). */
function lineMs(l: ExportableLogLine): number | undefined {
  return l.durations?.durationMs ?? Object.values(l.durations ?? {})[0];
}

/** The GitHub issue: the developer brief, plus everything a coding agent needs. Scrubbed by the caller. */
export function composeIssue(f: CaseFile, ctx: IssueContext): { title: string; body: string; labels: string[]; bundle: Record<string, unknown> } {
  const brief = buildBrief(f, { sameCauseTraces: ctx.sameCauseTraces });
  const h = hypothesis(f, { sameCauseTraces: ctx.sameCauseTraces });
  const bundle = composeBundle(f, ctx);
  const ev = bundle.evidence as { requests: Array<Record<string, unknown>>; serverLines: Array<Record<string, unknown>>; crashNotes: Array<Record<string, unknown>>; linesFromOtherSessions?: number };
  const bundleIds = ev.requests.map((r) => String(r.requestId ?? ''));
  const code = f.row.code;
  const fp = ctx.fingerprint;
  const step = failingStep(f);
  const route = caseRoute(f);
  const failed = failedRequest(f);
  const hypText = h.text.replace(/`/g, '');
  const codeArea = h.codeArea;
  // Each fact links to the bundle record with the same request id (equality, never a substring)
  const facts = brief.evidence
    .map((fact) => {
      const req = fact.requestId ? requests(f).find((r) => r.requestId === fact.requestId) : undefined;
      if (req) {
        const i = bundleIds.indexOf(req.requestId);
        return `- (seen live) ${req.method} \`${req.route}\` → ${req.status ?? req.outcome}${req.ms !== undefined ? ` in ${readableMs(req.ms)}` : ''} [\`${req.requestId}\`]${i >= 0 ? ` → \`evidence.requests[${i}]\`` : ''}`;
      }
      return fact.ref ? `- (filled in afterward) server evidence → \`${fact.ref}\`` : null;
    })
    .filter(Boolean);
  const tried = f.repairs
    .filter((r) => r.outcome !== 'running')
    .map((r) => `- ${repairLine(r)}${r.before ? ` Before: ${r.before.state} \`${r.before.code}\`.` : ''}${r.after ? ` After: ${r.after.state} \`${r.after.code}\` ${readableMs(r.after.ms)}.` : ''}`);
  const versions = Object.entries(ctx.versions)
    .map(([k, v]) => `- ${k}: ${v ? `\`${v}\`` : 'unknown'}`)
    .join('\n');
  const lastGood = aiKeyLine(f) ? 'not known' : f.lastGoodAt ? `${lastGoodBasis(f, (r) => r)} last answered without an error for anyone at ${readableIso(f.lastGoodAt)}` : deviceLastGood(f) ? `the device last got an answer from Halley at ${readableIso(deviceLastGood(f)!)}` : 'not known';
  const bundleJson = JSON.stringify(bundle);
  // A failure from in front of Halley has nothing to fix in Halley's code: the coding agent is told so
  const noCheck = noCheckWords(f);
  const inFront = noCheck === 'no replay check (in front of Halley)';
  const noneFailed = noCheck === NOTHING_FAILED_NO_CHECK || noCheck === NO_DEVICE_NO_CHECK;
  const stuck = f.row.moment === 'stuck';
  const nothingToFix =
    noneFailed && noDeviceOf(f.row)
      ? "Nothing to replay: it was filed for them or came in by email, so no device evidence came with it. Check Halley's server log lines and restarts around the time it was filed (an estimate)."
      : noneFailed
        ? "Nothing to replay: no request failed on the device and Halley logged no error for it. Check Halley's server log lines at that time; the step strip shows what they did."
        : noCheck === AI_KEY_NO_CHECK
          ? "Nothing to fix in Halley's code: the AI service refused Halley's key. Put a working key in the control plane's ANTHROPIC_API_KEY (or OPENCODE_API_KEY) and restart it; there is no replay check for this case."
        : inFront
          ? "Nothing to fix in Halley's code: the failure came from in front of Halley (no server line for its request). Check the proxy or gateway; there is no replay check for this case."
          : stuck
            ? 'Nothing broke: someone could not find how to do something. Make the next step easier to find; the step strip shows where they stopped. There is no replay check for this case.'
            : null;
  const paste = nothingToFix
    ? [nothingToFix, `Case ${code} · fingerprint ${fp.hash} (v${fp.v}) · ${brief.triage.replace(/Reproduced: not attempted$/, `Reproduced: ${noCheck ?? 'not attempted'}`)}`, `Evidence is in the JSON bundle below (schemaVersion ${HELP_EVENT_SCHEMA_VERSION}).`].join('\n')
    : [
        `You are fixing a bug in Halley (this repository), reported by a person through Halley Help.`,
        `Case ${code} · fingerprint ${fp.hash} (v${fp.v}) · ${brief.triage}`,
        `Failing step: ${step ?? 'unknown'} on ${route ?? 'an unknown route'}${failed ? `; ${failed.method} ${failed.route} answered ${failed.status ?? failed.outcome}${hasServerLine(f, failed.requestId) ? '' : ' (no server line for it)'}` : ''}.`,
        `Suspected component: ${h.component}${codeArea ? `; start at ${codeArea}` : ''}.`,
        `Evidence is in the JSON bundle below (schemaVersion ${HELP_EVENT_SCHEMA_VERSION}); evidence links name its fields.`,
        `Reproduce: pnpm repro --case ${code} (it runs against the reported build first and must fail there, then pass after your fix).`,
        `What would prove it: ${h.wouldProve}`,
        `Write a failing test first, then fix. Reference "Fixes #<this issue>" in the pull request.`,
      ].join('\n');
  const sm = f.server?.matchedBy;
  const trace = stitchedTrace(f);
  const sections: string[][] = [
    [
      `**Triage:** Cause (${HELP_CONFIDENCE_WORDS[h.confidence]}): ${hypText} · Evidence: ${h.refs[0] ? `\`${h.refs[0]}\`` : evidenceFallback(f.row)} · Reproduced: ${noCheck ?? `not attempted (run \`pnpm repro --case ${code}\`)`}`,
      '',
      `**Reporter:** ${ctx.reporter} · Full story in Halley: case \`${code}\` (what the person said stays there)`,
      `**Seen:** ${seenLine(ctx.people, ctx.times, ctx.firstAt, ctx.lastAt)}${ctx.times === 1 && f.row.source === 'email' ? ' (an estimate)' : ''}`,
      `**Fingerprint:** \`${fp.hash}\` (v${fp.v}) · code ${fp.parts.code ? `\`${fp.parts.code}\`` : '-'} · route \`${fp.parts.route || '-'}\` · step \`${fp.parts.step || '-'}\`${fp.parts.frames.length ? ` · frames ${fp.parts.frames.map((x) => `\`${x}\``).join(', ')}` : ''}`,
    ],
    [
      '### What happened',
      aiKeyLine(f)
        ? `The AI service refused Halley's key (401)${step ? ` during \`${step}\`` : ''}.`
        : failed
        ? `${failed.method} \`${failed.route}\` answered ${failed.status ?? failed.outcome}${failed.ms !== undefined ? ` after ${readableMs(failed.ms)}` : ''}${step ? ` during \`${step}\`` : ''}${hasServerLine(f, failed.requestId) ? '.' : '; the server has no line for this request.'}`
        : f.frozen
          ? `Trigger \`${f.frozen.trigger.kind}\`${step ? ` during \`${step}\`` : ''}.`
          : `${HELP_ISSUE_TITLES[f.row.situation ?? 'general'] ?? 'Problem'}.`,
      ...(step && stoppedStep(f) ? ['### Expected', `\`${step}\` completes.`] : f.row.moment === 'idea' ? ['### Expected', 'See the idea in Halley.'] : []),
    ],
    // A case with no device: no steps and nothing to replay
    ...(noDeviceOf(f.row) ? [] : [["### Steps (masked step strip; Help's own steps folded into one line)", stepStrip(f).map((s, i) => `${i + 1}. ${s}`).join('\n') || '_none recorded_']]),
    ...(!replayDraws(f)
      ? []
      : [
          [
            '### Replay',
            "The full replay stays in Halley: the steps, the screens the device sent, and the server's lines on one scrubber.",
            `Admins open it in Halley at ${replayLink(code)} (only the reporter, the office, and admins can see it there).`,
          ],
        ]),
    ...(noDeviceOf(f.row) && ev.serverLines.length === 0 && ev.crashNotes.length === 0
      ? []
      : [
          [
            '### Evidence',
            `- Request ids: ${failed ? `\`${failed.requestId}\` (the failing request), ` : ''}${bundleIds.length} total → \`evidence.requests\``,
            sm === 'time_window'
              ? `- Server lines (**not matched by request id**: a time window around the case, every line in full; ${ev.linesFromOtherSessions ?? 0} from other sessions, each marked \`notMatchedById\`): ${ev.serverLines.length} → \`evidence.serverLines\``
              : `- Server lines (${sm ?? 'not collected'}${f.server?.partial.length ? ', partial' : ''}): ${ev.serverLines.length} → \`evidence.serverLines\``,
            `- Crash notes: ${ev.crashNotes.length ? ev.crashNotes.map((n, i) => `${String(n.component)} exit ${String(n.exitCode ?? n.signal)}${n.oom ? ' (oom)' : ''} → \`evidence.crashNotes[${i}]\``).join('; ') : '_none_'}`,
            `- Since last good: ${lastGood}`,
            ...(noDeviceOf(f.row) ? [] : [`- Device notes: ${deviceStorageLine(parseJson<HelpRecorderStatus | null>(f.row.recorder_json, null)) ?? 'kept as usual'}`]),
            ...(facts as string[]),
          ],
        ]),
    ...(noDeviceOf(f.row) && trace.length === 0 ? [] : [['### Stitched trace (device and server, by request id)', trace.join('\n') || '_nothing to stitch_']]),
    ['### Already tried', tried.join('\n') || '_nothing_'],
    [`### Cause (${HELP_CONFIDENCE_WORDS[h.confidence]})`, `${hypText} · component: \`${h.component}\`${h.refs.length ? ` · evidence: ${h.refs.map((r) => `\`${r}\``).join(', ')}` : ''} · code area: ${codeArea ? `\`${codeArea}\`` : 'not known'}`],
    ['### What would prove it', h.wouldProve],
    ['### Severity', step ? brief.severity.words.replace(/Blocks: .*?\./, 'Blocks: the step above.') : brief.severity.words],
    ['### Versions', versions],
    ['### Paste this to your coding agent', '```text', paste, '```'],
    // Nothing to reproduce on a stuck case or a failure in front of Halley
    ...(nothingToFix
      ? []
      : [
          [
            '### Reproduce',
            `\`pnpm repro --case ${code}\` builds a Playwright script from the person's steps (typed text as placeholders) and runs it against your own Halley (\`--base <address>\`). Run it on the reported build first (it must fail there), then after the fix.`,
          ],
        ]),
    [
      '### JSON bundle',
      `<details><summary>case-${code}.json (schemaVersion ${HELP_EVENT_SCHEMA_VERSION}, ${Math.max(1, Math.round(bundleJson.length / 1024))} KB)</summary>`,
      '',
      '```json',
      bundleJson.length > 40_000 ? JSON.stringify({ ...bundle, evidence: { ...(bundle.evidence as object), events: '(trimmed: open the case in Halley)' } }) : bundleJson,
      '```',
      '</details>',
    ],
  ];
  const body = [
    `<!-- halley-help case=${code} fingerprint=${fp.hash} v=${fp.v} -->`,
    ...sections.map((lines) => lines.join('\n')),
    '',
    '---',
    "Closing this issue closes the case in Halley: if closed as completed, the person is told it is fixed; if closed as not planned, they are told it won't change soon.",
  ].join('\n');
  const replay = bundle.replay as Record<string, unknown> | undefined;
  return {
    title: issueTitle(f, ctx.times),
    body: withFullReplayLink(body, code, ctx.appUrl),
    labels: ctx.labels,
    bundle: replay?.strip ? { ...bundle, replay: { ...replay, inHalley: replayUrl(code, ctx.appUrl) } } : bundle,
  };
}

/** "2 people, 3 times, first …, last …" (plurals right: "1 person, 1 time"). */
export function seenLine(people: number, times: number, firstAt: string | null, lastAt: string | null): string {
  return `${people} ${people === 1 ? 'person' : 'people'}, ${times} ${times === 1 ? 'time' : 'times'}${firstAt ? `, first ${readableIso(firstAt)}` : ''}${lastAt ? `, last ${readableIso(lastAt)}` : ''}`;
}

/** "Dec 16 03:35:26 UTC", not a raw ISO timestamp. */
export function readableIso(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getUTCMonth()]} ${d.getUTCDate()} ${d.toISOString().slice(11, 19)} UTC`;
}

/** Device requests (on the server's clock) and the server's lines, by time, exportable fields only. */
export function stitchedTrace(f: CaseFile, max = 30): string[] {
  const failed = failedRequest(f);
  const rows: Array<{ at: number; text: string; routine: boolean }> = [];
  for (const r of requests(f)) {
    if (r.outcome === 'ok' && !/^(POST|PUT|PATCH|DELETE)$/.test(r.method)) continue;
    if (isHelpOwnEvent(r)) continue;
    const at = r.serverTime ?? r.t + (r.clockOffsetMs ?? 0);
    const mark = r === failed ? '**→** ' : '';
    rows.push({ at, routine: false, text: `${mark}device ${r.method} \`${r.route}\` → ${r.status ?? r.outcome}${r.ms !== undefined ? ` (${readableMs(r.ms)})` : ''} [\`${r.requestId}\`]${r === failed && !hasServerLine(f, r.requestId) ? ` · no server line: ${noServerLineWhy(r)}` : ''}${r.outcome === 'aborted' && hasServerLine(f, r.requestId) ? ' · the browser gave up; the server finished it later (its line below)' : ''}` });
  }
  for (const l of serverLinesOutward(f)) {
    const routine = l.level === 'info' && (l.status ?? 200) < 400 && Boolean(l.route && isRoutineRequest({ method: l.method ?? 'GET', route: l.route, outcome: 'ok' }));
    rows.push({ at: Date.parse(l.ts), routine, text: `${failed && l.requestId === failed.requestId ? '**→** ' : ''}${l.notMatchedById ? '_(not matched by request id)_ ' : ''}${l.component} ${l.level}${l.code ? ` \`${l.code}\`` : ''}${l.route ? ` ${l.method ?? ''} \`${l.route}\``.replace('  ', ' ') : ''}${l.status ? ` ${l.status}` : ''}${l.requestId ? ` [\`${l.requestId}\`]` : ''}${lineMs(l) !== undefined ? ` ${readableMs(lineMs(l))}` : ''}` });
  }
  rows.sort((a, b) => a.at - b.at);
  // Routine polling collapses to one count line between the lines that matter
  const out: string[] = [];
  const routine = { n: 0, from: 0 };
  const flush = () => {
    if (routine.n > 0) {
      out.push(
        `- ${new Date(routine.from).toISOString().slice(11, 23)} … ${routine.n === 1 ? '1 routine request (status check or polling), answered' : `${routine.n} routine requests (status checks and polling), all answered`}`,
      );
    }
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

export function confidenceRank(c: HelpConfidence): number {
  return { guess: 0, possible: 1, likely: 2, near_certain: 3 }[c];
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

/** What the person typed on this case (their words, typed replies): never sent to GitHub. */
export function typedTextsOf(f: Pick<CaseFile, 'row' | 'answers'>): string[] {
  return [...(f.row.words ? [f.row.words] : []), ...(f.row.on_behalf_of ? [f.row.on_behalf_of] : []), ...f.answers.flatMap((a) => (a.typed ? [a.typed] : []))];
}
