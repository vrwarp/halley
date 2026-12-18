/**
 * What may go to GitHub. A case's issue is built from Halley's own wording, codes, routes, ids,
 * timings, versions and Halley's own stack frames; what the person typed is never put in it. As a
 * second line, the finished title and body are scrubbed: email addresses, the names of people
 * Halley knows and the person's typed words are replaced. They stay in Halley, and the issue
 * names the case.
 */
import type { HelpStackFrame } from '@halley/shared';

/** What a scrubbed part reads instead. */
export const LEFT_OUT = '[left out]';

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export interface ScrubPeople {
  /** People Halley knows (users, people filed for, email senders). */
  people: Array<{ name?: string | null; email?: string | null }>;
  /** The person's own typed words on this case (their words, typed replies). */
  typed: string[];
}

/** Halley's own words in the issue: never scrubbed as a name on their own (someone called "Help Desk"). */
const OWN_WORDS = new Set(
  'Halley Help Cause Evidence Reproduced Reporter Seen Fingerprint What Expected Steps Replay Admins Server Crash Since Device Stitched Already Suspected Severity Versions Similar Paste Reproduce Case Failing Write Closing Blocks Nothing Check Trigger Stuck Run Node Astro The One Not Problem Idea Publish Preview Draft Editor Admin Page Pages Restart'.split(' '),
);

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Replaces emails, known names and the person's typed words in outward text. */
export class Scrubber {
  private readonly patterns: RegExp[];

  constructor(p: ScrubPeople) {
    const phrases = new Set<string>();
    const names = new Set<string>();
    for (const person of p.people) {
      const email = person.email?.trim();
      if (email) phrases.add(email);
      const name = person.name?.trim();
      if (name && !name.includes('@')) {
        if (/\s/.test(name)) phrases.add(name);
        // Single names are matched as capitalised words only ("Will", not "will")
        for (const part of name.split(/\s+/)) {
          const word = part.charAt(0).toUpperCase() + part.slice(1);
          if (part.length >= 3 && !OWN_WORDS.has(word)) names.add(word);
        }
      }
    }
    for (const t of p.typed) {
      for (const line of t.split('\n')) {
        const s = line.trim();
        if (s.length >= 6) phrases.add(s);
      }
    }
    // Longest first, so a full name goes before its first name
    const sorted = [...phrases].sort((a, b) => b.length - a.length);
    this.patterns = [
      ...sorted.map((s) => new RegExp(escapeRe(s), 'gi')),
      ...[...names].map((n) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(n)}(?![\\p{L}\\p{N}])`, 'gu')),
    ];
  }

  text(s: string): string {
    let out = s.replace(EMAIL_RE, LEFT_OUT);
    for (const re of this.patterns) out = out.replace(re, LEFT_OUT);
    return out;
  }
}

/** Halley's own source files only (as `normalizeStack` keeps them); anything else is dropped. */
const HALLEY_FILE = /^(assets\/[A-Za-z0-9_.-]+\.js|(control-plane|workspace-runner|shared|web|astro-dev-edit)\/(dist|src)\/[A-Za-z0-9_./-]+\.(js|ts|tsx|mjs))$/;

export function exportableFrame(f: HelpStackFrame): HelpStackFrame | null {
  if (!HALLEY_FILE.test(f.file)) return null;
  return { file: f.file, ...(f.line !== undefined ? { line: f.line } : {}), ...(f.col !== undefined ? { col: f.col } : {}), ...(f.fn && /^[A-Za-z0-9_$.<>]{1,80}$/.test(f.fn) ? { fn: f.fn } : {}) };
}
