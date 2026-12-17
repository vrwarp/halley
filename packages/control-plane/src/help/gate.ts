/**
 * Halley Help's **export gate**: the one path from Halley to GitHub (R11, concept §9). Nothing
 * reaches GitHub except through `ExportGate.seal`, and `seal` only accepts text composed from:
 *
 * - Halley's own fixed wording (templates in code, situation and goal titles, repair names);
 * - **allowlisted values**, each checked by kind: ids, codes, enums, numbers, route templates,
 *   Halley's own stack frames, versions, durations, hashes, fixed labels;
 * - **short sentences** (Help's hypothesis, what would prove it, the office's reason for sending a
 *   stuck case), checked against every known name and email (the people list, the contacts, people
 *   filed for, email senders), the church's own setup values and the case's inside words.
 *
 * Free text (what people typed or said, page titles, file names, error messages, Joy's notes,
 * forwarded emails) never becomes a value: it has no kind that accepts it. As a second line, the
 * sealed title, body and labels are scanned as a whole for email addresses, full names, the church's
 * setup values and phrases from the case's inside text; any hit refuses the whole payload.
 */
import {
  HALLEY_ROUTE_WORDS,
  HELP_GOALS,
  HELP_ISSUE_AREAS,
  HELP_ISSUE_TITLES,
  HELP_ISSUE_TITLE_ONE_REQUEST,
  HELP_REPAIR_LABELS,
  HELP_SITUATIONS,
  HelpCodeSchema,
  HelpIdSchema,
  FixedLabelSchema,
  RouteTemplateSchema,
  type HelpStackFrame,
} from '@halley/shared';

export class GateRefusal extends Error {
  constructor(
    readonly field: string,
    readonly why: string,
  ) {
    super(`The export gate held back ${field}: ${why}`);
  }
}

/** What must never leave: built per case from the people list, setup values and the case's inside text. */
export interface GateNeedles {
  /** Email addresses (lowercase). */
  emails: Set<string>;
  /** Name tokens (lowercase, 3+ letters): first names, surnames, address local parts. */
  nameTokens: Set<string>;
  /** Phrases (lowercase, whitespace-normalised): full names, setup values, inside phrases. */
  phrases: Set<string>;
}

export interface GatePeople {
  people: Array<{ name?: string | null; email?: string | null }>;
  /** The church's setup values: its website repository, its addresses, its mailbox. */
  setupValues: string[];
  /** The case's inside text: words, typed answers, error messages, paths, notes, forwards, transcripts. */
  insideTexts: string[];
  /**
   * Words of the case's own exportable values (error names, codes, route words, frame names): an
   * error message that repeats its own code does not make the code a secret.
   */
  exportTokens?: Iterable<string>;
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const WORD_RE = /[\p{L}\p{N}]+/gu;

/**
 * Ordinary English and Halley words that are never a name on their own. The office log's own form
 * labels and reporter words ("How they reached the office: Email", "the office log (they emailed)")
 * are Halley's, so a note that says "Emailed at 9:20" never holds back Halley's own lines (fix round 10).
 */
const COMMON_WORDS = `
a about above after again against all also always am an and any are as at back be because been before being below between both but by
can cannot could did do does doing done down during each few for from further get gets got had has have having he her here hers him his how
i if in into is it its itself just last later least less let like likely made make many may me might more most much must my near never new
next no nor not now of off often on once one only or other our out over own page pages people person possible quite rather really right
same see seen she should show since so some still such take than that the their them then there these they this those through to too
under until up us very was we well were what when where which while who whom why will with without would yes yet you your
time times day days week hour hours minute minutes second seconds today yesterday morning evening sunday monday tuesday wednesday thursday
friday saturday january february march april june july august september october november december
error errors failed failure fail fails timeout timed hang hung request requests response server client browser device phone tablet
computer runner supervisor control plane preview publish published publishing build builds built deploy commit version route step
steps goal expected happened evidence tried already suspected component cause confidence questions answer severity blocks workaround
given reporter volunteer editor admin halley help case cases issue issues fixed fix fixes code codes log logs line lines trace stitched
memory killed exit exited signal crash crashed note notes restart restarted restarts ok status network offline online slow fast
reproduced attempted reproduce agent coding paste bundle json schema labels label first seen live filled afterwards prove would test
grace faith hope joy mark will rose may june bill art pat sky
office reached trying name email emailed rang texted came call text message account estimate
website site church github com org net www https http html
`;

/** Words of Halley's own wording: never treated as a name on their own (a member called "Will" or "Grace"). */
const VOCABULARY: Set<string> = (() => {
  const words = new Set<string>();
  const add = (s: string) => {
    for (const w of s.toLowerCase().match(WORD_RE) ?? []) words.add(w);
  };
  for (const w of HALLEY_ROUTE_WORDS) add(w);
  for (const s of Object.values(HELP_SITUATIONS)) add(s.title);
  for (const g of Object.values(HELP_GOALS)) {
    add(g.title);
    for (const st of g.steps) add(st.line);
  }
  for (const l of Object.values(HELP_REPAIR_LABELS)) add(l);
  for (const l of Object.values(HELP_ISSUE_TITLES)) add(l);
  add(HELP_ISSUE_TITLE_ONE_REQUEST);
  // The title's own parts (fix round 5): area words and moments are Halley's, never inside words
  for (const a of Object.values(HELP_ISSUE_AREAS)) add(a);
  add('broken most-broken stuck idea practice');
  add(COMMON_WORDS);
  return words;
})();

function normalise(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

function tokens(s: string): string[] {
  return s.toLowerCase().match(WORD_RE) ?? [];
}

export function buildNeedles(p: GatePeople): GateNeedles {
  const emails = new Set<string>();
  const nameTokens = new Set<string>();
  const phrases = new Set<string>();
  for (const person of p.people) {
    const email = person.email?.trim().toLowerCase();
    if (email) {
      emails.add(email);
      const local = email.split('@')[0] ?? '';
      for (const t of tokens(local)) if (t.length >= 3) nameTokens.add(t);
    }
    const name = person.name?.trim();
    if (name && !name.includes('@')) {
      const ts = tokens(name);
      for (const t of ts) if (t.length >= 3) nameTokens.add(t);
      if (ts.length >= 2) phrases.add(ts.join(' '));
    }
  }
  for (const v of p.setupValues) {
    const n = normalise(v);
    if (n.length >= 4) phrases.add(n);
    for (const t of tokens(v)) if (t.length >= 5 && !VOCABULARY.has(t)) phrases.add(t);
  }
  const allowed = new Set<string>();
  for (const v of p.exportTokens ?? []) for (const t of tokens(String(v))) allowed.add(t);
  const unusual = (t: string) => t.length >= 3 && !VOCABULARY.has(t) && !allowed.has(t) && !/^\d+$/.test(t);
  for (const text of p.insideTexts) {
    for (const m of text.match(EMAIL_RE) ?? []) emails.add(m.toLowerCase());
    const ts = tokens(text);
    // Phrases from the inside text: any two words in a row where one is not Halley's own wording
    for (let i = 0; i + 1 < ts.length; i++) {
      const a = ts[i]!;
      const b = ts[i + 1]!;
      if (unusual(a) || unusual(b)) phrases.add(`${a} ${b}`);
    }
    // Unusual single words (a page title, a file name)
    for (const t of ts) if (t.length >= 5 && unusual(t)) phrases.add(t);
  }
  return { emails, nameTokens, phrases };
}

/** Why a text would be held back, or null when it may leave. */
export function findLeak(text: string, n: GateNeedles, opts: { nameTokensEverywhere?: boolean } = {}): string | null {
  const lower = text.toLowerCase();
  for (const m of text.match(EMAIL_RE) ?? []) return `an email address (${m.length} characters)`;
  for (const e of n.emails) if (lower.includes(e)) return 'a known email address';
  const words = text.match(WORD_RE) ?? [];
  for (const w of words) {
    const t = w.toLowerCase();
    if (!n.nameTokens.has(t)) continue;
    // A name that is also an ordinary word ("Will") counts when written as a name, or everywhere in free text
    if (!VOCABULARY.has(t) || opts.nameTokensEverywhere || /^\p{Lu}/u.test(w)) return 'a name from the people list';
  }
  const flat = ` ${(lower.match(WORD_RE) ?? []).join(' ')} `;
  for (const p of n.phrases) {
    const pf = (p.match(WORD_RE) ?? []).join(' ');
    if (pf && flat.includes(` ${pf} `)) return 'words from inside the church';
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Values by kind
// ---------------------------------------------------------------------------------------------

export type GateKind = 'id' | 'code' | 'number' | 'route' | 'version' | 'label' | 'hash' | 'fixed' | 'iso' | 'device';

const FIXED: Set<string> = new Set([
  ...Object.values(HELP_SITUATIONS).map((s) => s.title),
  ...Object.values(HELP_GOALS).map((g) => g.title),
  ...Object.values(HELP_REPAIR_LABELS),
  ...Object.values(HELP_ISSUE_TITLES),
  HELP_ISSUE_TITLE_ONE_REQUEST,
  // Halley's own words about the device's notes (deviceStorageLine)
  'Device storage was cleared; the trail is partial.',
  "The device's storage was full, so Help kept notes in memory only; the trail is partial.",
  'Help could only keep notes in memory on this device (for example a private window); the trail is partial.',
  'The device kept no notes (the recorder was off).',
  'kept as usual',
]);

const CHECKS: Record<GateKind, (v: string) => boolean> = {
  id: (v) => HelpIdSchema.safeParse(v).success,
  code: (v) => HelpCodeSchema.safeParse(v).success || /^[A-Z][A-Z0-9_]{1,60}$/.test(v),
  number: (v) => /^-?\d+(\.\d+)?$/.test(v),
  route: (v) => RouteTemplateSchema.safeParse(v).success,
  version: (v) => /^[A-Za-z0-9._+:/-]{1,80}$/.test(v),
  label: (v) => FixedLabelSchema.safeParse(v).success,
  hash: (v) => /^[a-f0-9]{6,64}$/.test(v),
  fixed: (v) => FIXED.has(v),
  iso: (v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(v),
  device: (v) => /^(iPhone|iPad|Android phone|Android tablet|Mac|Windows PC|Linux PC|Chromebook|phone|tablet|computer)$/.test(v),
};

/** Halley's own source files only (as `normalizeStack` keeps them); anything else is dropped. */
const HALLEY_FILE = /^(assets\/[A-Za-z0-9_.-]+\.js|(control-plane|workspace-runner|shared|web|astro-dev-edit)\/(dist|src)\/[A-Za-z0-9_./-]+\.(js|ts|tsx|mjs))$/;

export function exportableFrame(f: HelpStackFrame): HelpStackFrame | null {
  if (!HALLEY_FILE.test(f.file)) return null;
  return { file: f.file, ...(f.line !== undefined ? { line: f.line } : {}), ...(f.col !== undefined ? { col: f.col } : {}), ...(f.fn && /^[A-Za-z0-9_$.<>]{1,80}$/.test(f.fn) ? { fn: f.fn } : {}) };
}

/**
 * One gate per outward payload. `v(kind, value)` admits one value (or throws); `summary(text)`
 * admits one short sentence; `seal` checks the whole and returns what may leave.
 */
export class ExportGate {
  constructor(readonly needles: GateNeedles) {}

  v(kind: GateKind, value: string | number, field: string = kind): string {
    const s = String(value);
    if (!CHECKS[kind](s)) throw new GateRefusal(field, `not an allowed ${kind}`);
    if (kind !== 'fixed' && kind !== 'number' && kind !== 'iso' && kind !== 'hash') {
      const leak = findLeak(s.replace(/[_.:/-]+/g, ' '), this.needles, { nameTokensEverywhere: true });
      if (leak) throw new GateRefusal(field, leak);
    }
    return s;
  }

  /** The value, or null when it may not leave (the field is then left out). */
  maybe(kind: GateKind, value: string | number | null | undefined, field: string = kind): string | null {
    if (value === null || value === undefined || value === '') return null;
    try {
      return this.v(kind, value, field);
    } catch (err) {
      if (err instanceof GateRefusal) return null;
      throw err;
    }
  }

  /** One short sentence: plain words only, no markup, names, emails or inside words. */
  summary(text: string, field = 'summary'): string {
    const t = text.replace(/\s+/g, ' ').trim();
    if (t.length === 0 || t.length > 700) throw new GateRefusal(field, 'empty or too long');
    if (/[<>`|\\{}[\]]/.test(t)) throw new GateRefusal(field, 'markup');
    const leak = findLeak(t, this.needles);
    if (leak) throw new GateRefusal(field, leak);
    return t;
  }

  /** Checks a whole composed payload (title, body, labels, comment). Throws when anything would leak. */
  seal<T extends { title?: string | null; body?: string | null; labels?: string[] }>(payload: T): T {
    for (const [field, text] of [
      ['title', payload.title ?? ''],
      ['body', payload.body ?? ''],
      ['labels', (payload.labels ?? []).join(' ')],
    ] as const) {
      const leak = findLeak(text, this.needles);
      if (leak) throw new GateRefusal(field, leak);
    }
    for (const l of payload.labels ?? []) {
      if (!/^[a-z0-9][a-z0-9:_./ -]{0,49}$/.test(l)) throw new GateRefusal('labels', 'not an allowed label');
    }
    return payload;
  }
}

