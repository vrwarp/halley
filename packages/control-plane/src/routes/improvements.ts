/**
 * Routes of the self-improvement feature (docs/self-improvement.md, "Public API"):
 *
 *   /api/improvements/*            signed-in people (one tokenised route needs no sign-in)
 *   POST /internal/developer/events  the developer's events (developer token)
 *   /git/code.git                  the code repository for the developer (developer token)
 *
 * Level `off`: every `/api/improvements` path answers 404 and nothing else is registered.
 * Level `reports`: filing and reading reports only.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  AnswerByLinkRequestSchema,
  DEVELOPER_ATTACHMENT_MAX_BYTES,
  DEVELOPER_ATTACHMENTS_PATH,
  DEVELOPER_CODE_GIT_PATH,
  DEVELOPER_EVENTS_PATH,
  FileReportRequestSchema,
  IMPROVEMENTS_API_BASE,
  InvitationResponseRequestSchema,
  PauseRequestSchema,
  PostReportMessageRequestSchema,
  ReportFeedbackRequestSchema,
  RestoreSnapshotRequestSchema,
  ReworkRequestSchema,
  SetSideRequestSchema,
  SwitchRequestSchema,
  UpdateImprovementSettingsRequestSchema,
  type AnswerLinkInfo,
  type ImprovementInboundEmail,
  type ImprovementSnapshot,
  type ImprovementsStatus,
  type UserDto,
} from '@halley/shared';
import { deriveDeveloperToken, extractBearerToken, safeEqualToken } from '@halley/shared/auth';
import type { Context, Next } from 'hono';
import type { ZodTypeAny, z } from 'zod';
import { type App, type ControlPlaneContext, type Env } from '../control-plane-context.js';
import { normalizeSide } from '../db.js';
import { createInternalGitHttpHandler } from '../git-http.js';
import { readJsonObject } from '../http-body.js';
import type { ImprovementsService } from '../improvements/service.js';
import { IMAGE_ATTACHMENT_LABEL, OUTSTANDING_CHANGE_STATES, VISIBLE_CHANGE_STATES, parseJson, type ReportAttachment, type ReportRecord } from '../improvements/store.js';
import { isEditorOrAdmin, roleOf } from '../improvements/views.js';
import { ignore, logger } from '../log.js';

const IMAGE_TYPES: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  'image/png': { ext: 'png', magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/jpeg': { ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: 'webp', magic: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
};

function toIsoOrNull(raw: string | null): string | null | undefined {
  if (raw === null || raw.trim() === '') return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/** Answer to anything that would put someone on the improved version while improvements are off. */
export const SWITCHED_OFF = 'Improvements are switched off by an admin for now, so the improved version cannot be used.';

/** Registers the improvement routes. `service` is null at level `off`. */
export function register(app: App, ctx: ControlPlaneContext, service: ImprovementsService | null): void {
  const { auth, db, config } = ctx;
  const base = IMPROVEMENTS_API_BASE;

  if (!service) {
    app.all(`${base}/*`, (c) => c.json({ error: 'Not found' }, 404));
    return;
  }
  const clock = service.clock;

  const { store, views, orchestrator } = service;
  const full = service.level === 'full';
  type C = Context<Env>;

  const notFound = (c: C) => c.json({ error: 'Not found' }, 404);
  /** Routes that only exist with the developer and the improved version. */
  const fullOnly = async (c: C, next: Next) => (full ? next() : notFound(c));
  const editorsOnly = async (c: C, next: Next) =>
    isEditorOrAdmin(c.get('user')) ? next() : c.json({ error: 'Only editors and admins can do this.' }, 403);
  const adminsOnly = async (c: C, next: Next) => (c.get('user').isAdmin ? next() : c.json({ error: 'Only admins can do this.' }, 403));

  async function body<S extends ZodTypeAny>(c: C, schema: S): Promise<{ ok: true; data: z.infer<S> } | { ok: false; res: Response }> {
    const parsed = schema.safeParse(await readJsonObject(c));
    if (parsed.success) return { ok: true, data: parsed.data as z.infer<S> };
    const issue = parsed.error.issues[0];
    return { ok: false, res: c.json({ error: issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid request' }, 400) };
  }

  const reportFor = (c: C): ReportRecord | null => {
    const report = store.getReport(c.req.param('id') ?? '');
    return report && views.canSee(report, c.get('user')) ? report : null;
  };

  // ---- development seam: move the feature's time forward (never registered in production) ----

  if (config.devLoginEnabled) {
    app.post(`${base}/dev/advance-time`, auth.requireAuth, adminsOnly, async (c) => {
      const raw = await readJsonObject(c);
      const hours = typeof raw.hours === 'number' && Number.isFinite(raw.hours) ? raw.hours : 0;
      if (hours <= 0 || hours > 24 * 90) return c.json({ error: 'hours: a number between 0 and 2160' }, 400);
      const now = await service.advanceTimeForTesting(hours * 60 * 60_000);
      return c.json({ now: new Date(now).toISOString() });
    });
  }

  // ---- status, side, invitations ----

  app.get(`${base}/status`, auth.requireAuth, async (c) => {
    const user = c.get('user');
    const email = user.email.toLowerCase();
    const followed = store.listFollowedReportIds(email);
    const questions = store.listReportsByStatus(['question']);
    const switchedOff = full ? service.switchedOff() : null;
    // Nobody can try the improved version while improvements are switched off
    const invitation = full && !switchedOff ? store.pendingInvitation(email) : null;
    const invited = invitation ? { report: store.getReport(invitation.report_id), change: store.getChange(invitation.change_id) } : null;
    const settings = store.getSettings();
    const status: ImprovementsStatus = {
      level: full ? 'full' : 'reports',
      role: roleOf(user),
      side: full ? normalizeSide(db.getUserSide(user.id)) : 'normal',
      canary: full ? await service.canary.status() : null,
      developer: full
        ? { ...orchestrator.developerStatus(), ...(roleOf(user) !== 'contributor' ? { modelProblems: service.modelProblems() } : {}) }
        : null,
      pause: { developerPaused: settings.developerPaused, pausedUntil: settings.pausedUntil },
      switchedOff,
      invitation:
        invitation && invited?.report && invited.change && VISIBLE_CHANGE_STATES.includes(invited.change.state)
          ? {
              id: invitation.id,
              reportId: invited.report.id,
              reportNumber: invited.report.number,
              reportTitle: invited.report.title,
              changeId: invited.change.id,
              summary: invited.change.summary,
              createdAt: invitation.created_at,
            }
          : null,
      unseenChanges: full ? views.unseenChanges(user) : 0,
      openQuestions: questions.filter((r) => r.question_audience !== 'editors' && (r.reporter_email === email || followed.has(r.id))).length,
      editorQuestions: isEditorOrAdmin(user) ? questions.filter((r) => r.question_audience === 'editors').length : 0,
    };
    return c.json(status);
  });

  app.post(`${base}/side`, auth.requireAuth, fullOnly, async (c) => {
    const parsed = await body(c, SetSideRequestSchema);
    if (!parsed.ok) return parsed.res;
    const user = c.get('user');
    if (parsed.data.side === 'improved' && store.getSwitchedOff()) return c.json({ error: SWITCHED_OFF }, 409);
    db.setUserSide(user.id, parsed.data.side);
    if (parsed.data.side === 'improved') store.answerAllInvitations(user.email, true);
    return c.json({ side: parsed.data.side });
  });

  app.post(`${base}/invitations/:id/respond`, auth.requireAuth, fullOnly, async (c) => {
    const parsed = await body(c, InvitationResponseRequestSchema);
    if (!parsed.ok) return parsed.res;
    const user = c.get('user');
    const invitation = store.getInvitation(c.req.param('id')!);
    if (!invitation || invitation.email !== user.email.toLowerCase()) return notFound(c);
    if (parsed.data.accept && store.getSwitchedOff()) return c.json({ error: SWITCHED_OFF }, 409);
    store.answerInvitation(invitation.id, parsed.data.accept);
    if (parsed.data.accept) {
      db.setUserSide(user.id, 'improved');
      store.answerAllInvitations(user.email, true);
    }
    return c.json({ side: normalizeSide(db.getUserSide(user.id)) });
  });

  // ---- reports ----

  app.post(`${base}/uploads`, auth.requireAuth, async (c) => {
    const user = c.get('user');
    const mime = (c.req.header('content-type') || '').split(';')[0]!.trim().toLowerCase();
    const type = IMAGE_TYPES[mime];
    if (!type) return c.json({ error: 'A screen capture must be a PNG, JPEG or WebP image.' }, 415);
    const bytes = Buffer.from(await c.req.arrayBuffer());
    if (bytes.length === 0 || !type.magic(bytes)) return c.json({ error: 'That file is not the kind of image it says it is.' }, 400);
    await fs.mkdir(service.uploadsDir, { recursive: true });
    const upload = store.addUpload({ ownerEmail: user.email, fileName: `${ctx.randomUUID()}.${type.ext}`, mime });
    await fs.writeFile(path.join(service.uploadsDir, upload.file_name), bytes, { mode: 0o600 });
    return c.json({ uploadId: upload.id }, 201);
  });

  app.get(`${base}/reports`, auth.requireAuth, (c) => {
    const scope = c.req.query('scope') === 'all' ? 'all' : 'mine';
    return c.json({ reports: views.listReports(c.get('user'), scope) });
  });

  app.post(`${base}/reports`, auth.requireAuth, async (c) => {
    const parsed = await body(c, FileReportRequestSchema);
    if (!parsed.ok) return parsed.res;
    const user = c.get('user');
    const input = parsed.data;
    const editor = isEditorOrAdmin(user);
    if ((input.onBehalfOf || input.inboundEmailId) && !editor) {
      return c.json({ error: 'Only editors and admins can file a report for someone else.' }, 403);
    }
    const attachments: ReportAttachment[] = [];
    if (input.sessionId) {
      const session = db.getVisibleSession(input.sessionId, user);
      if (!session) return c.json({ error: 'That draft was not found.' }, 400);
      attachments.push({ id: ctx.randomUUID(), kind: 'draft', label: session.title, ref: session.id });
    }
    if (input.inboundEmailId) {
      const mail = db.prepared('SELECT id, subject FROM inbound_emails WHERE id = ?').get(input.inboundEmailId) as { id: string; subject: string } | undefined;
      if (!mail) return c.json({ error: 'That email was not found.' }, 400);
      attachments.push({ id: ctx.randomUUID(), kind: 'email', label: mail.subject || 'Email', ref: mail.id });
    }
    if (input.screenCaptureId) {
      const upload = store.getUpload(input.screenCaptureId);
      if (!upload || upload.owner_email !== user.email.toLowerCase() || upload.report_id) {
        return c.json({ error: 'That screen capture was not found. Please attach it again.' }, 400);
      }
      const source = input.screenCaptureSource ?? 'capture';
      attachments.push({ id: ctx.randomUUID(), kind: 'screen_capture', label: IMAGE_ATTACHMENT_LABEL[source], ref: upload.id, source });
    }
    const report = store.createReport({
      kind: input.kind,
      title: input.title,
      body: input.body,
      reporterEmail: user.email,
      filedByEmail: input.onBehalfOf || input.inboundEmailId ? user.email : null,
      onBehalfOf: input.onBehalfOf ?? null,
      inboundEmailId: input.inboundEmailId ?? null,
      sessionId: input.sessionId ?? null,
      attachments,
    });
    if (input.screenCaptureId) store.attachUpload(input.screenCaptureId, report.id);
    store.addAudit({
      actorEmail: user.email,
      action: 'report.filed',
      summary: `${user.name} filed Report ${report.number}${input.onBehalfOf ? ` for ${input.onBehalfOf}` : ''}.`,
      reportId: report.id,
    });
    await orchestrator.fileReport(report);
    return c.json({ report: views.reportDetail(store.getReport(report.id)!, user) }, 201);
  });

  // The newest inbound emails, for an editor filing a report on someone's behalf. Only what is
  // needed to recognise one (who, subject, when): the email log itself is for admins.
  app.get(`${base}/inbound-emails`, auth.requireAuth, editorsOnly, (c) => {
    const rows = db
      .prepared(
        'SELECT id, from_address, from_name, subject, received_at FROM inbound_emails WHERE content_purged_at IS NULL ORDER BY received_at DESC LIMIT 30',
      )
      .all() as Array<{ id: string; from_address: string; from_name: string; subject: string; received_at: string }>;
    const emails: ImprovementInboundEmail[] = rows.map((r) => ({
      id: r.id,
      from: r.from_name || r.from_address,
      subject: r.subject,
      receivedAt: r.received_at,
    }));
    return c.json({ emails });
  });

  app.get(`${base}/reports/:id`, auth.requireAuth, (c) => {
    const report = reportFor(c);
    return report ? c.json({ report: views.reportDetail(report, c.get('user')) }) : notFound(c);
  });

  app.get(`${base}/reports/:id/attachments/:attachmentId`, auth.requireAuth, async (c) => {
    const report = reportFor(c);
    if (!report || report.attachments_removed_at) return notFound(c);
    const attachment = parseJson<ReportAttachment[]>(report.attachments_json, []).find(
      (a) => a.id === c.req.param('attachmentId') && a.kind === 'screen_capture',
    );
    const upload = attachment ? store.getUpload(attachment.ref) : null;
    if (!upload || upload.report_id !== report.id) return notFound(c);
    try {
      const bytes = await fs.readFile(path.join(service.uploadsDir, path.basename(upload.file_name)));
      return new Response(new Uint8Array(bytes), {
        headers: { 'Content-Type': upload.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
      });
    } catch (err) {
      ignore(err, 'improvements: reading a screen capture failed', { reportId: report.id });
      return notFound(c);
    }
  });

  app.post(`${base}/reports/:id/messages`, auth.requireAuth, async (c) => {
    const report = reportFor(c);
    if (!report) return notFound(c);
    const parsed = await body(c, PostReportMessageRequestSchema);
    if (!parsed.ok) return parsed.res;
    const user = c.get('user');
    await orchestrator.postMessage(report.id, user.email, parsed.data.body);
    return c.json({ report: views.reportDetail(store.getReport(report.id)!, user) }, 201);
  });

  app.post(`${base}/reports/:id/feedback`, auth.requireAuth, async (c) => {
    const report = reportFor(c);
    if (!report) return notFound(c);
    const user = c.get('user');
    if (!views.report(report, user).mine) return c.json({ error: 'Only the person who reported this can say whether it is fixed.' }, 403);
    const parsed = await body(c, ReportFeedbackRequestSchema);
    if (!parsed.ok) return parsed.res;
    await orchestrator.feedback(report.id, user.email, parsed.data.fixed, parsed.data.note || undefined);
    return c.json({ report: views.reportDetail(store.getReport(report.id)!, user) });
  });

  app.post(`${base}/reports/:id/close`, auth.requireAuth, async (c) => {
    const report = reportFor(c);
    if (!report) return notFound(c);
    const user = c.get('user');
    if (!views.report(report, user).mine && !isEditorOrAdmin(user)) return c.json({ error: 'Only the reporter or an editor can close this.' }, 403);
    await orchestrator.closeReport(report.id, user.email);
    return c.json({ report: views.reportDetail(store.getReport(report.id)!, user) });
  });

  app.post(`${base}/reports/:id/retry`, auth.requireAuth, fullOnly, editorsOnly, async (c) => {
    const report = reportFor(c);
    if (!report) return notFound(c);
    const user = c.get('user');
    const result = await orchestrator.retryReport(report.id, user);
    if (!result.ok) return c.json({ error: result.reason }, 409);
    return c.json({ report: views.reportDetail(store.getReport(report.id)!, user) });
  });

  // ---- answering by link (no sign-in: the token is the permission, once) ----

  const answerInfo = (token: string): { info: AnswerLinkInfo; report: ReportRecord; email: string } | null => {
    const row = store.getAnswerToken(token);
    const report = row ? store.getReport(row.report_id) : null;
    if (!row || !report) return null;
    const open =
      !row.used_at && Date.parse(row.expires_at) > clock.now() && report.status === 'question' && report.question_audience !== 'editors';
    return {
      info: { reportNumber: report.number, reportTitle: report.title, question: store.lastQuestion(report.id)?.body ?? '', open },
      report,
      email: row.email,
    };
  };

  app.get(`${base}/answer/:token`, (c) => {
    const found = answerInfo(c.req.param('token')!);
    return found ? c.json(found.info) : c.json({ error: 'This link is not valid.' }, 404);
  });

  app.post(`${base}/answer/:token`, async (c) => {
    const token = c.req.param('token')!;
    const found = answerInfo(token);
    if (!found) return c.json({ error: 'This link is not valid.' }, 404);
    if (!found.info.open) return c.json({ error: 'This question has already been answered, or the link is too old. Open Halley to add more.' }, 410);
    const parsed = AnswerByLinkRequestSchema.safeParse(await readJsonObject(c));
    if (!parsed.success) return c.json({ error: 'Please write your answer.' }, 400);
    if (!store.useAnswerToken(token)) return c.json({ error: 'This link has already been used.' }, 410);
    await orchestrator.postMessage(found.report.id, found.email, parsed.data.body);
    store.addAudit({ actorEmail: found.email, action: 'report.answered_by_link', summary: `A question on Report ${found.report.number} was answered from the emailed link.`, reportId: found.report.id });
    return c.json({ ok: true });
  });

  // ---- audit (both levels) ----

  app.get(`${base}/audit`, auth.requireAuth, editorsOnly, (c) => c.json({ rows: store.listAudit(300).map((r) => views.audit(r)) }));

  // ---- changes ----

  const changeAnswer = (c: C, changeId: string) => {
    const change = store.getChange(changeId);
    const report = change ? store.getReport(change.report_id) : null;
    if (!change || !report) return notFound(c);
    return c.json({ change: views.change(change, report, c.get('user'), store.changesSeenAt(c.get('user').id)) });
  };

  // `?scope=all` (editors and admins): also the changes that are being made, blocked or taken back
  app.get(`${base}/changes`, auth.requireAuth, fullOnly, (c) => {
    const all = c.req.query('scope') === 'all';
    if (all && !isEditorOrAdmin(c.get('user'))) return c.json({ error: 'Only editors and admins can see every change.' }, 403);
    return c.json({ changes: views.listChanges(c.get('user'), all ? 'all' : 'live') });
  });

  app.post(`${base}/changes/seen`, auth.requireAuth, fullOnly, (c) => {
    store.markChangesSeen(c.get('user').id);
    return c.json({ ok: true });
  });

  app.post(`${base}/changes/:id/off`, auth.requireAuth, fullOnly, async (c) => {
    const change = store.getChange(c.req.param('id')!);
    if (!change || !OUTSTANDING_CHANGE_STATES.includes(change.state)) return notFound(c);
    await orchestrator.setChangeEnabled(change.id, false, c.get('user').email);
    return changeAnswer(c, change.id);
  });

  app.post(`${base}/changes/:id/on`, auth.requireAuth, fullOnly, editorsOnly, async (c) => {
    const change = store.getChange(c.req.param('id')!);
    if (!change || !OUTSTANDING_CHANGE_STATES.includes(change.state)) return notFound(c);
    await orchestrator.setChangeEnabled(change.id, true, c.get('user').email);
    return changeAnswer(c, change.id);
  });

  app.post(`${base}/changes/:id/rework`, auth.requireAuth, fullOnly, editorsOnly, async (c) => {
    const parsed = await body(c, ReworkRequestSchema);
    if (!parsed.ok) return parsed.res;
    const updated = await orchestrator.requestRework(c.req.param('id')!, c.get('user').email, parsed.data.note);
    return updated ? changeAnswer(c, updated.id) : notFound(c);
  });

  app.post(`${base}/changes/:id/offer-upstream`, auth.requireAuth, fullOnly, adminsOnly, async (c) => {
    const user = c.get('user');
    const change = store.getChange(c.req.param('id')!);
    if (!change) return notFound(c);
    try {
      const result = await service.prs.offerUpstream(change.id);
      if (!result.ok) return c.json({ error: result.reason }, 409);
      const report = store.getReport(change.report_id);
      store.addAudit({
        actorEmail: user.email,
        action: 'change.offered_upstream',
        summary: `${user.name} offered the change for Report ${report?.number ?? '?'} to the main repository.`,
        reportId: change.report_id,
      });
      return changeAnswer(c, change.id);
    } catch (err) {
      logger.error('improvements: offering a change upstream failed', { changeId: change.id, err });
      return c.json({ error: 'The change could not be sent to the main repository. Please try again later.' }, 502);
    }
  });

  // ---- pause, settings ----

  const applyPause = (user: UserDto, patch: { developerPaused?: boolean; pausedUntil?: string | null }) => {
    const before = store.getSettings();
    store.updateSettings(patch);
    if (patch.developerPaused !== undefined && patch.developerPaused !== before.developerPaused) {
      store.addAudit({ actorEmail: user.email, action: patch.developerPaused ? 'pause' : 'resume', summary: `${user.name} ${patch.developerPaused ? 'paused' : 'resumed'} the developer.` });
    }
    if (patch.pausedUntil !== undefined && patch.pausedUntil !== before.pausedUntil) {
      store.addAudit({
        actorEmail: user.email,
        action: 'pause_until',
        summary: patch.pausedUntil ? `${user.name} paused improvements until ${patch.pausedUntil.slice(0, 10)}.` : `${user.name} ended the pause of improvements.`,
      });
    }
  };

  app.post(`${base}/pause`, auth.requireAuth, fullOnly, editorsOnly, async (c) => {
    const parsed = await body(c, PauseRequestSchema);
    if (!parsed.ok) return parsed.res;
    const until = parsed.data.pausedUntil === undefined ? undefined : toIsoOrNull(parsed.data.pausedUntil);
    if (parsed.data.pausedUntil !== undefined && until === undefined) return c.json({ error: 'pausedUntil: not a date' }, 400);
    applyPause(c.get('user'), { developerPaused: parsed.data.developerPaused, ...(until !== undefined ? { pausedUntil: until } : {}) });
    await orchestrator.settingsChanged();
    const s = store.getSettings();
    return c.json({ developerPaused: s.developerPaused, pausedUntil: s.pausedUntil });
  });

  app.get(`${base}/settings`, auth.requireAuth, fullOnly, adminsOnly, async (c) => c.json(await service.settings()));

  app.put(`${base}/settings`, auth.requireAuth, fullOnly, adminsOnly, async (c) => {
    const parsed = await body(c, UpdateImprovementSettingsRequestSchema);
    if (!parsed.ok) return parsed.res;
    const user = c.get('user');
    const { developerPaused, pausedUntil, ...rest } = parsed.data;
    const until = pausedUntil === undefined ? undefined : toIsoOrNull(pausedUntil);
    if (pausedUntil !== undefined && until === undefined) return c.json({ error: 'pausedUntil: not a date' }, 400);
    if (rest.workingHours) {
      try {
        new Intl.DateTimeFormat('en-GB', { timeZone: rest.workingHours.timeZone });
      } catch (err) {
        ignore(err, 'improvements: unknown time zone in settings', { timeZone: rest.workingHours.timeZone }, 'debug');
        return c.json({ error: 'workingHours.timeZone: not a known time zone' }, 400);
      }
    }
    // A model the developer could not use is refused here, not found out at its next job
    const roles = [
      ['developerModel', 'Developer model'],
      ['triageModel', 'Model that reads new reports'],
      ['reviewModel', 'Reviewer model'],
    ] as const;
    if (roles.some(([key]) => typeof rest[key] === 'string')) {
      await ctx.modelCatalog.ensureGoCatalogFresh().catch((err) => ignore(err, 'improvements: refreshing the model list failed'));
    }
    for (const [key, label] of roles) {
      const value = rest[key];
      if (typeof value !== 'string') continue;
      const problem = service.modelProblem(value);
      if (problem) return c.json({ error: `${label}: ${problem}` }, 400);
    }
    applyPause(user, { developerPaused, ...(until !== undefined ? { pausedUntil: until } : {}) });
    const changed = Object.keys(rest).filter((k) => (rest as Record<string, unknown>)[k] !== undefined);
    if (changed.length > 0) {
      store.updateSettings(rest);
      store.addAudit({ actorEmail: user.email, action: 'settings', summary: `${user.name} changed the improvement settings (${changed.join(', ')}).`, detail: rest });
    }
    await orchestrator.settingsChanged();
    return c.json(await service.settings());
  });

  // ---- spend, review ----

  app.get(`${base}/spend`, auth.requireAuth, fullOnly, editorsOnly, (c) => {
    const asked = c.req.query('month') || '';
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : store.today().slice(0, 7);
    return c.json(views.spend(month, orchestrator.dailyCapUsd()));
  });

  app.get(`${base}/review`, auth.requireAuth, fullOnly, editorsOnly, (c) => c.json(views.review()));

  // Looks at the pull requests on GitHub now, instead of waiting for the next pass (every five
  // minutes): a maintainer who has just merged one sees the change as released straight away.
  app.post(`${base}/review/refresh`, auth.requireAuth, fullOnly, editorsOnly, async (c) => {
    await service.reconcilePullRequests();
    return c.json(views.review());
  });

  // ---- the improved version (admins) ----

  app.post(`${base}/canary/restart`, auth.requireAuth, fullOnly, adminsOnly, async (c) => {
    const user = c.get('user');
    await service.canary.request('restart');
    store.addAudit({ actorEmail: user.email, action: 'canary.restart', summary: `${user.name} restarted the improved version.` });
    return c.json({ ok: true });
  });

  app.post(`${base}/canary/rollback`, auth.requireAuth, fullOnly, adminsOnly, async (c) => {
    const user = c.get('user');
    const current = store.currentBuild();
    await service.canary.request('rollback');
    if (current) store.setBuildStatus(current.id, 'rolled_back');
    store.addAudit({ actorEmail: user.email, action: 'canary.rollback', summary: `${user.name} returned the improved version to its last good build.` });
    return c.json({ ok: true });
  });

  app.post(`${base}/switch`, auth.requireAuth, fullOnly, adminsOnly, async (c) => {
    const parsed = await body(c, SwitchRequestSchema);
    if (!parsed.ok) return parsed.res;
    const user = c.get('user');
    if (parsed.data.off) await service.switchOff(user);
    else await service.switchOn(user);
    return c.json({ switchedOff: service.switchedOff() });
  });

  app.post(`${base}/canary/everyone-normal`, auth.requireAuth, fullOnly, adminsOnly, (c) => {
    const user = c.get('user');
    const moved = db.resetAllUserSides();
    store.addAudit({ actorEmail: user.email, action: 'canary.everyone_normal', summary: `${user.name} moved everyone to the normal version (${moved} ${moved === 1 ? 'person' : 'people'}).` });
    return c.json({ ok: true, moved });
  });

  app.get(`${base}/snapshots`, auth.requireAuth, fullOnly, adminsOnly, async (c) => {
    try {
      const snapshots: ImprovementSnapshot[] = (await service.canary.listSnapshots()).map((s) => ({
        id: s.id,
        createdAt: s.createdAt,
        drafts: s.sessions.map((sessionId) => ({ sessionId, title: db.getSession(sessionId)?.title ?? null })),
      }));
      return c.json({ snapshots });
    } catch (err) {
      ignore(err, 'improvements: listing snapshots failed');
      return c.json({ error: 'The improved version is not reachable, so its snapshots cannot be listed.' }, 503);
    }
  });

  app.post(`${base}/snapshots/:id/restore`, auth.requireAuth, fullOnly, adminsOnly, async (c) => {
    const parsed = await body(c, RestoreSnapshotRequestSchema);
    if (!parsed.ok) return parsed.res;
    const user = c.get('user');
    const snapshotId = c.req.param('id')!;
    const session = db.getSession(parsed.data.sessionId);
    if (!session) return c.json({ error: 'That draft was not found.' }, 404);
    if (normalizeSide(session.side) !== 'improved') return c.json({ error: 'Only drafts on the improved version have snapshots.' }, 409);
    try {
      // The conversation store cannot be replaced while the draft's runner has it open
      await ctx.driver.stop(session);
      const result = await service.canary.restoreSnapshot(snapshotId, session.id);
      store.addAudit({
        actorEmail: user.email,
        action: 'snapshot.restore',
        summary: `${user.name} restored the conversation of "${session.title}" from the snapshot taken before build ${snapshotId}.`,
        detail: { snapshotId, sessionId: session.id, ...result },
      });
      ctx.broadcastToSession(session.id, { type: 'session_meta_updated' });
      return c.json({ ok: true });
    } catch (err) {
      logger.warn('improvements: restoring a snapshot failed', { snapshotId, sessionId: session.id, err });
      return c.json({ error: err instanceof Error ? err.message : 'The snapshot could not be restored.' }, 409);
    }
  });

  if (!full) return;

  // ---- developer -> control plane ----

  const developerToken = deriveDeveloperToken(config.sessionSecret);

  app.post(DEVELOPER_EVENTS_PATH, async (c) => {
    if (!safeEqualToken(extractBearerToken(c.req.header('authorization')), developerToken)) return c.json({ error: 'Unauthorized' }, 401);
    const outcome = await orchestrator.handleEvent(await readJsonObject(c));
    if (outcome === 'invalid') return c.json({ error: 'Invalid event' }, 400);
    if (outcome === 'unknown_job') return c.json({ error: 'Unknown job' }, 404);
    return c.json({ ok: true });
  });

  // A report's screen capture, for the developer's model to look at. Only captures that belong
  // to a report are served; the developer token is the only way in.
  app.get(`${DEVELOPER_ATTACHMENTS_PATH}/:id`, async (c) => {
    if (!full) return c.json({ error: 'Not found' }, 404);
    if (!safeEqualToken(extractBearerToken(c.req.header('authorization')), developerToken)) return c.json({ error: 'Unauthorized' }, 401);
    const upload = store.getUpload(c.req.param('id') ?? '');
    if (!upload || !upload.report_id) return c.json({ error: 'Not found' }, 404);
    try {
      const bytes = await fs.readFile(path.join(service.uploadsDir, path.basename(upload.file_name)));
      if (bytes.length > DEVELOPER_ATTACHMENT_MAX_BYTES) return c.json({ error: 'Too large' }, 413);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { 'Content-Type': upload.mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
      });
    } catch (err) {
      ignore(err, 'improvements: reading a screen capture for the developer failed', { uploadId: upload.id });
      return c.json({ error: 'Not found' }, 404);
    }
  });

  const codeGit = createInternalGitHttpHandler(
    config,
    db,
    async (receiving) => {
      if (receiving) await service.mirror.ensureExists();
      else await service.mirror.ensure({ allowStale: true });
    },
    clock,
    service.mirror.gate,
    {
      projectRoot: service.mirror.projectRoot,
      mountPath: DEVELOPER_CODE_GIT_PATH,
      authorize: (token) => safeEqualToken(token, developerToken),
      remoteUser: 'halley-developer',
    },
  );
  app.all(`${DEVELOPER_CODE_GIT_PATH}/*`, codeGit);
  app.all(DEVELOPER_CODE_GIT_PATH, codeGit);
}
