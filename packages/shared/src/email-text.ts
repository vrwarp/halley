/**
 * Plain-text email clean-up shared by the control plane (what the agent reads) and the web app
 * (showing emails, including ones stored before the clean-up existed).
 */

/**
 * A line that lost its `>` because a mail client re-wrapped a long quoted line (Gmail plain text):
 * it directly follows a long quoted line, with no blank line between.
 */
export function isQuoteContinuation(lines: string[], i: number): boolean {
  const line = lines[i] ?? '';
  const prev = lines[i - 1] ?? '';
  return line.trim() !== '' && !/^>/.test(line) && /^>/.test(prev) && prev.length >= 50;
}

/** True when every non-blank line is quoted, allowing for re-wrapped continuation lines. */
export function allQuoted(lines: string[], from = 0): boolean {
  let any = false;
  for (let i = from; i < lines.length; i++) {
    const l = lines[i]!;
    if (!l.trim()) continue;
    if (/^>/.test(l)) any = true;
    else if (!(i > from && isQuoteContinuation(lines, i))) return false;
  }
  return any;
}

/** Strips one level of `>` quoting; a re-wrapped continuation line is joined back onto its line. */
export function unquote(lines: string[]): string {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && isQuoteContinuation(lines, i) && out.length) out[out.length - 1] = `${out[out.length - 1]!.replace(/\s+$/, '')} ${lines[i]!.trim()}`;
    else out.push(lines[i]!.replace(/^>\s?/, ''));
  }
  return out.join('\n');
}

// Lists, quotes, bold headings (*Title*), headings, tables and [image: …] / [cid:…] placeholders
const LIST_OR_STRUCTURE = /^\s*([-*+•]\s|\d{1,2}[.)]\s|>|\*\S|#|\||\[)/;

/**
 * Undoes plain-text email artefacts so people and the agent read whole sentences:
 * - `<https://…>` link brackets (Gmail writes links as "text <url>")
 * - hard line wraps at ~70–78 characters (Gmail, Outlook plain text). Only when the text clearly is
 *   hard-wrapped; lists, quotes and short lines (poems, addresses, sign-offs) are left alone.
 */
export function tidyEmailText(text: string): string {
  const t = text
    .replace(/<((?:https?|mailto):[^\s<>]+)>/gi, (_m, u: string) => u.replace(/^mailto:/i, ''))
    // Gmail's auto-linked phone numbers: "510.581.1630 <(510)%20581-1630>"
    .replace(/ ?<\(\d{3}\)%20\d{3}-\d{4}>/g, '');
  const lines = t.split('\n');
  const lengths = lines.map((l) => l.trimEnd().length).filter((n) => n > 0 && n <= 80); // longer lines are links or already joined
  const width = Math.max(0, ...lengths);
  const nearWidth = lengths.filter((n) => n >= width - 12).length;
  if (width < 66 || width > 80 || nearWidth < 2) return t;
  const out: string[] = [];
  let prevRaw: string | undefined; // the previous line as it was, before any joining
  for (const line of lines) {
    const prev = out[out.length - 1];
    const joinable =
      prev !== undefined &&
      prevRaw !== undefined &&
      prevRaw.trim() !== '' &&
      line.trim() !== '' &&
      prevRaw.trimEnd().length >= width - 18 &&
      !/https?:\/\/\S+$/.test(prevRaw.trimEnd()) &&
      !/^\s*\[[^\]]*\]\s*$/.test(prevRaw) && // an [image: …] placeholder stays on its own line
      !LIST_OR_STRUCTURE.test(line);
    if (joinable) out[out.length - 1] = `${prev.trimEnd()} ${line.trim()}`;
    else out.push(line);
    prevRaw = line;
  }
  return out.join('\n');
}


/**
 * For showing an email that may predate the clean-up: mostly-quoted text loses its `>` marks
 * (all levels), then links and hard wraps are tidied.
 */
export function cleanEmailForDisplay(text: string): string {
  let t = text.replace(/\r\n/g, '\n');
  for (let i = 0; i < 6; i++) {
    const lines = t.split('\n');
    const nonBlank = lines.filter((l) => l.trim());
    const quoted = nonBlank.filter((l) => /^>/.test(l)).length;
    if (!nonBlank.length || quoted < nonBlank.length / 2) break;
    t = unquote(lines);
  }
  return tidyEmailText(t);
}

/**
 * The agent ends its reply with this line when an email needs no change to the website. The control
 * plane then closes the request (a short email to the sender, no draft); people never see the mark.
 */
export const NOTHING_TO_DO_MARK = '[[nothing-to-do]]';
const NOTHING_TO_DO_LAST_LINE = /(?:^|\n)[ \t]*[`*]*\[\[nothing-to-do\]\][`*]*\s*$/i;

/** Splits the mark off a reply. Only a last line of its own counts. */
export function splitNothingToDo(reply: string): { text: string; nothingToDo: boolean } {
  const text = reply.replace(NOTHING_TO_DO_LAST_LINE, '');
  return text === reply ? { text: reply, nothingToDo: false } : { text: text.trimEnd(), nothingToDo: true };
}
