/**
 * Halley Help, sending and GitHub, under `/api/help`:
 *
 * - the person: Send (the case goes to the developer as its own GitHub issue);
 * - editors and admins: the Help board (every case and its issue, the outbox) and Halley's status;
 * - the developer (admins): the case's brief and trace, Check GitHub now, the outbox.
 */
import { HELP_API_BASE, normalizeReferenceCode, type HelpCheckNow, type UserDto } from '@halley/shared';
import type { Context } from 'hono';
import { type App, type ControlPlaneContext, type Env } from '../control-plane-context.js';
import { isHelpEditorOrAdmin, type HelpService } from '../help/service.js';
import type { HelpCaseRecord } from '../help/store.js';
import { ignore } from '../log.js';

export function registerFeedback(app: App, ctx: ControlPlaneContext, help: HelpService): void {
  const { auth } = ctx;
  const base = HELP_API_BASE;
  const issues = help.issues;
  type C = Context<Env>;
  const viewer = (c: C): UserDto | null => auth.getUserFromContext(c);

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

  /** Send: the case goes to the developer. */
  app.post(`${base}/cases/:id/send`, async (c) => {
    const row = caseOf(c, viewer(c));
    if (!row) return notFound(c);
    const current = help.store.updateCase(row.id, { sent_by_person: 1 });
    const result = await issues.sendCase(current.code, 'person');
    drainSoon();
    return c.json({ result: result.state });
  });

  // ---------------------------------------------------------------------------------------------
  // The Help board (editors and admins)
  // ---------------------------------------------------------------------------------------------

  app.get(`${base}/board`, (c) => {
    const user = staff(c);
    if (!user) return forbidden(c);
    return c.json(issues.board(user));
  });

  /** Halley's status, in one sentence, from the server lenses. */
  app.post(`${base}/board/check`, async (c) => {
    const user = staff(c);
    if (!user) return forbidden(c);
    const names = ['health', 'assistant', 'email', 'github'] as const;
    const results = await Promise.all(names.map((n) => help.lens(n, { user, sessionId: null })));
    const bad = results.filter((r) => r.state === 'down' || r.state === 'no_answer' || r.state === 'degraded');
    const words: Record<string, string> = { health: "Halley's server", assistant: 'the assistant', email: 'email', github: 'the link to the developer' };
    const listFormatter = new Intl.ListFormat('en-US', { style: 'long', type: 'conjunction' });
    const sentence =
      bad.length === 0
        ? 'Halley is fine right now: the server, the assistant, email, and the link to the developer all answered.'
        : `Halley has trouble right now: ${listFormatter.format(bad.map((b) => words[b.lens] ?? b.lens))} ${bad.length === 1 ? 'is' : 'are'} not answering properly.`;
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
    await issues.drainOutbox(true);
    return c.json(issues.board(user));
  });
}

