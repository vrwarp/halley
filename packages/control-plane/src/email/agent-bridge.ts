/**
 * Hands email content to a session's agent: stages attachments, submits the [Email] block, waits
 * for the turn to finish, and reports what happened (ready / question / no change / couldn't run).
 */
import type { StagedAttachment, TranscriptEntryDto } from '@halley/shared';
import type { Clock } from '../clock.js';
import { ignore } from '../log.js';
import type { MailAttachment, ParsedMail } from './mime.js';
import { splitEmailBody } from './split.js';

export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_ATTACHMENT_BYTES_PER_MESSAGE = 20 * 1024 * 1024;
/** Whole emails pass through; this only guards against pathological sizes. */
const MAX_BLOCK_CHARS = 100_000;

const ALLOWED_IMAGE = /^image\/(png|jpe?g|gif|webp|heic|heif|avif)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic|heif|avif)$/i;

export interface SkippedFile {
  filename: string;
  reason: 'type' | 'limit' | 'heic' | 'error' | 'audio';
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
  /** Voice memos (audio attachments) to transcribe. */
  audio: Array<{ filename: string; contentType: string; data: Buffer }>;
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

const AUDIO = /^audio\//i;
const AUDIO_EXT = /\.(m4a|mp3|wav|ogg|oga|opus|aac|caf|amr|webm)$/i;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

/** Decides which attachments to stage: images and PDFs, at most 10 files / 20 MB per message. */
export async function prepareAttachments(mail: ParsedMail): Promise<PreparedAttachments> {
  const files: PreparedAttachments['files'] = [];
  const skipped: SkippedFile[] = [];
  const audio: PreparedAttachments['audio'] = [];
  const droppedInline: PreparedAttachments['droppedInline'] = [];
  let total = 0;
  for (const att of mail.attachments) {
    // Inline images under 15 KB are signature logos and social icons
    if (att.inline && att.data.length < 15_000) {
      droppedInline.push({ filename: att.filename, contentId: att.contentId });
      continue;
    }
    if (AUDIO.test(att.contentType) || AUDIO_EXT.test(att.filename)) {
      if (att.data.length > MAX_AUDIO_BYTES || audio.length >= 3) skipped.push({ filename: att.filename, reason: 'limit' });
      else audio.push({ filename: att.filename, contentType: att.contentType || 'audio/mp4', data: att.data });
      continue;
    }
    const isImage = ALLOWED_IMAGE.test(att.contentType) || IMAGE_EXT.test(att.filename);
    const isPdf = att.contentType === 'application/pdf' || /\.pdf$/i.test(att.filename);
    if (!isImage && !isPdf) {
      skipped.push({ filename: att.filename, reason: 'type' });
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
    let file: PreparedFile = { filename: att.filename, contentType: isPdf ? 'application/pdf' : att.contentType, data: att.data, originalName: att.filename, contentId: att.contentId };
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
  return { files, skipped, audio, droppedInline };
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

export interface EmailBlockSource {
  mail: ParsedMail;
  /** Transcripts of voice memos attached by the sender (their own words). */
  voiceMemos?: Array<{ filename: string; text: string }>;
  /** Admin-written standing instructions for email requests (empty by default). */
  standingInstructions?: string;
  /** Who is passing the message to the agent when it isn't the sender (claimed outsider mail). */
  forwardedBy?: string | null;
  /** Label for an unverified sender. */
  unverified?: boolean;
  ref: string;
  /** Files staged from this email: inline-image placeholders in the text are linked to them. */
  staged?: StagedEmailFile[];
  /** Small inline images that were left out. */
  droppedInline?: Array<{ filename: string; contentId: string | null }>;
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

/** What the agent is told about a PDF it can see listed but not read. */
export function pdfNote(f: StagedEmailFile): string {
  return `Attachment ${f.filename} (PDF, stagedId=${f.stagedId}): its contents are not available to you. Don't guess what it says. If the request depends on it, ask the sender to paste the text; to offer it as a download, copy it into the site with stage_to_public.`;
}

/** Formats one email as the [Email] block the email skill describes. */
export function formatEmailBlock(src: EmailBlockSource): string {
  const m = src.mail;
  const from = m.from ? (m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address) : 'unknown sender';
  const body = linkInlineImages(m.text, src.staged ?? [], src.droppedInline ?? []);
  const split = splitEmailBody(body, { subject: m.subject });
  const lines: string[] = [];
  if (src.forwardedBy) lines.push(`Forwarded by ${src.forwardedBy} from ${from}${src.unverified ? ' (sender not verified)' : ''}:`);
  lines.push(`[Email ref=${src.ref}] from ${from} · subject "${m.subject || '(no subject)'}"${m.date ? ` · sent ${m.date.toUTCString()}` : ''}`);
  lines.push('Request:');
  lines.push(split.request || (src.voiceMemos?.length ? '(see voice memo)' : '(no text of their own)'));
  for (const v of src.voiceMemos ?? []) {
    lines.push('');
    lines.push(`Request, voice memo ${v.filename} (transcript):`);
    lines.push(v.text);
  }
  for (const e of split.earlier) {
    lines.push('');
    lines.push(`${e.kind === 'forwarded' ? 'Forwarded' : 'Quoted'}${e.attribution ? ` (${e.attribution})` : ''}:`);
    lines.push(e.text);
  }
  for (const inner of m.attachedMessages) {
    const innerFrom = inner.from ? inner.from.address : 'unknown sender';
    lines.push('');
    lines.push(`Forwarded (attached email from ${innerFrom}, subject "${inner.subject}"):`);
    lines.push(inner.text);
  }
  const pdfs = (src.staged ?? []).filter((f) => f.contentType === 'application/pdf');
  if (pdfs.length) {
    lines.push('');
    for (const f of pdfs) lines.push(pdfNote(f));
  }
  lines.push('[/Email]');
  if (src.standingInstructions?.trim()) lines.unshift(`Standing instructions for email requests (from the church's Halley admin):\n${src.standingInstructions.trim()}\n`);
  let text = lines.join('\n');
  if (text.length > MAX_BLOCK_CHARS) text = `${text.slice(0, MAX_BLOCK_CHARS)}\n…(email truncated)\n[/Email]`;
  return text;
}

/** Names of senders whose words are quoted/forwarded inside the email (provenance line). */
export function quotedSenders(mail: ParsedMail): string[] {
  const split = splitEmailBody(mail.text, { subject: mail.subject });
  const names = new Set<string>();
  for (const e of split.earlier) {
    const m = /From:\s*\*?\s*([^·<\n]+?)\s*(?:<|·|$)/i.exec(e.attribution) ?? /^On\b.*?,\s*([^,<]+?)\s*<[^>]+>\s*wrote:/i.exec(e.attribution);
    if (m?.[1]) names.add(m[1].trim());
  }
  for (const inner of mail.attachedMessages) if (inner.from) names.add(inner.from.name || inner.from.address);
  return [...names];
}

export type TurnOutcome =
  | { status: 'ready'; summary: string }
  | { status: 'question'; summary: string }
  | { status: 'no_change'; summary: string }
  | { status: 'failed'; summary: string };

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
  if (!res.ok) return { status: 'failed', summary: `The workspace refused the request (HTTP ${res.status}).` };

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
    const idx = findLastIndex(state.entries, (e) => e.role === 'user' && e.text.includes(`ref=${input.marker}`));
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
      if (state.live.runFailure) return { status: 'failed', summary: state.live.runFailure.reason };
      idleAfterOurEntry++;
      if (idleAfterOurEntry < 40) continue;
      return { status: 'failed', summary: 'The agent stopped without replying.' };
    }
    const after2 = await headSha(deps, runnerUrl);
    const changed = before !== null && after2 !== null ? before !== after2 : true;
    const summary = reply.text.trim();
    if (changed) return { status: 'ready', summary };
    if (/\?\s*$/.test(summary.split('\n').filter(Boolean).pop() ?? '')) return { status: 'question', summary };
    return { status: 'no_change', summary };
  }
  return { status: 'failed', summary: sawOurEntry ? 'The agent is still working after 25 minutes.' : 'The agent did not pick up the request.' };
}

function findLastIndex<T>(arr: T[], pred: (v: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i]!)) return i;
  return -1;
}

/**
 * Transcribes a voice memo with an OpenAI-compatible endpoint (`/v1/audio/transcriptions`):
 * OpenAI, Groq, or a Whisper server running next to Halley. Returns null on failure.
 */
export async function transcribeAudio(
  deps: { fetch?: typeof fetch; clock: Clock },
  cfg: { url: string; model: string; apiKey: string },
  file: { filename: string; contentType: string; data: Buffer },
): Promise<string | null> {
  try {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file.data)], { type: file.contentType }), file.filename);
    form.append('model', cfg.model || 'whisper-1');
    form.append('response_format', 'json');
    const headers: Record<string, string> = {};
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    const res = await (deps.fetch ?? fetch)(cfg.url, { method: 'POST', headers, body: form, signal: deps.clock.timeoutSignal(120_000) });
    if (!res.ok) throw new Error(`transcription failed (HTTP ${res.status})`);
    const body = (await res.json()) as { text?: string };
    const text = (body.text ?? '').trim();
    return text || null;
  } catch (err) {
    ignore(err, 'email: voice memo transcription failed', { filename: file.filename });
    return null;
  }
}
