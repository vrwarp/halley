/**
 * Halley Help, feedback and GitHub (slice 4), under `/api/help`:
 *
 * - the person: the receipt ("Here's what I'll send", the meter, what leaves), Send it, attachments
 *   (a screenshot with a scribble);
 * - editors and admins: the Help board (every case and its issue, the outbox) and Halley's status;
 * - the developer (admins): the case's brief and trace, Check GitHub now, the outbox.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  HELP_API_BASE,
  HelpAttachmentRequestSchema,
  HelpSendRequestSchema,
  normalizeReferenceCode,
  type HelpAttachment,
  type HelpCheckNow,
  type UserDto,
} from '@halley/shared';
import type { Context } from 'hono';
import type { ZodTypeAny, z } from 'zod';
import { type App, type ControlPlaneContext, type Env } from '../control-plane-context.js';
import { attachmentsOf } from '../help/brief.js';
import { isHelpEditorOrAdmin, type HelpService } from '../help/service.js';
import type { HelpCaseRecord } from '../help/store.js';
import { readJsonObject } from '../http-body.js';
import { ignore, logger } from '../log.js';

const MAX_ATTACHMENT_BYTES = 6 * 1024 * 1024;

export function registerFeedback(app: App, ctx: ControlPlaneContext, help: HelpService): void {
  const { auth } = ctx;
  const base = HELP_API_BASE;
  const issues = help.issues;
  type C = Context<Env>;
  const viewer = (c: C): UserDto | null => auth.getUserFromContext(c);

  async function body<S extends ZodTypeAny>(c: C, schema: S): Promise<{ ok: true; data: z.output<S> } | { ok: false; res: Response }> {
    const parsed = schema.safeParse(await readJsonObject(c));
    if (parsed.success) return { ok: true, data: parsed.data as z.output<S> };
    const issue = parsed.error.issues[0];
    return { ok: false, res: c.json({ error: issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid request' }, 400) };
  }

  /** By id or code: the person's own case (or one filed signed out, by its code), or any case for staff. */
  const caseOf = (c: C, user: UserDto | null): HelpCaseRecord | null => {
    const key = c.req.param('id') ?? '';
    const code = normalizeReferenceCode(key);
    const row = (code ? help.store.getCaseByCode(code) : null) ?? help.store.getCase(key);
    if (!row) return null;
    if (user && (isHelpEditorOrAdmin(user) || help.isMine(row, user))) return row;
    // Signed out: the code is the key, for cases with no person
    if (!row.person_email && code && !row.filed_by_email) return row;
    return null;
  };
  const staff = (c: C) => {
    const u = viewer(c);
    return u && isHelpEditorOrAdmin(u) ? u : null;
  };
  const admin = (c: C) => {
    const u = viewer(c);
    return u?.isAdmin ? u : null;
  };
  // Joy's or Sam's view of someone else's case: the page's "helper view" (fix round 12: not "You rang the office")
  const forHelper = (u: ReturnType<typeof viewer>, row: HelpCaseRecord) => Boolean(u && isHelpEditorOrAdmin(u) && row.person_email !== u.email.toLowerCase());
  const notFound = (c: C) => c.json({ error: 'Not found' }, 404);
  const forbidden = (c: C) => c.json({ error: 'Only editors and admins can do this.' }, 403);
  const drainSoon = () => void issues.drainOutbox().catch((err) => ignore(err, 'help: the outbox could not be drained now'));

  // ---------------------------------------------------------------------------------------------
  // The person
  // ---------------------------------------------------------------------------------------------

  app.get(`${base}/cases/:id/receipt`, async (c) => {
    const user = viewer(c);
    const row = caseOf(c, user);
    if (!row) return notFound(c);
    return c.json(await issues.receipt(row, forHelper(user, row)));
  });

  /** "Send it": the person confirmed what will be sent (optionally after "Change something"). */
  app.post(`${base}/cases/:id/send`, async (c) => {
    const user = viewer(c);
    const row = caseOf(c, user);
    if (!row) return notFound(c);
    const parsed = await body(c, HelpSendRequestSchema);
    if (!parsed.ok) return parsed.res;
    let current = row;
    if (parsed.data.change?.trim()) {
      current = await help.enrichCase(row, { words: [row.words, parsed.data.change.trim()].filter(Boolean).join('\n') } as never, user);
    }
    if (parsed.data.confirmed) current = help.store.updateCase(current.id, { confirmed_at: help.store.nowIso(), sent_by_person: 1 });
    const result = await issues.sendCase(current.code, 'person');
    if (parsed.data.confirmed && result.state === 'already') issues.noteConfirmed(help.store.getCase(current.id)!);
    drainSoon();
    const fresh = help.store.getCase(current.id)!;
    return c.json({ result: result.state, receipt: await issues.receipt(fresh) });
  });

  /** A screenshot with a scribble: kept in the case's folder, inside the church. */
  app.post(`${base}/cases/:id/attachments`, async (c) => {
    const user = viewer(c);
    const row = caseOf(c, user);
    if (!row) return notFound(c);
    const parsed = await body(c, HelpAttachmentRequestSchema);
    if (!parsed.ok) return parsed.res;
    const bytes = Buffer.from(parsed.data.data, 'base64');
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_ATTACHMENT_BYTES) return c.json({ error: 'That file is too big to keep. Try a smaller picture.' }, 413);
    const id = crypto.randomUUID().slice(0, 12);
    const ext = parsed.data.mime.includes('png') ? 'png' : 'jpg';
    const dir = help.files.dir(row.code);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `attachment-${id}.${ext}`), bytes, { mode: 0o600 });
    const att: HelpAttachment = {
      id,
      kind: parsed.data.kind,
      mime: parsed.data.mime.split(';')[0]!,
      bytes: bytes.byteLength,
      at: help.store.nowIso(),
    };
    const list = [...attachmentsOf(row), att].slice(-10);
    help.store.updateCase(row.id, { attachments_json: JSON.stringify(list) });
    logger.info('help: an attachment was kept', { code: 'HELP_ATTACHMENT_KEPT', caseCode: row.code, kind: att.kind, bytes: att.bytes });
    return c.json({ attachment: att }, 201);
  });

  app.get(`${base}/cases/:id/attachments/:aid`, async (c) => {
    const row = caseOf(c, viewer(c));
    if (!row) return notFound(c);
    const att = attachmentsOf(row).find((a) => a.id === c.req.param('aid'));
    if (!att) return notFound(c);
    const dir = help.files.dir(row.code);
    const name = (await fs.readdir(dir)).find((n) => n.startsWith(`attachment-${att.id}.`));
    if (!name) return notFound(c);
    return new Response(await fs.readFile(path.join(dir, name)), { headers: { 'Content-Type': att.mime, 'Cache-Control': 'private, no-store' } });
  });

  // ---------------------------------------------------------------------------------------------
  // The Help board (editors and admins)
  // ---------------------------------------------------------------------------------------------

  app.get(`${base}/board`, (c) => {
    const user = staff(c);
    if (!user) return forbidden(c);
    return c.json(issues.board(user));
  });

  /** Halley's status: the lights chain on the server, in one sentence. */
  app.post(`${base}/board/check`, async (c) => {
    const user = staff(c);
    if (!user) return forbidden(c);
    const names = ['health', 'assistant', 'email', 'github'] as const;
    const results = await Promise.all(names.map((n) => help.lens(n, { user, sessionId: null })));
    const bad = results.filter((r) => r.state === 'down' || r.state === 'no_answer' || r.state === 'degraded');
    const words: Record<string, string> = { health: "Halley's server", assistant: 'the assistant', email: 'email', github: 'the link to the developer' };
    const sentence = bad.length === 0 ? 'Halley is fine right now: the server, the assistant, email and the link to the developer all answered.' : `Halley has trouble right now: ${bad.map((b) => words[b.lens] ?? b.lens).join(', ')} ${bad.length === 1 ? 'is' : 'are'} not answering properly.`;
    const out: HelpCheckNow = { sentence, lenses: results.map((r) => ({ lens: r.lens, state: r.state, code: r.code })) };
    return c.json(out);
  });

  // ---------------------------------------------------------------------------------------------
  // The developer (admins)
  // ---------------------------------------------------------------------------------------------

  app.get(`${base}/cases/:id/developer`, async (c) => {
    if (!admin(c)) return c.json({ error: 'Only admins can see this.' }, 403);
    const row = caseOf(c, viewer(c));
    if (!row) return notFound(c);
    return c.json(await issues.developerCase(row));
  });

  /** Check GitHub now: the outbox, reading issues back, everything the background loop does. */
  app.post(`${base}/sync`, async (c) => {
    const user = admin(c);
    if (!user) return c.json({ error: 'Only admins can do this.' }, 403);
    await issues.tick({ force: true });
    return c.json(issues.board(user));
  });

  app.post(`${base}/outbox/:itemId/retry`, async (c) => {
    const user = admin(c);
    if (!user) return c.json({ error: 'Only admins can do this.' }, 403);
    ctx.db.prepared("UPDATE help_outbox SET next_at = ? WHERE id = ? AND state = 'waiting'").run(help.store.nowIso(), c.req.param('itemId'));
    // A held item: send it without the field the export gate distrusts (or clear a note about one that opened)
    await issues.retryHeld(c.req.param('itemId'));
    await issues.drainOutbox(true);
    return c.json(issues.board(user));
  });
}

