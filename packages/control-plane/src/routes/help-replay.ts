/**
 * Halley Help, replay (slice 6), under `/api/help`:
 *
 * - `POST /cases/:code/replay`: the device sends the medium layers after the core case (the same
 *   people who may add to a case: its person, a signed-out case by its code, editors and admins);
 * - `GET /cases/:id/replay[?masked=1]`: the full replay (steps, rebuilt screens, the masked
 *   recording, the server's lines) for the person themself, Joy (editors) and admins, with words;
 *   `masked=1` leaves every word out. Anyone else: not found;
 * - `GET /cases/:id/repro` (admins): the gated JSON bundle and the command for `pnpm repro`.
 */
import { HELP_API_BASE, HelpReplayUploadRequestSchema, normalizeReferenceCode, type HelpEvent, type UserDto } from '@halley/shared';
import type { Context } from 'hono';
import { type App, type ControlPlaneContext, type Env } from '../control-plane-context.js';
import { composeBundle, fingerprintOf } from '../help/brief.js';
import { ideaFingerprint } from '../help/issues.js';
import { isHelpEditorOrAdmin, type HelpService } from '../help/service.js';
import type { HelpCaseRecord } from '../help/store.js';
import { readJsonObject } from '../http-body.js';

export function registerReplay(app: App, ctx: ControlPlaneContext, help: HelpService): void {
  const base = HELP_API_BASE;
  type C = Context<Env>;
  const viewer = (c: C): UserDto | null => ctx.auth.getUserFromContext(c);
  const notFound = (c: C) => c.json({ error: 'Not found' }, 404);

  const byKey = (c: C): HelpCaseRecord | null => {
    const key = c.req.param('id') ?? '';
    const code = normalizeReferenceCode(key);
    return (code ? help.store.getCaseByCode(code) : null) ?? help.store.getCase(key);
  };

  // Signed-out cases (the code is the key) may add replays too, a few at a time
  const anonymous: number[] = [];
  const allowAnonymous = (): boolean => {
    const now = ctx.clock.now();
    while (anonymous.length > 0 && anonymous[0]! < now - 10 * 60_000) anonymous.shift();
    if (anonymous.length >= 30) return false;
    anonymous.push(now);
    return true;
  };

  /** Unmasked viewing: the person themself, Joy (editors) and admins (owner decision 5). */
  const mayWatch = (row: HelpCaseRecord, user: UserDto | null): boolean => Boolean(user && (help.isMine(row, user) || isHelpEditorOrAdmin(user)));

  app.post(`${base}/cases/:id/replay`, async (c) => {
    const user = viewer(c);
    const code = normalizeReferenceCode(c.req.param('id') ?? '');
    const row = code ? help.store.getCaseByCode(code) : null;
    // Like enrich: the person's own case, a signed-out case by its code, or editors and admins
    if (!row || (row.person_email && !help.isMine(row, user) && !(user && isHelpEditorOrAdmin(user)))) return notFound(c);
    if (!user && !allowAnonymous()) return c.json({ error: 'Halley is taking a lot of help requests right now. Please try again in a few minutes.' }, 429);
    const parsed = HelpReplayUploadRequestSchema.safeParse(await readJsonObject(c));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid request' }, 400);
    }
    return c.json(await help.replays.accept(row, parsed.data.events as HelpEvent[]));
  });

  app.get(`${base}/cases/:id/replay`, async (c) => {
    const user = viewer(c);
    const row = byKey(c);
    if (!row || !mayWatch(row, user)) return notFound(c);
    const f = await help.issues.caseFile(row);
    return c.json(await help.replays.build(f, { masked: c.req.query('masked') === '1' }));
  });

  app.get(`${base}/cases/:id/repro`, async (c) => {
    const user = viewer(c);
    const row = byKey(c);
    if (!user?.isAdmin) return c.json({ error: 'Only admins can do this.' }, 403);
    if (!row) return notFound(c);
    const f = await help.issues.caseFile(row);
    const fp = row.moment === 'idea' ? ideaFingerprint(f) : fingerprintOf(f);
    const bundle = composeBundle(f, { reporter: help.issues.reporter(f), fingerprint: fp, versions: help.issues.versions(f) });
    return c.json({ code: row.code, command: `pnpm repro --case ${row.code}`, bundle: JSON.parse(help.issues.scrubberFor(f).text(JSON.stringify(bundle))) as unknown });
  });
}
