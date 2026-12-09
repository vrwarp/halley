/**
 * The privacy scan (plan section 9): before a developer branch or pull request text goes to
 * GitHub, make sure it carries nothing a person wrote in the report, its thread or the draft it
 * was filed from, and names nobody involved. Pure functions: no I/O, no clock.
 *
 * How text is compared: both sides are lower-cased, accents and punctuation are dropped, and the
 * outgoing text is searched for any run of `windowWords` consecutive words of a private source.
 * Runs made of everyday words ("the page does not load when") are ignored: a run only counts when
 * it holds at least `minDistinctive` words that are neither common English nor Halley's own
 * vocabulary. Email addresses and full names are matched exactly (case-insensitive).
 */

export interface PrivateSource {
  /** Where the text comes from, for the finding ("report", "thread", "draft conversation"). */
  label: string;
  text: string;
}

export interface OutgoingText {
  /** What is being sent, for the finding ("diff", "pull request text"). */
  where: string;
  text: string;
}

export interface PrivacyFinding {
  where: string;
  source: string;
  kind: 'phrase' | 'email' | 'name';
  /** The matching words (normalised), never more than the window. */
  excerpt: string;
}

export interface PrivacyScanInput {
  outgoing: OutgoingText[];
  sources: PrivateSource[];
  /** Full names of the people involved (reporter, the person it was filed for). */
  names?: string[];
  /** Their email addresses. Addresses found inside the sources are added automatically. */
  emails?: string[];
  windowWords?: number;
  minDistinctive?: number;
  /** Stop after this many findings. */
  maxFindings?: number;
}

export interface PrivacyScanResult {
  ok: boolean;
  findings: PrivacyFinding[];
}

export const DEFAULT_WINDOW_WORDS = 5;
export const DEFAULT_MIN_DISTINCTIVE = 3;

/** Everyday English: a run of these says nothing about anyone. */
const COMMON_WORDS = new Set(
  `a about above after again all also am an and any are as at be because been before being below between both but by can
   cannot could did do does doing done down during each even every few for from further get gets got had has have having he
   her here hers him his how i if in into is it its itself just like make makes me more most much my no nor not now of off
   on once one only or other our ours out over own please same she should so some still such than that the their theirs
   them then there these they this those through to too under until up us very want wants was we were what when where which
   while who whom why will with without would you your yours yes ok okay thanks thank hello hi
   when click clicked clicking try tried trying see sees saw seen show shows showed shown shows nothing something anything
   work works worked working happen happens happened need needs needed use uses used using go goes went open opens opened
   new old first last next time times way thing things back made right wrong instead after again always never sometimes`
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * Halley's own vocabulary and common programming words: they appear in any honest description of
 * a problem with Halley and in any code, so they do not make a run of words private.
 */
const DOMAIN_WORDS = new Set(
  `halley page pages site website draft drafts publish published publishing preview button buttons link links menu screen
   editor edit edits editing change changes changed changing save saved saving load loads loaded loading error errors
   message messages image images picture pictures photo photos upload uploads uploaded file files folder text title
   heading header footer list item items form field fields report reports version improved normal account sign signed
   email emails browser mobile phone desktop test tests testing expect expected should describe function return returns
   const let var true false null undefined import export from string number boolean type interface class async await
   render renders rendered component components click input output value values data result results user users name names
   check checks fix fixes fixed bug bugs feature features request requests response add adds added remove removes removed
   update updates updated create creates created delete deletes deleted show hide open close start stop
   does did doesnt dont cant wont isnt appear appears appeared display displays displayed fail fails failed failing
   pass passes passed passing break breaks broken broke`
    .split(/\s+/)
    .filter(Boolean),
);

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;

/** Lower-case words of `text`, accents and punctuation dropped. */
export function normaliseWords(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isDistinctive(word: string): boolean {
  if (word.length < 3) return false;
  if (/^\d+$/.test(word)) return word.length >= 5;
  return !COMMON_WORDS.has(word) && !DOMAIN_WORDS.has(word);
}

/** Every run of `size` consecutive words of `words` that is distinctive enough to count. */
export function distinctiveWindows(words: string[], size: number, minDistinctive: number): Set<string> {
  const out = new Set<string>();
  if (words.length < size) return out;
  let distinct = 0;
  const flags = words.map(isDistinctive);
  for (let i = 0; i < words.length; i++) {
    if (flags[i]) distinct += 1;
    if (i >= size && flags[i - size]) distinct -= 1;
    if (i >= size - 1 && distinct >= minDistinctive) out.add(words.slice(i - size + 1, i + 1).join(' '));
  }
  return out;
}

/** Only what a diff adds can leak: `+` lines without the `+++` file headers. Other text is returned whole. */
export function addedLinesOfDiff(diff: string): string {
  if (!/^diff --git /m.test(diff)) return diff;
  return diff
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .map((line) => line.slice(1))
    .join('\n');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function scanForPrivateText(input: PrivacyScanInput): PrivacyScanResult {
  const size = Math.max(2, input.windowWords ?? DEFAULT_WINDOW_WORDS);
  const minDistinctive = Math.min(size, input.minDistinctive ?? DEFAULT_MIN_DISTINCTIVE);
  const maxFindings = input.maxFindings ?? 20;
  const findings: PrivacyFinding[] = [];
  const seen = new Set<string>();
  const add = (f: PrivacyFinding) => {
    const key = `${f.where}|${f.kind}|${f.excerpt}`;
    if (seen.has(key) || findings.length >= maxFindings) return;
    seen.add(key);
    findings.push(f);
  };

  const sourceWindows = input.sources.map((s) => ({
    label: s.label,
    windows: distinctiveWindows(normaliseWords(s.text), size, minDistinctive),
  }));

  // Addresses: the ones given, plus any that appear inside the private sources
  const emails = new Map<string, string>();
  for (const e of input.emails ?? []) if (e.trim()) emails.set(e.trim().toLowerCase(), 'people involved');
  for (const s of input.sources) {
    for (const m of s.text.match(EMAIL_RE) ?? []) if (!emails.has(m.toLowerCase())) emails.set(m.toLowerCase(), s.label);
  }
  // Names: full names only (two words or more). A single first name such as "Grace" or "Mark" is an
  // ordinary word far too often to block on.
  const names = [...new Set((input.names ?? []).map((n) => n.trim()).filter((n) => normaliseWords(n).length >= 2))];

  for (const out of input.outgoing) {
    const text = addedLinesOfDiff(out.text);
    const lower = text.toLowerCase();
    for (const [email, source] of emails) {
      if (lower.includes(email)) add({ where: out.where, source, kind: 'email', excerpt: email });
    }
    for (const name of names) {
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])${normaliseWords(name).map(escapeRegExp).join('[^\\p{L}\\p{N}]+')}($|[^\\p{L}\\p{N}])`, 'iu');
      if (re.test(text.normalize('NFKD').replace(/[̀-ͯ]/g, ''))) {
        add({ where: out.where, source: 'people involved', kind: 'name', excerpt: name });
      }
    }
    const words = normaliseWords(text);
    if (words.length >= size && sourceWindows.some((s) => s.windows.size > 0)) {
      for (let i = 0; i + size <= words.length && findings.length < maxFindings; i++) {
        const run = words.slice(i, i + size).join(' ');
        for (const s of sourceWindows) {
          if (s.windows.has(run)) {
            add({ where: out.where, source: s.label, kind: 'phrase', excerpt: run });
            // Skip ahead: one finding per overlapping stretch is enough
            i += size - 1;
            break;
          }
        }
      }
    }
  }
  return { ok: findings.length === 0, findings };
}

/** Every piece of text inside a stored transcript (`transcript_captures.transcript_json`). */
export function transcriptText(transcriptJson: string, maxChars = 2_000_000): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(transcriptJson);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    // Not JSON: treat the raw capture as the text, which is the safe direction for a privacy check
    return transcriptJson.slice(0, maxChars);
  }
  const parts: string[] = [];
  let total = 0;
  const walk = (value: unknown, depth: number): void => {
    if (total >= maxChars || depth > 12) return;
    if (typeof value === 'string') {
      if (value.length >= 12) {
        parts.push(value);
        total += value.length;
      }
    } else if (Array.isArray(value)) {
      for (const v of value) walk(v, depth + 1);
    } else if (value && typeof value === 'object') {
      for (const v of Object.values(value)) walk(v, depth + 1);
    }
  };
  walk(parsed, 0);
  return parts.join('\n').slice(0, maxChars);
}

/** What the developer is told when the scan blocks a change (a `repair` job, reason `reviewer`). */
export function privacyRepairDetail(result: PrivacyScanResult): string {
  const kinds = new Set(result.findings.map((f) => f.kind));
  const what = [
    kinds.has('phrase') ? 'wording copied from the report or the draft' : '',
    kinds.has('email') ? 'an email address of a real person' : '',
    kinds.has('name') ? 'the name of a real person' : '',
  ].filter(Boolean);
  const places = [...new Set(result.findings.map((f) => f.where))];
  return [
    `The change cannot be shared as it is: ${places.join(' and ')} contain${places.length === 1 ? 's' : ''} ${what.join(', ')}.`,
    'Test data must be invented. Replace every such text in the code, tests, fixtures and in your summary with made-up content,',
    'and describe the problem in your own words without quoting anyone.',
    `Number of places found: ${result.findings.length}.`,
  ].join(' ');
}
