/**
 * Emails about reports, sent through the existing outbound mail machinery. When outbound email is
 * not set up, nothing is sent and the audit log says so.
 */
import type { HalleyConfig } from '../config.js';
import type { ControlPlaneDb } from '../db.js';
import type { EmailService } from '../email/service.js';
import type { OutboundKind, Recipient } from '../email/mailer.js';
import { ignore } from '../log.js';
import type { ImprovementsStore, ReportRecord } from './store.js';

export class ImprovementEmails {
  constructor(
    private readonly deps: {
      config: HalleyConfig;
      db: ControlPlaneDb;
      store: ImprovementsStore;
      /** Read at send time: the email service is attached to the context after construction. */
      email: () => EmailService | undefined;
    },
  ) {}

  private admins(): Recipient[] {
    const users = this.deps.db.listUsers().filter((u) => u.isAdmin);
    if (users.length > 0) return users.map((u) => ({ address: u.email, name: u.name, userId: u.id }));
    return this.deps.config.adminEmails.map((address) => ({ address }));
  }

  /** Sends one text to each recipient. Never throws; what was not sent is written to the audit log. */
  private async send(
    what: string,
    kind: OutboundKind,
    to: Recipient[],
    subject: string,
    body: string,
    reportId: string | null,
  ): Promise<number> {
    const { store } = this.deps;
    const email = this.deps.email();
    if (to.length === 0) return 0;
    if (!email || !email.driver()) {
      store.addAudit({
        action: 'email.skipped',
        summary: `No email was sent (${what}): outbound email is not set up.`,
        reportId,
        detail: { what, recipients: to.length },
      });
      return 0;
    }
    let sent = 0;
    for (const recipient of to) {
      try {
        const id = await email.mailer.send(kind, recipient, subject, body);
        if (id) sent += 1;
      } catch (err) {
        ignore(err, 'improvements: sending an email failed', { what });
        store.addAudit({
          action: 'email.failed',
          summary: `An email could not be sent (${what}).`,
          reportId,
          detail: { what, error: err instanceof Error ? err.message : String(err) },
        });
      }
    }
    if (sent > 0) store.addAudit({ action: 'email.sent', summary: `Email sent (${what}) to ${sent} ${sent === 1 ? 'person' : 'people'}.`, reportId });
    return sent;
  }

  // ---- admins ----

  newReport(report: ReportRecord): Promise<number> {
    return this.send(
      'new report',
      'alert',
      this.admins(),
      `[Halley] Report ${report.number}: ${report.title}`,
      `Someone reported ${report.kind === 'bug' ? 'a problem with' : 'an idea for'} Halley.\n\nReport ${report.number}: ${report.title}\n\nOpen Halley to read it. The report stays on your Halley; you may pass a summary on to the people who maintain Halley.`,
      report.id,
    );
  }
}
