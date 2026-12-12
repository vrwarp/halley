import { MoveSessionRequestSchema, type MoveDrillResult } from '@halley/shared';
import { type App, type ControlPlaneContext } from '../control-plane-context.js';
import { createHandoffSalvager } from '../handoff-salvage.js';
import { readJsonObject } from '../http-body.js';
import { logger } from '../log.js';
import { canMoveSession, DraftMoveService, MoveError } from '../moves.js';
import { SWITCHED_OFF } from './improvements.js';

/** Builds the move service over the composition root's parts. */
export function createDraftMoveService(ctx: ControlPlaneContext): DraftMoveService {
  const { config, db, routingDriver, runnerFetch, clock, randomUUID, sessionSafety, publishService } = ctx;
  return new DraftMoveService({
    config,
    db,
    routing: config.improvementsLevel === 'full' ? routingDriver : null,
    runnerFetch,
    clock,
    randomUUID,
    captureTranscript: (sessionId) => sessionSafety.captureTranscript(sessionId),
    isPublishActive: (sessionId) => publishService.isPublishActive(sessionId),
    salvagerFor: (session) =>
      createHandoffSalvager(
        {
          config,
          db,
          modelCatalog: ctx.modelCatalog,
          modelConfigStore: ctx.modelConfigStore,
          resolveAnthropicModel: (id) => ctx.optimizeService.resolveConcreteAnthropicModel(id),
          fetch: ctx.deps.fetch,
          clock,
        },
        session,
      ),
    onSessionChanged: (sessionId) => ctx.broadcastToSession(sessionId, { type: 'session_meta_updated' }),
  });
}

/**
 * The move drill for the improvements orchestrator: run it after a build goes live. Resolves to
 * `{ ok, steps: [{ name, ok, detail }] }` and never rejects.
 */
export async function runMoveDrill(ctx: ControlPlaneContext): Promise<MoveDrillResult> {
  const service = ctx.moves ?? createDraftMoveService(ctx);
  try {
    return await service.runMoveDrill();
  } catch (err) {
    logger.error('move drill failed unexpectedly', { err });
    return { ok: false, steps: [{ name: 'drill', ok: false, detail: err instanceof Error ? err.message : String(err) }] };
  }
}

/**
 * Registers the draft move routes (docs/self-improvement.md, "Draft moves"):
 * `POST /api/sessions/:id/move { to }` and `POST /api/sessions/:id/continue-on-normal`.
 * Both answer `404` unless `HALLEY_IMPROVEMENTS=full`.
 */
export function register(app: App, ctx: ControlPlaneContext) {
  const { db, auth, enrichSessionDto } = ctx;
  const moves = createDraftMoveService(ctx);
  ctx.moves = moves;

  const logFailure = (err: unknown, sessionId: string) => {
    if (err instanceof MoveError) logger.info('draft move refused', { sessionId, status: err.status, reason: err.message });
    else logger.error('draft move failed unexpectedly', { sessionId, err });
  };
  const fail = (c: import('hono').Context, err: unknown) => {
    if (err instanceof MoveError) {
      return c.json(
        { error: err.message, ...(err.canContinueOnNormal ? { canContinueOnNormal: true } : {}) },
        err.status,
      );
    }
    return c.json({ error: 'The draft could not be moved. Nothing was changed. Please try again.' }, 502);
  };

  /** The draft, when moves are on and the signed-in person may move it. */
  const resolve = (c: import('hono').Context<import('../control-plane-context.js').Env>) => {
    if (!moves.enabled) return { error: 'Not found', status: 404 as const };
    const user = c.get('user');
    const session = db.getVisibleSession(c.req.param('id')!, user);
    if (!session) return { error: 'Not found', status: 404 as const };
    if (!canMoveSession(session, user)) {
      return { error: 'Only the owner of this draft or an editor can move it.', status: 403 as const };
    }
    return { session, user };
  };

  app.post('/api/sessions/:id/move', auth.requireAuth, async (c) => {
    const found = resolve(c);
    if ('error' in found) return c.json({ error: found.error }, found.status);
    const parsed = MoveSessionRequestSchema.safeParse(await readJsonObject(c));
    if (!parsed.success) return c.json({ error: 'Say where the draft should go: "improved" or "normal".' }, 400);
    if (parsed.data.to === 'improved' && ctx.improvements?.store.getSwitchedOff()) {
      return c.json({ error: SWITCHED_OFF }, 409);
    }
    try {
      const moved =
        parsed.data.to === 'improved'
          ? await moves.moveToImproved(found.session)
          : await moves.moveToNormal(found.session);
      return c.json({ session: enrichSessionDto(moved, found.user) });
    } catch (err) {
      logFailure(err, found.session.id);
      return fail(c, err);
    }
  });

  app.post('/api/sessions/:id/continue-on-normal', auth.requireAuth, async (c) => {
    const found = resolve(c);
    if ('error' in found) return c.json({ error: found.error }, found.status);
    try {
      const copy = await moves.continueOnNormal(found.session);
      return c.json({ session: enrichSessionDto(copy, found.user), continuedFrom: found.session.id }, 201);
    } catch (err) {
      logFailure(err, found.session.id);
      return fail(c, err);
    }
  });

  return { moves };
}
