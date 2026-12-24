/**
 * Minimal, dependency-free RFC 5322 / MIME reader and writer for email intake.
 *
 * Both mail drivers hand Halley the raw message (Graph's `/$value`, or an .eml file), so every
 * decision (sender checks, threading, the request/quoted split) is made from the same bytes.
 */
import crypto from 'node:crypto';
import { ignore } from '../log.js';

export interface HeaderField {
  name: string;
  /** Unfolded raw value (encoded-words not decoded). */
  value: string;
}

export interface MailAddress {
  name: string;
  address: string;
}

export interface MailAttachment {
  filename: string;
  contentType: string;
  data: Buffer;
  inline: boolean;
  contentId: string | null;
}

export interface ParsedMail {
  headers: HeaderField[];
  /** First header value by (case-insensitive) name, unfolded and with encoded-words decoded. */
  header(name: string): string | null;
  /** All values of a header, top (most recently added) first, raw. */
  headerAll(name: string): string[];
  from: MailAddress | null;
  sender: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  replyTo: MailAddress[];
  subject: string;
  messageId: string | null;
  inReplyTo: string[];
  references: string[];
  date: Date | null;
  text: string;
  html: string;
  attachments: MailAttachment[];
  /** Messages attached as message/rfc822 (forward-as-attachment), parsed. */
  attachedMessages: ParsedMail[];
}

const CRLF = '\r\n';

function splitHeaderBody(raw: string): { head: string; body: string } {
  const m = /\r?\n\r?\n/.exec(raw);
  if (!m) return { head: raw, body: '' };
  return { head: raw.slice(0, m.index), body: raw.slice(m.index + m[0].length) };
}

export function parseHeaderBlock(head: string): HeaderField[] {
  const lines = head.split(/\r?\n/);
  const fields: HeaderField[] = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && fields.length > 0) {
      fields[fields.length - 1]!.value += ' ' + line.trim();
      continue;
    }
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    fields.push({ name: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() });
  }
  return fields;
}

function decodeCharset(buf: Buffer, charset: string | null | undefined): string {
  const cs = (charset || 'utf-8').trim().toLowerCase().replace(/^"|"$/g, '');
  try {
    return new TextDecoder(cs === 'us-ascii' ? 'utf-8' : cs, { fatal: false }).decode(buf);
  } catch (err) {
    ignore(err, 'mime: unknown charset, decoding as UTF-8', { charset: cs }, 'debug');
    return buf.toString('utf8');
  }
}

function decodeQuotedPrintable(input: string, forHeader = false): Buffer {
  let s = input;
  if (forHeader) s = s.replace(/_/g, ' ');
  s = s.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '=' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const code = s.charCodeAt(i);
      if (code < 0x80) bytes.push(code);
      else bytes.push(...Buffer.from(ch, 'utf8'));
    }
  }
  return Buffer.from(bytes);
}

/** Decodes RFC 2047 encoded-words (=?charset?B|Q?...?=). */
export function decodeEncodedWords(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_m, charset: string, enc: string, text: string) => {
      const buf = enc.toUpperCase() === 'B' ? Buffer.from(text, 'base64') : decodeQuotedPrintable(text, true);
      return decodeCharset(buf, charset.split('*')[0]);
    });
}

/** Parses `type/sub; a=b; c="d"` (including RFC 2231 `name*=utf-8''...`). */
export function parseParamHeader(value: string | null): { value: string; params: Record<string, string> } {
  if (!value) return { value: '', params: {} };
  const parts: string[] = [];
  let cur = '';
  let inQuote = false;
  for (const ch of value) {
    if (ch === '"') inQuote = !inQuote;
    if (ch === ';' && !inQuote) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  const params: Record<string, string> = {};
  const continuations: Record<string, Array<{ idx: number; v: string; enc: boolean }>> = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    let key = p.slice(0, eq).trim().toLowerCase();
    let v = p.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
    const cont = /^(.+?)\*(\d+)(\*?)$/.exec(key);
    if (cont) {
      (continuations[cont[1]!] ??= []).push({ idx: Number(cont[2]), v, enc: cont[3] === '*' });
      continue;
    }
    if (key.endsWith('*')) {
      key = key.slice(0, -1);
      const m = /^([^']*)'[^']*'(.*)$/.exec(v);
      if (m) v = decodeCharset(Buffer.from(decodeURIComponentBytes(m[2]!)), m[1] || 'utf-8');
    }
    params[key] = decodeEncodedWords(v);
  }
  for (const [key, list] of Object.entries(continuations)) {
    list.sort((a, b) => a.idx - b.idx);
    let charset = 'utf-8';
    const bytes: number[] = [];
    for (const [i, part] of list.entries()) {
      let v = part.v;
      if (part.enc) {
        if (i === 0) {
          const m = /^([^']*)'[^']*'(.*)$/.exec(v);
          if (m) {
            charset = m[1] || 'utf-8';
            v = m[2]!;
          }
        }
        bytes.push(...decodeURIComponentBytes(v));
      } else bytes.push(...Buffer.from(v, 'utf8'));
    }
    params[key] = decodeCharset(Buffer.from(bytes), charset);
  }
  return { value: parts[0]!.trim().toLowerCase(), params };
}

function decodeURIComponentBytes(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '%' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      out.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(...Buffer.from(s[i]!, 'utf8'));
  }
  return out;
}

/** Parses an address list header (`"Doe, Jane" <jane@x.org>, bob@y.org`). */
export function parseAddressList(value: string | null): MailAddress[] {
  if (!value) return [];
  const decoded = decodeEncodedWords(value);
  const out: MailAddress[] = [];
  let cur = '';
  let inQuote = false;
  let inAngle = false;
  let depth = 0;
  const flush = () => {
    const part = cur.trim();
    cur = '';
    if (!part) return;
    const angle = /^(.*)<([^>]*)>\s*$/.exec(part);
    if (angle) {
      const name = angle[1]!.trim().replace(/^"|"$/g, '').replace(/\\(.)/g, '$1').trim();
      const address = angle[2]!.trim().toLowerCase();
      if (address.includes('@')) out.push({ name, address });
      return;
    }
    const bare = part.replace(/\(.*?\)/g, '').trim().toLowerCase();
    if (bare.includes('@') && !/\s/.test(bare)) out.push({ name: '', address: bare });
  };
  for (const ch of decoded) {
    if (ch === '"' && !inAngle) inQuote = !inQuote;
    else if (ch === '<' && !inQuote) inAngle = true;
    else if (ch === '>' && !inQuote) inAngle = false;
    else if (ch === '(' && !inQuote) depth++;
    else if (ch === ')' && !inQuote) depth = Math.max(0, depth - 1);
    if (ch === ',' && !inQuote && !inAngle && depth === 0) {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return out;
}

/** Extracts `<id>` tokens from Message-ID / In-Reply-To / References values. */
export function parseMessageIds(value: string | null): string[] {
  if (!value) return [];
  const ids = value.match(/<[^<>\s]+>/g);
  if (ids) return ids.map((s) => s.toLowerCase());
  const t = value.trim();
  return t && !/\s/.test(t) ? [`<${t.replace(/^<|>$/g, '').toLowerCase()}>`] : [];
}

function decodeTransfer(body: string, encoding: string | null): Buffer {
  const enc = (encoding || '7bit').trim().toLowerCase();
  if (enc === 'base64') return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (enc === 'quoted-printable') return decodeQuotedPrintable(body);
  return Buffer.from(body, 'latin1');
}

/** Very small HTML → text conversion (good enough for reading a request; never rendered). */
export function htmlToText(html: string): string {
  let s = html
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, '')
    // inline images keep their place as "[cid:…]" placeholders (linked to staged files later)
    .replace(/<img\b[^>]*\bsrc\s*=\s*["']?cid:([^"'\s>]+)[^>]*>/gi, (_m, cid: string) => `[cid:${cid}]`)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<hr[^>]*>/gi, '\n-----\n')
    .replace(/<[^>]+>/g, '');
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/gi, '&');
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface PartCollector {
  text: string[];
  html: string[];
  attachments: MailAttachment[];
  attached: ParsedMail[];
}

function walkPart(raw: string, collector: PartCollector, depth: number): void {
  if (depth > 12) return;
  const { head, body } = splitHeaderBody(raw);
  const fields = parseHeaderBlock(head);
  const get = (n: string) => fields.find((f) => f.name.toLowerCase() === n)?.value ?? null;
  const ct = parseParamHeader(get('content-type') || 'text/plain; charset=us-ascii');
  const disp = parseParamHeader(get('content-disposition'));
  const cte = get('content-transfer-encoding');
  if (ct.value.startsWith('multipart/') && ct.params.boundary) {
    const boundary = ct.params.boundary;
    const segments = body.split(new RegExp(`(?:^|\\r?\\n)--${escapeRegExp(boundary)}(?:--)?[ \\t]*(?=\\r?\\n|$)`));
    // segments[0] is the preamble; the last is the epilogue after the closing boundary
    for (let i = 1; i < segments.length; i++) {
      const seg = segments[i]!.replace(/^\r?\n/, '');
      if (!seg.trim()) continue;
      walkPart(seg, collector, depth + 1);
    }
    return;
  }
  const filename = disp.params.filename || ct.params.name || '';
  if (ct.value === 'message/rfc822') {
    const inner = decodeTransfer(body, cte).toString('latin1');
    collector.attached.push(parseMail(inner, depth + 1));
    return;
  }
  const isAttachment = disp.value === 'attachment' || (filename && !ct.value.startsWith('text/'));
  if (isAttachment || (!ct.value.startsWith('text/') && ct.value !== '')) {
    const cid = get('content-id');
    collector.attachments.push({
      filename: decodeEncodedWords(filename || `attachment-${collector.attachments.length + 1}`),
      contentType: ct.value || 'application/octet-stream',
      data: decodeTransfer(body, cte),
      inline: disp.value === 'inline' || (!disp.value && Boolean(cid)),
      contentId: cid ? cid.replace(/^<|>$/g, '') : null,
    });
    return;
  }
  const text = decodeCharset(decodeTransfer(body, cte), ct.params.charset);
  if (ct.value === 'text/html') collector.html.push(text);
  else collector.text.push(ct.params.format?.toLowerCase() === 'flowed' ? unflow(text, ct.params.delsp?.toLowerCase() === 'yes') : text);
}

/**
 * RFC 3676 format=flowed (Apple Mail, Thunderbird): a line ending in a space continues on the next
 * line at the same quote depth; a leading space is stuffing. "-- " (signature separator) is not flowed.
 */
export function unflow(text: string, delsp = false): string {
  const out: Array<{ depth: number; text: string; open: boolean }> = [];
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const depth = /^>+/.exec(raw)?.[0].length ?? 0;
    let line = raw.slice(depth);
    if (line.startsWith(' ')) line = line.slice(1);
    const flowed = line.endsWith(' ') && line !== '-- ';
    const content = flowed && delsp ? line.slice(0, -1) : line;
    const prev = out[out.length - 1];
    if (prev && prev.open && prev.depth === depth) {
      prev.text += content;
      prev.open = flowed;
    } else out.push({ depth, text: content, open: flowed });
  }
  return out.map((l) => (l.depth ? `${'>'.repeat(l.depth)} ${l.text.trimEnd()}` : l.text.trimEnd())).join('\n');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Parses a raw message (string in latin1/binary or Buffer). */
export function parseMail(input: string | Buffer, depth = 0): ParsedMail {
  const raw = typeof input === 'string' ? input : input.toString('latin1');
  const { head } = splitHeaderBody(raw);
  const headers = parseHeaderBlock(head);
  const lower = (n: string) => n.toLowerCase();
  const headerAll = (name: string) => headers.filter((h) => lower(h.name) === lower(name)).map((h) => h.value);
  const header = (name: string) => {
    const v = headers.find((h) => lower(h.name) === lower(name))?.value;
    return v === undefined ? null : decodeEncodedWords(reinterpretUtf8(v));
  };
  const collector: PartCollector = { text: [], html: [], attachments: [], attached: [] };
  walkPart(raw, collector, depth);
  const text = collector.text.join('\n').replace(/\r\n/g, '\n');
  const html = collector.html.join('\n');
  const dateRaw = header('date');
  const date = dateRaw ? new Date(dateRaw) : null;
  return {
    headers,
    header,
    headerAll,
    from: parseAddressList(header('from'))[0] ?? null,
    sender: parseAddressList(header('sender'))[0] ?? null,
    to: parseAddressList(header('to')),
    cc: parseAddressList(header('cc')),
    replyTo: parseAddressList(header('reply-to')),
    subject: (header('subject') ?? '').replace(/\s+/g, ' ').trim(),
    messageId: parseMessageIds(header('message-id'))[0] ?? null,
    inReplyTo: parseMessageIds(header('in-reply-to')),
    references: parseMessageIds(header('references')),
    date: date && !Number.isNaN(date.getTime()) ? date : null,
    text: text || (html ? htmlToText(html) : ''),
    html,
    attachments: collector.attachments,
    attachedMessages: collector.attached,
  };
}

/** Raw header values read as latin1 may hold UTF-8 bytes (SMTPUTF8); re-decode when valid. */
function reinterpretUtf8(v: string): string {
  if (!/[\x80-\xff]/.test(v)) return v;
  const buf = Buffer.from(v, 'latin1');
  const s = buf.toString('utf8');
  return s.includes('\uFFFD') ? v : s;
}

function encodeHeaderWord(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

export function formatAddress(a: MailAddress): string {
  if (!a.name) return a.address;
  const name = /^[\x20-\x7e]*$/.test(a.name) ? `"${a.name.replace(/["\\]/g, '\\$&')}"` : encodeHeaderWord(a.name);
  return `${name} <${a.address}>`;
}

export interface OutgoingMail {
  from: MailAddress;
  to: MailAddress[];
  cc?: MailAddress[];
  subject: string;
  text: string;
  /** Optional HTML version; the message is then multipart/alternative with the text first. */
  html?: string | null;
  /** Pictures the HTML shows as `cid:<contentId>`. */
  images?: Array<{ contentId: string; contentType: string; data: Buffer }>;
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
  date?: Date;
  /** Extra headers (e.g. Auto-Submitted). */
  headers?: Record<string, string>;
}

/** Builds a UTF-8, base64 message (plain text, or text + HTML alternatives) with the given threading headers. */
export function buildMail(m: OutgoingMail): string {
  const lines: string[] = [];
  lines.push(`From: ${formatAddress(m.from)}`);
  lines.push(`To: ${m.to.map(formatAddress).join(', ')}`);
  if (m.cc?.length) lines.push(`Cc: ${m.cc.map(formatAddress).join(', ')}`);
  lines.push(`Subject: ${encodeHeaderWord(m.subject)}`);
  lines.push(`Date: ${(m.date ?? new Date()).toUTCString()}`);
  lines.push(`Message-ID: ${m.messageId}`);
  if (m.inReplyTo) lines.push(`In-Reply-To: ${m.inReplyTo}`);
  if (m.references && m.references.length > 0) lines.push(`References: ${m.references.slice(-50).join(' ')}`);
  for (const [k, v] of Object.entries(m.headers ?? {})) lines.push(`${k}: ${v}`);
  lines.push('MIME-Version: 1.0');
  const part = (content: string) => (Buffer.from(content.replace(/\r?\n/g, CRLF), 'utf8').toString('base64').match(/.{1,76}/g) ?? []).join(CRLF);
  if (!m.html) {
    lines.push('Content-Type: text/plain; charset=UTF-8');
    lines.push('Content-Transfer-Encoding: base64');
    return lines.join(CRLF) + CRLF + CRLF + part(m.text) + CRLF;
  }
  const boundary = `=_halley_${crypto.createHash('sha256').update(m.messageId).digest('hex').slice(0, 24)}`;
  lines.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
  const html = ['Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', part(m.html)];
  const related = `${boundary}_r`;
  const htmlPart = m.images?.length
    ? [
        `Content-Type: multipart/related; boundary="${related}"`,
        '',
        `--${related}`,
        ...html,
        ...m.images.flatMap((img) => [
          `--${related}`,
          `Content-Type: ${img.contentType}`,
          'Content-Transfer-Encoding: base64',
          `Content-ID: <${img.contentId}>`,
          'Content-Disposition: inline',
          '',
          (img.data.toString('base64').match(/.{1,76}/g) ?? []).join(CRLF),
        ]),
        `--${related}--`,
      ]
    : html;
  const out = [
    lines.join(CRLF),
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    part(m.text),
    `--${boundary}`,
    ...htmlPart,
    `--${boundary}--`,
    '',
  ];
  return out.join(CRLF);
}
