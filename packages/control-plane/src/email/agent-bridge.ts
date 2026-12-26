/**
 * Hands email content to a session's agent: stages attachments, submits the [Email] block, waits
 * for the turn to finish, and reports what happened (ready / question / no change / couldn't run).
 */
import { splitReplyMarks, type StagedAttachment, type TranscriptEntryDto } from '@halley/shared';
import type { Clock } from '../clock.js';
import { ignore, logger } from '../log.js';
import type { MailAttachment, ParsedMail } from './mime.js';
import { splitEmailBody } from './split.js';
import { parseAttribution } from './thread-format.js';

export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_ATTACHMENT_BYTES_PER_MESSAGE = 20 * 1024 * 1024;

const ALLOWED_IMAGE = /^image\/(png|jpe?g|gif|webp|heic|heif|avif)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic|heif|avif)$/i;
/** Word documents: converted to HTML for the agent in the workspace (workspace-runner docx-html.ts). */
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DOCX_EXT = /\.(docx|docm|dotx|dotm)$/i;
/** Word-processor formats that can't be read: the sender is asked for .docx or PDF. */
const OLD_DOC_EXT = /\.(doc|dot|odt|rtf|pages|wpd)$/i;

export interface SkippedFile {
  filename: string;
  reason: 'type' | 'limit' | 'heic' | 'error' | 'old_doc' | 'damaged';
}

export interface PreparedFile {
  filename: string;
  contentType: string;
  data: Buffer;
  /** The name in the email (before HEIC conversion) and its Content-ID, to find it in the body. */
  originalName: string;
  contentId: string | null;
}

export interface PreparedAttachments {
  files: PreparedFile[];
  skipped: SkippedFile[];
  /** Small inline images left out as signature logos (so their placeholders can say so). */
  droppedInline: Array<{ filename: string; contentId: string | null }>;
}

/** A staged image or file and where it came from in the email. */
export interface StagedEmailFile {
  stagedId: string;
  filename: string;
  contentType: string;
  originalName: string;
  contentId: string | null;
}


/** Decides which attachments to stage: images, PDFs and Word documents, at most 10 files / 20 MB per message. */
export async function prepareAttachments(mail: ParsedMail): Promise<PreparedAttachments> {
  const files: PreparedAttachments['files'] = [];
  const skipped: SkippedFile[] = [];
  const droppedInline: PreparedAttachments['droppedInline'] = [];
  let total = 0;
  for (const att of mail.attachments) {
    // Inline images under 15 KB are signature logos and social icons
    if (att.inline && att.data.length < 15_000) {
      droppedInline.push({ filename: att.filename, contentId: att.contentId });
      continue;
    }
    const isImage = ALLOWED_IMAGE.test(att.contentType) || IMAGE_EXT.test(att.filename);
    const isPdf = att.contentType === 'application/pdf' || /\.pdf$/i.test(att.filename);
    const isDocx = att.contentType.toLowerCase() === DOCX_MIME || DOCX_EXT.test(att.filename);
    if (!isImage && !isPdf && !isDocx) {
      skipped.push({ filename: att.filename, reason: OLD_DOC_EXT.test(att.filename) || /msword|opendocument\.text|rtf/i.test(att.contentType) ? 'old_doc' : 'type' });
      continue;
    }
    // A .docx is a zip archive
    if (isDocx && !isPdf && !isImage && att.data.subarray(0, 4).toString('latin1') !== 'PK\u0003\u0004') {
      skipped.push({ filename: att.filename, reason: 'damaged' });
      continue;
    }
    if (isImage && !magicLooksLikeImage(att.data)) {
      skipped.push({ filename: att.filename, reason: 'type' });
      continue;
    }
    if (isPdf && att.data.subarray(0, 4).toString('latin1') !== '%PDF') {
      skipped.push({ filename: att.filename, reason: 'type' });
      continue;
    }
    if (files.length >= MAX_ATTACHMENTS_PER_MESSAGE || total + att.data.length > MAX_ATTACHMENT_BYTES_PER_MESSAGE) {
      skipped.push({ filename: att.filename, reason: 'limit' });
      continue;
    }
    let file: PreparedFile = { filename: att.filename, contentType: isPdf ? 'application/pdf' : isDocx ? DOCX_MIME : att.contentType, data: att.data, originalName: att.filename, contentId: att.contentId };
    if (isHeic(att)) {
      const converted = await convertHeic(att);
      if (!converted) {
        skipped.push({ filename: att.filename, reason: 'heic' });
        continue;
      }
      file = { ...converted, originalName: att.filename, contentId: att.contentId };
    }
    total += att.data.length;
    files.push(file);
  }
  return { files, skipped, droppedInline };
}

function isHeic(att: MailAttachment): boolean {
  return /heic|heif/i.test(att.contentType) || /\.(heic|heif)$/i.test(att.filename) || isHeicMagic(att.data);
}

function isHeicMagic(data: Buffer): boolean {
  if (data.length < 12) return false;
  const brand = data.subarray(4, 12).toString('latin1');
  return /^ftyp(heic|heix|hevc|heim|heis|mif1|msf1)/.test(brand);
}

function magicLooksLikeImage(data: Buffer): boolean {
  if (data.length < 12) return false;
  const h = data.subarray(0, 12);
  return (
    (h[0] === 0x89 && h[1] === 0x50) || // png
    (h[0] === 0xff && h[1] === 0xd8) || // jpeg
    h.subarray(0, 3).toString('latin1') === 'GIF' ||
    (h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WEBP') ||
    h.subarray(4, 8).toString('latin1') === 'ftyp' // heic / heif / avif
  );
}

async function convertHeic(att: MailAttachment): Promise<{ filename: string; contentType: string; data: Buffer } | null> {
  try {
    const mod = (await import('heic-convert')) as unknown as {
      default: (opts: { buffer: Buffer; format: 'JPEG'; quality: number }) => Promise<ArrayBuffer | Buffer>;
    };
    const out = await mod.default({ buffer: att.data, format: 'JPEG', quality: 0.9 });
    return {
      filename: att.filename.replace(/\.(heic|heif)$/i, '') + '.jpg',
      contentType: 'image/jpeg',
      data: Buffer.from(out as ArrayBuffer),
    };
  } catch (err) {
    ignore(err, 'email: HEIC conversion failed', { filename: att.filename });
    return null;
  }
}

const normCid = (cid: string) => cid.trim().replace(/^<|>$/g, '').toLowerCase();

/**
 * Rewrites inline-image placeholders so the agent knows which staged file sits where:
 * Outlook "[cid:image001.png@01DA…]", Gmail "[image: photo.jpg]", Apple Mail "<IMG_1234.jpeg>",
 * and "[cid:…]" produced from <img src="cid:…"> in HTML-only mail.
 */
export function linkInlineImages(text: string, staged: StagedEmailFile[], dropped: Array<{ filename: string; contentId: string | null }> = []): string {
  const byCid = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const f of staged) {
    const label = `[image: ${f.filename}, stagedId=${f.stagedId}]`;
    if (f.contentId) byCid.set(normCid(f.contentId), label);
    byName.set(f.originalName.toLowerCase(), label);
    byName.set(f.filename.toLowerCase(), label);
  }
  for (const d of dropped) {
    const label = `[image: ${d.filename} (small inline image, not attached)]`;
    if (d.contentId && !byCid.has(normCid(d.contentId))) byCid.set(normCid(d.contentId), label);
    if (!byName.has(d.filename.toLowerCase())) byName.set(d.filename.toLowerCase(), label);
  }
  if (!byCid.size && !byName.size) return text;
  const lookup = (cid: string | null, name: string | null) =>
    (cid && byCid.get(normCid(cid))) || (name && byName.get(name.trim().toLowerCase())) || null;
  return text
    .replace(/\[cid:([^\]\s]+)\]/gi, (m, cid: string) => lookup(cid, cid.split('@')[0] ?? null) ?? m)
    .replace(/\[image: ?([^\]\n]+)\]/gi, (m, name: string) => lookup(null, name) ?? m)
    .replace(/<([^<>\s@/]+\.(?:jpe?g|png|gif|heic|heif|webp))>/gi, (m, name: string) => lookup(null, name) ?? m);
}


/** Names of senders whose words are quoted/forwarded inside the email (provenance line). */
export function quotedSenders(mail: ParsedMail): string[] {
  const split = splitEmailBody(mail.text, { subject: mail.subject });
  const names = new Set<string>();
  for (const e of split.earlier) {
    // The same parser as the agent's thread view, so a wrapped "On … wrote:" line reads the same
    const a = parseAttribution(e.attribution);
    const name = a.fromName || a.fromAddress;
    if (name) names.add(name);
  }
  for (const inner of mail.attachedMessages) if (inner.from) names.add(inner.from.name || inner.from.address);
  return [...names];
}

export type TurnOutcome =
  | { status: 'ready'; summary: string; showDraft?: boolean }
  | { status: 'question'; summary: string; showDraft?: boolean }
  /**
   * `nothingToDo`: the agent said no change was needed (not a question or a refusal). `noReply`: nothing
   * needs an answer, or the email was not meant for it. `claimedChange`: it said it changed the website, but nothing did.
   */
  | { status: 'no_change'; summary: string; nothingToDo?: boolean; noReply?: boolean; claimedChange?: boolean; showDraft?: boolean }
  /** `notDelivered`: the agent never received the request (the workspace did not start or refused it). */
  | { status: 'failed'; summary: string; notDelivered?: boolean };

export interface RunnerBridgeDeps {
  runnerFetch: (url: string, init?: RequestInit) => Promise<Response>;
  clock: Clock;
}

export async function stageFiles(
  deps: RunnerBridgeDeps,
  runnerUrl: string,
  files: PreparedFile[],
): Promise<{ staged: StagedAttachment[]; failed: SkippedFile[]; linked: StagedEmailFile[] }> {
  const staged: StagedAttachment[] = [];
  const failed: SkippedFile[] = [];
  const linked: StagedEmailFile[] = [];
  for (const f of files) {
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(f.data)], { type: f.contentType }), f.filename);
      const res = await deps.runnerFetch(`${runnerUrl}/internal/uploads/file`, {
        method: 'POST',
        body: form,
        signal: deps.clock.timeoutSignal(60_000),
      });
      const body = (await res.json()) as { attachment?: StagedAttachment; error?: string };
      if (!res.ok || !body.attachment) throw new Error(body.error || `upload failed (HTTP ${res.status})`);
      staged.push(body.attachment);
      linked.push({ stagedId: body.attachment.stagedId, filename: f.filename, contentType: f.contentType, originalName: f.originalName, contentId: f.contentId });
    } catch (err) {
      ignore(err, 'email: staging attachment failed', { filename: f.filename });
      failed.push({ filename: f.filename, reason: 'error' });
    }
  }
  return { staged, failed, linked };
}

async function headSha(deps: RunnerBridgeDeps, runnerUrl: string): Promise<string | null> {
  try {
    const res = await deps.runnerFetch(`${runnerUrl}/internal/git/changes`, { signal: deps.clock.timeoutSignal(20_000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { headSha?: string; changes?: unknown[] };
    return `${body.headSha ?? ''}:${Array.isArray(body.changes) ? body.changes.length : 0}`;
  } catch (err) {
    ignore(err, 'email: reading workspace changes failed', { runnerUrl }, 'debug');
    return null;
  }
}

interface TranscriptState {
  entries: TranscriptEntryDto[];
  live: { busy: boolean; runFailure?: { reason: string; detail?: string } };
}

/**
 * Submits `text` (one or more [Email] blocks) to the agent and waits for the turn to end.
 * Returns the agent's last non-intermediate reply after the submitted message.
 */
export async function submitAndWait(
  deps: RunnerBridgeDeps,
  runnerUrl: string,
  input: { text: string; attachments: StagedAttachment[]; marker: string; timeoutMs?: number; pollMs?: number },
): Promise<TurnOutcome> {
  const before = await headSha(deps, runnerUrl);
  const res = await deps.runnerFetch(`${runnerUrl}/internal/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'submit_input',
      requestId: `email-${input.marker}`,
      text: input.text,
      contextChips: [],
      attachments: input.attachments,
      whenBusy: 'followUp',
    }),
    signal: deps.clock.timeoutSignal(30_000),
  });
  if (!res.ok) {
    logger.warn('email: draft refused email prompt', { code: 'EMAIL_PROMPT_REFUSED', runnerUrl, status: res.status });
    return { status: 'failed', summary: "The draft didn't accept the email.", notDelivered: true };
  }

  const deadline = deps.clock.now() + (input.timeoutMs ?? 25 * 60_000);
  let sawOurEntry = false;
  let idleAfterOurEntry = 0;
  while (deps.clock.now() < deadline) {
    await deps.clock.sleep(input.pollMs ?? 3_000);
    let state: TranscriptState;
    try {
      const t = await deps.runnerFetch(`${runnerUrl}/internal/transcript`, { signal: deps.clock.timeoutSignal(15_000) });
      if (!t.ok) continue;
      state = (await t.json()) as TranscriptState;
    } catch (err) {
      ignore(err, 'email: polling transcript failed', { runnerUrl }, 'debug');
      continue;
    }
    const idx = findLastIndex(state.entries, (e) => e.role === 'user' && (e.text.includes(`ref="${input.marker}"`) || e.text.includes(`ref=${input.marker}`)));
    if (idx < 0) continue;
    sawOurEntry = true;
    if (state.live.busy) {
      idleAfterOurEntry = 0;
      continue;
    }
    const after = state.entries.slice(idx + 1);
    const reply = [...after].reverse().find((e) => e.role === 'assistant' && !e.isIntermediate && e.text.trim());
    if (!reply) {
      // Not started yet (queued behind another turn), or failed without a reply
      if (state.live.runFailure) {
        const { formatRunFailureMessage } = await import('@halley/shared');
        return {
          status: 'failed',
          summary: formatRunFailureMessage(state.live.runFailure.detail || state.live.runFailure.reason),
        };
      }
      idleAfterOurEntry++;
      if (idleAfterOurEntry < 40) continue;
      return { status: 'failed', summary: 'The assistant stopped without replying.' };
    }
    const { text: summary, marks } = splitReplyMarks(reply.text.trim());
    const didChange = async () => {
      const now = await headSha(deps, runnerUrl);
      return before !== null && now !== null ? before !== now : true;
    };
    let changed = await didChange();
    // The agent says it changed something: its last edit may still be on its way into a checkpoint
    for (let i = 0; i < 3 && !changed && marks.has('changed'); i++) {
      await deps.clock.sleep(input.pollMs ?? 3_000);
      changed = await didChange();
    }
    const showDraft = marks.has('showDraft');
    if (changed) return { status: 'ready', summary, showDraft };
    if (marks.has('changed')) return { status: 'no_change', summary, claimedChange: true };
    // Only when nobody else has written in the chat since: then the conversation is more than this email
    const alone = !after.some((e) => e.role === 'user');
    if (marks.has('noReply') && alone) return { status: 'no_change', summary, noReply: true };
    if (marks.has('nothingToDo') && summary && alone) return { status: 'no_change', summary, nothingToDo: true, showDraft };
    if (marks.has('question') || /\?\s*$/.test(summary.split('\n').filter(Boolean).pop() ?? '')) return { status: 'question', summary, showDraft };
    return { status: 'no_change', summary, showDraft };
  }
  return { status: 'failed', summary: sawOurEntry ? 'The assistant is still working after 25 minutes.' : "The assistant didn't pick up your email." };
}

function findLastIndex<T>(arr: T[], pred: (v: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i]!)) return i;
  return -1;
}
