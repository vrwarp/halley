/**
 * Halley Help's routes, all under `/api/help`.
 *
 * Help works for people who are not signed in too (an error card's Help button): those can file a
 * case, add to it by its code and read Halley's health lens. Their intake is limited (proportionate
 * to a church install on the internet).
 */
import {
  CreateHelpCaseRequestSchema,
  EnrichHelpCaseRequestSchema,
  HELP_API_BASE,
  PutHelpSettingsRequestSchema,
  normalizeReferenceCode,
  HELP_REPAIRS,
  HelpAgentRequestSchema,
  HelpRepairRequestSchema,
  type HelpRepairId,
  type HelpStatus,
  type UserDto,
} from '@halley/shared';
import type { Context } from 'hono';
import type { ZodTypeAny, z } from 'zod';
import { type App, type ControlPlaneContext, type Env } from '../control-plane-context.js';
import { HelpCaseConflictError, HelpDiskFullError, helpRoleOf, isHelpEditorOrAdmin, type HelpService } from '../help/service.js';
import type { HelpCaseRecord } from '../help/store.js';
import { readJsonObject } from '../http-body.js';
import { runHelpAgent } from '../help/agent.js';
import { RepairRefusedError, runRepair } from '../help/repairs.js';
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
    return { ok: false, res: c.json({ error: "That didn't work. Please check what you entered and try again." }, 400) };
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
    if (!normalizeReferenceCode(input.code)) return c.json({ error: 'That reference code was not recognized.' }, 400);
    if (!user && !allowAnonymous()) return tooBusy(c);
    if ((input.onBehalfOf || input.inboundEmailId || input.forPerson) && !(user && isHelpEditorOrAdmin(user))) {
      return c.json({ error: "Only editors and admins can ask for help on someone else's behalf." }, 403);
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

  // ---- the repair ----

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
      return c.json({ repair: await runRepair({ ctx, help }, row, user, repair, parsed.data) });
    } catch (err) {
      if (err instanceof RepairRefusedError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  });

  // ---- the agent: one card at a time, on Help's own allowance ----

  app.post(`${base}/agent`, async (c) => {
    const user = viewer(c);
    if (!user) return c.json({ ok: false, reason: 'signed_out' });
    const parsed = await body(c, HelpAgentRequestSchema);
    if (!parsed.ok) return parsed.res;
    return c.json(await runHelpAgent({ ctx, help }, parsed.data, user));
  });

  app.get(`${base}/settings`, auth.requireAdmin, (c) => c.json(help.settings()));

  app.put(`${base}/settings`, auth.requireAdmin, async (c) => {
    const parsed = await body(c, PutHelpSettingsRequestSchema);
    if (!parsed.ok) return parsed.res;
    try {
      return c.json(help.updateSettings(parsed.data));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'That model is not recognized by Halley.';
      return c.json({ error: `Model: ${msg.endsWith('.') ? msg : `${msg}.`}` }, 400);
    }
  });

  // Sending, the Help board, the developer's pages, GitHub, replays
  registerFeedback(app, ctx, help);
  registerReplay(app, ctx, help);
}
