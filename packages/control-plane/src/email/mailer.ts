/**
 * Every email Halley sends. Answers to people read like a normal reply in their own conversation, with
 * a card for the draft when there is something to look at (`replyEmail`). They go to the person who
 * asked, with a Cc only for Halley users who were on the email: never reply-all, never to outsiders.
 */
import type { MailDriver } from './drivers.js';
import { buildMail } from './mime.js';
import type { EmailStore } from './store.js';
import type { SkippedFile } from './agent-bridge.js';

export const SIGNATURE = '— Halley AI\nChurch website assistant · automated reply';

export type OutboundKind =
  | 'status'
  | 'live'
  | 'courtesy'
  | 'digest'
  | 'cert'
  | 'alias'
  | 'selftest'
  | 'alert';

export interface Recipient {
  address: string;
  name?: string;
  userId?: string | null;
}

export interface ThreadRef {
  rootSessionId: string | null;
  sessionId: string | null;
  inReplyTo?: string | null;
  references?: string[];
}

export function cleanSubject(subject: string): string {
  let s = subject.trim();
  for (;;) {
    const next = s.replace(/^\s*(re|fwd?|fw|aw|sv)\s*:\s*/i, '').replace(/^\[Halley:[^\]]*\]\s*/i, '');
    if (next === s) break;
    s = next;
  }
  return s || 'Website update';
}

export interface MailBody {
  text: string;
  html: string;
  quotedText?: string | null;
  cc?: Recipient[];
  images?: Array<{ contentId: string; contentType: string; data: Buffer }>;
}

export class Mailer {
  constructor(
    private deps: {
      driver: () => MailDriver | null;
      store: EmailStore;
      mailbox: () => string;
      randomUUID: () => string;
      now: () => Date;
      onEvent?: (level: 'info' | 'error', summary: string, detail: Record<string, unknown>) => void;
    },
  ) {}

  async send(kind: OutboundKind, to: Recipient, subject: string, body: string | MailBody, thread: ThreadRef = { rootSessionId: null, sessionId: null }, extraHeaders: Record<string, string> = {}): Promise<string | null> {
    const driver = this.deps.driver();
    if (!driver) return null;
    const mailbox = this.deps.mailbox();
    const domain = mailbox.split('@')[1] || 'halley.local';
    const messageId = `<halley.${this.deps.randomUUID()}@${domain}>`.toLowerCase();
    const rich = typeof body === 'string' ? null : body;
    const text = typeof body === 'string' ? body : body.text;
    // The email being answered, quoted below the signature as mail clients do
    const quoted = typeof body === 'string' ? null : (body.quotedText ?? null);
    const html = typeof body === 'string' ? null : body.html;
    const references = [...(thread.references ?? [])];
    if (thread.inReplyTo && !references.includes(thread.inReplyTo)) references.push(thread.inReplyTo);
    const mime = buildMail({
      from: { name: 'Halley AI', address: mailbox },
      to: [{ name: to.name ?? '', address: to.address }],
      cc: rich?.cc?.map((r) => ({ name: r.name ?? '', address: r.address })),
      images: rich?.images,
      subject,
      text: `${text.trim()}\n\n${SIGNATURE}\n${quoted ? `\n${quoted}\n` : ''}`,
      html,
      messageId,
      inReplyTo: thread.inReplyTo ?? null,
      references,
      date: this.deps.now(),
      headers: {
        'Auto-Submitted': kind === 'courtesy' || kind === 'status' ? 'auto-replied' : 'auto-generated',
        'X-Auto-Response-Suppress': 'All',
        ...extraHeaders,
      },
    });
    const detail = { kind, to: to.address, subject, messageId, inReplyTo: thread.inReplyTo ?? null, sessionId: thread.sessionId };
    try {
      await driver.sendRaw(mime);
    } catch (err) {
      const e = err as Error & { diag?: unknown; status?: number; code?: string };
      this.deps.onEvent?.('error', `Sending "${kind}" email to ${to.address} failed: ${e.message}`, { ...detail, error: e.message, status: e.status, code: e.code, graph: e.diag });
      throw err;
    }
    this.deps.onEvent?.('info', `Sent "${kind}" email to ${to.address}`, detail);
    this.deps.store.recordOutbound({
      message_id: messageId,
      root_session_id: thread.rootSessionId,
      session_id: thread.sessionId,
      to_user_id: to.userId ?? null,
      to_address: to.address.toLowerCase(),
      kind,
      subject,
    });
    if (thread.rootSessionId) this.deps.store.addThreadMessage(messageId, thread.rootSessionId, 'out');
    return messageId;
  }
}

/**
 * The agent writes Markdown for the chat; email is plain text. Bold/italic/code marks and headings
 * are dropped, site-relative links become their text, full links become "text (url)".
 */
export function markdownToPlain(md: string): string {
  return md
    .replace(/\r\n/g, '\n')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, t: string, u: string) => (t === u ? u : `${t} (${u})`))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_](\S(?:[^*_\n]*?\S)?)[*_](?=[\s).,;:!?]|$)/gm, '$1$2')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^\s*[*+]\s+/gm, '- ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function skippedLines(skipped: SkippedFile[]): string[] {
  const out: string[] = [];
  const by = (r: SkippedFile['reason']) => skipped.filter((s) => s.reason === r).map((s) => s.filename);
  const type = by('type');
  const damaged = by('damaged');
  const oldDoc = by('old_doc');
  const limit = by('limit');
  const heic = by('heic');
  const error = by('error');
  if (type.length) out.push(`Couldn't use: ${type.join(', ')} (only images, PDFs, and Word .docx files)`);
  if (damaged.length) {
    out.push(
      `Couldn't read: ${damaged.join(', ')}. ${damaged.length === 1 ? 'The file seems damaged; send it again, or as a PDF.' : 'These files seem damaged; send them again, or as PDFs.'}`,
    );
  }
  if (oldDoc.length) {
    out.push(
      `Couldn't read: ${oldDoc.join(', ')}. ${oldDoc.length === 1 ? 'Save it as .docx or PDF and send it again.' : 'Save them as .docx or PDF and send them again.'}`,
    );
  }
  if (limit.length) out.push(`Over the limit: ${limit.join(', ')}. Reply in this thread with the rest.`);
  if (heic.length) out.push(`Couldn't read: ${heic.join(', ')}. On iPhone: Settings › Camera › Formats › Most Compatible.`);
  if (error.length) out.push(`Couldn't attach: ${error.join(', ')}`);
  return out;
}

/** The draft as a card under Halley's words. Everything on it comes from the draft itself, not from the agent. */
export interface DraftCard {
  kind: 'draft' | 'live';
  title: string;
  /** "Events page · 1 page changed", or when it went live. */
  detail: string;
  link: string;
  /** Someone this goes to can publish it: the button says so. */
  canPublish?: boolean;
  /** Before publishing: what changed, as a picture. */
  picture?: { contentId: string; contentType: string; data: Buffer } | null;
}

const CARD = {
  draft: { status: 'Not live yet', button: 'Review and publish', color: '#8a5a00', bg: '#fef3d6' },
  live: { status: 'Live on the website', button: 'Open in Halley', color: '#1e6b3a', bg: '#e6f4ea' },
} as const;

const buttonLabel = (c: DraftCard) => (c.kind === 'draft' && c.canPublish === false ? 'Open in Halley' : CARD[c.kind].button);

const REPLY_NOTE = 'Reply to this email to keep going. Nothing goes on the website until someone publishes it in Halley.';

/** The subject of an answer: the same conversation, so mail apps keep it together. */
export function replySubject(subject: string): string {
  return `Re: ${cleanSubject(subject)}`;
}

/** What Halley writes back: its words, then a card for the draft when there is something to look at. */
export function replyEmail(opts: {
  /** The agent's reply (Markdown). */
  words: string;
  card?: DraftCard | null;
  /** Shown small under the card: files that could not be used, other drafts on the same page, … */
  notes?: string[];
  /** A plain link when there is no card (for example when Halley could not start). */
  link?: { label: string; url: string } | null;
  /** The email this answers, quoted at the end the way mail clients do. */
  quote?: QuotedEmail | null;
}): MailBody {
  const { card, link } = opts;
  const notes = opts.notes ?? [];
  const lines = [markdownToPlain(opts.words), ''];
  if (card) lines.push(`${card.title} · ${CARD[card.kind].status}`, card.detail, `${buttonLabel(card)}: ${card.link}`, '');
  if (link) lines.push(`${link.label}: ${link.url}`, '');
  if (notes.length) lines.push(...notes, '');
  lines.push('---', REPLY_NOTE);
  return {
    text: lines.join('\n'),
    html: replyHtml(opts),
    quotedText: opts.quote ? quotePlain(opts.quote) : null,
    images: card?.picture ? [card.picture] : undefined,
  };
}

export interface QuotedEmail {
  /** "Tue, Dec 1, 2026 at 10:41 AM" in the church's time zone (Gmail's attribution style). */
  sent: string | null;
  fromName: string | null;
  fromAddress: string | null;
  text: string;
}

/** Gmail-style attribution line; thread-format's parseAttribution reads it back. */
export function quoteAttribution(q: QuotedEmail): string {
  const who = q.fromAddress ? `${q.fromName ? `${q.fromName} ` : ''}<${q.fromAddress}>` : (q.fromName ?? 'Someone');
  return `On ${q.sent ? `${q.sent}, ` : ''}${who} wrote:`;
}

/** Plain-text quote: attribution, then every line prefixed with "> ". */
export function quotePlain(q: QuotedEmail): string {
  const body = q.text.replace(/\r\n/g, '\n').trim().split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
  return `${quoteAttribution(q)}\n\n${body}`;
}

/** Gmail-like date for the attribution line, in the given time zone. */
export function quoteDate(d: Date, timeZone: string): string {
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone, ...o }).format(d);
  // Intl puts a narrow no-break space before AM/PM; mail clients write a plain space
  const time = part({ hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ');
  return `${part({ weekday: 'short' })}, ${part({ month: 'short' })} ${part({ day: 'numeric' })}, ${part({ year: 'numeric' })} at ${time}`;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function inlineMarkdownHtml(escaped: string): string {
  return escaped
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" style="color:#1a56db">$1</a>')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '<strong>$2</strong>')
    .replace(/(^|[\s(])[*_](\S(?:[^*_\n]*?\S)?)[*_](?=[\s).,;:!?]|$)/gm, '$1<em>$2</em>')
    .replace(/`([^`\n]+)`/g, '<code style="font-family:Menlo,Consolas,monospace;font-size:13px;background:#f1f3f4;padding:1px 4px;border-radius:4px">$1</code>');
}

/** The agent's chat Markdown as simple, email-safe HTML: paragraphs, bullet and numbered lists, inline marks. */
export function markdownToHtml(md: string): string {
  const blocks = escapeHtml(md.replace(/\r\n/g, '\n').trim()).split(/\n{2,}/);
  const p = 'margin:0 0 12px 0;line-height:21px;mso-line-height-rule:exactly';
  return blocks
    .map((block) => {
      const lines = block.split('\n');
      if (lines.every((l) => /^\s*([-*+]|\d+[.)])\s+/.test(l))) {
        const ordered = /^\s*\d/.test(lines[0]!);
        const items = lines.map((l) => `<li style="margin:0 0 6px">${inlineMarkdownHtml(l.replace(/^\s*([-*+]|\d+[.)])\s+/, ''))}</li>`).join('');
        // Outlook ignores padding on lists: indent with margin
        return ordered ? `<ol style="${p};margin-left:22px;padding:0">${items}</ol>` : `<ul style="${p};margin-left:22px;padding:0">${items}</ul>`;
      }
      const heading = /^#{1,6}\s+(.*)$/.exec(block);
      if (heading && lines.length === 1) return `<p style="${p};font-weight:600">${inlineMarkdownHtml(heading[1]!)}</p>`;
      return `<p style="${p}">${lines.map(inlineMarkdownHtml).join('<br>')}</p>`;
    })
    .join('');
}

/**
 * Email-client-safe HTML (Gmail, Outlook classic/new/web, Apple Mail): tables for layout with widths as
 * attributes (Gmail ignores div width/height), inline styles only (Gmail strips <style> blocks),
 * a fixed-width MSO table because classic Outlook ignores max-width, bgcolor attributes and
 * table-cell buttons (classic Outlook ignores padding on links and border-radius: square corners there).
 */
function replyHtml(opts: Parameters<typeof replyEmail>[0]): string {
  const font = 'font-family:Arial,Helvetica,sans-serif';
  const muted = `${font};color:#5f6368;font-size:13px;line-height:19px;mso-line-height-rule:exactly`;
  const { card, link, quote } = opts;
  const rows: string[] = [
    `<tr><td style="${font};font-size:14px;line-height:21px;mso-line-height-rule:exactly;color:#202124">${markdownToHtml(opts.words)}</td></tr>`,
  ];
  if (card) {
    const c = CARD[card.kind];
    const href = escapeHtml(card.link);
    const picture = card.picture
      ? `<tr><td style="border-bottom:1px solid #dadce0"><a href="${href}" target="_blank"><img src="cid:${card.picture.contentId}" width="390" alt="How ${escapeHtml(card.title)} will look" style="display:block;width:100%;max-width:390px;height:auto;border:0;border-radius:11px 11px 0 0"></a></td></tr>`
      : '';
    rows.push(
      `<tr><td style="padding:8px 0 0 0"><!--[if mso]><table role="presentation" width="392" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]--><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:392px;border:1px solid #dadce0;border-radius:12px;border-collapse:separate">${picture}<tr><td style="padding:14px 18px 18px 18px"><p style="margin:0 0 4px 0;${font};font-size:16px;line-height:22px;font-weight:bold;color:#202124">${escapeHtml(card.title)}</p><p style="margin:0 0 14px 0;${muted}"><span style="background-color:${c.bg};color:${c.color};font-weight:bold;padding:1px 6px">${c.status}</span> &nbsp;${escapeHtml(card.detail)}</p><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#1a56db" style="border-radius:20px;background-color:#1a56db;mso-padding-alt:10px 20px"><a href="${href}" target="_blank" style="display:inline-block;padding:10px 20px;${font};font-size:14px;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:20px">${buttonLabel(card)}</a></td></tr></table></td></tr></table><!--[if mso]></td></tr></table><![endif]--></td></tr>`,
    );
  }
  if (link) rows.push(`<tr><td style="padding:4px 0 0 0;${font};font-size:14px;line-height:21px"><a href="${escapeHtml(link.url)}" target="_blank" style="color:#1a56db">${escapeHtml(link.label)}</a></td></tr>`);
  if (opts.notes?.length) rows.push(`<tr><td style="padding:12px 0 0 0;${muted}">${opts.notes.map(escapeHtml).join('<br>')}</td></tr>`);
  rows.push(`<tr><td style="padding:20px 0 0 0;${muted}">${escapeHtml(REPLY_NOTE)}<br><br>Halley AI &middot; Church website assistant &middot; automated reply</td></tr>`);
  if (quote) {
    rows.push(
      `<tr><td style="padding:24px 0 0 0;${muted}">${escapeHtml(quoteAttribution(quote))}<blockquote style="margin:8px 0 0 0;padding:0 0 0 12px;border-left:2px solid #dadce0;color:#5f6368">${escapeHtml(quote.text.trim()).replace(/\r?\n/g, '<br>')}</blockquote></td></tr>`,
    );
  }
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="x-apple-disable-message-reformatting"><title>Halley</title></head>
<body style="margin:0;padding:0;background-color:#ffffff">
<!--[if mso]><table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="max-width:640px">${rows.join('')}</table>
<!--[if mso]></td></tr></table><![endif]-->
</body></html>`;
}

export const COURTESY = {
  subject: 'Your message about the church website',
  body: "Thanks for your message. Halley, the church's website assistant, only makes changes for church staff, so nothing has changed. Halley passed your message to the person working on this update.",
};
