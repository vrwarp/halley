/**
 * Routes of reports about Halley, all under `/api/improvements` (signed-in people).
 *
 * Level `off`: every `/api/improvements` path answers 404 and nothing else is registered.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  FileReportRequestSchema,
  IMPROVEMENTS_API_BASE,
  PostReportMessageRequestSchema,
  type ImprovementInboundEmail,
  type ImprovementsStatus,
} from '@halley/shared';
import type { Context, Next } from 'hono';
import type { ZodTypeAny, z } from 'zod';
import { type App, type ControlPlaneContext, type Env } from '../control-plane-context.js';
import { readJsonObject } from '../http-body.js';
import type { ImprovementsService } from '../improvements/service.js';
import { IMAGE_ATTACHMENT_LABEL, parseJson, type ReportAttachment, type ReportRecord } from '../improvements/store.js';
import { isEditorOrAdmin, roleOf } from '../improvements/views.js';
import { ignore } from '../log.js';

const IMAGE_TYPES: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  'image/png': { ext: 'png', magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/jpeg': { ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: 'webp', magic: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
};

/** Registers the improvement routes. `service` is null at level `off`. */
export function register(app: App, ctx: ControlPlaneContext, service: ImprovementsService | null): void {
  const { auth, db } = ctx;
  const base = IMPROVEMENTS_API_BASE;

  if (!service) {
    app.all(`${base}/*`, (c) => c.json({ error: 'Not found' }, 404));
    return;
  }

  const { store, views } = service;
  type C = Context<Env>;

  const notFound = (c: C) => c.json({ error: 'Not found' }, 404);
  const editorsOnly = async (c: C, next: Next) =>
    isEditorOrAdmin(c.get('user')) ? next() : c.json({ error: 'Only editors and admins can do this.' }, 403);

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

  // ---- status ----

  app.get(`${base}/status`, auth.requireAuth, (c) => {
    const status: ImprovementsStatus = { level: 'reports', role: roleOf(c.get('user')) };
    return c.json(status);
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
    service.fileReport(report);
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
    service.postMessage(report.id, user.email, parsed.data.body);
    return c.json({ report: views.reportDetail(store.getReport(report.id)!, user) }, 201);
  });

  app.post(`${base}/reports/:id/close`, auth.requireAuth, async (c) => {
    const report = reportFor(c);
    if (!report) return notFound(c);
    const user = c.get('user');
    if (!views.report(report, user).mine && !isEditorOrAdmin(user)) return c.json({ error: 'Only the reporter or an editor can close this.' }, 403);
    service.closeReport(report.id, user.email);
    return c.json({ report: views.reportDetail(store.getReport(report.id)!, user) });
  });

  // ---- activity log ----

  app.get(`${base}/audit`, auth.requireAuth, editorsOnly, (c) => c.json({ rows: store.listAudit(300).map((r) => views.audit(r)) }));
}
