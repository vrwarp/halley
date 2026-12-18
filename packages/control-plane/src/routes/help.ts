/**
 * Halley Help's routes, all under `/api/help`.
 *
 * Help works for everyone, including people who are not signed in (the sign-in screen has a Help
 * button too): those can file a case, add to it by its code and read the general lenses. Their intake is limited (proportionate to a church install on the internet).
 */
import {
  CreateHelpCaseRequestSchema,
  EnrichHelpCaseRequestSchema,
  HELP_API_BASE,
  HELP_LENS_TIMEOUT_MS,
  HELP_SERVER_LENSES,
  PutHelpSettingsRequestSchema,
  normalizeReferenceCode,
  HELP_REPAIRS,
  HelpAgentRequestSchema,
  HelpRepairRequestSchema,
  HelpWatchRequestSchema,
  PutHelpGoalRequestSchema,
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

  const tooBusy = (c: C) => c.json({ error: 'Halley is taking a lot of help requests right now. Please try again in a few minutes.' }, 429);

  // ---- who you are to Help ----

  app.get(`${base}/status`, (c) => {
    const user = viewer(c);
    const status: HelpStatus = {
      signedIn: Boolean(user),
      role: user ? helpRoleOf(user) : null,
      developerName: help.developerName(),
      news: user ? help.newsFor(user) : 0,
      build: (process.env.HALLEY_BUILD_SHA || '').trim() || null,
    };
    return c.json(status);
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

  app.get(`${base}/cases`, auth.requireAuth, (c) => c.json({ cases: help.listMine(c.get('user')) }));

  app.get(`${base}/cases/:id`, auth.requireAuth, (c) => {
    const user = c.get('user');
    const row = caseFor(c, user);
    if (!row) return c.json({ error: 'Not found' }, 404);
    // The person read it: the dot on My help goes
    const seen = help.isMine(row, user) ? help.store.updateCase(row.id, { seen_at: help.store.nowIso() }) : row;
    return c.json({ case: help.toDetail(seen, user) });
  });

  // ---- walking alongside: the goal card, memory ----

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
    const next = help.setWatch(row, parsed.data.state, parsed.data.prefix ?? null, parsed.data.result ?? null);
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

  // Slice 4: feedback, the Help board, the developer's pages, GitHub
  registerFeedback(app, ctx, help);
  registerReplay(app, ctx, help);
}
