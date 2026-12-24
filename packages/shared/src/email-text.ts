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
 * The agent ends its reply to an email with one of these on a line of its own, so the control plane
 * knows what the reply is without guessing from its words. People never see them.
 */
export const REPLY_MARKS = {
  /** It changed the website in this turn. */
  changed: '[[changed]]',
  /** It needs an answer before going on. */
  question: '[[question]]',
  /** No change was needed. A new email's empty draft is then removed. */
  nothingToDo: '[[nothing-to-do]]',
  /** The email was not meant for it, or needs no answer: nothing is sent. */
  noReply: '[[no-reply]]',
  /** Beside another mark: put the draft's card in the email although nothing changed. */
  showDraft: '[[show-draft]]',
} as const;
export type ReplyMark = keyof typeof REPLY_MARKS;

const MARK_BY_TEXT = new Map(Object.entries(REPLY_MARKS).map(([k, v]) => [v as string, k as ReplyMark]));
const LAST_LINE_MARKS = /(?:^|\n)[ \t]*((?:[`*]*\[\[[a-z-]+\]\][`*]*[ \t]*)+)\s*$/i;

/** Splits the marks off the end of a reply. Only known marks, on last lines of their own, count. */
export function splitReplyMarks(reply: string): { text: string; marks: Set<ReplyMark> } {
  const marks = new Set<ReplyMark>();
  let text = reply;
  for (;;) {
    const m = LAST_LINE_MARKS.exec(text);
    const found = (m?.[1]!.toLowerCase().match(/\[\[[a-z-]+\]\]/g) ?? []).map((t) => MARK_BY_TEXT.get(t));
    if (!m || found.some((k) => !k)) break;
    for (const k of found) marks.add(k!);
    text = text.slice(0, m.index).trimEnd();
  }
  return { text: marks.size ? text : reply, marks };
}
