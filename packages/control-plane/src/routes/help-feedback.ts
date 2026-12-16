/**
 * Halley Help, feedback and GitHub (slice 4), under `/api/help`:
 *
 * - the person: the receipt ("Here's what I'll send", the meter, what leaves), Send it, attachments
 *   (a voice note, a screenshot with a scribble), the tracker, "Still happening?", answering `/ask`;
 * - Joy (editors and admins): the board, replies (one for many), forwards, "This is the same as…",
 *   Send to the developer, Sorted, New case for…, Check now;
 * - the developer (admins): the case page, the issue health board, approving the "fixed" message,
 *   Check GitHub now, the outbox, retention.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  HELP_API_BASE,
  HELP_APPROVE_WAITS_LINE,
  HelpAskAnswerRequestSchema,
  HelpFixedApproveRequestSchema,
  HelpAttachmentRequestSchema,
  HelpForwardRequestSchema,
  HelpReplyRequestSchema,
  HelpRetentionSchema,
  HelpSameAsRequestSchema,
  HelpSendRequestSchema,
  HelpStillRequestSchema,
  makeReferenceCode,
  normalizeReferenceCode,
  routeTemplate,
  type HelpAttachment,
  type HelpCheckNow,
  type HelpPersonFailures,
  type UserDto,
} from '@halley/shared';
import { listLogFiles } from '@halley/shared/log-files';
import type { Context } from 'hono';
import type { ZodTypeAny, z } from 'zod';
import { resolveLogDir } from '../config.js';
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
  const notFound = (c: C) => c.json({ error: 'Not found' }, 404);
  const forbidden = (c: C) => c.json({ error: 'Only editors and admins can do this.' }, 403);
  const drainSoon = () => void issues.drainOutbox().catch((err) => ignore(err, 'help: the outbox could not be drained now'));

  // ---------------------------------------------------------------------------------------------
  // The person
  // ---------------------------------------------------------------------------------------------

  app.get(`${base}/cases/:id/receipt`, async (c) => {
    const row = caseOf(c, viewer(c));
    if (!row) return notFound(c);
    return c.json(await issues.receipt(row));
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
    return c.json({ result: result.state, receipt: await issues.receipt(fresh), tracker: issues.tracker(fresh) });
  });

  /** A voice note or a screenshot with a scribble: kept in the case's folder, inside the church. */
  app.post(`${base}/cases/:id/attachments`, async (c) => {
    const user = viewer(c);
    const row = caseOf(c, user);
    if (!row) return notFound(c);
    const parsed = await body(c, HelpAttachmentRequestSchema);
    if (!parsed.ok) return parsed.res;
    const bytes = Buffer.from(parsed.data.data, 'base64');
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_ATTACHMENT_BYTES) return c.json({ error: 'That file is too big to keep. Try a shorter note or a smaller picture.' }, 413);
    const id = crypto.randomUUID().slice(0, 12);
    const ext = parsed.data.kind === 'voice' ? (parsed.data.mime.includes('mp4') ? 'm4a' : parsed.data.mime.includes('ogg') ? 'ogg' : 'webm') : parsed.data.mime.includes('png') ? 'png' : 'jpg';
    const dir = help.files.dir(row.code);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `attachment-${id}.${ext}`), bytes, { mode: 0o600 });
    const att: HelpAttachment = {
      id,
      kind: parsed.data.kind,
      mime: parsed.data.mime.split(';')[0]!,
      bytes: bytes.byteLength,
      at: help.store.nowIso(),
      transcript: parsed.data.transcript?.trim() || null,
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

  app.get(`${base}/cases/:id/tracker`, (c) => {
    const user = viewer(c);
    const row = caseOf(c, user);
    if (!row) return notFound(c);
    if (user && help.isMine(row, user)) help.store.updateCase(row.id, { seen_at: help.store.nowIso() });
    return c.json(issues.tracker(help.store.getCase(row.id)!));
  });

  app.post(`${base}/cases/:id/still`, async (c) => {
    const row = caseOf(c, viewer(c));
    if (!row) return notFound(c);
    const parsed = await body(c, HelpStillRequestSchema);
    if (!parsed.ok) return parsed.res;
    await issues.still(row, parsed.data.still);
    drainSoon();
    return c.json(issues.tracker(help.store.getCase(row.id)!));
  });

  /** Answering `/ask`: the person on their device, or the contact (when it was routed through them). */
  app.post(`${base}/asks/:askId/answer`, auth.requireAuth, async (c) => {
    const user = c.get('user');
    const ask = ctx.db.prepared('SELECT case_code, via_contact FROM help_asks WHERE id = ?').get(c.req.param('askId') ?? '') as { case_code: string; via_contact: number } | undefined;
    const row = ask ? help.store.getCaseByCode(ask.case_code) : null;
    if (!ask || !row || !(help.isMine(row, user) || isHelpEditorOrAdmin(user))) return notFound(c);
    const parsed = await body(c, HelpAskAnswerRequestSchema);
    if (!parsed.ok) return parsed.res;
    const answered = issues.answerAsk(c.req.param('askId') ?? '', parsed.data.choice, user);
    if (!answered) return c.json({ error: 'That question was already answered.' }, 409);
    return c.json({ ask: answered });
  });

  // ---------------------------------------------------------------------------------------------
  // Joy's board (editors and admins)
  // ---------------------------------------------------------------------------------------------

  app.get(`${base}/board`, async (c) => {
    if (!staff(c)) return forbidden(c);
    return c.json(await issues.board());
  });

  app.get(`${base}/cases/:id/card`, async (c) => {
    if (!staff(c)) return forbidden(c);
    const row = caseOf(c, viewer(c));
    if (!row) return notFound(c);
    return c.json(await issues.joyCard(row));
  });

  /** One reply for one case, or for everyone on the same problem (in Halley only, decision 9). */
  app.post(`${base}/board/reply`, async (c) => {
    const user = staff(c);
    if (!user) return forbidden(c);
    const parsed = await body(c, HelpReplyRequestSchema);
    if (!parsed.ok) return parsed.res;
    let n = 0;
    for (const id of parsed.data.caseIds) {
      const row = help.store.getCase(id);
      if (!row) continue;
      help.store.addMessage(row.id, `user:${user.email.toLowerCase()}`, parsed.data.body);
      help.store.updateCase(row.id, { news_at: help.store.nowIso() });
      n++;
    }
    return c.json({ replied: n });
  });

  /** A text, an email or a phone call, forwarded into the case (inside only: it never leaves). */
  app.post(`${base}/cases/:id/forward`, async (c) => {
    const user = staff(c);
    if (!user) return forbidden(c);
    const row = caseOf(c, user);
    if (!row) return notFound(c);
    const parsed = await body(c, HelpForwardRequestSchema);
    if (!parsed.ok) return parsed.res;
    const label = parsed.data.kind === 'text' ? 'Forwarded text' : parsed.data.kind === 'email' ? 'Forwarded email' : 'Phone call';
    help.store.addMessage(row.id, `user:${user.email.toLowerCase()}`, `${label}: ${parsed.data.body}`);
    return c.json({ case: help.toDetail(help.store.getCase(row.id)!, user) });
  });

  /** "This is the same as…": attach this call to an open case (and its issue). */
  app.post(`${base}/cases/:id/same-as`, async (c) => {
    const user = staff(c);
    if (!user) return forbidden(c);
    const row = caseOf(c, user);
    if (!row) return notFound(c);
    const parsed = await body(c, HelpSameAsRequestSchema);
    if (!parsed.ok) return parsed.res;
    const other = help.store.getCaseByCode(parsed.data.code);
    if (!other || other.id === row.id) return c.json({ error: 'That case was not found.' }, 404);
    help.store.updateCase(row.id, { same_as: other.code, ...(other.issue_id ? { issue_id: other.issue_id, stage: other.stage, sent_at: help.store.nowIso(), outcome: null } : {}) });
    help.store.addMessage(row.id, 'system', `The same problem as ${other.code}. It is followed there.`);
    help.store.addMessage(other.id, 'system', `${row.code} is the same problem.`);
    return c.json({ case: help.toDetail(help.store.getCase(row.id)!, user) });
  });

  /** Send to the developer: a case Help kept back. Stuck moments stay in Halley (decision 11). */
  app.post(`${base}/cases/:id/send-to-developer`, async (c) => {
    const user = staff(c);
    if (!user) return forbidden(c);
    const row = caseOf(c, user);
    if (!row) return notFound(c);
    // Decision 32: editors and admins may send a stuck case by hand (it never goes by itself)
    // Decision 45: with a short reason of the office's own, which goes through the export gate
    const raw = c.req.header('content-type')?.includes('application/json') ? ((await c.req.json().catch((err: unknown) => {
      ignore(err, 'help: no reason came with send-to-developer', {}, 'debug');
      return {};
    })) as { reason?: unknown }) : {};
    const reason = typeof raw.reason === 'string' ? raw.reason.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    if (reason) await help.enrichCase(row, { answers: [{ card: 'office.reason', answer: 'office_reason', label: 'Why the office sent it', at: ctx.clock.now(), typed: reason }] }, user);
    help.store.updateCase(row.id, { outcome: null });
    const r = await issues.sendCase(row.code, 'contact');
    drainSoon();
    return c.json({ result: r.state, card: await issues.joyCard(help.store.getCase(row.id)!) });
  });

  app.post(`${base}/cases/:id/sorted`, async (c) => {
    const user = staff(c);
    if (!user) return forbidden(c);
    const row = caseOf(c, user);
    if (!row) return notFound(c);
    if (row.issue_id) return c.json({ error: 'This one is already with the developer.' }, 409);
    help.store.updateCase(row.id, { outcome: 'sorted' });
    help.store.addMessage(row.id, 'system', `Sorted by ${user.name || user.email}.`);
    return c.json({ card: await issues.joyCard(help.store.getCase(row.id)!) });
  });

  /** New case for…: the people Joy can pick from (names and addresses, inside only). */
  app.get(`${base}/board/people`, (c) => {
    if (!staff(c)) return forbidden(c);
    return c.json({ people: ctx.db.listUsers().map((u) => ({ email: u.email, name: u.name || u.email })) });
  });

  /** New case for…: a person's recent cases and the failures Halley's server saw for them. */
  app.get(`${base}/board/person`, async (c) => {
    if (!staff(c)) return forbidden(c);
    const email = (c.req.query('email') || '').toLowerCase();
    const person = email ? ctx.db.getUserByEmail(email) : null;
    if (!person) return notFound(c);
    const cases = help.store
      .listCasesFor(email)
      .slice(0, 10)
      .map((r) => ({ id: r.id, code: r.code as HelpPersonFailures['cases'][number]['code'], summary: help.summaryOf(r), createdAt: r.created_at }));
    const failures = await failuresFor(ctx, person.id);
    const out: HelpPersonFailures = { person: { email, name: person.name || email }, cases, failures };
    return c.json(out);
  });

  app.post(`${base}/board/new-case`, async (c) => {
    const user = staff(c);
    if (!user) return forbidden(c);
    const raw = (await readJsonObject(c)) as { email?: unknown; name?: unknown; code?: unknown; words?: unknown };
    const typed = typeof raw.code === 'string' && raw.code.trim() ? normalizeReferenceCode(raw.code) : null;
    if (typeof raw.code === 'string' && raw.code.trim() && !typed) return c.json({ error: "That code doesn't look right. Codes look like HLP-7K2Q-M4XA." }, 400);
    if (typed) {
      const existing = help.store.getCaseByCode(typed);
      if (existing) return c.json({ case: help.toDetail(existing, user), existing: true });
    }
    const email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : '';
    const person = email ? ctx.db.getUserByEmail(email) : null;
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 200) : (person?.name ?? email);
    if (!name) return c.json({ error: 'Who it is for: pick a person or type a name.' }, 400);
    const code = typed ?? makeReferenceCode({ atMs: ctx.clock.now(), deviceId: 'JY' });
    const row = await help.createCase(
      {
        code,
        moment: 'broken',
        source: 'on_behalf',
        evidence: {},
        answers: [],
        onBehalfOf: name,
        ...(person ? { forPerson: person.email } : {}),
        ...(typeof raw.words === 'string' && raw.words.trim() ? { words: raw.words.trim().slice(0, 5000) } : {}),
        sentByPerson: true,
      },
      user,
    );
    return c.json({ case: help.toDetail(row, user), existing: false }, 201);
  });

  /** Check now: the lights chain on the server, one sentence, and who else had trouble lately. */
  app.post(`${base}/board/check`, async (c) => {
    const user = staff(c);
    if (!user) return forbidden(c);
    const names = ['health', 'assistant', 'email', 'github', 'recent-errors'] as const;
    const results = await Promise.all(names.map((n) => help.lens(n, { user, sessionId: null })));
    const bad = results.filter((r) => r.lens !== 'recent-errors' && (r.state === 'down' || r.state === 'no_answer' || r.state === 'degraded'));
    const words: Record<string, string> = { health: "Halley's server", assistant: 'the assistant', email: 'email', github: 'the link to the developer' };
    const sentence = bad.length === 0 ? 'Halley is fine right now: the server, the assistant, email and the link to the developer all answered.' : `Halley has trouble right now: ${bad.map((b) => words[b.lens] ?? b.lens).join(', ')} ${bad.length === 1 ? 'is' : 'are'} not answering properly.`;
    // Rehearsals never count as real trouble (fix round 3)
    const hour = help.store.listCasesSince(new Date(ctx.clock.now() - 60 * 60_000).toISOString()).filter((r) => !r.practice_json);
    const people = new Set(hour.map((r) => r.person_email ?? r.code)).size;
    const others = hour.length === 0 ? 'Nobody else reported trouble in the last hour.' : `${people} ${people === 1 ? 'person' : 'people'} had trouble in the last hour.`;
    const out: HelpCheckNow = { sentence, others, lenses: results.map((r) => ({ lens: r.lens, state: r.state, code: r.code })) };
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

  // Decision 33: everyone on the Help board (editors and admins) sees the developer's and admins'
  // sections; changing them (sync, the outbox, retention) stays with admins
  app.get(`${base}/health-board`, async (c) => {
    if (!staff(c)) return c.json({ error: 'Only editors and admins can see this.' }, 403);
    return c.json(await issues.healthBoard());
  });

  // Decision 43: a failure in front of Halley: "Halley is answering again; please try once more" (no replay check)
  app.post(`${base}/issues/:issueId/answering-again`, async (c) => {
    const user = admin(c);
    if (!user) return c.json({ error: 'Only admins can do this.' }, 403);
    if (!(await issues.answeringAgain(c.req.param('issueId'), user.name || user.email))) return c.json({ error: 'No such issue.' }, 404);
    drainSoon();
    return c.json({ told: true });
  });

  app.post(`${base}/issues/:issueId/fixed-message/approve`, async (c) => {
    const user = admin(c);
    if (!user) return c.json({ error: 'Only admins can approve this.' }, 403);
    const body = HelpFixedApproveRequestSchema.safeParse(await readJsonObject(c));
    const msg = await issues.approveFixedMessage(c.req.param('issueId'), user.name || user.email, { anyway: body.success ? body.data.anyway === true : false });
    if (!msg) return c.json({ error: 'There is no "fixed" message to approve yet.' }, 409);
    // Decision 23: it waits for "failed before ✓ · passes after ✓" (or the one-tap send anyway)
    if (msg === 'waits') return c.json({ error: HELP_APPROVE_WAITS_LINE, waits: true }, 409);
    drainSoon();
    return c.json({ fixedMessage: msg });
  });

  /** Check GitHub now: the outbox, the tracker, everything the background loop does. */
  app.post(`${base}/sync`, async (c) => {
    if (!admin(c)) return c.json({ error: 'Only admins can do this.' }, 403);
    await issues.tick({ force: true });
    return c.json(await issues.healthBoard());
  });

  app.post(`${base}/outbox/:itemId/retry`, async (c) => {
    if (!admin(c)) return c.json({ error: 'Only admins can do this.' }, 403);
    ctx.db.prepared("UPDATE help_outbox SET next_at = ? WHERE id = ? AND state = 'waiting'").run(help.store.nowIso(), c.req.param('itemId'));
    // A held item: send it without the field the export gate distrusts (or clear a note about one that opened)
    await issues.retryHeld(c.req.param('itemId'));
    await issues.drainOutbox(true);
    return c.json(await issues.healthBoard());
  });

  app.get(`${base}/retention`, (c) => {
    if (!staff(c)) return c.json({ error: 'Only editors and admins can see this.' }, 403);
    return c.json(help.retentionSettings());
  });

  app.put(`${base}/retention`, async (c) => {
    if (!admin(c)) return c.json({ error: 'Only admins can change this.' }, 403);
    const parsed = await body(c, HelpRetentionSchema.partial());
    if (!parsed.ok) return parsed.res;
    return c.json(help.setRetention(parsed.data));
  });
}

/** Server-side failures for one person lately (5xx answers to their requests), from the access lines. */
async function failuresFor(ctx: ControlPlaneContext, userId: string): Promise<HelpPersonFailures['failures']> {
  const out: HelpPersonFailures['failures'] = [];
  const since = ctx.clock.now() - 24 * 60 * 60_000;
  const files = listLogFiles(resolveLogDir(ctx.config), 'control-plane').filter((f) => f.mtimeMs >= since).reverse().slice(0, 4);
  for (const f of files) {
    let text: string;
    try {
      text = await fs.readFile(f.path, 'utf8');
    } catch (err) {
      ignore(err, 'help: a log file could not be read for a person', {}, 'debug');
      continue;
    }
    for (const l of text.split('\n').reverse()) {
      if (!l.includes(userId)) continue;
      let rec: { ts?: string; userId?: string; status?: number; method?: string; path?: string; requestId?: string };
      try {
        rec = JSON.parse(l) as typeof rec;
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        continue;
      }
      if (rec.userId !== userId || typeof rec.status !== 'number' || rec.status < 500 || !rec.ts || Date.parse(rec.ts) < since) continue;
      out.push({ at: rec.ts, line: `${rec.method ?? ''} ${rec.path ? routeTemplate(rec.path) : ''} answered ${rec.status}`.trim(), requestId: rec.requestId ?? null });
      if (out.length >= 10) return out;
    }
  }
  return out;
}
