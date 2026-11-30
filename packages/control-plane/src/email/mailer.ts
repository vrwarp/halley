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
  | 'waiting'
  | 'live'
  | 'courtesy'
  | 'digest'
  | 'cert'
  | 'alias'
  | 'weekly'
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

  async send(kind: OutboundKind, to: Recipient, subject: string, body: string, thread: ThreadRef = { rootSessionId: null, sessionId: null }, extraHeaders: Record<string, string> = {}): Promise<string | null> {
    const driver = this.deps.driver();
    if (!driver) return null;
    const mailbox = this.deps.mailbox();
    const domain = mailbox.split('@')[1] || 'halley.local';
    const messageId = `<halley.${this.deps.randomUUID()}@${domain}>`.toLowerCase();
    const references = [...(thread.references ?? [])];
    if (thread.inReplyTo && !references.includes(thread.inReplyTo)) references.push(thread.inReplyTo);
    const mime = buildMail({
      from: { name: 'Halley AI', address: mailbox },
      to: [{ name: to.name ?? '', address: to.address }],
      subject,
      text: `${body.trim()}\n\n${SIGNATURE}\n`,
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

const STATUS_LINE: Record<TurnOutcome['status'], string> = {
  ready: 'Ready for review — not live yet.',
  question: 'Halley has a question before going further.',
  no_change: 'No change made.',
  failed: "Couldn't run this request.",
};

export function skippedLines(skipped: SkippedFile[]): string[] {
  const out: string[] = [];
  const by = (r: SkippedFile['reason']) => skipped.filter((s) => s.reason === r).map((s) => s.filename);
  if (by('type').length) out.push(`Couldn't use: ${by('type').join(', ')} (only images and PDFs)`);
  if (by('limit').length) out.push(`Over the limit: ${by('limit').join(', ')} — reply in this thread with the rest`);
  if (by('heic').length) out.push(`Couldn't read: ${by('heic').join(', ')} — On iPhone: Settings › Camera › Formats › Most Compatible`);
  if (by('error').length) out.push(`Couldn't attach: ${by('error').join(', ')}`);
  if (by('audio').length) out.push(`Couldn't use voice memo: ${by('audio').join(', ')} (voice memos need transcription set up in Admin → Email → Settings)`);
  return out;
}

export function statusEmail(opts: {
  outcome: TurnOutcome;
  title: string;
  link: string;
  skipped: SkippedFile[];
  takeOverLink?: string | null;
  alsoOpen?: string[];
}): { subject: string; body: string } {
  const lines: string[] = [STATUS_LINE[opts.outcome.status], ''];
  if (opts.outcome.summary) lines.push(opts.outcome.summary.trim(), '');
  const skipped = skippedLines(opts.skipped);
  if (skipped.length) lines.push(...skipped, '');
  if (opts.alsoOpen?.length) {
    for (const a of opts.alsoOpen) lines.push(`Also open: ${a}`);
    lines.push('');
  }
  lines.push(`Review & publish: ${opts.link}`);
  if (opts.takeOverLink) lines.push(`Take over: ${opts.takeOverLink}`);
  lines.push('', 'To hand this to someone, reply-all and add them. Replies in this thread wait in Halley until someone reviews them.');
  return { subject: `[Halley: ${STATUS_TAG[opts.outcome.status]}] ${opts.title}`, body: lines.join('\n') };
}

export const COURTESY = {
  subject: 'Your message to the church website',
  body: 'Thanks for your message. A person from the church will read it. Halley can only make changes for church staff, so nothing has been changed yet.',
};
