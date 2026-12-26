import { z } from 'zod';
import { isValidTimeZone } from '../email/thread-format.js';
import { canSteerSession, canViewSession } from '../db.js';
import { readJsonObject } from '../http-body.js';
import { ignore } from '../log.js';
import { computeHeadsUps } from '../heads-ups.js';
import { explainEmail } from '../email/explain.js';
import { parseMail } from '../email/mime.js';
import { renderSetupScript } from '../email/setup-script.js';
import { ReviewError, type EmailService } from '../email/service.js';
import { type App, type ControlPlaneContext } from '../control-plane-context.js';
import { resolveLiveSiteUrl } from '../config.js';

const SettingsPatchSchema = z
  .object({
    mode: z.enum(['off', 'dry_run', 'on']),
    mailbox: z.string().trim().max(254),
    tenantId: z.string().trim().max(64),
    clientId: z.string().trim().max(64),
    internalDomains: z.array(z.string().trim().max(253)).max(20),
    canaryMailbox: z.string().trim().max(254),
    webhookEnabled: z.boolean(),
    maxSessionsPerUserPerDay: z.number().int().min(1).max(100),
    orgMonthlyBudgetUsd: z.number().min(0).max(100_000),
    digestHour: z.number().int().min(0).max(23),
    standingInstructions: z.string().max(4000),
    watchedLists: z
      .array(
        z.object({
          address: z.string().trim().toLowerCase().max(254).regex(/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/, 'Enter the email address of the mailing list.'),
          ownerUserId: z.string().min(1, 'Choose who looks after the mailing list.').max(128),
          instructions: z.string().max(4000),
        }),
      )
      .max(20)
      .refine((lists) => new Set(lists.map((l) => l.address)).size === lists.length, 'That mailing list is already added.'),
    timeZone: z.string().max(64).refine((tz) => tz === '' || isValidTimeZone(tz), 'Not a known time zone (use a name like America/Los_Angeles).'),
  })
  .partial();

const ReviewSchema = z.object({
  addIds: z.array(z.string()).max(200).default([]),
  dismissIds: z.array(z.string()).max(200).default([]),
  muteThread: z.boolean().optional(),
});

/** Registers email intake routes: Graph webhook, Review chip, held list, aliases, admin setup. */
export function register(app: App, ctx: ControlPlaneContext, email: EmailService) {
  const { db, auth, driver, runnerFetch, clock, config } = ctx;

  const handleReviewError = (err: unknown) => {
    if (err instanceof ReviewError) return { body: { error: err.message }, status: err.status };
    throw err;
  };

  // --- Microsoft Graph change notifications (public; validated by clientState) -------------
  app.post('/api/email/notifications', async (c) => {
    const validationToken = c.req.query('validationToken');
    if (validationToken !== undefined) {
      // Subscription handshake: echo the token as plain text within 10 seconds
      email.noteValidation();
      return c.text(validationToken.slice(0, 4096), 200, { 'Content-Type': 'text/plain' });
    }
    const body = await readJsonObject(c);
    const { accepted } = email.handleNotification(body);
    return c.body(null, accepted > 0 ? 202 : 202);
  });

  // Reachability probe for admins: open this URL from a phone (off the church Wi-Fi) to check that
  // the internet can reach Halley's notification endpoint. Records nothing.
  app.get('/api/email/notifications', (c) => c.text('Halley notification endpoint is reachable. Microsoft Graph POSTs here.', 200));

  // --- Review chip -------------------------------------------------------------------------
  app.get('/api/sessions/:id/emails/pending', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, c.get('user'));
    if (!s) return c.json({ error: 'Not found.' }, 404);
    if (!canSteerSession(s, user)) return c.json({ error: 'Only the owner or a staff editor can review these emails.' }, 403);
    return c.json({ emails: await email.listPending(s) });
  });

  app.post('/api/sessions/:id/emails/review', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, c.get('user'));
    if (!s) return c.json({ error: 'Not found.' }, 404);
    if (!canSteerSession(s, user)) return c.json({ error: 'Only the owner or a staff editor can review these emails.' }, 403);
    const parsed = ReviewSchema.safeParse(await readJsonObject(c));
    if (!parsed.success) return c.json({ error: 'Could not read that review request.' }, 400);
    try {
      return c.json(await email.reviewAndAdd(s, user, parsed.data));
    } catch (err) {
      const r = handleReviewError(err);
      return c.json(r.body, r.status);
    }
  });

  // --- Request history + provenance --------------------------------------------------------
  app.get('/api/sessions/:id/request-history', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, user);
    if (!s) return c.json({ error: 'Not found.' }, 404);
    const name = (id: string | null | undefined) => (id ? (db.getUserById(id)?.name ?? null) : null);
    const inbound = db
      .prepared('SELECT id, from_address, from_name, subject, received_at, status, quoted_from, reviewed_by, verdict, list_address, authenticated FROM inbound_emails WHERE session_id = ? ORDER BY received_at')
      .all(s.id) as Array<{ id: string; from_address: string; from_name: string; subject: string; received_at: string; status: string; quoted_from: string | null; reviewed_by: string | null; verdict: string | null; list_address: string | null; authenticated: number }>;
    const reverts = s.merged_sha
      ? (db
          .prepared("SELECT id, kind, owner_user_id, original_owner_user_id, published_by_user_id, merged_at, status FROM editor_sessions WHERE reverts_sha = ? AND status IN ('merged','published')")
          .all(s.merged_sha) as Array<{ id: string; kind: import('@halley/shared').SessionKind; owner_user_id: string; original_owner_user_id: string | null; published_by_user_id: string | null; merged_at: string | null; status: import('@halley/shared').SessionStatus }>).filter(
            (r) => canViewSession(r, user),
          )
      : [];
    const first = inbound.find((i) => ['session_created', 'delivered', 'claimed'].includes(i.status));
    const quoted = new Set<string>();
    for (const i of inbound) {
      try {
        for (const q of JSON.parse(i.quoted_from ?? '[]') as string[]) quoted.add(q);
      } catch (err) {
        ignore(err, 'request-history: quoted_from unreadable', { id: i.id }, 'debug');
      }
    }
    const addedEmails = inbound.filter((i) => i.status === 'added');
    const addedBy = [...new Set(addedEmails.map((i) => name(i.reviewed_by)).filter(Boolean))];
    const parts: string[] = [];
    const posts = inbound.filter((i) => i.list_address && ['delivered', 'added'].includes(i.status));
    if (posts.length) {
      const people = [...new Set(posts.map((i) => `${i.from_name || i.from_address}${i.authenticated ? '' : ' (sender not verified)'}`))];
      parts.push(`From posts to ${posts[0]!.list_address} by ${people.join(', ')}`);
    } else if (s.requested_by_email) parts.push(`Requested by ${first?.from_name || s.requested_by_email}${first ? ' (email)' : ''}`);
    if (quoted.size) {
      parts.push(`${parts.length === 0 ? 'Quoted' : 'quoted'} or forwarded content from ${[...quoted].join(', ')}`);
    }
    if (addedBy.length) {
      const noun = addedEmails.length === 1 ? 'email' : 'emails';
      const label = parts.length === 0 ? `${noun[0]!.toUpperCase()}${noun.slice(1)}` : noun;
      parts.push(`${label} added by ${addedBy.join(', ')}`);
    }
    return c.json({
      owner: name(s.owner_user_id),
      originalOwner: name(s.original_owner_user_id),
      requestedBy: s.requested_by_email ?? null,
      provenance: parts.join(' · ') || null,
      emails: inbound.map((i) => ({ id: i.id, from: i.from_name || i.from_address, subject: i.subject, receivedAt: i.received_at, status: i.status })),
      publishedBy: name(s.published_by_user_id),
      publishedAt: s.merged_at ?? null,
      reverts: reverts.map((r) => ({ sessionId: r.id, by: name(r.published_by_user_id ?? r.owner_user_id), at: r.merged_at })),
      parentSessionId: s.parent_session_id ?? null,
    });
  });

  app.get('/api/sessions/:id/heads-ups', auth.requireAuth, async (c) => {
    const s = db.getVisibleSession(c.req.param('id')!, c.get('user'));
    if (!s) return c.json({ error: 'Not found.' }, 404);
    try {
      const ep = await driver.ensureRunning(s);
      const res = await runnerFetch(`${ep.runnerUrl}/internal/git/changes?baseRef=${encodeURIComponent(`origin/${s.base_branch}`)}`, {
        signal: clock.timeoutSignal(20_000),
      });
      if (!res.ok) return c.json({ headsUps: [] });
      const body = (await res.json()) as { changes?: Array<{ path: string; diff?: string }> };
      const hosts: string[] = [];
      const live = resolveLiveSiteUrl(config);
      if (live) hosts.push(new URL(live).hostname);
      return c.json({ headsUps: computeHeadsUps(body.changes ?? [], hosts) });
    } catch (err) {
      ignore(err, 'heads-ups: reading changes failed', { sessionId: s.id }, 'debug');
      return c.json({ headsUps: [] });
    }
  });

  // --- Scheduled follow-ups (e.g. take a temporary banner down) ---------------------------
  app.get('/api/sessions/:id/follow-ups', auth.requireAuth, (c) => {
    const s = db.getVisibleSession(c.req.param('id')!, c.get('user'));
    if (!s) return c.json({ error: 'Not found.' }, 404);
    return c.json({ followUps: email.listFollowUps(s.id) });
  });

  app.post('/api/sessions/:id/follow-ups', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const s = db.getVisibleSession(c.req.param('id')!, c.get('user'));
    if (!s) return c.json({ error: 'Not found.' }, 404);
    if (!canSteerSession(s, user)) return c.json({ error: 'Only the owner or a staff editor can schedule follow-ups.' }, 403);
    const body = (await readJsonObject(c)) as { runAt?: unknown; instruction?: unknown };
    if (typeof body.runAt !== 'string' || typeof body.instruction !== 'string' || !body.instruction.trim()) {
      return c.json({ error: 'Choose a date and tell Halley what to do.' }, 400);
    }
    try {
      return c.json({ id: email.scheduleFollowUp(s, user, body.runAt, body.instruction) });
    } catch (err) {
      const r = handleReviewError(err);
      return c.json(r.body, r.status);
    }
  });

  app.delete('/api/follow-ups/:id', auth.requireAuth, (c) => {
    const user = c.get('user');
    const sid = email.followUpSessionId(c.req.param('id')!);
    const s = sid ? db.getVisibleSession(sid, user) : null;
    if (!s) return c.json({ error: 'Not found.' }, 404);
    if (!canSteerSession(s, user)) return c.json({ error: 'Forbidden.' }, 403);
    return c.json({ ok: email.cancelFollowUp(c.req.param('id')!) });
  });

  // --- Emails waiting for review, for the dashboard (sessions this person can review) -------
  app.get('/api/email/waiting', auth.requireAuth, (c) => c.json({ waiting: email.listWaiting(c.get('user')) }));

  // --- Held list (staff editors) ----------------------------------------------------------
  app.get('/api/email/held', auth.requireStaffEditor, async (c) => c.json({ held: await email.listHeld() }));

  app.get('/api/email/people', auth.requireStaffEditor, (c) =>
    c.json({ users: db.listUsers().map((u) => ({ id: u.id, name: u.name, email: u.email, isAdmin: u.isAdmin, isStaffEditor: u.isStaffEditor, picture: null, persona: u.persona })) }),
  );

  app.get('/api/email/held/:id/html', auth.requireStaffEditor, async (c) => {
    const html = await email.heldHtml(c.req.param('id')!);
    if (!html) return c.text('No HTML version.', 404);
    return c.body(html, 200, {
      'Content-Type': 'text/html; charset=utf-8',
      // Rendered only inside a sandboxed iframe: no scripts, no network, no forms
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
    });
  });

  app.post('/api/email/held/:id/claim', auth.requireStaffEditor, async (c) => {
    const body = (await readJsonObject(c)) as { forUserId?: unknown; suggestAlias?: unknown };
    try {
      const s = await email.claimHeld(c.req.param('id')!, c.get('user'), {
        forUserId: typeof body.forUserId === 'string' ? body.forUserId : null,
        suggestAlias: body.suggestAlias === true,
      });
      return c.json({ sessionId: s.id });
    } catch (err) {
      if (err instanceof Error && /already/.test(err.message)) return c.json({ error: err.message }, 409);
      const r = handleReviewError(err);
      return c.json(r.body, r.status);
    }
  });

  app.post('/api/email/held/:id/dismiss', auth.requireStaffEditor, async (c) => {
    try {
      await email.dismissHeld(c.req.param('id')!, c.get('user'));
      return c.json({ ok: true });
    } catch (err) {
      const r = handleReviewError(err);
      return c.json(r.body, r.status);
    }
  });

  // --- Added addresses (signed-in user) ----------------------------------------------------
  app.get('/api/me/email-aliases', auth.requireAuth, (c) => {
    const user = c.get('user');
    return c.json({
      aliases: email.store.listAliases(user.id).map((a) => ({
        id: a.id,
        address: a.address,
        status: a.status,
        proposedByAdmin: a.proposed_by !== user.id,
      })),
      // Only once email requests are switched on (off and dry run create no drafts)
      mailbox: email.settings().mode === 'on' ? email.settings().mailbox : null,
    });
  });

  app.post('/api/me/email-aliases', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const body = (await readJsonObject(c)) as { address?: unknown };
    const address = typeof body.address === 'string' ? body.address.trim().toLowerCase() : '';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return c.json({ error: 'Enter a valid email address.' }, 400);
    try {
      await email.requestAliasConfirmation(user, address);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Could not add the address.' }, 400);
    }
  });

  app.post('/api/me/email-aliases/:id/confirm', auth.requireAuth, async (c) => {
    const user = c.get('user');
    const alias = email.store.getAlias(c.req.param('id')!);
    if (!alias || alias.user_id !== user.id) return c.json({ error: 'Not found.' }, 404);
    const body = (await readJsonObject(c)) as { token?: unknown };
    // Self-added addresses prove control of the inbox (emailed link); admin-added ones are
    // confirmed by the person themselves while signed in.
    if (alias.proposed_by === user.id) {
      const expected = email.aliasToken(alias.id);
      if (typeof body.token !== 'string' || body.token !== expected) return c.json({ error: 'Open the link from the confirmation email.' }, 403);
    }
    email.store.confirmAlias(alias.id);
    return c.json({ ok: true });
  });

  app.delete('/api/me/email-aliases/:id', auth.requireAuth, (c) => {
    const user = c.get('user');
    const alias = email.store.getAlias(c.req.param('id')!);
    if (!alias || alias.user_id !== user.id) return c.json({ error: 'Not found.' }, 404);
    email.store.deleteAlias(alias.id);
    return c.json({ ok: true });
  });

  // --- Admin: setup wizard & operations ------------------------------------------------------
  app.get('/api/admin/email/status', auth.requireAdmin, async (c) => c.json(await email.status()));

  app.put('/api/admin/email/settings', auth.requireAdmin, async (c) => {
    const parsed = SettingsPatchSchema.safeParse(await readJsonObject(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Could not save those settings.' }, 400);
    for (const l of parsed.data.watchedLists ?? []) {
      if (!db.getUserById(l.ownerUserId)) return c.json({ error: `Choose who looks after ${l.address}.` }, 400);
    }
    const next = email.updateSettings(parsed.data);
    return c.json({ settings: next });
  });

  app.post('/api/admin/email/cert/generate', auth.requireAdmin, async (c) => {
    const cert = await email.generatePendingCert();
    return c.json({ thumbprint: cert.thumbprint, notAfter: cert.notAfter });
  });

  app.get('/api/admin/email/cert.cer', auth.requireAdmin, async (c) => {
    const der = await email.pendingCertDer();
    if (!der) return c.json({ error: 'Generate a certificate first.' }, 404);
    return c.body(new Uint8Array(der), 200, {
      'Content-Type': 'application/pkix-cert',
      'Content-Disposition': 'attachment; filename="halley-mail.cer"',
    });
  });

  app.post('/api/admin/email/cert/activate', auth.requireAdmin, async (c) => c.json(await email.testAndActivatePendingCert()));

  app.post('/api/admin/email/test', auth.requireAdmin, async (c) => c.json(await email.testConnection()));

  app.post('/api/admin/email/selftest', auth.requireAdmin, async (c) => {
    try {
      await email.sendSelfTest();
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Could not send the test email.' }, 502);
    }
  });

  app.post('/api/admin/email/poll', auth.requireAdmin, async (c) => {
    await email.pollNow();
    return c.json({ ok: true });
  });

  app.get('/api/admin/email/setup-script', auth.requireAdmin, (c) => {
    const s = email.settings();
    const script = renderSetupScript({ mailbox: s.mailbox, canaryMailbox: s.canaryMailbox });
    return c.body(script, 200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': 'attachment; filename="setup-mail.ps1"',
    });
  });

  app.get('/api/admin/email/log', auth.requireAdmin, (c) => {
    const limit = Math.min(500, Number(c.req.query('limit')) || 100);
    const names = new Map(db.listUsers().map((u) => [u.id, u.name]));
    const userName = (id: string | null) => (id && names.get(id)) || null;
    return c.json({
      emails: email.store.listInbound({ limit }).map((r) => ({
        id: r.id,
        from: r.from_address,
        fromName: r.from_name,
        subject: r.subject,
        receivedAt: r.received_at,
        folder: r.folder,
        status: r.status,
        ...explainEmail(r, userName),
        sessionId: r.session_id,
        trace: r.trace,
        attempts: r.attempts,
        lastError: r.last_error,
        purged: Boolean(r.content_purged_at),
      })),
    });
  });

  app.get('/api/admin/email/log/:id/fixture', auth.requireAdmin, async (c) => {
    const raw = await email.rawBytes(c.req.param('id')!);
    if (!raw) return c.json({ error: 'The content has been deleted.' }, 410);
    return c.body(anonymizeEml(raw), 200, {
      'Content-Type': 'message/rfc822',
      'Content-Disposition': 'attachment; filename="fixture.eml"',
    });
  });

  app.post('/api/admin/email/log/:id/delete', auth.requireAdmin, async (c) => {
    await email.deleteNow(c.req.param('id')!);
    return c.json({ ok: true });
  });

  app.post('/api/admin/users/:id/staff-editor', auth.requireAdmin, async (c) => {
    const body = (await readJsonObject(c)) as { isStaffEditor?: unknown };
    if (!db.getUserById(c.req.param('id')!)) return c.json({ error: 'Not found.' }, 404);
    db.setUserStaffEditor(c.req.param('id')!, body.isStaffEditor === true);
    return c.json({ ok: true });
  });

  app.get('/api/admin/email/aliases', auth.requireAdmin, (c) => {
    const users = new Map(db.listUsers().map((u) => [u.id, u]));
    return c.json({
      aliases: email.store.listAliases().map((a) => ({ id: a.id, address: a.address, status: a.status, userId: a.user_id, userName: users.get(a.user_id)?.name ?? '' })),
    });
  });

  app.post('/api/admin/users/:id/email-aliases', auth.requireAdmin, async (c) => {
    const body = (await readJsonObject(c)) as { address?: unknown };
    const address = typeof body.address === 'string' ? body.address.trim().toLowerCase() : '';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return c.json({ error: 'Enter a valid email address.' }, 400);
    if (!db.getUserById(c.req.param('id')!)) return c.json({ error: 'Not found.' }, 404);
    try {
      const alias = email.store.proposeAlias(c.req.param('id')!, address, c.get('user').id);
      return c.json({ alias });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Could not add the address.' }, 400);
    }
  });

  app.delete('/api/admin/email/aliases/:id', auth.requireAdmin, (c) => {
    email.store.deleteAlias(c.req.param('id')!);
    return c.json({ ok: true });
  });

  // Ledger (Phase 3): what went live, who asked, who published, what it cost
  // --- Diagnostics -----------------------------------------------------------------------------
  app.get('/api/admin/email/events', auth.requireAdmin, (c) => {
    const level = c.req.query('level');
    const limit = Number(c.req.query('limit') ?? 200) || 200;
    return c.json({ events: email.listEvents({ limit, minLevel: level === 'warn' || level === 'error' ? level : undefined }) });
  });

  app.get('/api/admin/email/diagnostics', auth.requireAdmin, async (c) => {
    const bundle = await email.diagnostics();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    return c.body(JSON.stringify(bundle, null, 2), 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="halley-email-diagnostics-${stamp}.json"`,
    });
  });

  app.get('/api/admin/email/setup-report', auth.requireAdmin, async (c) => c.json({ setup: await email.lastSetupReport() }));

  app.post('/api/admin/email/setup-report', auth.requireAdmin, async (c) => {
    const text = await c.req.text();
    if (text.length > 2_000_000) return c.json({ error: 'The report is too large (over 2 MB).' }, 413);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: `The file is not valid JSON: ${msg.endsWith('.') ? msg : `${msg}.`}` }, 400);
    }
    try {
      return c.json(await email.importSetupReport(parsed));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.get('/api/admin/ledger.csv', auth.requireAdmin, (c) => {
    const rows = db
      .prepared(
        `SELECT s.id, s.title, s.requested_by_email, s.merged_at, s.status,
                o.name AS owner, p.name AS publisher,
                (SELECT COALESCE(SUM(cost_usd),0) FROM spend_events e WHERE e.session_id = s.id) AS cost
         FROM editor_sessions s
         LEFT JOIN users o ON o.id = s.owner_user_id
         LEFT JOIN users p ON p.id = s.published_by_user_id
         WHERE s.status IN ('merged','published') ORDER BY s.merged_at DESC LIMIT 5000`,
      )
      .all() as Array<Record<string, string | number | null>>;
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['published_at,title,requested_by,owner,published_by,cost_usd,session_id'];
    for (const r of rows) lines.push([r.merged_at, r.title, r.requested_by_email, r.owner, r.publisher, Number(r.cost ?? 0).toFixed(4), r.id].map(esc).join(','));
    return c.body(lines.join('\n') + '\n', 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="halley-ledger.csv"',
    });
  });
}

/** Replaces addresses and names with placeholders and drops the body (keeps auth headers). */
export function anonymizeEml(raw: Buffer): string {
  const mail = parseMail(raw);
  const map = new Map<string, string>();
  const alias = (addr: string) => {
    const a = addr.toLowerCase();
    if (!map.has(a)) map.set(a, `person${map.size + 1}@${a.split('@')[1] ?? 'example.org'}`);
    return map.get(a)!;
  };
  const keep = /^(from|to|cc|sender|subject|date|message-id|in-reply-to|references|authentication-results|auto-submitted|precedence|list-id|return-path|x-ms-exchange-organization-authas|x-ms-exchange-crosstenant-id|x-ms-exchange-organization-authsource|x-ms-exchange-organization-authmechanism|content-type)$/i;
  const lines: string[] = [];
  for (const h of mail.headers) {
    if (!keep.test(h.name)) continue;
    let v = h.value.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => alias(m));
    if (/^(from|to|cc|sender)$/i.test(h.name)) v = v.replace(/"[^"]*"/g, '"Person"');
    if (/^subject$/i.test(h.name)) v = 'Fixture';
    if (/^content-type$/i.test(h.name)) v = 'text/plain; charset=utf-8';
    lines.push(`${h.name}: ${v}`);
  }
  return `${lines.join('\r\n')}\r\n\r\n(body removed)\r\n`;
}
