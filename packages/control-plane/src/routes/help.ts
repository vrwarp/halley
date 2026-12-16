/**
 * Halley Help's routes, all under `/api/help`.
 *
 * Help works for everyone, including people who are not signed in (the sign-in screen has a Help
 * button too): those can file a case, add to it by its code, read the general lenses and leave a
 * quiet note. Their intake is limited (proportionate to a church install on the internet).
 */
import {
  CreateHelpCaseRequestSchema,
  EnrichHelpCaseRequestSchema,
  HELP_API_BASE,
  HELP_LENS_TIMEOUT_MS,
  HELP_SERVER_LENSES,
  PutHelpSettingsRequestSchema,
  HelpStuckNoteRequestSchema,
  PostHelpMessageRequestSchema,
  normalizeReferenceCode,
  HELP_REPAIRS,
  HelpAgentRequestSchema,
  HelpListenRequestSchema,
  HelpRepairRequestSchema,
  HelpWatchRequestSchema,
  PutHelpGoalRequestSchema,
  PutHelpPracticeRequestSchema,
  PutHelpRealStopRequestSchema,
  type HelpRepairId,
  type HelpAssistantChatLens,
  type HelpServerLens,
  type HelpStatus,
  type TranscriptEntryDto,
  type UserDto,
} from '@halley/shared';
import type { Context } from 'hono';
import type { ZodTypeAny, z } from 'zod';
import { type App, type ControlPlaneContext, type Env } from '../control-plane-context.js';
import { HelpCaseConflictError, HelpDiskFullError, helpRoleOf, isHelpEditorOrAdmin, type HelpService } from '../help/service.js';
import { practiceNow, startPractice, stopPractice } from '../help/practice.js';
import { lastRealStop, realStopAvailability, startRealStop } from '../help/real-stop.js';
import { registerBrokenDays } from './help-broken.js';
import type { HelpCaseRecord } from '../help/store.js';
import { readJsonObject } from '../http-body.js';
import { ignore } from '../log.js';
import { runHelpAgent } from '../help/agent.js';
import { RepairRefusedError, startRepair } from '../help/repairs.js';
import { registerFeedback } from './help-feedback.js';
import { registerReplay } from './help-replay.js';

/** Intake steps from people who are not signed in: at most this many per 10 minutes, together. */
export const ANONYMOUS_INTAKE_LIMIT = 30;
const ANONYMOUS_WINDOW_MS = 10 * 60_000;

export function register(app: App, ctx: ControlPlaneContext, help: HelpService): void {
  const { auth, db } = ctx;
  const base = HELP_API_BASE;
  type C = Context<Env>;
  const anonymous: number[] = [];

  const viewer = (c: C): UserDto | null => auth.getUserFromContext(c);

  async function body<S extends ZodTypeAny>(c: C, schema: S): Promise<{ ok: true; data: z.output<S> } | { ok: false; res: Response }> {
    const parsed = schema.safeParse(await readJsonObject(c));
    if (parsed.success) return { ok: true, data: parsed.data as z.output<S> };
    const issue = parsed.error.issues[0];
    return { ok: false, res: c.json({ error: issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid request' }, 400) };
  }

  /** True when one more anonymous intake step is allowed now (and counts it). */
  const allowAnonymous = (): boolean => {
    const now = ctx.clock.now();
    while (anonymous.length > 0 && anonymous[0]! < now - ANONYMOUS_WINDOW_MS) anonymous.shift();
    if (anonymous.length >= ANONYMOUS_INTAKE_LIMIT) return false;
    anonymous.push(now);
    return true;
  };

  const caseFor = (c: C, user: UserDto | null): HelpCaseRecord | null => {
    const key = c.req.param('id') ?? '';
    const code = normalizeReferenceCode(key);
    const row = (code ? help.store.getCaseByCode(code) : null) ?? help.store.getCase(key);
    return row && help.canSee(row, user) ? row : null;
  };

  /** The person's own case by its code (or one filed while signed out: the code is the key), or any case for editors and admins. */
  const ownCase = (c: C, user: UserDto | null): HelpCaseRecord | null => {
    const code = normalizeReferenceCode(c.req.param('id') ?? '');
    const row = code ? help.store.getCaseByCode(code) : null;
    if (!row || (row.person_email && !help.isMine(row, user) && !(user && isHelpEditorOrAdmin(user)))) return null;
    return row;
  };

  // Broken days: the help bundle's settings, the standalone help page, outages
  registerBrokenDays(app, ctx, help);

  // An admin's "listen closer" switches survive a restart (kept in settings)
  help.listens();

  const tooBusy = (c: C) => c.json({ error: 'Halley is taking a lot of help requests right now. Please try again in a few minutes.' }, 429);

  // ---- who you are to Help ----

  app.get(`${base}/status`, (c) => {
    const user = viewer(c);
    const status: HelpStatus = {
      signedIn: Boolean(user),
      role: user ? helpRoleOf(user) : null,
      developerName: help.developerName(),
      contactName: help.contactName(),
      contactHours: help.contacts()[0]?.hours || null,
      highDetailUntil: user ? help.highDetailUntil(user, c.req.query('session') || null) : null,
      device: (() => {
        const r = help.retentionSettings();
        return { minutes: r.deviceMinutes, mb: r.deviceMb, frozenDays: r.frozenCaseDays };
      })(),
      news: user ? help.newsFor(user) : 0,
      me: user ? { email: user.email.toLowerCase(), name: user.name || user.email } : null,
      practice: practiceNow(),
      build: (process.env.HALLEY_BUILD_SHA || '').trim() || null,
    };
    return c.json(status);
  });

  // "Halley answering?": the layer-2 help page's last check (one tiny answer, with Halley's mark)
  app.get(`${base}/ping`, (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, at: new Date(ctx.clock.now()).toISOString() });
  });

  // ---- the practice switch (decision 11): admins only, never on by default, off by itself ----

  // Anyone, even while the practice switch hangs the server (exempt): whether a rehearsal is on, so
  // the help page can say so (fix round 1: the hang rehearsal looked like a real outage). No name.
  app.get(`${base}/practice/now`, (c) => {
    c.header('Cache-Control', 'no-store');
    const p = practiceNow();
    return c.json({ practice: p ? { ...p, by: 'an admin' } : null });
  });
  app.get(`${base}/practice`, auth.requireAdmin, (c) => c.json({ practice: practiceNow() }));
  app.put(`${base}/practice`, auth.requireAdmin, async (c) => {
    const parsed = await body(c, PutHelpPracticeRequestSchema);
    if (!parsed.ok) return parsed.res;
    const user = c.get('user');
    return c.json({ practice: startPractice(parsed.data.state, parsed.data.minutes, user.name || user.email) });
  });
  // Decision 29: the real stop (admins only, one confirm in the app): the control plane really stops
  // and starts again by itself after the chosen minutes (see help/real-stop.ts)
  app.get(`${base}/practice/real-stop`, auth.requireAdmin, (c) => {
    const a = realStopAvailability();
    const last = lastRealStop(ctx.config.dataDir, ctx.clock.now());
    return c.json({ ...a, last: last ? { since: last.since, until: last.until, backAt: last.backAt ?? null } : null });
  });
  app.put(`${base}/practice/real-stop`, auth.requireAdmin, async (c) => {
    const parsed = await body(c, PutHelpRealStopRequestSchema);
    if (!parsed.ok) return parsed.res;
    const a = realStopAvailability();
    if (!a.available) return c.json({ error: a.why }, 409);
    // Seconds only for the server's own quick rehearsals (its end-to-end tests)
    const quick = process.env.HALLEY_HELP_PRACTICE_QUICK === '1' && parsed.data.seconds !== undefined;
    const ms = quick ? parsed.data.seconds! * 1000 : parsed.data.minutes * 60_000;
    stopPractice();
    const user = c.get('user');
    const note = startRealStop(ctx.config.dataDir, ms, user.name || user.email, ctx.clock.now());
    return c.json({ stopping: true, until: note.until });
  });
  app.delete(`${base}/practice`, auth.requireAdmin, (c) => {
    stopPractice();
    // Decision 24: the rehearsal's issues close themselves now, not at the next background pass
    void help.issues.tick().catch((err) => ignore(err, 'help: rehearsal issues could not be closed now'));
    return c.json({ practice: null });
  });

  // ---- cases ----

  app.post(`${base}/cases`, async (c) => {
    const user = viewer(c);
    const parsed = await body(c, CreateHelpCaseRequestSchema);
    if (!parsed.ok) return parsed.res;
    const input = parsed.data;
    if (!normalizeReferenceCode(input.code)) return c.json({ error: 'code: not a valid reference code' }, 400);
    if (!user && !allowAnonymous()) return tooBusy(c);
    if ((input.onBehalfOf || input.inboundEmailId || input.forPerson) && !(user && isHelpEditorOrAdmin(user))) {
      return c.json({ error: 'Only editors and admins can file help for someone else.' }, 403);
    }
    if (input.sessionId && !(user && db.getVisibleSession(input.sessionId, user))) {
      // A draft the person cannot see is simply not attached
      input.sessionId = undefined;
    }
    if (input.inboundEmailId && !db.prepared('SELECT id FROM inbound_emails WHERE id = ?').get(input.inboundEmailId)) {
      return c.json({ error: 'That email was not found.' }, 400);
    }
    try {
      const row = await help.createCase(input, user);
      return c.json({ case: help.toDetail(row, user) }, 201);
    } catch (err) {
      if (err instanceof HelpCaseConflictError) return c.json({ error: err.message }, 409);
      if (err instanceof HelpDiskFullError) return c.json({ error: err.message, retryable: true }, 507);
      throw err;
    }
  });

  app.post(`${base}/cases/:id/enrich`, async (c) => {
    const user = viewer(c);
    const code = normalizeReferenceCode(c.req.param('id') ?? '');
    const row = code ? help.store.getCaseByCode(code) : null;
    // By its code: the person's own case, or one filed while signed out (the code is the key)
    if (!row || (row.person_email && !help.isMine(row, user) && !(user && isHelpEditorOrAdmin(user)))) return c.json({ error: 'Not found' }, 404);
    if (!user && !allowAnonymous()) return tooBusy(c);
    const parsed = await body(c, EnrichHelpCaseRequestSchema);
    if (!parsed.ok) return parsed.res;
    try {
      const next = await help.enrichCase(row, parsed.data, user);
      return c.json({ case: help.toDetail(next, user) });
    } catch (err) {
      if (err instanceof HelpDiskFullError) return c.json({ error: err.message, retryable: true }, 507);
      throw err;
    }
  });

  // "Was this you?": a case filed under this person while their sign-in had expired
  app.post(`${base}/cases/:id/claim`, auth.requireAuth, (c) => {
    const user = c.get('user');
    const code = normalizeReferenceCode(c.req.param('id') ?? '');
    const row = code ? help.store.getCaseByCode(code) : null;
    if (!row || row.claimed_email !== user.email.toLowerCase() || row.person_email) return c.json({ error: 'Not found' }, 404);
    const next = help.store.updateCase(row.id, { person_email: user.email.toLowerCase(), claimed_email: null });
    help.store.addMessage(row.id, 'system', 'Confirmed: this was yours.');
    return c.json({ case: help.toDetail(next, user) });
  });

  app.get(`${base}/cases`, auth.requireAuth, (c) => {
    const user = c.get('user');
    const all = c.req.query('scope') === 'all';
    if (all && !isHelpEditorOrAdmin(user)) return c.json({ error: 'Only editors and admins can see everyone’s help.' }, 403);
    return c.json({ cases: all ? help.listAll(user) : help.listMine(user) });
  });

  app.get(`${base}/cases/:id`, auth.requireAuth, (c) => {
    const user = c.get('user');
    const row = caseFor(c, user);
    return row ? c.json({ case: help.toDetail(row, user) }) : c.json({ error: 'Not found' }, 404);
  });

  app.post(`${base}/cases/:id/messages`, auth.requireAuth, async (c) => {
    const user = c.get('user');
    const row = caseFor(c, user);
    if (!row) return c.json({ error: 'Not found' }, 404);
    const parsed = await body(c, PostHelpMessageRequestSchema);
    if (!parsed.ok) return parsed.res;
    help.store.addMessage(row.id, `user:${user.email.toLowerCase()}`, parsed.data.body);
    return c.json({ case: help.toDetail(help.store.getCase(row.id)!, user) }, 201);
  });

  // ---- walking alongside: the goal card, memory, the known-problems shelf ----

  app.get(`${base}/me`, auth.requireAuth, (c) => c.json(help.me(c.get('user'))));

  app.put(`${base}/cases/:id/goal`, async (c) => {
    const user = viewer(c);
    const row = ownCase(c, user);
    if (!row) return c.json({ error: 'Not found' }, 404);
    if (!user && !allowAnonymous()) return tooBusy(c);
    const parsed = await body(c, PutHelpGoalRequestSchema);
    if (!parsed.ok) return parsed.res;
    const next = help.setGoal(row, parsed.data.state);
    return c.json({ case: help.toDetail(next, user) });
  });

  app.get(`${base}/known`, auth.requireAuth, (c) => {
    const code = normalizeReferenceCode(c.req.query('code') ?? '');
    const row = code ? help.store.getCaseByCode(code) : null;
    const fingerprint = c.req.query('fingerprint') || row?.fingerprint || null;
    return c.json(help.known(fingerprint ? fingerprint.slice(0, 300) : null, code, c.req.query('situation') || row?.situation || null));
  });

  // ---- a person at every layer: "Ask Joy now" ----

  app.post(`${base}/cases/:id/ask-person`, async (c) => {
    const user = viewer(c);
    const row = ownCase(c, user);
    if (!row) return c.json({ error: 'Not found' }, 404);
    if (!user && !allowAnonymous()) return tooBusy(c);
    return c.json(help.askPerson(row, user));
  });

  /** Helping someone: the goal's steps as lines to say, ticked from the person's live events. */
  app.get(`${base}/cases/:id/steps`, auth.requireAuth, async (c) => {
    const user = c.get('user');
    const row = caseFor(c, user);
    if (!row) return c.json({ error: 'Not found' }, 404);
    return c.json(await help.steps(row));
  });

  // ---- try it while I watch ----

  app.post(`${base}/cases/:id/watch`, async (c) => {
    const user = viewer(c);
    const row = ownCase(c, user);
    if (!row) return c.json({ error: 'Not found' }, 404);
    if (!user && !allowAnonymous()) return tooBusy(c);
    const parsed = await body(c, HelpWatchRequestSchema);
    if (!parsed.ok) return parsed.res;
    const next = help.setWatch(row, parsed.data.state, parsed.data.prefix ?? null);
    return c.json({ case: help.toDetail(next, user) });
  });

  /** The developer watches the case's request ids arrive, live (admins). */
  app.get(`${base}/cases/:id/live`, auth.requireAdmin, (c) => {
    const user = c.get('user');
    const row = caseFor(c, user);
    if (!row) return c.json({ error: 'Not found' }, 404);
    return c.json(help.liveLines(row));
  });

  // ---- safe repairs that prove themselves ----

  app.post(`${base}/cases/:id/repairs/:repair`, async (c) => {
    const user = viewer(c);
    const row = ownCase(c, user);
    if (!row) return c.json({ error: 'Not found' }, 404);
    const repair = c.req.param('repair') as HelpRepairId;
    if (!(HELP_REPAIRS as readonly string[]).includes(repair)) return c.json({ error: 'Not found' }, 404);
    if (!user && !allowAnonymous()) return tooBusy(c);
    const parsed = await body(c, HelpRepairRequestSchema);
    if (!parsed.ok) return parsed.res;
    try {
      const rec = await startRepair({ ctx, help }, row, user, repair, parsed.data);
      return c.json({ repair: rec }, rec.outcome === 'running' ? 202 : 200);
    } catch (err) {
      if (err instanceof RepairRefusedError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  });

  app.get(`${base}/cases/:id/repairs`, (c) => {
    const user = viewer(c);
    const row = ownCase(c, user);
    if (!row) return c.json({ error: 'Not found' }, 404);
    return c.json({ repairs: help.repairs(row) });
  });

  // ---- the agent: one card at a time, on Help's own allowance ----

  app.post(`${base}/agent`, async (c) => {
    const user = viewer(c);
    if (!user) return c.json({ ok: false, reason: 'signed_out' });
    const parsed = await body(c, HelpAgentRequestSchema);
    if (!parsed.ok) return parsed.res;
    return c.json(await runHelpAgent({ ctx, help }, parsed.data, user));
  });

  // ---- the developer listens closer (admins) ----

  app.get(`${base}/listen`, auth.requireAdmin, (c) => c.json({ listening: help.listens() }));

  app.post(`${base}/listen`, auth.requireAdmin, async (c) => {
    const parsed = await body(c, HelpListenRequestSchema);
    if (!parsed.ok) return parsed.res;
    return c.json({ listening: help.listen(parsed.data.kind, parsed.data.target, parsed.data.hours) });
  });

  app.delete(`${base}/listen`, auth.requireAdmin, async (c) => {
    const parsed = await body(c, HelpListenRequestSchema.pick({ kind: true, target: true }));
    if (!parsed.ok) return parsed.res;
    return c.json({ listening: help.stopListening(parsed.data.kind, parsed.data.target) });
  });

  // ---- the lights: one read-only endpoint per lens ----

  app.get(`${base}/lens/assistant-chat`, auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.query('session') ?? '', user);
    if (!s) return c.json({ state: 'not_applicable', messages: [] } satisfies HelpAssistantChatLens);
    const fromEntries = (entries: TranscriptEntryDto[]): HelpAssistantChatLens['messages'] =>
      entries
        .filter((e) => e.role === 'user' && typeof e.text === 'string' && e.text.trim())
        .slice(-20)
        .map((e) => ({ text: e.text.slice(0, 2000), at: typeof e.createdAt === 'number' ? e.createdAt : null }));
    const archived = (): HelpAssistantChatLens => {
      const archive = db.getSessionArchive(s.id);
      if (!archive) return { state: 'unknown', messages: [] };
      try {
        return { state: 'ok', messages: fromEntries((JSON.parse(archive.transcriptJson) as { entries?: TranscriptEntryDto[] }).entries ?? []) };
      } catch (err) {
        ignore(err, 'help: archived transcript is not valid JSON', { sessionId: s.id });
        return { state: 'unknown', messages: [] };
      }
    };
    if (!s.runner_url || s.status !== 'running') return c.json(archived());
    try {
      const res = await ctx.runnerFetch(`${s.runner_url}/internal/transcript`, { signal: ctx.clock.timeoutSignal(HELP_LENS_TIMEOUT_MS) });
      if (!res.ok) return c.json(archived());
      const data = (await res.json()) as { entries?: TranscriptEntryDto[] };
      return c.json({ state: 'ok', messages: fromEntries(data.entries ?? []) } satisfies HelpAssistantChatLens);
    } catch (err) {
      ignore(err, 'help: the assistant chat lens got no answer from the draft', { sessionId: s.id }, 'debug');
      return c.json({ state: 'no_answer', messages: [] } satisfies HelpAssistantChatLens);
    }
  });

  app.get(`${base}/lens/:name`, async (c) => {
    const name = c.req.param('name') as HelpServerLens;
    if (!(HELP_SERVER_LENSES as readonly string[]).includes(name)) return c.json({ error: 'Not found' }, 404);
    const user = viewer(c);
    // Signed out (the sign-in screen): only Halley's own health; the rest is for people inside
    if (!user && name !== 'health') {
      return c.json({ lens: name, state: 'not_applicable', code: 'signed_out', ms: 0, checkedAt: new Date(ctx.clock.now()).toISOString(), facts: {} });
    }
    const result = await help.lens(name, { user, sessionId: c.req.query('session') || null });
    return c.json(result);
  });

  app.get(`${base}/allowance`, (c) => c.json(help.allowance(viewer(c))));

  app.get(`${base}/settings`, auth.requireAdmin, (c) => c.json(help.settings()));

  app.put(`${base}/settings`, auth.requireAdmin, async (c) => {
    const parsed = await body(c, PutHelpSettingsRequestSchema);
    if (!parsed.ok) return parsed.res;
    try {
      return c.json(help.updateSettings(parsed.data));
    } catch (err) {
      return c.json({ error: `model: ${err instanceof Error ? err.message : 'not a model Halley knows'}` }, 400);
    }
  });

  // ---- quiet notes: "people get stuck here" ----

  app.post(`${base}/notes`, async (c) => {
    const user = viewer(c);
    if (!user && !allowAnonymous()) return tooBusy(c);
    const parsed = await body(c, HelpStuckNoteRequestSchema);
    if (!parsed.ok) return parsed.res;
    help.store.addStuckNote(parsed.data.kind, parsed.data.route ?? null, parsed.data.helpId ?? null, user?.email ?? null);
    return c.json({ ok: true }, 201);
  });

  app.get(`${base}/notes`, auth.requireAuth, (c) => {
    if (!isHelpEditorOrAdmin(c.get('user'))) return c.json({ error: 'Only editors and admins can see these.' }, 403);
    return c.json({ notes: help.stuckNotes() });
  });

  // The newest inbound emails, for an editor filing help for someone who emailed in. Only what is
  // needed to recognise one (who, subject, when): the email log itself is for admins.
  app.get(`${base}/inbound-emails`, auth.requireAuth, (c) => {
    if (!isHelpEditorOrAdmin(c.get('user'))) return c.json({ error: 'Only editors and admins can do this.' }, 403);
    const rows = db
      .prepared('SELECT id, from_address, from_name, subject, received_at FROM inbound_emails WHERE content_purged_at IS NULL ORDER BY received_at DESC LIMIT 30')
      .all() as Array<{ id: string; from_address: string; from_name: string; subject: string; received_at: string }>;
    return c.json({ emails: rows.map((r) => ({ id: r.id, from: r.from_name || r.from_address, subject: r.subject, receivedAt: r.received_at })) });
  });

  // Slice 4: feedback, Joy's board, the developer's pages, GitHub
  registerFeedback(app, ctx, help);
  registerReplay(app, ctx, help);
}
