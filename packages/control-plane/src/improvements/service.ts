/**
 * Reports about Halley inside the control plane: the store, the views, the "new report" email and
 * the clean-up of old screen captures.
 *
 * Level `off`: this service is never built. Level `reports`: people file reports, follow their
 * own, and editors and admins read every report and the activity log.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ImprovementsLevel } from '@halley/shared';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { ignore, logger } from '../log.js';
import { ImprovementEmails } from './emails.js';
import { ImprovementsStore, type ReportRecord } from './store.js';
import { ImprovementViews } from './views.js';

/** Attachments of reports that were closed this long ago are removed. */
export const ATTACHMENT_RETENTION_MS = 90 * 24 * 60 * 60_000;
export const ORPHAN_UPLOAD_MS = 24 * 60 * 60_000;

export class ImprovementsService {
  readonly level: ImprovementsLevel;
  readonly store: ImprovementsStore;
  readonly views: ImprovementViews;
  readonly emails: ImprovementEmails;
  readonly uploadsDir: string;

  constructor(private readonly ctx: ControlPlaneContext) {
    const { config, db, randomUUID } = ctx;
    this.level = config.improvementsLevel;
    this.store = new ImprovementsStore(db, ctx.clock, randomUUID);
    this.views = new ImprovementViews(db, this.store);
    this.uploadsDir = path.join(config.dataDir, 'improvements', 'uploads');
    this.emails = new ImprovementEmails({ config, db, store: this.store, email: () => ctx.email });
  }

  private name(email: string): string {
    return this.ctx.db.getUserByEmail(email)?.name || email;
  }

  /** A new report: the admins are emailed (in the background). */
  fileReport(report: ReportRecord): void {
    void this.emails.newReport(report).catch((err) => ignore(err, 'improvements: the new report email failed', { reportId: report.id }));
  }

  /** A message on a report's thread. */
  postMessage(reportId: string, authorEmail: string, body: string): void {
    this.store.addMessage(reportId, `user:${authorEmail.toLowerCase()}`, 'message', body);
  }

  closeReport(reportId: string, actorEmail: string): void {
    const report = this.store.getReport(reportId);
    if (!report || report.status === 'closed') return;
    const who = this.name(actorEmail);
    this.store.updateReport(report.id, { status: 'closed' });
    this.store.addMessage(report.id, 'system', 'status', `${who} closed this report.`);
    this.store.addAudit({ actorEmail, action: 'report.close', summary: `${who} closed Report ${report.number}.`, reportId: report.id });
  }

  // ---- maintenance (hooked into the reaper's maintenance pass) ----

  /** The hourly clean-up. Safe to call at every reaper tick: it limits itself. */
  async maintenancePass(): Promise<void> {
    const last = Number(this.store.getFlag('cleanup_at') ?? '0');
    if (this.ctx.clock.now() - last < 60 * 60_000) return;
    this.store.setFlag('cleanup_at', String(this.ctx.clock.now()));
    await this.cleanup().catch((err) => ignore(err, 'improvements: clean-up failed'));
  }

  /** Screen captures of reports closed long ago, and uploads never attached to a report. */
  async cleanup(): Promise<{ attachments: number; uploads: number }> {
    const now = this.ctx.clock.now();
    let attachments = 0;
    const cutoff = new Date(now - ATTACHMENT_RETENTION_MS).toISOString();
    for (const report of this.store.listReportsByStatus(['closed'])) {
      if (report.attachments_removed_at || report.updated_at > cutoff) continue;
      for (const upload of this.store.listUploadsForReport(report.id)) {
        await this.removeUploadFile(upload.file_name);
        this.store.deleteUpload(upload.id);
        attachments += 1;
      }
      // Not through updateReport: clean-up must not make the report look recently changed
      this.ctx.db.prepared('UPDATE improvement_reports SET attachments_removed_at = ? WHERE id = ?').run(this.store.nowIso(), report.id);
    }
    let uploads = 0;
    for (const upload of this.store.listOrphanUploads(new Date(now - ORPHAN_UPLOAD_MS).toISOString())) {
      await this.removeUploadFile(upload.file_name);
      this.store.deleteUpload(upload.id);
      uploads += 1;
    }
    if (attachments + uploads > 0) logger.info('improvements: clean-up', { attachments, uploads });
    return { attachments, uploads };
  }

  private async removeUploadFile(fileName: string): Promise<void> {
    await fs.rm(path.join(this.uploadsDir, path.basename(fileName)), { force: true }).catch((err) =>
      ignore(err, 'improvements: removing an upload failed', { fileName }),
    );
  }
}
