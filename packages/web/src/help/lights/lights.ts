/**
 * The lights: a live check of about five seconds, shown first as one sentence ("Your phone and
 * the server are fine; your draft's preview stopped.") with the chain behind **Show me**:
 * Your phone → Church server → Your draft → Preview → Assistant → Email → GitHub, with real timings.
 *
 * Each server light is one read-only lens (`GET /api/help/lens/<name>`), with 2 seconds each;
 * "no answer in 2 s" is its own state. When the server is away the **device lenses** still speak:
 * when Halley last answered, recent failures and their status codes, when the live connection
 * dropped, storage and memory pressure, and whether the recorder can keep notes on this device.
 */
import {
  HELP_CHAIN_LENSES,
  isHelpSituationId,
  type FrozenCase,
  type HelpChainLens,
  type HelpEvent,
  type HelpFailedLight,
  type HelpLight,
  type HelpLights,
  type HelpLensResult,
  type HelpServerLens,
  type HelpSituationId,
  type LensState,
} from '@halley/shared';
import { HelpApiError, helpApi } from '../api.js';
import type { RecorderStatus } from '../recorder.js';

export const CHAIN_LABELS: Record<HelpChainLens, string> = {
  phone: 'Your phone',
  server: 'Church server',
  draft: 'Your draft',
  preview: 'Preview',
  assistant: 'Assistant',
  email: 'Email',
  github: 'Website publishing service',
};

export const STATE_LABELS: Record<LensState, string> = {
  ok: 'fine',
  degraded: 'having trouble',
  down: 'not working',
  no_answer: 'no answer in 2 seconds',
  not_applicable: 'nothing to check',
  unknown: "couldn't check",
};

export interface DeviceLens {
  online: boolean;
  /** When Halley last answered a request from this device (device time). */
  lastHeardAt: number | null;
  /** Failed requests in the last 10 minutes, with their status codes (0: no answer). */
  recentFailures: { count: number; statuses: number[] };
  /** When the live connection last dropped (device time), if it did. */
  connectionDroppedAt: number | null;
  storage: { usageBytes: number; quotaBytes: number } | null;
  /** JS heap used / limit, where the browser says. */
  memoryPressure: number | null;
  recorder: RecorderStatus | null;
  /** "I can't keep notes on this device." */
  cantKeepNotes: boolean;
  /** The browser cleared Help's notes on this device (iPad Safari does after a while): the trail is partial. */
  evicted: boolean;
  /** What kind of device this is, when known: a computer is never called "your phone" (fix round 6). */
  kind?: 'phone' | 'tablet' | 'desktop';
}

/** "Your phone" in a sentence, as the device it is: "This computer", "Your tablet" (fix round 6). */
function asDevice(sentence: string, kind: DeviceLens['kind']): string {
  if (!kind || kind === 'phone') return sentence;
  return sentence.replace(/Your phone/g, kind === 'tablet' ? 'Your tablet' : 'This computer').replace(/This phone/g, kind === 'tablet' ? 'This tablet' : 'This computer');
}

export interface LightsReport extends HelpLights {
  byLens: Partial<Record<HelpChainLens, HelpLight & { facts?: HelpLensResult['facts'] }>>;
  device: DeviceLens;
  /** Other people's trouble in the last hour (the recent-errors lens). */
  others: { people: number; situation: HelpSituationId | null } | null;
  /** Clock time Halley last answered, when the server is away ("09:12"). */
  lastHeard: string | null;
  /** The slowest part when one was slow (plain words). */
  slowest: string | null;
  /** The request that just failed, when Help opened from one: named first, never all green beside it. */
  failed: HelpFailedLight | null;
}

export interface LightsDeps {
  sessionId: string | null;
  events: () => HelpEvent[];
  recorderStatus: () => RecorderStatus | null;
  lens?: (name: HelpServerLens, sessionId: string | null) => Promise<HelpLensResult>;
  online?: () => boolean;
  /** The device class (phone, tablet, computer), for the sentence's words. */
  deviceClass?: () => 'phone' | 'tablet' | 'desktop';
  now?: () => number;
  storageEstimate?: () => Promise<{ usage?: number; quota?: number } | null>;
  memory?: () => number | null;
  /** The failure Help opened from (the frozen case), if any. */
  failed?: () => HelpFailedLight | null;
  /** Help opened because something failed (fix round 4: then never "everything is fine"). */
  fromFailure?: () => boolean;
  /** What this case is about, so "others had trouble" counts only the same kind (fix round 4). */
  situation?: () => string | null | undefined;
}

/**
 * The request that failed, from a frozen case: its trigger when that was a request, else the last
 * failed request in the minutes before it (the person tapped "That didn't work" after it failed).
 */
export function failedFromCase(frozen: FrozenCase | null): HelpFailedLight | null {
  if (!frozen) return null;
  const t = frozen.trigger;
  if (t.kind === 'http_5xx' || t.kind === 'network_error' || t.kind === 'request_hanging') {
    return { action: t.action ?? null, route: t.route ?? null, status: t.status ?? 0, at: frozen.createdAt };
  }
  if (t.kind !== 'manual') return null;
  const since = frozen.createdAt - 5 * 60_000;
  const last = [...frozen.events].reverse().find((e) => e.kind === 'request' && e.t >= since && e.t <= frozen.createdAt + 1000 && e.outcome !== 'ok' && e.outcome !== 'aborted');
  if (!last || last.kind !== 'request') return null;
  return { action: t.action ?? null, route: last.route, status: last.status ?? 0, at: last.t };
}

/** The action a failure card is about, when Help knows only the card (its notes were off; fix round 3). */
const ACTION_OF_SITUATION: Record<string, string> = {
  publish_failed: 'publish.start',
  upload_failed: 'image.upload',
  save_failed: 'draft.sync',
  assistant_not_answering: 'assistant.send',
  new_page_failed: 'page.create',
  draft_wont_open: 'draft.wake',
};

/**
 * Help opened from a failure (an error card, "That didn't work") but has no frozen case because its
 * notes on this device are off: the failure is still named, as unseen, never "everything is fine".
 */
export function failedFromSituation(situation: string | null | undefined, recorderOff: boolean, at: number): HelpFailedLight | null {
  if (!recorderOff || !situation || !ACTION_OF_SITUATION[situation]) return null;
  return { action: ACTION_OF_SITUATION[situation]!, route: null, status: 0, at, unseen: true };
}

/** "Publishing", "The picture upload": what failed, from Halley's action name. */
export function failedNoun(f: Pick<HelpFailedLight, 'action' | 'route'>): string {
  const a = f.action ?? '';
  const r = f.route ?? '';
  if (a.startsWith('publish.') || r.endsWith('/publish')) return 'Publishing';
  if (a.startsWith('image.') || r.includes('/upload')) return 'The picture upload';
  if (a.startsWith('assistant.')) return "The assistant's answer";
  if (a.startsWith('draft.sync')) return 'Bringing in the latest website';
  if (a.startsWith('page.create')) return 'Making the new page';
  if (a.startsWith('change.')) return 'Undoing the change';
  if (a.startsWith('preview.')) return 'Restarting the preview';
  if (a.startsWith('proposal.')) return 'Sending your proposal';
  // New edit starts a draft (fix round 7: it read "Opening your draft" under "A draft wouldn't open or start")
  if (a.startsWith('draft.create')) return 'Starting your draft';
  if (a.startsWith('draft.')) return 'Opening your draft';
  if (r.includes('/auth/')) return 'Checking your sign-in';
  return 'That last step';
}

/** "Publishing didn't go through on Halley's side." — the failure in plain words (no codes). */
export function failedWords(f: HelpFailedLight): string {
  const noun = failedNoun(f);
  if (f.unseen) return `${noun} didn't go through. I can't see why: Help's notes are switched off on this device.`;
  if (f.status === 0) return `${noun} didn't get an answer from Halley's server.`;
  // A 5xx may come from Halley or from something in front of it: say what is known (fix round 4)
  if (f.status >= 500) return `${noun} didn't go through.`;
  return `${noun} didn't go through.`;
}

const SLOW_NAME: Record<HelpChainLens, string> = {
  phone: 'your phone',
  server: "Halley's server",
  draft: 'your draft',
  preview: "your draft's preview",
  assistant: 'the assistant',
  email: 'email',
  github: 'GitHub',
};

const TROUBLE_NOUN: Partial<Record<HelpSituationId, string>> = {
  preview_not_loading: 'preview',
  publish_failed: 'publishing',
  publish_disabled: 'publishing',
  upload_failed: 'upload',
  assistant_not_answering: 'assistant',
  allowance_used: 'assistant',
  save_failed: 'saving',
  signed_out: 'sign-in',
  cannot_sign_in: 'sign-in',
  email_not_arriving: 'email',
  slow: 'speed',
  draft_wont_open: 'draft',
  server_unreachable: 'connection',
  connection_dropped: 'connection',
  new_page_failed: 'new page',
};

function clock(t: number): string {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Reads the device lenses from the recorder's recent events. Never throws. */
export async function readDeviceLens(deps: LightsDeps): Promise<DeviceLens> {
  const now = (deps.now ?? Date.now)();
  const events = deps.events();
  let lastHeardAt: number | null = null;
  const statuses: number[] = [];
  let connectionDroppedAt: number | null = null;
  for (const e of events) {
    if (e.kind === 'request') {
      if (e.outcome === 'ok' || (e.status !== undefined && e.status < 500)) lastHeardAt = Math.max(lastHeardAt ?? 0, e.t);
      if (e.outcome !== 'ok' && e.outcome !== 'aborted' && now - e.t <= 10 * 60_000) statuses.push(e.status ?? 0);
    } else if (e.kind === 'live_connection' && e.state === 'drop') connectionDroppedAt = e.t;
    else if (e.kind === 'live_connection' && e.state === 'open') connectionDroppedAt = null;
  }
  let storage: DeviceLens['storage'] = null;
  try {
    const est = await (deps.storageEstimate ?? defaultStorageEstimate)();
    if (est?.usage !== undefined && est.quota) storage = { usageBytes: est.usage, quotaBytes: est.quota };
  } catch (err) {
    console.warn('[halley] help: storage estimate failed', err);
    storage = null;
  }
  const recorder = deps.recorderStatus();
  return {
    online: (deps.online ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine)))(),
    lastHeardAt,
    recentFailures: { count: statuses.length, statuses: [...new Set(statuses)].slice(0, 6) },
    connectionDroppedAt,
    storage,
    memoryPressure: (deps.memory ?? defaultMemory)(),
    recorder,
    cantKeepNotes: recorder?.storage === 'memory' || recorder?.state === 'off',
    evicted: Boolean(recorder?.evicted),
    ...(deps.deviceClass ? { kind: deps.deviceClass() } : {}),
  };
}

async function defaultStorageEstimate(): Promise<{ usage?: number; quota?: number } | null> {
  return typeof navigator !== 'undefined' && navigator.storage?.estimate ? navigator.storage.estimate() : null;
}

function defaultMemory(): number | null {
  const m = (typeof performance !== 'undefined' ? (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory : undefined) ?? null;
  return m && m.jsHeapSizeLimit > 0 ? Math.round((m.usedJSHeapSize / m.jsHeapSizeLimit) * 100) / 100 : null;
}

type Probe = { light: HelpLight; facts?: HelpLensResult['facts'] };

async function probe(lens: NonNullable<LightsDeps['lens']>, name: HelpServerLens, chain: HelpChainLens, sessionId: string | null, now: () => number): Promise<Probe> {
  const t0 = now();
  try {
    const r = await lens(name, sessionId);
    return { light: { lens: chain, state: r.state, code: r.code, ms: Math.max(0, now() - t0) }, facts: r.facts };
  } catch (err) {
    const ms = Math.max(0, now() - t0);
    if (err instanceof DOMException && err.name === 'TimeoutError') return { light: { lens: chain, state: 'no_answer', code: 'no_answer_in_time', ms } };
    if (err instanceof HelpApiError && err.status > 0) return { light: { lens: chain, state: 'down', code: `http_${err.status}`.slice(0, 48), ms } };
    return { light: { lens: chain, state: 'down', code: 'unreachable', ms } };
  }
}

/** Runs the whole chain (about 2 seconds when all is well; never much over 5). */
export async function runLights(deps: LightsDeps): Promise<LightsReport> {
  const now = deps.now ?? Date.now;
  const lens = deps.lens ?? ((name, sid) => helpApi.lens(name, sid));
  const device = await readDeviceLens(deps);
  const byLens: LightsReport['byLens'] = {};
  byLens.phone = { lens: 'phone', state: device.online ? 'ok' : 'down', code: device.online ? 'online' : 'offline', ms: null };

  const health = device.online ? await probe(lens, 'health', 'server', null, now) : { light: { lens: 'server' as const, state: 'unknown' as const, code: 'phone_offline', ms: null } };
  byLens.server = { ...health.light, facts: health.facts };
  const serverUp = health.light.state === 'ok' || health.light.state === 'degraded';

  let others: LightsReport['others'] = null;
  if (serverUp) {
    const sid = deps.sessionId;
    const [draft, preview, assistant, email, github, recent] = await Promise.all([
      sid ? probe(lens, 'draft', 'draft', sid, now) : Promise.resolve<Probe>({ light: { lens: 'draft', state: 'not_applicable', code: 'no_draft_open', ms: null } }),
      sid ? probe(lens, 'preview', 'preview', sid, now) : Promise.resolve<Probe>({ light: { lens: 'preview', state: 'not_applicable', code: 'no_draft_open', ms: null } }),
      probe(lens, 'assistant', 'assistant', null, now),
      probe(lens, 'email', 'email', null, now),
      probe(lens, 'github', 'github', null, now),
      probe(lens, 'recent-errors', 'server', null, now),
    ]);
    for (const p of [draft, preview, assistant, email, github]) byLens[p.light.lens] = { ...p.light, facts: p.facts };
    if (recent.facts) {
      const people = Number(recent.facts.otherPeople ?? 0);
      const top = Object.keys(recent.facts)
        .filter((k) => k.startsWith('situation.'))
        .map((k) => k.slice('situation.'.length))
        .find((k) => isHelpSituationId(k));
      others = people > 0 ? { people, situation: top && isHelpSituationId(top) ? top : null } : null;
    }
  } else {
    for (const chain of HELP_CHAIN_LENSES) {
      if (!byLens[chain]) byLens[chain] = { lens: chain, state: 'unknown', code: 'server_away', ms: null };
    }
  }
  const lights = HELP_CHAIN_LENSES.map((c) => byLens[c]!).map(({ lens: l, state, code, ms }) => ({ lens: l, state, code, ms }));
  const slow = lights.filter((l) => (l.ms ?? 0) > 1500).sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0))[0];
  const report: LightsReport = {
    at: now(),
    sentence: '',
    lights,
    byLens,
    device,
    others,
    lastHeard: device.lastHeardAt ? clock(device.lastHeardAt) : null,
    slowest: slow ? SLOW_NAME[slow.lens] : null,
    failed: deps.failed?.() ?? null,
  };
  report.sentence = lightsSentence({ ...report, fromFailure: deps.fromFailure?.() ?? false, situation: deps.situation?.() ?? null });
  return report;
}

const PROBLEM: Partial<Record<HelpChainLens, Partial<Record<LensState, string>>>> = {
  draft: { down: 'your draft stopped', degraded: 'your draft is still starting', no_answer: "your draft didn't answer in time" },
  preview: { down: "your draft's preview stopped", degraded: "your draft's preview is still starting", no_answer: "your draft's preview didn't answer in time" },
  assistant: { down: "the assistant isn't answering", degraded: 'the assistant is having trouble', no_answer: "the assistant didn't answer in time" },
  email: { down: "Halley's email isn't working just now", degraded: 'some emails to Halley are waiting', no_answer: "email didn't answer in time" },
  github: { down: "Halley can't reach GitHub right now", degraded: 'GitHub is slow to answer', no_answer: "GitHub didn't answer in time" },
};

function numberWord(n: number): string {
  return ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'][n] ?? String(n);
}

/**
 * The one sentence shown first (VOICE.md: plain, no blame, what is fine and what isn't). Help never
 * states a cause it didn't measure: when a request just failed, the sentence names it first, and
 * when every check looks fine it says "I couldn't see why yet" instead of "everything is fine".
 */
export function lightsSentence(r: Pick<LightsReport, 'byLens' | 'device' | 'others' | 'lastHeard'> & { failed?: HelpFailedLight | null; fromFailure?: boolean; situation?: string | null; headlineNamesIt?: boolean }): string {
  return asDevice(lightsSentenceFor(r), r.device?.kind);
}

function lightsSentenceFor(r: Pick<LightsReport, 'byLens' | 'device' | 'others' | 'lastHeard'> & { failed?: HelpFailedLight | null; fromFailure?: boolean; situation?: string | null; headlineNamesIt?: boolean }): string {
  // Others count only when they had the same kind of trouble as this case (fix round 4)
  const same = r.others && r.situation && r.situation !== 'general' && r.others.situation === r.situation ? r : { ...r, others: null };
  r = same;
  const base = lightsSentenceBase(r);
  // Opened by a failure Help has no request for (a crash): never "everything is fine" (fix round 4)
  if (!r.failed && r.fromFailure && base.startsWith('Your phone and the server are fine, and so is everything else')) return "Your phone and Halley's server answer now, so I couldn't see why yet.";
  if (!r.failed || r.byLens.phone?.state === 'down') return base;
  const fine = base.startsWith('Your phone and the server are fine, and so is everything else');
  // The card's headline already says what failed: the sentence starts with what it adds (fix round 5)
  const what = r.headlineNamesIt && !r.failed.unseen ? '' : `${failedWords(r.failed)} `;
  if (fine && r.failed.unseen) return `${what}Your phone and Halley's server answer now.${othersLine(r)}`;
  if (fine) return `${what}Your phone is fine, and everything I can check answers now, so I couldn't see why yet.${othersLine(r)}`;
  return `${what}${base}`;
}

function othersLine(r: Pick<LightsReport, 'others'>): string {
  if (!r.others || r.others.people <= 0) return '';
  const noun = r.others.situation ? TROUBLE_NOUN[r.others.situation] : undefined;
  return ` ${r.others.people === 1 ? 'One other person' : `${numberWord(r.others.people)} others`} had ${noun ? `${noun} trouble` : 'trouble'} in the last hour.`;
}

function lightsSentenceBase(r: Pick<LightsReport, 'byLens' | 'device' | 'others' | 'lastHeard'>): string {
  const phone = r.byLens.phone;
  const server = r.byLens.server;
  if (phone?.state === 'down') return "Your phone isn't online right now. That's the first thing to fix; Halley keeps your notes here until then.";
  if (server && server.state !== 'ok' && server.state !== 'degraded') {
    const when = r.lastHeard ? ` I last heard from it at ${r.lastHeard}.` : '';
    const how = server.state === 'no_answer' ? "Halley's server didn't answer in time" : "Halley's server isn't answering";
    return `Your phone is fine; ${how}. That isn't your fault.${when}`;
  }
  const problems: string[] = [];
  for (const lens of ['draft', 'preview', 'assistant', 'email', 'github'] as HelpChainLens[]) {
    const l = r.byLens[lens];
    if (!l) continue;
    if (lens === 'assistant' && l.code === 'allowance_used') {
      problems.push("today's AI assistant limit has been reached");
      continue;
    }
    const p = PROBLEM[lens]?.[l.state];
    if (p) problems.push(p);
  }
  // A preview problem already says the draft's part
  const draftAndPreview = problems.findIndex((p) => p.startsWith('your draft '));
  if (draftAndPreview >= 0 && problems.some((p) => p.startsWith("your draft's preview"))) problems.splice(draftAndPreview, 1);
  let sentence: string;
  if (problems.length === 0) {
    sentence = server?.state === 'degraded' ? 'Your phone is fine, but the server is responding slowly or intermittently.' : 'Your phone and the server are fine, and so is everything else checked.';
  } else {
    const first = problems.slice(0, 2).join(', and ');
    sentence = `Your phone and the server are fine; ${first}.`;
  }
  return sentence + othersLine(r);
}

/** The device lenses in plain words, for Show me when the server is away (or always, below the chain). */
export function deviceLines(d: DeviceLens): string[] {
  const out: string[] = [];
  out.push(d.online ? 'This phone is online.' : 'This phone is offline.');
  if (d.lastHeardAt) out.push(`Halley last answered at ${clock(d.lastHeardAt)}.`);
  if (d.recentFailures.count > 0) {
    const codes = d.recentFailures.statuses.map((s) => (s === 0 ? 'no answer' : String(s))).join(', ');
    out.push(`${d.recentFailures.count} ${d.recentFailures.count === 1 ? 'request' : 'requests'} failed in the last 10 minutes (${codes}).`);
  }
  if (d.connectionDroppedAt) out.push(`The live connection dropped at ${clock(d.connectionDroppedAt)}.`);
  if (d.storage && d.storage.quotaBytes > 0 && d.storage.usageBytes / d.storage.quotaBytes > 0.9) out.push('This device is almost out of storage.');
  if (d.memoryPressure !== null && d.memoryPressure > 0.85) out.push('This device is short of memory.');
  if (d.evicted) out.push('This device cleared my earlier notes, so what I saw before that is missing.');
  out.push(recorderLine(d));
  return out.map((l) => asDevice(l, d.kind));
}

/** What the recorder can do here, in words that blame nobody (decision 65: there is no admin switch). */
export function recorderLine(d: Pick<DeviceLens, 'cantKeepNotes' | 'recorder'>): string {
  const r = d.recorder;
  if (r?.state === 'off') {
    return 'I stopped keeping notes to keep this device quick, so I only know about the last few minutes.';
  }
  if (!d.cantKeepNotes) return 'I keep notes on this device.';
  return r?.storageReason === 'quota_exceeded'
    ? "This device's storage is full, so I keep notes in memory only and know about the last few minutes."
    : "I can't keep notes on this device, so I only know about the last few minutes.";
}
