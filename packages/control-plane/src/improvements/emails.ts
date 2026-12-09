/**
 * Emails of the self-improvement feature (plan section 8), sent through the existing outbound
 * mail machinery. When outbound email is not set up, nothing is sent and the audit log says so.
 *
 * Plain language throughout. Emails to reporters never say "budget", "withdrawn" or "failed
 * checks", and the "ready to try" email carries no link: it only says to open Halley.
 */
import type { HalleyConfig } from '../config.js';
import type { ControlPlaneDb } from '../db.js';
import type { EmailService } from '../email/service.js';
import type { OutboundKind, Recipient } from '../email/mailer.js';
import { ignore } from '../log.js';
import type { ChangeRecord, ImprovementsStore, ReportRecord } from './store.js';

export interface DigestItem {
  reportNumber: number;
  summary: string;
  liveSince: string | null;
  prUrl: string | null;
  off: boolean;
}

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

  private person(email: string): Recipient {
    const user = this.deps.db.getUserByEmail(email);
    return user ? { address: user.email, name: user.name, userId: user.id } : { address: email };
  }

  /** The reporter and everyone following the report. */
  private audience(report: ReportRecord): Recipient[] {
    return this.deps.store.audienceOf(report).map((e) => this.person(e));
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

  canaryFrozen(reason: string): Promise<number> {
    return this.send(
      'improved version frozen',
      'alert',
      this.admins(),
      '[Halley] The improved version is not taking new changes',
      `The improved version of Halley keeps running, but it cannot take new changes until Halley itself is updated.\n\nWhy: ${reason}\n\nWhat to do: update Halley as usual. Changes people asked for will go live again after the update.`,
      null,
    );
  }

  canaryDown(): Promise<number> {
    return this.send(
      'improved version down',
      'alert',
      this.admins(),
      '[Halley] The improved version is not reachable',
      `The improved version of Halley is not answering. The normal version is not affected, and nobody's pages are lost: people on the improved version are offered to continue on the normal version.\n\nWhat to do: open Halley, go to the admin screen and restart the improved version. If that does not help, move everyone to the normal version there.`,
      null,
    );
  }

  moveDrillFailed(step: string, detail: string): Promise<number> {
    return this.send(
      'move test failed',
      'alert',
      this.admins(),
      '[Halley] A test move to the improved version did not work',
      `After its latest update, the improved version of Halley was tested by moving a test draft there and back. That did not work (step "${step}"${detail ? `: ${detail.slice(0, 300)}` : ''}).\n\nPeople who already use the improved version can keep working, and nobody's pages are affected. Until the test works again, nobody new is invited to the improved version.\n\nWhat to do: open Halley, go to Improvements, and restart the improved version or return it to its last good build. The test runs again with the next change.`,
      null,
    );
  }

  changeRemoved(report: ReportRecord, reason: string): Promise<number> {
    return this.send(
      'change removed',
      'alert',
      this.admins(),
      `[Halley] A change was taken off the improved version (Report ${report.number})`,
      `The change made for Report ${report.number} was taken off the improved version.\n\nWhy: ${reason}\n\nThe people who asked for it have been told. Nothing needs to be done; the report stays open in Halley.`,
      report.id,
    );
  }

  capReached(capUsd: number): Promise<number> {
    return this.send(
      'daily limit reached',
      'alert',
      this.admins(),
      "[Halley] The developer reached today's limit",
      `Halley's developer has used today's allowance of $${capUsd.toFixed(2)} and has stopped until tomorrow. Reports are kept and will be picked up tomorrow morning.\n\nYou can change the daily limit in the admin screen.`,
      null,
    );
  }

  needsMaintainer(report: ReportRecord, message: string): Promise<number> {
    return this.send(
      'needs the maintainer',
      'alert',
      this.admins(),
      `[Halley] Report ${report.number} needs the person who maintains Halley`,
      `Halley's developer cannot fix Report ${report.number} by itself: the fix needs a part of Halley that is only changed by an update.\n\nWhat the developer said:\n${message}\n\nThe reporter has been told that this will not be fixed today. The report is on the review page in Halley.`,
      report.id,
    );
  }

  weeklyDigest(items: DigestItem[]): Promise<number> {
    const lines = items.map(
      (i) =>
        `- Report ${i.reportNumber}: ${i.summary}${i.liveSince ? ` (live since ${i.liveSince.slice(0, 10)})` : ''}${i.off ? ' (turned off)' : ''}${i.prUrl ? `\n  ${i.prUrl}` : ''}`,
    );
    return this.send(
      'weekly digest',
      'digest',
      this.admins(),
      `[Halley] ${items.length} ${items.length === 1 ? 'change is' : 'changes are'} live on the improved version and not reviewed`,
      `These changes are live on the improved version and wait for the maintainer to look at them:\n\n${lines.join('\n')}\n\nThe review page in Halley lists them in a suggested order.`,
      null,
    );
  }

  // ---- reporters ----

  /** No link on purpose: the invitation is shown, and answered, inside Halley. */
  readyToTry(report: ReportRecord): Promise<number> {
    return this.send(
      'ready to try',
      'status',
      this.audience(report),
      `[Halley] Ready to try: ${report.title}`,
      `What you asked for in Report ${report.number} ("${report.title}") is ready to try.\n\nOpen Halley to try it.`,
      report.id,
    );
  }

  /** One email per recipient, each with its own answer link. */
  async question(report: ReportRecord, question: string, links: Map<string, string>): Promise<number> {
    let sent = 0;
    for (const recipient of this.audience(report)) {
      const link = links.get(recipient.address.toLowerCase());
      sent += await this.send(
        'question',
        'status',
        [recipient],
        `[Halley] A question about Report ${report.number}: ${report.title}`,
        `Halley's developer has a question about what you reported ("${report.title}"):\n\n${question}\n\n${
          link ? `You can answer here without signing in:\n${link}\n\nOr answer in Halley.` : 'Answer it in Halley.'
        }`,
        report.id,
      );
    }
    return sent;
  }

  beforeRemoval(report: ReportRecord, reason: string): Promise<number> {
    return this.send(
      'before removal',
      'status',
      this.audience(report),
      `[Halley] A change you use is being taken back: ${report.title}`,
      `The change made for Report ${report.number} ("${report.title}") is being taken off the improved version.\n\nWhy: ${reason}\n\nYour pages are not affected. The report stays open, and you will hear from us when there is a new version to try.`,
      report.id,
    );
  }
}

/** Items of the weekly digest: live, not yet merged. */
export function digestItems(changes: ChangeRecord[], reports: Map<string, ReportRecord>): DigestItem[] {
  const out: DigestItem[] = [];
  for (const c of changes) {
    const report = reports.get(c.report_id);
    if (!report) continue;
    out.push({
      reportNumber: report.number,
      summary: c.summary.split('\n')[0]?.slice(0, 160) || report.title,
      liveSince: c.live_at,
      prUrl: c.pr_url,
      off: Boolean(c.disabled_at),
    });
  }
  return out.sort((a, b) => (a.liveSince ?? '').localeCompare(b.liveSince ?? ''));
}
