/**
 * Every email Halley sends: one plain-text template, one stored recipient per message (never
 * reply-all, never Cc, never Reply-To), a status tag in the subject, the Halley AI signature.
 */
import type { MailDriver } from './drivers.js';
import { buildMail } from './mime.js';
import type { EmailStore } from './store.js';
import type { SkippedFile, TurnOutcome } from './agent-bridge.js';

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

  async send(kind: OutboundKind, to: Recipient, subject: string, body: string | { text: string; html: string; quotedText?: string | null }, thread: ThreadRef = { rootSessionId: null, sessionId: null }, extraHeaders: Record<string, string> = {}): Promise<string | null> {
    const driver = this.deps.driver();
    if (!driver) return null;
    const mailbox = this.deps.mailbox();
    const domain = mailbox.split('@')[1] || 'halley.local';
    const messageId = `<halley.${this.deps.randomUUID()}@${domain}>`.toLowerCase();
    const text = typeof body === 'string' ? body : body.text;
    // The email being answered, quoted below the signature as mail clients do
    const quoted = typeof body === 'string' ? null : (body.quotedText ?? null);
    const html = typeof body === 'string' ? null : body.html;
    const references = [...(thread.references ?? [])];
    if (thread.inReplyTo && !references.includes(thread.inReplyTo)) references.push(thread.inReplyTo);
    const mime = buildMail({
      from: { name: 'Halley AI', address: mailbox },
      to: [{ name: to.name ?? '', address: to.address }],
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

const STATUS_TAG: Record<TurnOutcome['status'], string> = {
  ready: 'Ready',
  question: 'Question',
  no_change: 'No change',
  failed: "Couldn't run",
};

/** First line of the one email per session: what happened, and that the next step is in Halley. */
const STATUS_LINE: Record<TurnOutcome['status'], string> = {
  ready: 'Halley made the change. It is not live yet: check it and publish it in Halley.',
  question: 'Halley has a question before going further. Answer it in Halley.',
  no_change: 'Halley did not change anything. See why in Halley.',
  failed: "Halley couldn't run this request. Open it in Halley to try again.",
};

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
  if (by('type').length) out.push(`Couldn't use: ${by('type').join(', ')} (only images, PDFs and Word .docx files)`);
  if (by('damaged').length) out.push(`Couldn't read: ${by('damaged').join(', ')} — the file seems damaged; send it again, or as a PDF`);
  if (by('old_doc').length) out.push(`Couldn't read: ${by('old_doc').join(', ')} — save it as .docx or PDF and send it again`);
  if (by('limit').length) out.push(`Over the limit: ${by('limit').join(', ')} — reply in this thread with the rest`);
  if (by('heic').length) out.push(`Couldn't read: ${by('heic').join(', ')} — On iPhone: Settings › Camera › Formats › Most Compatible`);
  if (by('error').length) out.push(`Couldn't attach: ${by('error').join(', ')}`);
  return out;
}

const OPEN_LABEL = 'Open in Halley';

export function statusEmail(opts: {
  outcome: TurnOutcome;
  /** The watched mailing list whose post this is about (nobody asked Halley directly). */
  watchedList?: string | null;
  title: string;
  link: string;
  /** The button's words (default "Open in Halley"). */
  linkLabel?: string;
  skipped: SkippedFile[];
  takeOverLink?: string | null;
  alsoOpen?: string[];
  /** The request this answers (the sender's own words), quoted in the HTML version. */
  request?: { from: string; text: string } | null;
  /** The whole email this answers, quoted at the end the way mail clients do, so replies carry it. */
  quote?: QuotedEmail | null;
}): { subject: string; body: string; html: string; quotedText: string | null } {
  const about = opts.watchedList ? `About a post to ${opts.watchedList}. Only you got this email, not the list.` : null;
  const lines: string[] = [STATUS_LINE[opts.outcome.status], ...(about ? [about] : []), '', `${opts.linkLabel ?? OPEN_LABEL}: ${opts.link}`];
  if (opts.takeOverLink) lines.push(`Take over: ${opts.takeOverLink}`);
  lines.push('');
  const skipped = skippedLines(opts.skipped);
  if (skipped.length) lines.push(...skipped, '');
  if (opts.alsoOpen?.length) {
    for (const a of opts.alsoOpen) lines.push(`Also open: ${a}`);
    lines.push('');
  }
  if (opts.outcome.summary?.trim()) lines.push('What Halley said:', '', markdownToPlain(opts.outcome.summary), '');
  lines.push('---', REPLY_NOTE);
  return {
    subject: `[Halley: ${STATUS_TAG[opts.outcome.status]}] ${opts.title}`,
    body: lines.join('\n'),
    html: emailHtml({
      heading: opts.watchedList ? `Halley read a post to ${opts.watchedList}` : 'Halley worked on your request',
      badge: STATUS_BADGE[opts.outcome.status],
      preheader: STATUS_LINE[opts.outcome.status],
      note: REPLY_NOTE,
      summary: opts.outcome.summary,
      title: opts.title,
      link: opts.link,
      linkLabel: opts.linkLabel,
      takeOverLink: opts.takeOverLink,
      request: opts.request,
      quote: opts.quote,
      notes: [...(about ? [about] : []), ...skipped, ...(opts.alsoOpen ?? []).map((a) => `Also open: ${a}`)],
    }),
    quotedText: opts.quote ? quotePlain(opts.quote) : null,
  };
}

/** The email when a request needed no change: why, and nothing to open (its draft is removed). */
export function nothingToDoEmail(opts: {
  summary: string;
  title: string;
  request: { from: string; text: string };
  quote: QuotedEmail;
}): { subject: string; body: string; html: string; quotedText: string } {
  return {
    subject: `[Halley: Nothing to do] ${opts.title}`,
    body: [NOTHING_TO_DO_LINE, '', markdownToPlain(opts.summary), '', '---', NOTHING_TO_DO_REPLY_NOTE].join('\n'),
    html: emailHtml({
      heading: 'Halley read your email',
      badge: { icon: '&ndash;', label: 'Nothing to change on the website', color: '#44474d', bg: '#eceef1' },
      preheader: NOTHING_TO_DO_LINE,
      note: NOTHING_TO_DO_REPLY_NOTE,
      summary: opts.summary,
      title: opts.title,
      link: null,
      request: opts.request,
      quote: opts.quote,
      notes: [],
    }),
    quotedText: quotePlain(opts.quote),
  };
}

const NOTHING_TO_DO_LINE = 'Halley read your email. There was nothing to change on the website.';
const NOTHING_TO_DO_REPLY_NOTE = 'If something should change after all, reply to this email and say what: Halley will start on it.';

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

const REPLY_NOTE = 'Reply in Halley, not by email: Halley does not read replies to this email (they wait in the session until someone adds them). To hand this to someone, reply-all and add them.';

interface Badge {
  icon: string;
  label: string;
  color: string;
  bg: string;
}

const STATUS_BADGE: Record<TurnOutcome['status'], Badge> = {
  ready: { icon: '&#10003;', label: 'Ready to check &middot; not live yet', color: '#1e6b3a', bg: '#e6f4ea' },
  question: { icon: '?', label: 'Halley has a question', color: '#8a5a00', bg: '#fef3d6' },
  no_change: { icon: '&ndash;', label: 'No change made', color: '#44474d', bg: '#eceef1' },
  failed: { icon: '!', label: "Couldn't run", color: '#a1281d', bg: '#fce8e6' },
};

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
function emailHtml(opts: {
  heading: string;
  badge: Badge;
  preheader: string;
  note: string;
  summary: string;
  title: string;
  /** Null when there is no draft to open: no buttons. */
  link: string | null;
  linkLabel?: string;
  takeOverLink?: string | null;
  request?: { from: string; text: string } | null;
  quote?: QuotedEmail | null;
  notes: string[];
}): string {
  const b = opts.badge;
  const font = 'font-family:Arial,Helvetica,sans-serif';
  const muted = `${font};color:#5f6368;font-size:13px;line-height:19px;mso-line-height-rule:exactly`;
  const circle = (content: string, bg: string, color: string) =>
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="32" height="32" align="center" valign="middle" bgcolor="${bg}" style="width:32px;height:32px;border-radius:16px;background-color:${bg};color:${color};${font};font-size:15px;font-weight:bold;line-height:32px;mso-line-height-rule:exactly">${content}</td></tr></table>`;
  const rows: string[] = [];
  rows.push(
    `<tr><td style="padding:0 0 16px 0;border-bottom:1px solid #e0e0e0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="44" valign="middle">${circle(b.icon, b.bg, b.color)}</td><td valign="middle" style="${font};font-size:18px;line-height:24px;color:#202124">${b.label}</td></tr></table></td></tr>`,
  );
  if (opts.request?.text.trim()) {
    const req = opts.request.text.trim();
    const short = req.length > 600 ? `${req.slice(0, 600).trimEnd()}…` : req;
    rows.push(
      `<tr><td style="padding:16px 0 0 0"><p style="margin:0 0 8px 0;${muted}">Your request</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border:1px solid #dadce0;border-radius:8px;padding:12px 16px;${font};font-size:14px;line-height:21px;mso-line-height-rule:exactly;color:#202124">${escapeHtml(short).replace(/\n/g, '<br>')}</td></tr></table><p style="margin:6px 0 0 0;${muted}">${escapeHtml(opts.request.from)}</p></td></tr>`,
    );
  }
  if (opts.summary.trim()) {
    rows.push(
      `<tr><td style="padding:20px 0 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td width="44" valign="top">${circle('H', '#3b5bdb', '#ffffff')}</td><td valign="top" style="${font};font-size:14px;line-height:21px;mso-line-height-rule:exactly;color:#3c4043"><p style="margin:6px 0 8px 0;${font};font-size:15px;font-weight:bold;color:#202124">Halley</p>${markdownToHtml(opts.summary)}</td></tr></table></td></tr>`,
    );
  }
  const { notes } = opts;
  if (notes.length) rows.push(`<tr><td style="padding:8px 0 0 0;${muted}">${notes.map(escapeHtml).join('<br>')}</td></tr>`);
  const button = (href: string, label: string, primary: boolean) =>
    `<td align="center" bgcolor="${primary ? '#1a56db' : '#ffffff'}" style="border-radius:20px;background-color:${primary ? '#1a56db' : '#ffffff'};${primary ? '' : 'border:1px solid #dadce0;'}mso-padding-alt:10px 20px"><a href="${escapeHtml(href)}" target="_blank" style="display:inline-block;padding:10px 20px;${font};font-size:14px;line-height:20px;font-weight:bold;color:${primary ? '#ffffff' : '#1a56db'};text-decoration:none;border-radius:20px">${label}</a></td>`;
  const buttons = opts.link ? [button(opts.link, opts.linkLabel ?? OPEN_LABEL, true)] : [];
  if (opts.takeOverLink) buttons.push('<td width="12">&nbsp;</td>', button(opts.takeOverLink, 'Take over', false));
  if (buttons.length) rows.push(
    `<tr><td align="right" style="padding:20px 0 0 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0" align="right"><tr>${buttons.join('')}</tr></table></td></tr>`,
  );
  const preheader = escapeHtml(opts.preheader);
  const chipStyle = `${font};font-size:14px;line-height:20px;color:#202124;text-decoration:none`;
  const chip = opts.link ? `<a href="${escapeHtml(opts.link)}" target="_blank" style="${chipStyle}">${escapeHtml(opts.title)}</a>` : `<span style="${chipStyle}">${escapeHtml(opts.title)}</span>`;
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="x-apple-disable-message-reformatting"><title>${escapeHtml(opts.title)}</title></head>
<body style="margin:0;padding:0;background-color:#ffffff">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#ffffff">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff"><tr><td align="center" style="padding:24px 12px">
<!--[if mso]><table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:640px">
<tr><td style="padding:0 0 12px 0;${font};font-size:20px;line-height:26px;color:#202124">${opts.heading}</td></tr>
<tr><td style="padding:0 0 20px 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="border:1px solid #dadce0;border-radius:18px;padding:7px 14px">${chip}</td></tr></table></td></tr>
<tr><td style="border:1px solid #dadce0;border-radius:12px;padding:20px 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join('')}</table></td></tr>
<tr><td style="padding:16px 4px 0 4px;${muted}">${escapeHtml(opts.note)}<br><br>Halley AI &middot; church website assistant &middot; automated reply</td></tr>
${opts.quote ? `<tr><td style="padding:24px 4px 0 4px;${font};font-size:13px;line-height:19px;color:#5f6368">${escapeHtml(quoteAttribution(opts.quote))}<blockquote style="margin:8px 0 0 0;padding:0 0 0 12px;border-left:2px solid #dadce0;color:#5f6368">${escapeHtml(opts.quote.text.trim()).replace(/\r?\n/g, '<br>')}</blockquote></td></tr>` : ''}
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
}

export const COURTESY = {
  subject: 'Your message to the church website',
  body: "Thanks for your message. Halley, the church's website assistant, only makes changes for church staff, so nothing has changed. Your message has been passed to the person who handled this request.",
};
