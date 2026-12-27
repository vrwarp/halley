/**
 * Email intake: a conversation with Halley by email. Code decides who may take part, the agent decides
 * what to answer. A verified editor's first email starts a draft; whoever may edit that draft carries on
 * by replying to Halley. Anyone else's email in the thread waits behind a Review chip until someone who
 * can edit the draft adds it. Unknown mail outside any thread waits on the staff held list.
 *
 * Triggers: Microsoft Graph change notifications (webhook) wake the poller immediately; polling is
 * the fallback (every 60 s, or every 5 minutes while the webhook subscription is healthy). The
 * webhook payload is never trusted: every message is re-read from the mailbox and classified.
 */
import { isExpiredDraft } from '../session-state.js';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { UserDto } from '@halley/shared';
import type { TimerHandle } from '../clock.js';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { canChatSession, canPublishSession, canSteerSession, type SessionRecord } from '../db.js';
import { helpEmailSignal } from '../help/email-intake.js';
import { ignore, logger, orDefault } from '../log.js';
import { draftContentKey, READY_SNAPSHOT_MAX_AGE_MS } from '../publish-snapshots.js';
import { createSessionForUser, duplicateSessionForUser, removeSession } from '../session-factory.js';
import {
  prepareAttachments,
  quotedSenders,
  stageFiles,
  submitAndWait,
  type SkippedFile,
  type TurnOutcome,
} from './agent-bridge.js';
import { explainHeld } from './explain.js';
import { generateSelfSignedCertificate, inspectCertificate } from './cert.js';
import { cameThroughList, classify, isAutomated, listSenderVerified, type Verdict } from './classify.js';
import { FixturesMailDriver, GraphMailDriver, MailDriverError, type DriverCallEvent, type MailDriver, type MailFolder } from './drivers.js';
import { COURTESY, Mailer, cleanSubject, quoteDate, replyEmail, replySubject, skippedLines, type DraftCard, type QuotedEmail, type Recipient } from './mailer.js';
import { parseMail, type ParsedMail } from './mime.js';
import { splitEmailBody, tidyEmailText } from './split.js';
import { formatEmailThread, isValidTimeZone, zonedClock, type ReplyByEmail, type ThreadItem } from './thread-format.js';
import { analyzeSetupReport, parseSetupReport, type SetupCheck, type SetupReport } from './setup-report.js';
import { EmailStore, type EmailEventKind, type EmailEventLevel, type EmailEventRow, type InboundEmailRow } from './store.js';

export type IntakeMode = 'off' | 'dry_run' | 'on';

/** A mailing list whose posts Halley reads to keep the website up to date. */
export interface WatchedList {
  address: string;
  /** Owns the drafts, and the only person emailed about them. */
  ownerUserId: string;
  /** What to do with its posts, added to the standing instructions (empty = nothing more). */
  instructions: string;
}

export interface EmailSettings {
  mode: IntakeMode;
  mailbox: string;
  tenantId: string;
  clientId: string;
  internalDomains: string[];
  canaryMailbox: string;
  webhookEnabled: boolean;
  maxSessionsPerUserPerDay: number;
  /** Org-wide monthly AI budget (0 = off); admins are alerted at 80%. */
  orgMonthlyBudgetUsd: number;
  /** Hour the daily digest goes out, in the church's time zone. */
  digestHour: number;
  /** Admin-written standing instructions added to every email request (empty = none). */
  standingInstructions: string;
  watchedLists: WatchedList[];
  /** The church's IANA time zone: times shown to the agent, and the digest hour. */
  timeZone: string;
}

const DEFAULT_TIME_ZONE = 'America/Los_Angeles';

export const DEFAULT_EMAIL_SETTINGS: EmailSettings = {
  mode: 'off',
  mailbox: '',
  tenantId: '',
  clientId: '',
  internalDomains: [],
  canaryMailbox: '',
  webhookEnabled: true,
  maxSessionsPerUserPerDay: 15,
  orgMonthlyBudgetUsd: 0,
  digestHour: 6,
  standingInstructions: '',
  watchedLists: [],
  timeZone: DEFAULT_TIME_ZONE,
};

const SETTINGS_KEY = 'email_settings';
const GUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SUB_KEY = 'email_subscription';
const THREAD_EXPIRY_MS = 30 * 86_400_000;
const STAFF_RETENTION_MS = 90 * 86_400_000;
const OUTSIDER_RETENTION_MS = 30 * 86_400_000;
const POLL_FAST_MS = 60_000;
const POLL_SLOW_MS = 5 * 60_000;
const COURTESY_HOURLY_CAP = 20;
/** How long the "Ready" email waits for the draft's pictures. */
const READY_PICTURES_WAIT_MS = 60_000;
const MAX_ATTEMPTS = 5;
/** Posts to one watched list that Halley runs per day; the rest are held. */
const MAX_LIST_RUNS_PER_DAY = 40;
/** Answers in one conversation in a day; more than that is two machines talking to each other. */
const MAX_ANSWERS_PER_DAY = 50;
/** Replies on a watched list run together once the list has been quiet this long … */
const LIST_QUIET_MS = 5 * 60_000;
/** … but the first of them never waits longer than this. */
const LIST_MAX_WAIT_MS = 30 * 60_000;

export interface EmailStatus {
  configured: boolean;
  mode: IntakeMode;
  driver: 'graph' | 'fixtures' | null;
  settings: EmailSettings;
  cert: { active: CertInfo | null; pending: CertInfo | null };
  lastPollAt: string | null;
  lastPollOkAt: string | null;
  lastError: string | null;
  oldestUnprocessedMinutes: number | null;
  heldCount: number;
  pendingReviewCount: number;
  junkCount: number | null;
  webhook: { enabled: boolean; subscriptionId: string | null; expiresAt: string | null; lastNotificationAt: string | null; lastValidationAt: string | null; url: string; error: string | null };
  canary: { ok: boolean; detail: string; checkedAt: string } | null;
  selfTest: { ok: boolean; detail: string; at: string } | null;
  alertRecipients: Array<{ id: string; email: string; name: string }>;
  staffEditors: Array<{ id: string; email: string; name: string; isAdmin: boolean }>;
  /** When the self-test that is still under way was sent. */
  selfTestSentAt: string | null;
  /** The newest post Halley received from each mailing list. */
  lastListPosts: Record<string, string>;
  issues: EmailIssue[];
  /** The text of every issue (server health, the daily digest). */
  warnings: string[];
}

/** Something about email an admin should know. `problem`: email doesn't work, or soon won't. `advice`: it works. */
export interface EmailIssue {
  kind: 'not_connected' | 'certificate' | 'mailbox' | 'waiting' | 'other_mailboxes' | 'admins' | 'budget';
  severity: 'problem' | 'advice';
  text: string;
}

export interface CertInfo {
  thumbprint: string;
  notAfter: string;
  daysLeft: number;
}

/** One email of a turn, as `runTurn` takes it. */
interface TurnItem {
  mail: ParsedMail;
  ref: string;
  forwardedBy?: string | null;
  unverified?: boolean;
  inboundId?: string;
  listPost?: boolean;
}

/** What a draft holds right now, for its card. */
interface DraftState {
  /** Names its exact content; null while edits are not in a checkpoint. */
  key: string | null;
  contentKey: string | null;
  changes: number;
  pages: string[];
}

type HeldClaimOpts = { forUserId?: string | null; suggestAlias?: boolean };

export class EmailService {
  readonly store: EmailStore;
  readonly mailer: Mailer;
  private injectedDriver: MailDriver | null;
  private cachedDriver: { key: string; driver: MailDriver } | null = null;
  private timer: ReturnType<ControlPlaneContext['clock']['setTimeout']> | null = null;
  private stopped = true;
  private polling: Promise<void> | null = null;
  private pollRequested = false;
  private lastPollAt = 0;
  private lastPollOkAt = 0;
  private lastError: string | null = null;
  private lastJunkCount: number | null = null;
  private lastHousekeepingAt = 0;
  private webhookError: string | null = null;
  private inFlight = new Set<Promise<unknown>>();
  /** Emails of one conversation (or one watched list) run one at a time, in the order they arrived. */
  private queues = new Map<string, Promise<void>>();
  /** Threads on a watched list waiting for a quiet moment. */
  private listTimers = new Map<string, TimerHandle>();
  private readonly listQuietMs: number;
  private readonly turnPollMs: number;
  /** The last 300 Graph/Entra calls (successes too), for the diagnostics bundle. */
  private graphCalls: DriverCallEvent[] = [];
  private lastSigninFailed = false;
  private pollFailing = false;

  constructor(
    private ctx: ControlPlaneContext,
    opts: { driver?: MailDriver | null; turnPollMs?: number; listQuietMs?: number } = {},
  ) {
    this.turnPollMs = opts.turnPollMs ?? 3_000;
    this.listQuietMs = opts.listQuietMs ?? LIST_QUIET_MS;
    this.store = new EmailStore(ctx.db, ctx.randomUUID);
    this.injectedDriver = opts.driver ?? null;
    this.mailer = new Mailer({
      driver: () => this.driver(),
      store: this.store,
      mailbox: () => this.settings().mailbox || 'halley@localhost',
      randomUUID: ctx.randomUUID,
      now: () => new Date(ctx.clock.now()),
      onEvent: (level, summary, detail) => this.recordEvent('send', level, summary, detail),
    });
  }

  // ------------------------------------------------------------------------------------------
  // Diagnostics
  // ------------------------------------------------------------------------------------------

  /** Persists a diagnostics event (Admin → Email requests → Connection → Activity) and mirrors it to the log. */
  recordEvent(kind: EmailEventKind, level: EmailEventLevel, summary: string, detail?: Record<string, unknown> | null): void {
    try {
      this.store.addEvent(kind, level, summary, detail ?? null);
    } catch (err) {
      ignore(err, 'email: recording diagnostics event failed');
    }
    const fields = { kind, ...(detail ?? {}) };
    if (level === 'error') logger.error(`email: ${summary}`, { code: `EMAIL_${kind.toUpperCase()}_ERROR`, ...fields });
    else if (level === 'warn') logger.warn(`email: ${summary}`, fields);
    else logger.info(`email: ${summary}`, fields);
  }

  private onGraphCall = (e: DriverCallEvent): void => {
    this.graphCalls.push(e);
    if (this.graphCalls.length > 300) this.graphCalls.splice(0, this.graphCalls.length - 300);
    const signin = e.path.includes('/oauth2/');
    if (signin) {
      if (e.error) this.recordEvent('signin', 'error', `Sign-in to Microsoft failed (${e.error})`, { ...e });
      else if (this.lastSigninFailed) this.recordEvent('signin', 'info', 'Sign-in to Microsoft works again', { ...e });
      this.lastSigninFailed = Boolean(e.error);
      return;
    }
    // Halley tries to open the canary mailbox to prove that it can't: a refusal is the good result
    const canary = this.settings().canaryMailbox;
    if (e.status === 403 && canary && decodeURIComponent(e.path).toLowerCase().startsWith(`/users/${canary.toLowerCase()}/`)) return;
    // 404 on move/delete is normal (a person moved the message); retried throttling is noted as a warning
    if (e.error && !(e.status === 404 && /\/(move|permanentDelete|\$value)$/.test(e.path))) {
      const level = e.status === 429 || e.status === 503 || e.status === 504 ? 'warn' : 'error';
      const where = `${e.method} ${e.path.replace(/\/messages\/[^/]+/, '/messages/…')}`;
      // The same failure repeating (an outage) is recorded once per 10 minutes, with a count
      const key = `${where} ${e.status}`;
      const now = this.ctx.clock.now();
      const seen = this.graphErrorSeen.get(key);
      if (seen && now - seen.at < 10 * 60_000) {
        seen.suppressed++;
        return;
      }
      this.graphErrorSeen.set(key, { at: now, suppressed: 0 });
      const repeats = seen?.suppressed ? ` (${seen.suppressed} more like this since the last entry)` : '';
      this.recordEvent('graph', level, `Microsoft Graph ${where} → ${e.status || 'no response'}${repeats}`, { ...e });
    }
  };
  private graphErrorSeen = new Map<string, { at: number; suppressed: number }>();

  private driverDeps() {
    return { fetch: this.ctx.deps.fetch, clock: this.ctx.clock, onCall: this.onGraphCall };
  }

  /** Recent events for the admin page. */
  listEvents(opts: { limit?: number; minLevel?: EmailEventLevel; kinds?: EmailEventKind[] } = {}): EmailEventRow[] {
    return this.store.listEvents(opts);
  }

  // ------------------------------------------------------------------------------------------
  // Settings, credentials, driver
  // ------------------------------------------------------------------------------------------

  settings(): EmailSettings {
    const env = process.env;
    const fromEnv: Partial<EmailSettings> = {};
    if (env.HALLEY_MAIL_MAILBOX) fromEnv.mailbox = env.HALLEY_MAIL_MAILBOX.trim().toLowerCase();
    if (env.HALLEY_MAIL_TENANT_ID) fromEnv.tenantId = env.HALLEY_MAIL_TENANT_ID.trim();
    if (env.HALLEY_MAIL_CLIENT_ID) fromEnv.clientId = env.HALLEY_MAIL_CLIENT_ID.trim();
    if (env.HALLEY_MAIL_INTERNAL_DOMAINS) fromEnv.internalDomains = env.HALLEY_MAIL_INTERNAL_DOMAINS.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
    const stored = this.store.getJson<Partial<EmailSettings> & { digestHourUtc?: unknown }>(SETTINGS_KEY, {});
    // Stored values win over env seeds once set
    // Only known keys: settings of removed features (heartbeat, transcription, weekly email) are dropped
    const known = Object.fromEntries(Object.entries(stripEmpty(stored)).filter(([k]) => k in DEFAULT_EMAIL_SETTINGS)) as Partial<EmailSettings>;
    const merged = { ...DEFAULT_EMAIL_SETTINGS, ...fromEnv, ...known };
    merged.mailbox = merged.mailbox.toLowerCase();
    if (!isValidTimeZone(merged.timeZone)) merged.timeZone = DEFAULT_TIME_ZONE;
    // Saved before the digest hour was in church time: the same moment, on the church's clock
    if (stored.digestHour === undefined && typeof stored.digestHourUtc === 'number') {
      merged.digestHour = zonedClock(new Date(this.ctx.clock.now()).setUTCHours(stored.digestHourUtc, 0, 0, 0), merged.timeZone).hour;
    }
    return merged;
  }

  updateSettings(patch: Partial<EmailSettings>): EmailSettings {
    const prev = this.settings();
    const next: EmailSettings = { ...prev, ...patch };
    next.mailbox = next.mailbox.trim().toLowerCase();
    next.canaryMailbox = next.canaryMailbox.trim().toLowerCase();
    next.internalDomains = next.internalDomains.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
    next.maxSessionsPerUserPerDay = Math.max(1, Math.min(100, Math.round(next.maxSessionsPerUserPerDay || 15)));
    this.store.setJson(SETTINGS_KEY, next);
    this.cachedDriver = null;
    const changed = (Object.keys(next) as Array<keyof EmailSettings>).filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k]));
    if (changed.length) {
      this.recordEvent('config', 'info', `Settings changed: ${changed.join(', ')}`, Object.fromEntries(changed.map((k) => [k, { from: prev[k], to: next[k] }])));
    }
    if (prev.mode !== next.mode) {
      logger.info('email intake mode changed', { from: prev.mode, to: next.mode });
      if (prev.mode === 'dry_run' && next.mode === 'on') {
        // Dry-run decisions were never acted on: process those messages for real
        for (const row of this.store.listInbound({ status: ['dry_run'], limit: 1000 })) this.store.deleteInbound(row.id);
      }
      if (next.mode === 'off') void this.dropSubscription();
      this.requestPoll();
    }
    return next;
  }

  private certDir(): string {
    return path.join(this.ctx.config.dataDir, 'email');
  }

  private async readCert(which: 'active' | 'pending'): Promise<{ keyPem: string; certPem: string } | null> {
    try {
      const [keyPem, certPem] = await Promise.all([
        fs.readFile(path.join(this.certDir(), `cert-${which}.key`), 'utf8'),
        fs.readFile(path.join(this.certDir(), `cert-${which}.pem`), 'utf8'),
      ]);
      return { keyPem, certPem };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async certInfo(): Promise<{ active: CertInfo | null; pending: CertInfo | null }> {
    const info = async (which: 'active' | 'pending') => {
      const c = await this.readCert(which);
      if (!c) return null;
      const i = inspectCertificate(c.certPem);
      return {
        thumbprint: i.thumbprint,
        notAfter: i.notAfter.toISOString(),
        daysLeft: Math.floor((i.notAfter.getTime() - this.ctx.clock.now()) / 86_400_000),
      };
    };
    return { active: await info('active'), pending: await info('pending') };
  }

  /** Generates a new key pair on the NAS; returns the public certificate for upload to Entra. */
  async generatePendingCert(): Promise<{ der: Buffer; pem: string; thumbprint: string; notAfter: string }> {
    const cert = generateSelfSignedCertificate({ commonName: 'Halley Mail', validDays: 730, now: new Date(this.ctx.clock.now()) });
    await fs.mkdir(this.certDir(), { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(this.certDir(), 'cert-pending.key'), cert.privateKeyPem, { mode: 0o600 });
    await fs.writeFile(path.join(this.certDir(), 'cert-pending.pem'), cert.certificatePem, { mode: 0o644 });
    this.recordEvent('cert', 'info', 'Generated a new certificate (pending upload to Entra)', { thumbprint: cert.thumbprint, notAfter: cert.notAfter.toISOString() });
    return { der: cert.certificateDer, pem: cert.certificatePem, thumbprint: cert.thumbprint, notAfter: cert.notAfter.toISOString() };
  }

  async pendingCertDer(): Promise<Buffer | null> {
    const c = (await this.readCert('pending')) ?? (await this.readCert('active'));
    return c ? inspectCertificate(c.certPem).der : null;
  }

  /** Signs in with the pending certificate; only when that works does it replace the active one. */
  async testAndActivatePendingCert(): Promise<{ ok: boolean; detail: string }> {
    const pending = await this.readCert('pending');
    if (!pending) return { ok: false, detail: 'Generate a certificate first.' };
    const s = this.settings();
    if (!s.tenantId || !s.clientId || !s.mailbox) return { ok: false, detail: 'Enter the tenant ID, app ID and mailbox first.' };
    const driver = new GraphMailDriver(
      { tenantId: s.tenantId, clientId: s.clientId, mailbox: s.mailbox, privateKeyPem: pending.keyPem, certificateDer: inspectCertificate(pending.certPem).der },
      this.driverDeps(),
    );
    const check = await driver.checkAccess();
    this.recordEvent('cert', check.ok ? 'info' : 'error', check.ok ? 'New certificate signs in: activating it' : 'New certificate could not be activated', {
      detail: check.detail,
      thumbprint: inspectCertificate(pending.certPem).thumbprint,
      tenantId: s.tenantId,
      clientId: s.clientId,
      mailbox: s.mailbox,
    });
    if (!check.ok) return check;
    await fs.rename(path.join(this.certDir(), 'cert-pending.key'), path.join(this.certDir(), 'cert-active.key'));
    await fs.rename(path.join(this.certDir(), 'cert-pending.pem'), path.join(this.certDir(), 'cert-active.pem'));
    this.cachedDriver = null;
    this.store.setSetting('email_cert_reminders', null);
    return { ok: true, detail: `${check.detail}. The new certificate is now active.` };
  }

  /** The mail driver for the current settings, or null when email is not set up. */
  driver(): MailDriver | null {
    if (this.injectedDriver) return this.injectedDriver;
    const fixturesDir = process.env.HALLEY_MAIL_FIXTURES_DIR;
    if (fixturesDir) {
      if (this.cachedDriver?.key !== `fx:${fixturesDir}`) this.cachedDriver = { key: `fx:${fixturesDir}`, driver: new FixturesMailDriver(fixturesDir) };
      return this.cachedDriver.driver;
    }
    return this.cachedDriver?.driver ?? null;
  }

  /** Builds the Graph driver from the active certificate (async: reads key files). */
  private async ensureDriver(): Promise<MailDriver | null> {
    const existing = this.driver();
    if (existing) return existing;
    const s = this.settings();
    if (!s.tenantId || !s.clientId || !s.mailbox) return null;
    const cert = await this.readCert('active');
    if (!cert) return null;
    const der = inspectCertificate(cert.certPem).der;
    const key = `graph:${s.tenantId}:${s.clientId}:${s.mailbox}:${der.length}`;
    this.cachedDriver = {
      key,
      driver: new GraphMailDriver(
        { tenantId: s.tenantId, clientId: s.clientId, mailbox: s.mailbox, privateKeyPem: cert.keyPem, certificateDer: der },
        this.driverDeps(),
      ),
    };
    return this.cachedDriver.driver;
  }

  // ------------------------------------------------------------------------------------------
  // Loop
  // ------------------------------------------------------------------------------------------

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    // Resume deliveries interrupted by a restart
    const listThreads = new Map<string, string>();
    const conversations = new Set<string>();
    for (const row of this.store.listInbound({ status: ['session_created', 'queued'], limit: 200 }).reverse()) {
      if (!row.root_session_id) continue;
      if (row.list_address) listThreads.set(row.root_session_id, row.list_address);
      else if (row.status === 'queued') conversations.add(row.root_session_id);
      else this.enqueue(this.queueKey(row.root_session_id), () => this.deliverFirstEmail(row.id));
    }
    for (const [root, address] of listThreads) this.enqueue(address, () => this.deliverListPosts(root, address));
    for (const root of conversations) this.enqueue(this.queueKey(root), () => this.deliverReplies(root));
    this.schedule(2_000);
  }

  stop(): void {
    this.stopped = true;
    this.ctx.clock.clearTimeout(this.timer);
    this.timer = null;
    // Posts still waiting for a quiet moment stay stored and run after the next start
    for (const t of this.listTimers.values()) this.ctx.clock.clearTimeout(t);
    this.listTimers.clear();
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    this.ctx.clock.clearTimeout(this.timer);
    this.timer = this.ctx.clock.setTimeout(() => void this.tick(), ms);
  }

  private async tick(): Promise<void> {
    try {
      const now = this.ctx.clock.now();
      const interval = this.webhookHealthy() ? POLL_SLOW_MS : POLL_FAST_MS;
      if (this.pollRequested || now - this.lastPollAt >= interval) await this.pollNow();
      if (now - this.lastHousekeepingAt >= 15 * 60_000) await this.housekeeping();
    } catch (err) {
      ignore(err, 'email: tick failed');
    } finally {
      this.schedule(15_000);
    }
  }

  requestPoll(): void {
    this.pollRequested = true;
    if (!this.stopped) this.schedule(0);
  }

  private track<T>(p: Promise<T>): void {
    const tracked = p.then(
      () => undefined,
      (err) => ignore(err, 'email: background task failed'),
    );
    this.inFlight.add(tracked);
    void tracked.finally(() => this.inFlight.delete(tracked));
  }

  /** Waits for background deliveries (tests). */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.all([...this.inFlight]);
  }

  /** Single-flight poll of Inbox then Junk, one message at a time. */
  pollNow(): Promise<void> {
    if (this.polling) {
      this.pollRequested = true;
      return this.polling;
    }
    this.pollRequested = false;
    this.polling = this.doPoll().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async doPoll(): Promise<void> {
    const s = this.settings();
    if (s.mode === 'off') return;
    const driver = await this.ensureDriver();
    if (!driver) return;
    this.lastPollAt = this.ctx.clock.now();
    const started = this.ctx.clock.now();
    const counts: Record<string, number> = {};
    let failed = 0;
    try {
      for (const folder of ['inbox', 'junk'] as MailFolder[]) {
        const items = await driver.listMessages(folder, 25);
        counts[folder] = items.length;
        if (folder === 'junk') this.lastJunkCount = items.length;
        for (const item of items) {
          await this.processMessage(driver, folder, item.id, item.receivedAt).catch((err) => {
            failed++;
            const row = this.store.getInbound(item.id);
            this.recordEvent('message', 'error', `Processing a message failed (attempt ${row?.attempts ?? 1}): ${(err as Error).message}`, {
              id: item.id,
              folder,
              from: row?.from_address ?? null,
              status: row?.status ?? null,
              attempts: row?.attempts ?? null,
              ...errorDetail(err),
            });
          });
        }
      }
      this.lastPollOkAt = this.ctx.clock.now();
      this.lastError = null;
      const detail = { driver: driver.kind, inbox: counts.inbox ?? 0, junk: counts.junk ?? 0, failed, ms: this.ctx.clock.now() - started, webhook: this.webhookHealthy() };
      if (this.pollFailing) this.recordEvent('poll', 'info', 'Mailbox check works again', detail);
      else if (detail.inbox > 0) this.recordEvent('poll', 'info', `Mailbox check: ${detail.inbox} new in Inbox, ${detail.junk} in Junk`, detail);
      this.pollFailing = false;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      // Record the first failure and then at most one an hour while it keeps failing
      const last = this.store.listEvents({ limit: 1, kinds: ['poll'], minLevel: 'error' })[0];
      if (!this.pollFailing || !last || this.ctx.clock.now() - Date.parse(last.at) > 3_600_000) {
        this.recordEvent('poll', 'error', `Mailbox check failed: ${this.lastError}`, { driver: driver.kind, ms: this.ctx.clock.now() - started, ...errorDetail(err) });
      }
      this.pollFailing = true;
    }
  }

  // ------------------------------------------------------------------------------------------
  // Per-message processing
  // ------------------------------------------------------------------------------------------

  private rawPath(id: string): string {
    return path.join(this.ctx.config.dataDir, 'email', 'raw', `${crypto.createHash('sha256').update(id).digest('hex')}.eml`);
  }

  private async readRaw(row: Pick<InboundEmailRow, 'id' | 'content_purged_at'>): Promise<ParsedMail | null> {
    if (row.content_purged_at) return null;
    try {
      return parseMail(await fs.readFile(this.rawPath(row.id)));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  /** Raw .eml bytes of a stored message (admins: download / save as fixture). */
  async rawBytes(id: string): Promise<Buffer | null> {
    try {
      return await fs.readFile(this.rawPath(id));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  private async move(driver: MailDriver, id: string): Promise<void> {
    try {
      await driver.moveToProcessed(id);
      this.store.updateInbound(id, { moved: 1 });
    } catch (err) {
      const row = this.store.getInbound(id);
      this.store.updateInbound(id, { attempts: (row?.attempts ?? 0) + 1, last_error: `move failed: ${(err as Error).message}` });
      throw err;
    }
  }

  async processMessage(driver: MailDriver, folder: MailFolder, id: string, receivedAt: string): Promise<void> {
    const s = this.settings();
    let row = this.store.getInbound(id);
    if (row) {
      if (row.status === 'dry_run' || row.status === 'left_in_junk') return;
      if (row.status !== 'processing') {
        // Already decided: only the move is retried, never the dispatch
        if (!row.moved) await this.move(driver, id);
        return;
      }
      if (row.attempts >= MAX_ATTEMPTS) {
        this.store.updateInbound(id, { status: 'held', held_reason: `failed ${row.attempts} times: ${row.last_error ?? 'unknown error'}` });
        this.store.appendTrace(id, `held for admins after ${row.attempts} failed attempts`);
        this.recordEvent('message', 'error', `Gave up after ${row.attempts} attempts; moved to held mail`, { id, from: row.from_address, lastError: row.last_error });
        await this.move(driver, id);
        return;
      }
    }

    let raw: Buffer;
    try {
      raw = await driver.getRawMessage(id);
    } catch (err) {
      if (err instanceof MailDriverError && err.status === 404) return; // moved away by a person meanwhile
      throw err;
    }
    const mail = parseMail(raw);
    if (!row) {
      this.store.insertInbound({
        id,
        folder,
        received_at: receivedAt || new Date(this.ctx.clock.now()).toISOString(),
        internet_message_id: mail.messageId,
        from_address: mail.from?.address ?? '',
        from_name: mail.from?.name ?? '',
        subject: mail.subject,
      });
      row = this.store.getInbound(id)!;
    }
    try {
      await fs.mkdir(path.dirname(this.rawPath(id)), { recursive: true, mode: 0o700 });
      await fs.writeFile(this.rawPath(id), raw, { mode: 0o600 });
      await this.dispatch(driver, folder, row, mail, s);
    } catch (err) {
      const cur = this.store.getInbound(id);
      this.store.updateInbound(id, { attempts: (cur?.attempts ?? 0) + 1, last_error: (err as Error).message });
      throw err;
    }
  }

  private async dispatch(driver: MailDriver, folder: MailFolder, row: InboundEmailRow, mail: ParsedMail, s: EmailSettings): Promise<void> {
    const id = row.id;
    const trace: string[] = [];
    const dry = s.mode === 'dry_run';
    const finish = async (patch: Partial<InboundEmailRow>, opts: { move?: boolean } = {}) => {
      this.store.updateInbound(id, { ...patch, trace: trace.join(' → ') });
      if (opts.move !== false && !dry) await this.move(driver, id);
    };

    // Round-trip self-test (a message Halley sent to itself with a one-time nonce)
    const nonce = mail.header('x-halley-selftest');
    const pendingTest = this.store.getJson<{ nonce: string; sentAt: number }>('email_selftest_pending', { nonce: '', sentAt: 0 });
    if (nonce && pendingTest.nonce && safeEq(nonce.trim(), pendingTest.nonce)) {
      const secs = Math.round((this.ctx.clock.now() - pendingTest.sentAt) / 1000);
      this.store.setJson('email_selftest_result', { ok: true, detail: `Sent, received and processed in ${secs} s`, at: new Date(this.ctx.clock.now()).toISOString() });
      this.recordEvent('selftest', 'info', `Self-test passed in ${secs} s`, { folder, headers: diagnosticHeaders(mail) });
      this.store.setSetting('email_selftest_pending', null);
      trace.push(`self-test ✓ (${secs} s)`);
      await finish({ status: 'self_test', verdict: 'drop' });
      return;
    }

    const list = s.watchedLists.find((l) => cameThroughList(mail, l.address)) ?? null;

    // Duplicates (the same message delivered to Inbox and Junk, or redelivered)
    if (mail.messageId) {
      const dup = this.store.findInboundByMessageId(mail.messageId, id);
      // Someone wrote to a watched list and to Halley, and Halley's own copy only waits for a person
      const waitingCopy = dup && list && (dup.status === 'held' || dup.status === 'pending_review');
      if (waitingCopy && !dry) {
        this.store.updateInbound(dup.id, { status: 'dropped' });
        this.store.appendTrace(dup.id, `the copy that came through ${list.address} is used instead`);
        if (dup.root_session_id) this.ctx.broadcastToSession(dup.root_session_id, { type: 'session_meta_updated' });
      }
      // A copy dropped only for being list mail doesn't hide the one sent to Halley itself
      const listCopy = dup?.status === 'dropped' && dup.trace.startsWith('dropped: ');
      if (dup && dup.status !== 'dry_run' && !waitingCopy && !listCopy) {
        trace.push(`duplicate of an earlier copy (${dup.status})`);
        await finish({ status: 'dropped', verdict: 'drop' });
        return;
      }
    }

    if (list) {
      await this.dispatchListPost(row, mail, list, finish, trace, dry);
      return;
    }

    const verdict = classify(mail, { mailbox: s.mailbox, internalDomains: s.internalDomains, tenantId: s.tenantId }, {
      findUser: (a) => this.store.findUserByAddress(a),
    });
    trace.push(...verdict.trace);
    const base: Partial<InboundEmailRow> = {
      verdict: verdict.kind,
      user_id: verdict.kind === 'user' ? verdict.userId : verdict.kind === 'spoof' ? verdict.claimedUserId : null,
      authenticated: verdict.kind === 'user' || (verdict.kind === 'unknown' && verdict.authenticated) ? 1 : 0,
      spoof: verdict.kind === 'spoof' ? 1 : 0,
      claimed_address: verdict.kind === 'spoof' ? verdict.claimedAddress : null,
      quoted_from: JSON.stringify(quotedSenders(mail)),
    };
    if (verdict.kind === 'drop') {
      await finish({ ...base, status: folder === 'junk' ? 'left_in_junk' : 'dropped' }, { move: folder !== 'junk' });
      return;
    }

    const root = this.findThread(mail, trace);
    if (folder === 'junk' && verdict.kind !== 'user' && !root) {
      trace.push('left in Junk (not verified staff mail)');
      await finish({ ...base, status: 'left_in_junk' }, { move: false });
      return;
    }

    // Email covers the app: "Halley is broken" (or a reference code) becomes a help case
    const helpSignal = !root && this.ctx.help ? helpEmailSignal(mail.subject, mail.text ?? '') : null;
    if (helpSignal && this.ctx.help) {
      if (dry) {
        trace.push('help case (dry run)');
        await finish({ ...base, status: 'dry_run' }, { move: false });
        return;
      }
      const user = verdict.kind === 'user' ? this.ctx.db.getUserById(verdict.userId) : null;
      const caseCode = await this.ctx.help.caseFromEmail(
        { id, fromAddress: mail.from?.address ?? '', fromName: mail.from?.name ?? '', subject: mail.subject, receivedAt: row.received_at, user: user ?? null },
        splitEmailBody(mail.text, { subject: mail.subject }).request,
        helpSignal,
      );
      trace.push(`help case ${caseCode}`);
      await finish({ ...base, status: 'help_case' });
      return;
    }

    if (root === 'ambiguous') {
      trace.push('held: references more than one Halley thread');
      await finish({ ...base, status: dry ? 'dry_run' : 'held', held_reason: 'Matches more than one thread' });
      return;
    }

    // How Halley was addressed. Only mail with Halley in To can start work; Cc means "for your
    // information", and list (distribution group) or Bcc copies don't name Halley at all.
    const mailbox = s.mailbox.toLowerCase();
    const addressed: 'to' | 'cc' | 'none' = mail.to.some((a) => a.address.toLowerCase() === mailbox)
      ? 'to'
      : mail.cc.some((a) => a.address.toLowerCase() === mailbox)
        ? 'cc'
        : 'none';
    if (addressed !== 'to') trace.push(addressed === 'cc' ? 'Halley was only copied (Cc)' : 'not addressed to Halley directly (distribution list or Bcc)');

    if (root) {
      const thread = this.store.getThread(root);
      if (thread?.muted && verdict.kind !== 'user') {
        trace.push('thread muted: dismissed');
        await finish({ ...base, status: dry ? 'dry_run' : 'dismissed', root_session_id: root });
        if (!dry) await this.purgeContent(id);
        return;
      }
      // A published (finished) session: a verified editor writing to Halley starts new work, a
      // follow-up from the live site owned by them, with its own one email. Anything else waits.
      const newestId = this.store.newestSessionInThread(root);
      const newest = newestId ? this.ctx.db.getSession(newestId) : null;
      if (newest && (newest.status === 'published' || newest.status === 'merged' || isExpiredDraft(newest)) && verdict.kind === 'user' && addressed === 'to') {
        const sender = this.ctx.db.getUserById(verdict.userId);
        if (sender) {
          trace.push(`thread ${root.slice(0, 8)} is ${isExpiredDraft(newest) ? 'expired' : 'published'}: follow-up session for ${sender.email}`);
          await this.startSessionFromEmail(id, mail, sender, s, base, finish, trace, dry, { followUpOf: newest, root });
          return;
        }
      }
      // Someone who may tell Halley what to do on this draft, writing to Halley: the conversation goes on
      const speaker = verdict.kind === 'user' && addressed === 'to' ? this.ctx.db.getUserById(verdict.userId) : null;
      const today = new Date(this.ctx.clock.now()).toISOString().slice(0, 10);
      const runaway = this.store.listAnswers(root).filter((a) => a.sent_at.startsWith(today)).length >= MAX_ANSWERS_PER_DAY;
      if (runaway) trace.push(`already ${MAX_ANSWERS_PER_DAY} answers in this conversation today`);
      if (newest && !newest.archived_at && speaker && canChatSession(newest, speaker) && !runaway) {
        trace.push(`the conversation continues on draft ${newest.id.slice(0, 8)}`);
        if (dry) {
          await finish({ ...base, status: 'dry_run', root_session_id: root }, { move: false });
          return;
        }
        this.recordThreadIds(mail, root);
        this.store.touchThread(root);
        await finish({ ...base, status: 'queued', root_session_id: root });
        this.enqueue(this.queueKey(root), () => this.deliverReplies(root));
        return;
      }
      // Anyone else's email in the thread waits on the draft's Review chip; no email goes out about it
      trace.push(`pending review on thread ${root.slice(0, 8)}`);
      if (dry) {
        await finish({ ...base, status: 'dry_run', root_session_id: root }, { move: false });
        return;
      }
      if (verdict.kind === 'user') this.recordThreadIds(mail, root);
      this.store.touchThread(root);
      await finish({ ...base, status: 'pending_review', root_session_id: root });
      if (newestId) this.ctx.broadcastToSession(newestId, { type: 'session_meta_updated' });
      await this.maybeCourtesyReply(id, mail, verdict);
      return;
    }

    // Not in a thread: only mail addressed To Halley starts a session; copies go to the held list
    if (verdict.kind === 'user' && addressed !== 'to') {
      await finish({
        ...base,
        status: dry ? 'dry_run' : 'held',
        held_reason: addressed === 'cc' ? 'Halley was only copied (Cc)' : 'Not addressed to Halley directly (distribution list or Bcc)',
      }, { move: !dry });
      return;
    }

    if (verdict.kind === 'user') {
      const user = this.ctx.db.getUserById(verdict.userId);
      if (!user) {
        trace.push('held: verified user record missing');
        await finish({ ...base, status: dry ? 'dry_run' : 'held', held_reason: 'Sender account not found' });
        return;
      }
      await this.startSessionFromEmail(id, mail, user, s, base, finish, trace, dry, null);
      return;
    }

    // Unknown or spoof, not in any thread: the staff held list
    trace.push(verdict.kind === 'spoof' ? 'held for staff (failed verification)' : 'held for staff (unknown sender)');
    await finish({
      ...base,
      status: dry ? 'dry_run' : 'held',
      held_reason: verdict.kind === 'spoof' ? `Claimed to be ${verdict.claimedAddress}, failed verification` : 'Unknown sender',
    }, { move: !dry });
  }

  /**
   * A post to a mailing list Halley watches. The list is what is trusted (see `cameThroughList`), so
   * anyone who can post there can contribute, but only information: the agent is told so, and a person
   * publishes. The first post of a conversation starts a draft for whoever looks after the list; later
   * ones go to that draft by themselves. Nobody but that person gets an email about it.
   */
  private async dispatchListPost(
    row: InboundEmailRow,
    mail: ParsedMail,
    list: WatchedList,
    finish: (patch: Partial<InboundEmailRow>, opts?: { move?: boolean }) => Promise<void>,
    trace: string[],
    dry: boolean,
  ): Promise<void> {
    const verified = listSenderVerified(mail);
    trace.push(`post to the watched list ${list.address}`, `sender ${mail.from?.address ?? 'missing'} ${verified ? 'verified ✓' : 'not verified (shown as such)'}`);
    const base: Partial<InboundEmailRow> = {
      verdict: 'list',
      list_address: list.address,
      authenticated: verified ? 1 : 0,
      quoted_from: JSON.stringify(quotedSenders(mail)),
    };
    const automated = isAutomated(mail, { mailbox: this.settings().mailbox }, true);
    if (automated) {
      trace.push(`dropped: ${automated}`);
      await finish({ ...base, status: 'dropped' });
      return;
    }
    const hold = async (reason: string) => {
      trace.push(`held: ${reason}`);
      await finish({ ...base, status: dry ? 'dry_run' : 'held', held_reason: reason }, { move: !dry });
    };
    const owner = this.ctx.db.getUserById(list.ownerUserId);
    if (!owner) return hold(`Nobody looks after ${list.address} anymore: choose someone in the email settings`);
    const today = new Date(this.ctx.clock.now()).toISOString().slice(0, 10);
    if (this.store.countListRunsToday(list.address, today) >= MAX_LIST_RUNS_PER_DAY) return hold(`Over the daily limit for ${list.address}`);

    const found = this.findThread(mail, trace);
    if (found === 'ambiguous') return hold('Matches more than one thread');
    const thread = found ? this.store.getThread(found) : null;
    // A thread that didn't start on this list belongs to someone's own request: a person decides
    if (found && thread?.list_address !== list.address) {
      trace.push(`pending review on thread ${found.slice(0, 8)} (it did not start on this list)`);
      await finish({ ...base, status: dry ? 'dry_run' : 'pending_review', root_session_id: found }, { move: !dry });
      const newest = this.store.newestSessionInThread(found);
      if (!dry && newest) this.ctx.broadcastToSession(newest, { type: 'session_meta_updated' });
      return;
    }
    if (found && thread?.muted) {
      trace.push('thread muted: dismissed');
      await finish({ ...base, status: dry ? 'dry_run' : 'dismissed', root_session_id: found }, { move: !dry });
      if (!dry) await this.purgeContent(row.id);
      return;
    }
    trace.push(found ? `added to thread ${found.slice(0, 8)}` : `new session for ${owner.email}, who looks after the list`);
    if (dry) {
      await finish({ ...base, status: 'dry_run', root_session_id: found }, { move: false });
      return;
    }
    let root = found;
    let sessionId = found ? this.store.newestSessionInThread(found) : null;
    if (!root || !sessionId) {
      // A retry after a crash finds the session the first attempt made
      const existing = this.ctx.db.prepared('SELECT id FROM editor_sessions WHERE inbound_email_id = ?').get(row.id) as { id: string } | undefined;
      sessionId = existing?.id ?? (await createSessionForUser(this.ctx, owner, cleanSubject(mail.subject))).id;
      root = sessionId;
      this.ctx.db.updateSession(sessionId, { requested_by_email: owner.email, inbound_email_id: row.id, email_thread_root: root });
      trace.push(`session ${sessionId.slice(0, 8)}`);
    }
    this.store.setThreadList(root, list.address);
    this.recordThreadIds(mail, root);
    await finish({ ...base, status: 'session_created', session_id: sessionId, root_session_id: root });
    const threadRoot = root;
    // The first post starts at once. Replies often come close together: they run as one, after a quiet moment
    if (!found) this.enqueue(list.address, () => this.deliverListPosts(threadRoot, list.address));
    else this.scheduleListPosts(threadRoot, list.address);
  }

  /** Emails of a watched list's conversations all share one queue, the owner's private ones included. */
  private queueKey(root: string): string {
    return this.store.getThread(root)?.list_address ?? root;
  }

  private enqueue(key: string, run: () => Promise<void>): void {
    const next = (this.queues.get(key) ?? Promise.resolve()).then(run).catch((err) => ignore(err, 'email: running an email failed', { key }));
    this.queues.set(key, next);
    this.track(
      next.finally(() => {
        if (this.queues.get(key) === next) this.queues.delete(key);
      }),
    );
  }

  private scheduleListPosts(root: string, address: string): void {
    const oldest = this.store.listWaitingForTurn(root, 'session_created')[0];
    const waited = oldest ? this.ctx.clock.now() - Date.parse(oldest.created_at) : 0;
    const wait = Math.min(this.listQuietMs, Math.max(0, LIST_MAX_WAIT_MS - waited));
    const go = () => {
      this.listTimers.delete(root);
      this.enqueue(address, () => this.deliverListPosts(root, address));
    };
    this.ctx.clock.clearTimeout(this.listTimers.get(root) ?? null);
    if (wait <= 0) go();
    else this.listTimers.set(root, this.ctx.clock.setTimeout(go, wait));
  }

  /** Runs the waiting posts of one conversation on its newest draft, and tells the person in charge when it matters. */
  private async deliverListPosts(waitingRoot: string, address: string): Promise<void> {
    const rows = this.store.listWaitingForTurn(waitingRoot, 'session_created').filter((r) => r.list_address === address);
    if (!rows.length) return;
    const holdAll = (reason: string) => {
      for (const r of rows) this.store.updateInbound(r.id, { status: 'held', held_reason: reason });
    };
    try {
      const mails: ParsedMail[] = [];
      for (const r of rows) {
        const mail = await this.readRaw(r);
        if (mail) mails.push(mail);
      }
      if (mails.length !== rows.length) return holdAll('The stored copy of the message is missing');
      const last = mails.at(-1)!;
      const list = this.settings().watchedLists.find((l) => l.address === address);
      let session = this.newestDraft(waitingRoot);
      if (!session) {
        // The draft went away (nothing to do, or discarded): an earlier post may have started it anew
        const again = this.findThread(last, []);
        if (again && again !== 'ambiguous' && this.store.getThread(again)?.list_address === address) session = this.newestDraft(again);
      }
      if (!session) {
        const owner = list ? this.ctx.db.getUserById(list.ownerUserId) : null;
        if (!owner) return holdAll(`${address} is no longer watched`);
        session = await this.startThread(owner, last, rows[0]!.id);
        this.store.setThreadList(session.id, address);
      } else if (session.status === 'published' || session.status === 'merged' || isExpiredDraft(session)) {
        const owner = this.ctx.db.getUserById(session.owner_user_id);
        if (!owner) return holdAll('The owner of the published draft has no account anymore');
        session = await this.startFollowUp(session, owner);
      }
      const root = session.email_thread_root ?? session.id;
      for (const m of mails) this.recordThreadIds(m, root);
      const items = rows.map((r, i) => ({ mail: mails[i]!, ref: r.id.slice(-12), inboundId: r.id, unverified: !r.authenticated, listPost: true }));
      await this.converse(session, items, { list: { address, instructions: list?.instructions } });
    } catch (err) {
      const reason = `Could not start on it: ${err instanceof Error ? err.message : String(err)}`;
      for (const r of rows) if (this.store.getInbound(r.id)?.status === 'session_created') this.store.updateInbound(r.id, { status: 'held', held_reason: reason });
      throw err;
    }
  }

  /** Runs the next emails of a conversation (one turn for all that are waiting) and answers them. */
  private async deliverReplies(waitingRoot: string): Promise<void> {
    const rows = this.store.listWaitingForTurn(waitingRoot, 'queued');
    if (!rows.length) return;
    const root = waitingRoot;
    try {
      const last = rows.at(-1)!;
      const speaker = last.user_id ? this.ctx.db.getUserById(last.user_id) : null;
      const lastMail = await this.readRaw(last);
      if (!speaker || !lastMail) throw new Error('the message or its sender is gone');
      let session = this.newestDraft(root);
      if (!session) session = await this.startThread(speaker, lastMail, last.id);
      else if (session.status === 'published' || session.status === 'merged' || isExpiredDraft(session)) session = await this.startFollowUp(session, speaker);
      // Emails that never reached the agent because the workspace did not start: "try again" runs them
      const draftId = session.id;
      const kept = this.store.listPendingForThread(session.email_thread_root ?? session.id).filter((r) => r.session_id === draftId);
      const items: TurnItem[] = [];
      for (const r of [...kept, ...rows]) {
        const mail = r.id === last.id ? lastMail : await this.readRaw(r);
        if (mail) items.push({ mail, ref: r.id.slice(-12), inboundId: r.id, unverified: !r.authenticated, listPost: r.verdict === 'list' });
      }
      await this.converse(session, items, { speaker });
    } catch (err) {
      // Nothing is lost: a person finds them on the draft, or in the held mail
      const draft = this.newestDraft(root);
      for (const r of rows) {
        if (this.store.getInbound(r.id)?.status !== 'queued') continue;
        this.store.updateInbound(r.id, draft ? { status: 'pending_review' } : { status: 'held', held_reason: 'Could not start on it' });
        this.store.appendTrace(r.id, `could not run: ${err instanceof Error ? err.message : String(err)}`);
      }
      throw err;
    }
  }

  private newestDraft(root: string): SessionRecord | null {
    const id = this.store.newestSessionInThread(root);
    return id ? this.ctx.db.getSession(id) : null;
  }

  /** A new draft that starts its own conversation. */
  private async startThread(owner: UserDto, mail: ParsedMail, inboundId: string): Promise<SessionRecord> {
    const session = await createSessionForUser(this.ctx, owner, cleanSubject(mail.subject));
    this.ctx.db.updateSession(session.id, { requested_by_email: owner.email, inbound_email_id: inboundId, email_thread_root: session.id });
    this.store.touchThread(session.id);
    this.recordThreadIds(mail, session.id);
    return this.ctx.db.getSession(session.id)!;
  }

  /** A follow-up of a published draft in the same conversation, from the live site. */
  private async startFollowUp(published: SessionRecord, owner: UserDto): Promise<SessionRecord> {
    const root = published.email_thread_root ?? published.id;
    const session = await duplicateSessionForUser(this.ctx, published, owner, {
      title: `Follow-up: ${cleanSubject(published.title).replace(/^(Follow-up: )+/, '')}`,
      waitForHandoff: true,
    });
    this.ctx.db.updateSession(session.id, { requested_by_email: owner.email, email_thread_root: root });
    this.ctx.broadcastToSession(published.id, { type: 'session_meta_updated' });
    return this.ctx.db.getSession(session.id)!;
  }

  /**
   * Starts a session from a verified editor's email (subject to the daily limit) and runs the first
   * turn, which sends the session's one email. With `followUpOf`, the session is a follow-up of a
   * published session in the same thread, started from the live site and owned by the sender.
   */
  private async startSessionFromEmail(
    id: string,
    mail: ParsedMail,
    user: UserDto,
    s: EmailSettings,
    base: Partial<InboundEmailRow>,
    finish: (patch: Partial<InboundEmailRow>, opts?: { move?: boolean }) => Promise<void>,
    trace: string[],
    dry: boolean,
    followUp: { followUpOf: SessionRecord; root: string } | null,
  ): Promise<void> {
    const today = new Date(this.ctx.clock.now()).toISOString().slice(0, 10);
    if (this.store.countSessionsCreatedToday(user.id, today) >= s.maxSessionsPerUserPerDay) {
      const limit = s.maxSessionsPerUserPerDay;
      trace.push(`held: over the daily limit of ${limit} new sessions`);
      await finish({ ...base, status: dry ? 'dry_run' : 'held', held_reason: 'Over the daily limit' });
      if (!dry) {
        await this.mailer
          .send('status', { address: mail.from!.address, userId: user.id, name: user.name }, replySubject(mail.subject),
            `Halley reached today's limit of ${limit} new ${limit === 1 ? 'draft' : 'drafts'} by email. A staff editor can start this one from the held list.`,
            { rootSessionId: null, sessionId: null, inReplyTo: mail.messageId, references: mail.references })
          .catch((err) => ignore(err, 'email: over-limit reply failed'));
      }
      return;
    }
    trace.push(followUp ? `follow-up session for ${user.email}` : `new session for ${user.email}`);
    if (dry) {
      await finish({ ...base, status: 'dry_run' }, { move: false });
      return;
    }
    const root = followUp?.root ?? null;
    const existing = this.ctx.db.prepared('SELECT id FROM editor_sessions WHERE inbound_email_id = ?').get(id) as { id: string } | undefined;
    let session: SessionRecord;
    if (existing) {
      session = this.ctx.db.getSession(existing.id)!;
    } else {
      session = followUp
        ? await duplicateSessionForUser(this.ctx, followUp.followUpOf, user, { title: `Follow-up: ${cleanSubject(followUp.followUpOf.title)}`, waitForHandoff: true })
        : await createSessionForUser(this.ctx, user, cleanSubject(mail.subject));
      this.ctx.db.updateSession(session.id, {
        requested_by_email: mail.from!.address,
        inbound_email_id: id,
        email_thread_root: root ?? session.id,
      });
      session = this.ctx.db.getSession(session.id)!;
    }
    const threadRoot = root ?? session.id;
    this.recordThreadIds(mail, threadRoot);
    this.store.touchThread(threadRoot);
    trace.push(`session ${session.id.slice(0, 8)}`);
    await finish({ ...base, status: 'session_created', session_id: session.id, root_session_id: threadRoot });
    // Emails still waiting on the published session now show on this one (the thread's newest)
    if (followUp) this.ctx.broadcastToSession(followUp.followUpOf.id, { type: 'session_meta_updated' });
    this.enqueue(this.queueKey(threadRoot), () => this.deliverFirstEmail(id));
  }

  /**
   * Remembers a verified email's own Message-ID, and the messages it points to (In-Reply-To and
   * References), for its thread. A forward points at the original conversation (for example a
   * Google Groups thread), not at anything Halley sent; recording those ids means a later forward
   * from the same conversation joins this session instead of starting another. First writer wins.
   */
  private recordThreadIds(mail: ParsedMail, root: string): void {
    if (mail.messageId) this.store.addThreadMessage(mail.messageId, root, 'in');
    for (const ref of new Set([...mail.inReplyTo, ...mail.references.slice(-50)])) {
      if (ref && ref !== mail.messageId) this.store.addThreadMessage(ref, root, 'ref');
    }
  }

  /** Finds the thread a message belongs to via the verified-only message-id map. */
  private findThread(mail: ParsedMail, trace: string[]): string | null | 'ambiguous' {
    const ids = [...mail.inReplyTo, ...mail.references.slice(-50)];
    const hits = this.store.lookupThreadRoots([...new Set(ids)]);
    const roots = new Set<string>();
    for (const h of hits) {
      const t = this.store.getThread(h.root_session_id);
      if (t && this.ctx.clock.now() - Date.parse(t.last_activity_at) > THREAD_EXPIRY_MS) {
        trace.push(`thread ${h.root_session_id.slice(0, 8)} expired (30 days idle)`);
        continue;
      }
      if (!this.ctx.db.getSession(h.root_session_id)) continue;
      roots.add(h.root_session_id);
    }
    if (roots.size === 1) {
      const via = hits.filter((h) => roots.has(h.root_session_id));
      if (via.every((h) => h.direction === 'ref')) trace.push('linked through the conversation it was forwarded or replied from');
    }
    if (roots.size > 1) return 'ambiguous';
    return roots.size === 1 ? [...roots][0]! : null;
  }

  private async maybeCourtesyReply(id: string, mail: ParsedMail, verdict: Verdict): Promise<void> {
    if (verdict.kind !== 'unknown' || !verdict.authenticated || !mail.from) return;
    // Only someone who replied to an email Halley itself sent
    if (!this.store.isOutboundMessageId([...mail.inReplyTo, ...mail.references])) return;
    const dayAgo = new Date(this.ctx.clock.now() - 86_400_000).toISOString();
    const hourAgo = new Date(this.ctx.clock.now() - 3_600_000).toISOString();
    if (this.store.countOutboundSince({ toAddress: mail.from.address, kind: 'courtesy', sinceIso: dayAgo }) > 0) return;
    if (this.store.countOutboundSince({ kind: 'courtesy', sinceIso: hourAgo }) >= COURTESY_HOURLY_CAP) return;
    await this.mailer
      .send('courtesy', { address: mail.from.address }, COURTESY.subject, COURTESY.body, { rootSessionId: null, sessionId: null })
      .then(() => this.store.updateInbound(id, { courtesy_sent: 1 }))
      .catch((err) => ignore(err, 'email: courtesy reply failed'));
  }

  // ------------------------------------------------------------------------------------------
  // Delivery to the agent
  // ------------------------------------------------------------------------------------------

  private link(sessionId: string, extra = ''): string {
    return `${this.ctx.config.publicUrl}/?session=${encodeURIComponent(sessionId)}${extra}`;
  }

  /** Halley users in To/Cc of the first email (status copies), plus the sender. */
  private firstEmailRecipients(mail: ParsedMail, sender: UserDto): Recipient[] {
    const s = this.settings();
    const out = new Map<string, Recipient>();
    out.set(sender.id, { address: mail.from!.address, name: sender.name, userId: sender.id });
    for (const a of [...mail.to, ...mail.cc]) {
      if (a.address === s.mailbox) continue;
      const m = this.store.findUserByAddress(a.address);
      if (!m || out.has(m.userId)) continue;
      const u = this.ctx.db.getUserById(m.userId);
      if (u) out.set(u.id, { address: a.address, name: u.name, userId: u.id });
    }
    return [...out.values()];
  }

  private async deliverFirstEmail(inboundId: string): Promise<void> {
    const row = this.store.getInbound(inboundId);
    if (!row?.session_id || row.status !== 'session_created') return;
    const session = this.ctx.db.getSession(row.session_id);
    const mail = await this.readRaw(row);
    const sender = row.user_id ? this.ctx.db.getUserById(row.user_id) : null;
    if (!session || !mail || !sender) return;
    await this.converse(session, [{ mail, ref: inboundId.slice(-12), inboundId }], { speaker: sender });
  }

  /**
   * One exchange: the agent reads these emails and its words go back as a normal reply, with a card
   * when there is a draft to look at. To `speaker` in their own conversation; for posts to a watched
   * list, to the draft's owner in a private one.
   */
  private async converse(session: SessionRecord, items: TurnItem[], who: { speaker?: UserDto; list?: { address: string; instructions?: string } }): Promise<void> {
    const root = session.email_thread_root ?? session.id;
    const ids = items.map((i) => i.inboundId!);
    // A draft that has run an email before stays, even when this one changes nothing
    const fresh = !(this.ctx.db
      .prepared("SELECT id FROM inbound_emails WHERE session_id = ? AND status IN ('delivered', 'added', 'nothing_to_do', 'no_reply')")
      .all(session.id) as Array<{ id: string }>).some((r) => !ids.includes(r.id));
    const removable = fresh && !this.ctx.db.prepared("SELECT 1 FROM inbound_emails WHERE session_id = ? AND status = 'claimed' LIMIT 1").get(session.id);
    for (const id of ids) this.store.updateInbound(id, { status: 'delivered', session_id: session.id, root_session_id: root });
    this.store.touchThread(root);

    const mail = items.at(-1)!.mail;
    const owner = this.ctx.db.getUserById(session.owner_user_id);
    const people = who.speaker
      ? this.firstEmailRecipients(mail, who.speaker)
      : owner
        ? [{ address: owner.email, name: owner.name, userId: owner.id }]
        : [];
    if (owner && !people.some((p) => p.userId === owner.id)) people.push({ address: owner.email, name: owner.name, userId: owner.id });
    const to = people[0];
    if (!to) return;
    const mailbox = this.settings().mailbox.toLowerCase();
    const othersOnEmail = Boolean(who.speaker) && [...mail.to, ...mail.cc].some((a) => a.address !== mailbox && a.address !== mail.from?.address);

    // The very first words to Halley, with nobody else on the email, always get an answer
    const firstContact = Boolean(who.speaker) && !othersOnEmail && !this.store.listAnswers(root).length && !this.store.isOutboundMessageId([...mail.inReplyTo, ...mail.references]);

    const turn = await this.runTurn(session, items, items[0]!.ref, {
      watchedList: who.list?.address,
      listInstructions: who.list?.instructions,
      replyByEmail: who.speaker ? { to: to.name || to.address, othersOnEmail, canPublish: canPublishSession(session, who.speaker) } : null,
    });
    const { skipped } = turn;
    let { outcome } = turn;
    if (firstContact && outcome.status === 'no_change' && outcome.noReply) {
      outcome = { status: 'no_change', summary: outcome.summary || 'Thanks for your email. There was nothing to change on the website.', nothingToDo: true };
    }
    const silent = outcome.status === 'no_change' && !skipped.length && (who.list ? outcome.nothingToDo || outcome.noReply : outcome.noReply);
    const nothing = silent || (outcome.status === 'no_change' && !skipped.length && Boolean(outcome.nothingToDo));

    if (!silent) {
      const sent = await this.answer(session, outcome, skipped, people, who.speaker ? mail : null, {
        // The draft is about to go: its conversation must not hold on to this email
        ownThread: !(nothing && removable && root === session.id),
        quote: mail,
        listAddress: who.list?.address,
      });
      if (!sent) return;
    }
    if (!nothing) return;
    const removed = removable && !this.draftInUse(session) && (await this.removeEmptyDraft(session));
    const status = silent && !who.list ? 'no_reply' : 'nothing_to_do';
    const why = who.list
      ? 'nothing to change on the website; no email sent'
      : silent
        ? 'nothing needed an answer (thanks, or not meant for Halley); no email sent'
        : 'nothing to change on the website; told the sender';
    for (const id of ids) {
      this.store.updateInbound(id, { status, ...(removed ? { session_id: null, ...(root === session.id ? { root_session_id: null } : {}) } : {}) });
      this.store.appendTrace(id, `${why}${removed ? ', and removed the empty draft' : ''}`);
    }
  }

  /** Someone has the draft open, or more emails of the thread it started wait in it. */
  private draftInUse(session: SessionRecord): boolean {
    const root = session.email_thread_root ?? session.id;
    return Boolean(this.ctx.browserWsBySession.get(session.id)?.size) || (root === session.id && this.store.listPendingForThread(root).length > 0);
  }

  private async removeEmptyDraft(session: SessionRecord): Promise<boolean> {
    // Before the workspace goes, so an email arriving meanwhile can't join a draft that is disappearing
    if ((session.email_thread_root ?? session.id) === session.id) this.store.forgetThread(session.id);
    try {
      await removeSession(this.ctx, session);
      return true;
    } catch (err) {
      logger.error('email: removing an empty draft failed', { code: 'EMAIL_EMPTY_DRAFT_REMOVE_FAILED', sessionId: session.id, err });
      return false;
    }
  }

  /** An email to quote under the answer to it, the way mail apps do. */
  private quoteOf(mail: ParsedMail): QuotedEmail {
    return {
      sent: mail.date ? quoteDate(mail.date, this.timeZone()) : null,
      fromName: mail.from?.name || null,
      fromAddress: mail.from?.address ?? null,
      text: mail.text,
    };
  }

  /** The church's time zone. */
  timeZone(): string {
    return this.settings().timeZone;
  }

  /** "staff editor", "editor" or "outside sender" for an address. */
  private roleOf(address: string | null | undefined): string {
    const match = address ? this.store.findUserByAddress(address) : null;
    const user = match ? this.ctx.db.getUserById(match.userId) : null;
    if (!user) return 'outside sender';
    return user.isAdmin || user.isStaffEditor ? 'staff editor' : 'editor';
  }

  private personWithRole(user: UserDto): string {
    return `${user.name} (${user.isAdmin || user.isStaffEditor ? 'staff editor' : 'editor'})`;
  }

  private async runTurn(
    session: SessionRecord,
    items: TurnItem[],
    marker: string,
    opts: { approvedBy?: string | null; watchedList?: string | null; listInstructions?: string; replyByEmail?: ReplyByEmail | null } = {},
  ): Promise<{ outcome: TurnOutcome; skipped: SkippedFile[] }> {
    const skipped: SkippedFile[] = [];
    let submitted = false;
    try {
      const ep = await this.ctx.driver.ensureRunning(session);
      const s = this.settings();
      const staged = [];
      const threadItems: ThreadItem[] = [];
      for (const it of items) {
        const prep = await prepareAttachments(it.mail);
        skipped.push(...prep.skipped);
        const res = await stageFiles({ runnerFetch: this.ctx.runnerFetch, clock: this.ctx.clock }, ep.runnerUrl, prep.files);
        staged.push(...res.staged);
        skipped.push(...res.failed);
        const approver = it.forwardedBy ? it.forwardedBy.replace(/\s*<[^>]*>\s*$/, '') : null;
        threadItems.push({
          mail: it.mail,
          role: it.listPost ? 'posted to the mailing list' : approver ? `outside sender, approved by ${approver}` : this.roleOf(it.mail.from?.address),
          unverified: it.unverified,
          listPost: it.listPost,
          staged: res.linked,
          droppedInline: prep.droppedInline,
        });
      }
      // Has this session run an email turn before this one? If not, Halley's earlier replies quoted in
      // these emails came from another session and are not in this conversation.
      const earlierTurns = (this.ctx.db
        .prepared("SELECT COUNT(*) AS n FROM inbound_emails WHERE session_id = ? AND status IN ('delivered', 'added', 'nothing_to_do', 'no_reply')")
        .get(session.id) as { n: number }).n - items.length;
      const text = formatEmailThread(threadItems, {
        ref: marker,
        mailbox: s.mailbox,
        timeZone: this.timeZone(),
        approvedBy: opts.approvedBy ?? null,
        standingInstructions: [s.standingInstructions, opts.listInstructions].map((t) => t?.trim()).filter(Boolean).join('\n\n'),
        watchedList: opts.watchedList,
        halleyRepliesInConversation: earlierTurns > 0,
        replyByEmail: opts.replyByEmail,
      });
      this.ctx.db.touchSessionActivity(session.id);
      submitted = true;
      let outcome = await submitAndWait({ runnerFetch: this.ctx.runnerFetch, clock: this.ctx.clock }, ep.runnerUrl, {
        text,
        attachments: staged,
        marker,
        pollMs: this.turnPollMs,
      });
      if (outcome.status === 'failed' && outcome.notDelivered) return { outcome: this.keepForRetry(session, items, outcome), skipped };
      if (outcome.status === 'no_change' && outcome.claimedChange) {
        // "Done!" with nothing done must not reach anyone: one more try, then say so plainly
        const again = `${marker}x`;
        outcome = await submitAndWait({ runnerFetch: this.ctx.runnerFetch, clock: this.ctx.clock }, ep.runnerUrl, {
          text: `[Email check ref=${again}] Your reply says you changed the website, but no file in this draft changed, so nothing was emailed yet. Make the change now, or say why it can't be made. Then write the whole reply to the email again, ending with its mark as before.`,
          attachments: [],
          marker: again,
          pollMs: this.turnPollMs,
        });
        if (outcome.status === 'no_change' && outcome.claimedChange) {
          outcome = { status: 'no_change', summary: 'I tried to make this change, but nothing on the website changed. Please tell me again what you would like, or look at the draft in Halley.', showDraft: true };
        }
      }
      this.ctx.broadcastToSession(session.id, { type: 'session_meta_updated' });
      return { outcome, skipped };
    } catch (err) {
      ignore(err, 'email: running the agent failed', { sessionId: session.id, error: err instanceof Error ? err.message : String(err) });
      const outcome: TurnOutcome = { status: 'failed', summary: "The draft couldn't start right now." };
      // Thrown before the prompt went out (the workspace did not start): the agent never saw the email
      if (!submitted) return { outcome: this.keepForRetry(session, items, outcome), skipped };
      return { outcome, skipped };
    }
  }

  /**
   * The agent never received these emails (the workspace did not start, or refused the request).
   * Without this they would count as delivered and the draft would open blank with no way to run
   * them: put them back as waiting for review in the draft, where **Add** runs them again.
   */
  private keepForRetry(
    session: SessionRecord,
    items: Array<{ inboundId?: string }>,
    outcome: Extract<TurnOutcome, { status: 'failed' }>,
  ): TurnOutcome {
    const root = session.email_thread_root ?? session.id;
    let kept = 0;
    for (const it of items) {
      if (!it.inboundId) continue;
      this.store.updateInbound(it.inboundId, { status: 'pending_review', session_id: session.id, root_session_id: root });
      this.store.appendTrace(it.inboundId, 'the workspace did not start; waiting in the draft to be added again');
      kept++;
    }
    if (kept) this.store.touchThread(root);
    this.ctx.broadcastToSession(session.id, { type: 'session_meta_updated' });
    if (!kept) return outcome;
    return {
      ...outcome,
      notDelivered: true,
      summary: `${outcome.summary}\n\nYour email was not lost. Reply "Try again" and I'll start on it, or open the draft in Halley and add it from **Review new emails**.`,
    };
  }

  private async alsoOpen(session: SessionRecord): Promise<string[]> {
    const fresh = this.ctx.db.getSession(session.id);
    let mine: string[] = [];
    try {
      mine = JSON.parse(fresh?.changed_files_json ?? '[]') as string[];
    } catch (err) {
      ignore(err, 'email: changed files cache unreadable', { sessionId: session.id }, 'debug');
    }
    if (mine.length === 0) return [];
    const out: string[] = [];
    for (const other of this.ctx.db.listSessions()) {
      if (other.id === session.id || other.status === 'published' || other.status === 'merged' || other.archived_at) continue;
      let theirs: string[] = [];
      try {
        theirs = JSON.parse(other.changed_files_json ?? '[]') as string[];
      } catch (err) {
        ignore(err, 'email: changed files cache unreadable', { sessionId: other.id }, 'debug');
      }
      const overlap = mine.filter((f) => theirs.includes(f));
      if (overlap.length) out.push(`"${other.title}" by ${other.owner_name ?? 'another editor'} also changes ${overlap.slice(0, 2).join(', ')}`);
      if (out.length >= 3) break;
    }
    return out;
  }

  /** What the draft holds now, or null when the workspace can't say. */
  private async draftState(session: SessionRecord): Promise<DraftState | null> {
    try {
      const ep = await this.ctx.driver.ensureRunning(session);
      const res = await this.ctx.runnerFetch(`${ep.runnerUrl}/internal/review?${new URLSearchParams({ baseRef: `origin/${session.base_branch}` })}`, {
        signal: this.ctx.clock.timeoutSignal(20_000),
      });
      const meta = (await res.json()) as { cards?: Array<{ title?: string }>; treeSha?: string | null; baseSha?: string | null };
      if (!res.ok || !Array.isArray(meta.cards)) return null;
      const contentKey = draftContentKey(meta);
      return {
        key: contentKey ? `${session.id}:${contentKey}` : null,
        contentKey,
        changes: meta.cards.length,
        pages: [...new Set(meta.cards.map((c) => c.title ?? '').filter(Boolean))],
      };
    } catch (err) {
      ignore(err, 'email: reading the draft for its card failed', { sessionId: session.id });
      return null;
    }
  }

  /**
   * The card for this answer, or null. Code decides from the draft itself: always after a change, and
   * whenever the draft differs from what the last card showed. The agent can only ask for one more.
   */
  private async cardFor(session: SessionRecord, outcome: TurnOutcome, canPublish: boolean): Promise<{ card: DraftCard; shownKey: string | null } | null> {
    if (outcome.status === 'failed') return null;
    const root = session.email_thread_root ?? session.id;
    const changed = outcome.status === 'ready';
    let state = await this.draftState(session);
    // Right after a turn the checkpoint may still be on its way
    for (let i = 0; i < 5 && changed && state?.changes && !state.key; i++) {
      await this.ctx.clock.sleep(this.turnPollMs);
      state = await this.draftState(session);
    }
    const holdsChanges = state ? state.changes > 0 : changed || Boolean(outcome.showDraft);
    if (!holdsChanges) {
      if (!outcome.showDraft) return null;
      // Nothing waiting here, but this conversation has something live to point at
      const live = this.ctx.db
        .prepared("SELECT id, title, merged_at FROM editor_sessions WHERE email_thread_root = ? AND status IN ('published', 'merged') ORDER BY created_at DESC LIMIT 1")
        .get(root) as { id: string; title: string; merged_at: string | null } | undefined;
      if (!live) return null;
      const since = live.merged_at ? new Intl.DateTimeFormat('en-US', { timeZone: this.timeZone(), weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(live.merged_at)) : null;
      return { card: { kind: 'live', title: live.title, detail: since ? `Published ${since}` : 'Published', link: this.link(live.id) }, shownKey: null };
    }
    const isNew = Boolean(state?.key) && state!.key !== this.store.getThread(root)?.shown_card;
    if (!changed && !isNew && !outcome.showDraft) return null;

    let picture: DraftCard['picture'] = null;
    if (state?.contentKey) {
      // Also the publish window's before/after pictures, so they are there when the link is opened. A
      // slow or failed capture never holds the email back for long: that window can take them itself.
      this.ctx.readySnapshots.start(session.id);
      await this.ctx.readySnapshots.waitFor(session.id, READY_PICTURES_WAIT_MS);
      try {
        const data = await this.ctx.readySnapshots.changePicture(session.id, state.contentKey);
        if (data) picture = { contentId: `change.${session.id.slice(0, 8)}@halley`, contentType: 'image/jpeg', data };
      } catch (err) {
        ignore(err, 'email: drawing the picture for the card failed', { sessionId: session.id });
      }
    }
    const pages = state?.pages ?? [];
    const more = pages.length - 2;
    const detail = pages.length ? `Changes: ${pages.slice(0, 2).join(', ')}${more > 0 ? ` and ${more} more` : ''}` : 'Changes ready to check';
    return { card: { kind: 'draft', title: session.title, detail, link: this.link(session.id, canPublish ? '&publish=1' : ''), canPublish, picture }, shownKey: state?.key ?? null };
  }

  /**
   * Halley's answer: one email to the first person, with a Cc for the others. As a reply to `replyTo`,
   * or without it (a watched list, a scheduled follow-up) in Halley's own conversation with them.
   */
  private async answer(
    session: SessionRecord,
    outcome: TurnOutcome,
    skipped: SkippedFile[],
    people: Recipient[],
    replyTo: ParsedMail | null,
    opts: { ownThread?: boolean; quote?: ParsedMail | null; listAddress?: string | null } = {},
  ): Promise<boolean> {
    const fresh = this.ctx.db.getSession(session.id) ?? session;
    const root = fresh.email_thread_root ?? fresh.id;
    // The button opens the publish window (allowed or not is checked again there)
    const canPublish = people.some((p) => {
      const u = p.userId ? this.ctx.db.getUserById(p.userId) : null;
      return u !== null && canPublishSession(fresh, u);
    });
    const shown = await this.cardFor(fresh, outcome, canPublish);
    const notes = [
      ...(opts.listAddress ? [`About a message to ${opts.listAddress}. Only you got this email, not the list.`] : []),
      ...skippedLines(skipped),
      ...(outcome.status === 'ready' ? await this.alsoOpen(fresh) : []).map((a) => `Also open: ${a}`),
    ];
    const words = outcome.status === 'failed' ? `${outcome.notDelivered ? "I couldn't start on this." : "I couldn't finish this."} ${outcome.summary}` : outcome.summary.trim() || (shown ? 'Here is the draft.' : 'Done.');
    const body = replyEmail({
      words,
      card: shown?.card,
      notes,
      link: !shown && (outcome.status === 'failed' || skipped.length) ? { label: 'Open the draft in Halley', url: this.link(fresh.id) } : null,
      quote: opts.quote ? this.quoteOf(opts.quote) : null,
    });
    // Never in the list's own conversation: a hasty "reply all" there would reach everyone
    const earlier = replyTo ? [] : this.store.listAnswers(root);
    const subject = replyTo ? replySubject(replyTo.subject) : earlier.length ? replySubject(earlier[0]!.subject) : `Website update: ${cleanSubject(fresh.title)}`;
    const [to, ...cc] = people;
    try {
      const sent = await this.mailer.send('status', to!, subject, { ...body, cc }, {
        rootSessionId: opts.ownThread === false ? null : root,
        sessionId: fresh.id,
        inReplyTo: replyTo ? replyTo.messageId : (earlier.at(-1)?.message_id ?? null),
        references: replyTo ? [...replyTo.references] : earlier.map((e) => e.message_id),
      });
      if (!sent) return false;
    } catch (err) {
      ignore(err, 'email: answering failed', { sessionId: fresh.id, to: to!.address });
      return false;
    }
    if (shown?.shownKey) this.store.setShownCard(root, shown.shownKey);
    return true;
  }

  // ------------------------------------------------------------------------------------------
  // Review chip (pending follow-ups)
  // ------------------------------------------------------------------------------------------

  /** Pending emails shown on the Review screen for a session (newest session of its thread only). */
  /**
   * Sessions with emails waiting for review that this person can review (owner, original owner,
   * staff editor, admin), published ones included: the dashboard lists them so nothing waits unseen.
   */
  listWaiting(viewer: UserDto): Array<{ sessionId: string; title: string; status: string; count: number; outsiders: number; latestAt: string }> {
    const rows = this.ctx.db
      .prepared(
        "SELECT root_session_id AS root, COUNT(*) AS n, SUM(CASE WHEN verdict = 'user' THEN 0 ELSE 1 END) AS outsiders, MAX(received_at) AS latest FROM inbound_emails WHERE status = 'pending_review' AND root_session_id IS NOT NULL GROUP BY root_session_id ORDER BY latest DESC",
      )
      .all() as Array<{ root: string; n: number; outsiders: number; latest: string }>;
    const out = [];
    for (const r of rows) {
      const newestId = this.store.newestSessionInThread(r.root);
      const session = newestId ? this.ctx.db.getSession(newestId) : null;
      if (!session || session.archived_at || !canSteerSession(session, viewer)) continue;
      out.push({ sessionId: session.id, title: session.title, status: session.status, count: r.n, outsiders: r.outsiders, latestAt: r.latest });
    }
    return out;
  }

  async listPending(session: SessionRecord): Promise<Array<Record<string, unknown>>> {
    const root = session.email_thread_root;
    if (!root || this.store.newestSessionInThread(root) !== session.id) return [];
    const rows = this.store.listPendingForThread(root);
    const out = [];
    for (const r of rows) {
      const mail = await this.readRaw(r);
      const badge = r.spoof ? 'failed_verification' : r.verdict === 'user' ? this.badgeFor(r.user_id) : r.authenticated ? 'outsider' : 'outsider_unverified';
      out.push({
        id: r.id,
        from: r.from_address,
        fromName: r.from_name,
        subject: r.subject,
        receivedAt: r.received_at,
        badge,
        defaultChecked: !r.spoof,
        text: mail ? splitForDisplay(mail).request : '',
        quoted: mail ? splitForDisplay(mail).quoted : '',
        attachments: mail ? mail.attachments.filter((a) => !(a.inline && a.data.length < 15_000)).map((a) => ({ filename: a.filename, size: a.data.length })) : [],
      });
    }
    return out;
  }

  private badgeFor(userId: string | null): string {
    const u = userId ? this.ctx.db.getUserById(userId) : null;
    if (!u) return 'outsider';
    return u.isStaffEditor || u.isAdmin ? 'staff' : 'editor';
  }

  /**
   * Adds the ticked pending emails to the session (one agent run) and dismisses the rest.
   * Adding to a published session starts a follow-up from the live site; the owner stays the same.
   */
  async reviewAndAdd(
    session: SessionRecord,
    reviewer: UserDto,
    input: { addIds: string[]; dismissIds: string[]; muteThread?: boolean },
  ): Promise<{ sessionId: string; added: number; dismissed: number }> {
    const root = session.email_thread_root;
    if (!root) throw new ReviewError('This draft did not start from email.', 400);
    if (this.store.newestSessionInThread(root) !== session.id) throw new ReviewError('A newer draft in this thread holds the pending emails.', 409);
    const pending = this.store.listPendingForThread(root);
    const byId = new Map(pending.map((r) => [r.id, r]));
    const add = input.addIds.map((i) => byId.get(i)).filter((r): r is InboundEmailRow => Boolean(r));
    const dismiss = input.dismissIds.map((i) => byId.get(i)).filter((r): r is InboundEmailRow => Boolean(r));
    if (input.muteThread) {
      this.store.setThreadMuted(root, true);
      for (const r of pending) if (r.verdict !== 'user' && !add.includes(r) && !dismiss.includes(r)) dismiss.push(r);
    }
    const nowIso = new Date(this.ctx.clock.now()).toISOString();
    for (const r of dismiss) {
      this.store.updateInbound(r.id, { status: 'dismissed', reviewed_by: reviewer.id, reviewed_at: nowIso });
      await this.purgeContent(r.id);
    }
    if (add.length === 0) {
      this.ctx.broadcastToSession(session.id, { type: 'session_meta_updated' });
      return { sessionId: session.id, added: 0, dismissed: dismiss.length };
    }
    const target = await this.addToSession(session, root, reviewer, add);
    this.ctx.broadcastToSession(session.id, { type: 'session_meta_updated' });
    return { sessionId: target.id, added: add.length, dismissed: dismiss.length };
  }

  /**
   * Runs the agent on pending emails of a thread (one turn). A published session gets a follow-up from
   * the live site; the owner stays the same. No status email: the person is in the web app.
   */
  private async addToSession(session: SessionRecord, root: string, actor: UserDto, add: InboundEmailRow[]): Promise<SessionRecord> {
    const nowIso = new Date(this.ctx.clock.now()).toISOString();
    let target = session;
    if (session.status === 'published' || session.status === 'merged' || isExpiredDraft(session)) {
      const owner = this.ctx.db.getUserById(session.owner_user_id) ?? actor;
      target = await duplicateSessionForUser(this.ctx, session, owner, { title: `Follow-up: ${cleanSubject(session.title)}`, waitForHandoff: true });
      this.ctx.db.updateSession(target.id, {
        email_thread_root: root,
        requested_by_email: actor.email,
        original_owner_user_id: session.original_owner_user_id ?? null,
      });
      target = this.ctx.db.getSession(target.id)!;
    }
    const items: Array<{ mail: ParsedMail; ref: string; forwardedBy?: string | null; unverified?: boolean; inboundId?: string }> = [];
    for (const r of add) {
      this.store.updateInbound(r.id, { status: 'added', session_id: target.id, reviewed_by: actor.id, reviewed_at: nowIso });
      const mail = await this.readRaw(r);
      if (!mail) continue;
      const fromUser = r.verdict === 'user';
      items.push({ mail, ref: r.id.slice(-12), inboundId: r.id, forwardedBy: fromUser ? null : `${actor.name} <${actor.email}>`, unverified: !r.authenticated || r.spoof === 1 });
    }
    this.store.touchThread(root);
    const marker = `${add[0]!.id.slice(-8)}r${add.length}`;
    const tagged = items.map((it, i) => (i === 0 ? { ...it, ref: marker } : it));
    const runOn = target;
    this.track(
      (async () => {
        await this.runTurn(runOn, tagged, marker, { approvedBy: this.personWithRole(actor) });
      })(),
    );
    return target;
  }

  // ------------------------------------------------------------------------------------------
  // Held list (unknown senders / spoofs / over-limit / failures)
  // ------------------------------------------------------------------------------------------

  async listHeld(): Promise<Array<Record<string, unknown>>> {
    const rows = this.store.listHeld(null);
    const out = [];
    for (const r of rows) {
      const mail = await this.readRaw(r);
      out.push({
        id: r.id,
        from: r.from_address,
        fromName: r.from_name,
        subject: r.subject,
        receivedAt: r.received_at,
        why: explainHeld(r),
        spoof: r.spoof === 1,
        authenticated: r.authenticated === 1,
        verdict: r.verdict,
        text: mail ? splitForDisplay(mail).request : '',
        quoted: mail ? splitForDisplay(mail).quoted : '',
        attachments: mail ? mail.attachments.map((a) => ({ filename: a.filename, size: a.data.length })) : [],
        hasHtml: Boolean(mail?.html),
        canSuggestAlias: r.authenticated === 1 && r.spoof === 0 && r.verdict === 'unknown',
      });
    }
    return out;
  }

  async heldHtml(id: string): Promise<string | null> {
    const row = this.store.getInbound(id);
    if (!row) return null;
    const mail = await this.readRaw(row);
    return mail?.html || null;
  }

  async claimHeld(id: string, claimer: UserDto, opts: HeldClaimOpts = {}): Promise<SessionRecord> {
    const row = this.store.getInbound(id);
    if (!row || row.status !== 'held') throw new ReviewError('This email is no longer held', 409);
    const ownerId = row.spoof ? claimer.id : (opts.forUserId ?? claimer.id);
    const owner = this.ctx.db.getUserById(ownerId);
    if (!owner) throw new ReviewError('Unknown user', 400);
    const mail = await this.readRaw(row);
    if (!mail) throw new ReviewError('The email content has been deleted', 410);
    if (opts.suggestAlias) {
      if (row.spoof || !row.authenticated || row.verdict !== 'unknown') throw new ReviewError('Addresses can only be suggested from verified mail', 400);
      this.store.proposeAlias(owner.id, row.from_address, claimer.id);
    }
    const session = await createSessionForUser(this.ctx, owner, cleanSubject(row.subject));
    const fromUser = row.verdict === 'user' && row.user_id === owner.id;
    this.ctx.db.updateSession(session.id, {
      requested_by_email: row.spoof ? `unverified: ${row.claimed_address ?? row.from_address}` : row.from_address,
      inbound_email_id: id,
      email_thread_root: session.id,
    });
    this.store.updateInbound(id, { status: 'claimed', session_id: session.id, root_session_id: session.id, reviewed_by: claimer.id, reviewed_at: new Date(this.ctx.clock.now()).toISOString() });
    this.store.touchThread(session.id);
    const fresh = this.ctx.db.getSession(session.id)!;
    const marker = `${id.slice(-8)}c`;
    this.track(
      (async () => {
        // No status email: the claimer started this from the web app and sees the result in the chat
        await this.runTurn(
          fresh,
          [{ mail, ref: marker, inboundId: id, forwardedBy: fromUser ? null : `${claimer.name} <${claimer.email}>`, unverified: row.spoof === 1 || row.authenticated === 0 }],
          marker,
          { approvedBy: this.personWithRole(claimer) },
        );
      })(),
    );
    return fresh;
  }

  async dismissHeld(id: string, by: UserDto): Promise<void> {
    const row = this.store.getInbound(id);
    if (!row || row.status !== 'held') throw new ReviewError('This email is no longer held', 409);
    this.store.updateInbound(id, { status: 'dismissed', reviewed_by: by.id, reviewed_at: new Date(this.ctx.clock.now()).toISOString() });
    await this.purgeContent(id);
  }

  // ------------------------------------------------------------------------------------------
  // Notifications, digests, retention, subscriptions
  // ------------------------------------------------------------------------------------------

  // --- scheduled follow-ups (e.g. "take the snow-day banner down on Thursday") ---------------
  listFollowUps(sessionId: string): Array<{ id: string; runAt: string; instruction: string; status: string; resultSessionId: string | null; createdBy: string | null }> {
    const rows = this.ctx.db
      .prepared('SELECT * FROM scheduled_followups WHERE session_id = ? ORDER BY run_at')
      .all(sessionId) as Array<{ id: string; run_at: string; instruction: string; status: string; result_session_id: string | null; created_by: string }>;
    return rows.map((r) => ({ id: r.id, runAt: r.run_at, instruction: r.instruction, status: r.status, resultSessionId: r.result_session_id, createdBy: this.ctx.db.getUserById(r.created_by)?.name ?? null }));
  }

  scheduleFollowUp(session: SessionRecord, user: UserDto, runAtIso: string, instruction: string): string {
    const runAt = new Date(runAtIso);
    if (Number.isNaN(runAt.getTime())) throw new ReviewError('Choose a valid date', 400);
    if (runAt.getTime() < this.ctx.clock.now() - 60_000) throw new ReviewError('Choose a time in the future', 400);
    const id = this.ctx.randomUUID();
    this.ctx.db
      .prepared('INSERT INTO scheduled_followups (id, session_id, run_at, instruction, created_by, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, session.id, runAt.toISOString(), instruction.trim().slice(0, 2000), user.id, 'scheduled', new Date(this.ctx.clock.now()).toISOString());
    return id;
  }

  cancelFollowUp(id: string): boolean {
    const res = this.ctx.db.prepared("UPDATE scheduled_followups SET status = 'cancelled' WHERE id = ? AND status = 'scheduled'").run(id);
    return Number(res.changes) > 0;
  }

  followUpSessionId(id: string): string | null {
    const row = this.ctx.db.prepared('SELECT session_id FROM scheduled_followups WHERE id = ?').get(id) as { session_id: string } | undefined;
    return row?.session_id ?? null;
  }

  /** Runs due follow-ups: a draft from the live site (or the open draft) with the instruction. */
  async runDueFollowUps(): Promise<void> {
    const due = this.ctx.db
      .prepared("SELECT * FROM scheduled_followups WHERE status = 'scheduled' AND run_at <= ? ORDER BY run_at LIMIT 10")
      .all(new Date(this.ctx.clock.now()).toISOString()) as Array<{ id: string; session_id: string; instruction: string; created_by: string; run_at: string }>;
    for (const f of due) {
      this.ctx.db.prepared("UPDATE scheduled_followups SET status = 'running' WHERE id = ?").run(f.id);
      const src = this.ctx.db.getSession(f.session_id);
      const by = this.ctx.db.getUserById(f.created_by);
      if (!src || !by) {
        this.ctx.db.prepared("UPDATE scheduled_followups SET status = 'failed', error = ? WHERE id = ?").run('The draft or the person who scheduled it no longer exists', f.id);
        continue;
      }
      try {
        let target = src;
        if (src.status === 'published' || src.status === 'merged' || isExpiredDraft(src)) {
          const owner = this.ctx.db.getUserById(src.owner_user_id) ?? by;
          target = await duplicateSessionForUser(this.ctx, src, owner, { title: `Follow-up: ${cleanSubject(src.title)}`, waitForHandoff: true });
          this.ctx.db.updateSession(target.id, { requested_by_email: by.email, email_thread_root: src.email_thread_root ?? null });
          target = this.ctx.db.getSession(target.id)!;
        }
        this.ctx.db.prepared("UPDATE scheduled_followups SET result_session_id = ? WHERE id = ?").run(target.id, f.id);
        // So a reply to Halley's email about it joins this draft
        if (!target.email_thread_root) {
          this.ctx.db.updateSession(target.id, { email_thread_root: target.id });
          target = this.ctx.db.getSession(target.id)!;
        }
        const marker = `f${f.id.slice(0, 8)}`;
        this.track(
          (async () => {
            let outcome: TurnOutcome;
            try {
              const ep = await this.ctx.driver.ensureRunning(target);
              outcome = await submitAndWait({ runnerFetch: this.ctx.runnerFetch, clock: this.ctx.clock }, ep.runnerUrl, {
                text: `[Scheduled ref=${marker}] Scheduled by ${by.name} for ${f.run_at.slice(0, 16).replace('T', ' ')} UTC on "${src.title}":\n${f.instruction}`,
                attachments: [],
                marker,
                pollMs: this.turnPollMs,
              });
            } catch (err) {
              ignore(err, 'email: scheduled follow-up turn failed', { id: f.id, sessionId: target.id });
              outcome = { status: 'failed', summary: "The draft couldn't start right now." };
            }
            this.ctx.db.prepared('UPDATE scheduled_followups SET status = ? WHERE id = ?').run(outcome.status === 'failed' ? 'failed' : 'done', f.id);
            if (this.driver() && this.settings().mode === 'on') {
              const owner = this.ctx.db.getUserById(target.owner_user_id);
              const people: Recipient[] = [{ address: by.email, name: by.name, userId: by.id }];
              if (owner && owner.id !== by.id) people.push({ address: owner.email, name: owner.name, userId: owner.id });
              await this.answer(target, outcome, [], people, null);
            }
            this.ctx.broadcastToSession(src.id, { type: 'session_meta_updated' });
          })(),
        );
      } catch (err) {
        ignore(err, 'scheduled follow-up failed', { id: f.id });
        this.ctx.db.prepared("UPDATE scheduled_followups SET status = 'failed', error = ? WHERE id = ?").run(err instanceof Error ? err.message : String(err), f.id);
      }
    }
  }

  async housekeeping(): Promise<void> {
    this.lastHousekeepingAt = this.ctx.clock.now();
    await this.ctx.readySnapshots.sweep(READY_SNAPSHOT_MAX_AGE_MS).catch((err) => ignore(err, 'email: sweeping ready pictures failed'));
    await this.runDueFollowUps().catch((err) => ignore(err, 'email: scheduled follow-ups failed'));
    const driver = await orDefault(this.ensureDriver(), null, 'email: building driver failed');
    const s = this.settings();
    if (s.mode === 'on' && driver) {
      await this.maintainSubscription(driver).catch((err) => {
        this.webhookError = (err as Error).message;
        ignore(err, 'email: subscription maintenance failed');
      });
      await this.scanNowLive().catch((err) => ignore(err, 'email: now-live scan failed'));
      await this.dailyJobs(driver).catch((err) => ignore(err, 'email: daily jobs failed'));
    }
    if (driver) await this.retention(driver).catch((err) => ignore(err, 'email: retention failed'));
    this.store.pruneEvents(new Date(this.ctx.clock.now() - 30 * 86_400_000).toISOString());
    // A self-test that never came back is worth an event of its own
    const pendingTest = this.store.getJson<{ nonce: string; sentAt: number }>('email_selftest_pending', { nonce: '', sentAt: 0 });
    if (pendingTest.nonce && this.ctx.clock.now() - pendingTest.sentAt > 10 * 60_000) {
      this.store.setSetting('email_selftest_pending', null);
      const detail = 'Sent, but it did not arrive within 10 minutes. Check Junk/quarantine in Microsoft 365 and the mailbox-check errors below.';
      this.store.setJson('email_selftest_result', { ok: false, detail, at: new Date(this.ctx.clock.now()).toISOString() });
      this.recordEvent('selftest', 'error', 'Self-test did not arrive within 10 minutes', { sentAt: new Date(pendingTest.sentAt).toISOString(), junkCount: this.lastJunkCount });
    }
  }

  private async scanNowLive(): Promise<void> {
    const since = this.store.getSetting('email_live_scan_at') ?? new Date(this.ctx.clock.now() - 86_400_000).toISOString();
    const rows = this.ctx.db
      .prepared(
        "SELECT id FROM editor_sessions WHERE status IN ('merged','published') AND merged_at IS NOT NULL AND merged_at > ? AND (requested_by_email IS NOT NULL OR email_thread_root IS NOT NULL)",
      )
      .all(since) as Array<{ id: string }>;
    this.store.setSetting('email_live_scan_at', new Date(this.ctx.clock.now()).toISOString());
    for (const { id } of rows) await this.sendNowLive(id);
  }

  /** "Live now — published by X" to the requester and owner when someone else published. */
  async sendNowLive(sessionId: string): Promise<void> {
    const s = this.ctx.db.getSession(sessionId);
    if (!s) return;
    const publisher = s.published_by_user_id ? this.ctx.db.getUserById(s.published_by_user_id) : null;
    const targets = new Map<string, Recipient>();
    const owner = this.ctx.db.getUserById(s.owner_user_id);
    if (owner) targets.set(owner.id, { address: owner.email, name: owner.name, userId: owner.id });
    if (s.requested_by_email && !s.requested_by_email.startsWith('unverified:')) {
      const m = this.store.findUserByAddress(s.requested_by_email);
      const u = m ? this.ctx.db.getUserById(m.userId) : null;
      if (u) targets.set(u.id, { address: s.requested_by_email, name: u.name, userId: u.id });
    }
    for (const [uid, r] of targets) {
      if (publisher && uid === publisher.id) continue;
      if (this.store.lastNotified(uid, `live:${sessionId}`)) continue;
      this.store.markNotified(uid, `live:${sessionId}`);
      await this.mailer
        .send(
          'live',
          r,
          `[Halley: Live] ${s.title}`,
          `"${s.title}" is now live on the website${publisher ? `, published by ${publisher.name}` : ''}.\n\nView or undo it in Halley: ${this.link(s.id)}`,
          { rootSessionId: s.email_thread_root ?? null, sessionId: s.id },
        )
        .catch((err) => ignore(err, 'email: now-live notice failed'));
    }
  }

  private async dailyJobs(driver: MailDriver): Promise<void> {
    const s = this.settings();
    const now = new Date(this.ctx.clock.now());
    const { date: today, hour } = zonedClock(now.getTime(), s.timeZone);
    if (hour < s.digestHour || this.store.getSetting('email_digest_date') === today) return;
    this.store.setSetting('email_digest_date', today);

    // Daily canary check (only when a canary mailbox is configured)
    if (s.canaryMailbox && driver.kind === 'graph') {
      const res = await driver.checkCanary(s.canaryMailbox).catch((err: Error) => ({ ok: false, detail: err.message }));
      this.store.setJson('email_canary', { ...res, checkedAt: now.toISOString() });
      this.recordEvent('check', res.ok ? 'info' : 'error', `Daily scope check: ${res.detail}`, { canaryMailbox: s.canaryMailbox });
    }

    // Daily digest, only when something is new: held mail that arrived since the person's last digest,
    // email-started drafts that went stale (each listed once, to its owner), and changed admin warnings.
    const status = await this.status();
    const staff = this.ctx.db.listUsers().filter((u) => u.isStaffEditor || u.isAdmin);
    const held = this.store.listHeld(null);
    const stale = this.ctx.db
      .prepared(
        "SELECT id, title, owner_user_id FROM editor_sessions WHERE requested_by_email IS NOT NULL AND status NOT IN ('published','merged') AND archived_at IS NULL AND last_active_at < ?",
      )
      .all(new Date(now.getTime() - 86_400_000).toISOString()) as Array<{ id: string; title: string; owner_user_id: string }>;
    const warningsKey = status.warnings.join('\n');
    const recipients = new Map(staff.map((u) => [u.id, u]));
    for (const st of stale) {
      const owner = this.ctx.db.getUserById(st.owner_user_id);
      if (owner) recipients.set(owner.id, owner);
    }
    for (const u of recipients.values()) {
      const lines: string[] = [];
      const staffish = u.isStaffEditor || u.isAdmin;
      const lastDigest = this.store.lastNotified(u.id, 'digest') ?? '';
      if (staffish && held.some((h) => h.created_at > lastDigest)) {
        lines.push(`${held.length} email${held.length === 1 ? '' : 's'} waiting on the held list:`);
        for (const h of held.slice(0, 15)) lines.push(`- ${h.from_name || h.from_address}: "${h.subject}" (${h.held_reason ?? 'held'})`);
        // Only admins can open the email screen; staff editors have the held mail on their dashboard
        lines.push(`Review: ${this.ctx.config.publicUrl}/${u.isAdmin ? '?view=admin&section=email' : ''}`, '');
      }
      const mineStale = stale.filter((st) => st.owner_user_id === u.id && !this.store.lastNotified(u.id, `stale:${st.id}`)).slice(0, 20);
      if (mineStale.length) {
        lines.push('Your unpublished email drafts (more than a day old):');
        for (const st of mineStale) lines.push(`- ${st.title}: ${this.link(st.id)}`);
        lines.push('');
      }
      const warningsChanged = u.isAdmin && status.warnings.length > 0 && this.store.getSetting(`email_digest_warnings_${u.id}`) !== warningsKey;
      if (warningsChanged) {
        lines.push('For admins:');
        for (const w of status.warnings) lines.push(`- ${w}`);
        lines.push('');
      }
      if (!lines.length) continue;
      this.store.markNotified(u.id, 'digest');
      for (const st of mineStale) this.store.markNotified(u.id, `stale:${st.id}`);
      if (warningsChanged) this.store.setSetting(`email_digest_warnings_${u.id}`, warningsKey);
      await this.mailer
        .send('digest', { address: u.email, name: u.name, userId: u.id }, `[Halley: Digest] ${today}`, lines.join('\n'), { rootSessionId: null, sessionId: null })
        .catch((err) => ignore(err, 'email: digest failed'));
    }

    // Certificate reminders at 30 and 7 days (also shown as banner + doctor warning)
    const cert = status.cert.active;
    if (cert) {
      const sent = this.store.getJson<{ d30?: boolean; d7?: boolean }>('email_cert_reminders', {});
      const due = cert.daysLeft <= 7 && !sent.d7 ? 'd7' : cert.daysLeft <= 30 && !sent.d30 ? 'd30' : null;
      if (due) {
        this.store.setJson('email_cert_reminders', { ...sent, [due]: true });
        const subject =
          cert.daysLeft < 0
            ? '[Halley: Action needed] Email certificate has expired'
            : cert.daysLeft === 0
              ? '[Halley: Action needed] Email certificate expires today'
              : `[Halley: Action needed] Email certificate expires in ${cert.daysLeft} ${cert.daysLeft === 1 ? 'day' : 'days'}`;
        const body =
          cert.daysLeft < 0
            ? `Halley's Microsoft 365 certificate expired on ${cert.notAfter.slice(0, 10)}. Email requests are paused (mail will wait in the mailbox until you renew it).\n\nRenew it here (about 10 minutes): ${this.ctx.config.publicUrl}/?view=admin&section=email&part=renew`
            : `Halley's Microsoft 365 certificate expires on ${cert.notAfter.slice(0, 10)}. When it does, email requests stop (mail will wait in the mailbox).\n\nRenew it here (about 10 minutes): ${this.ctx.config.publicUrl}/?view=admin&section=email&part=renew`;
        for (const a of status.alertRecipients) {
          await this.mailer
            .send('cert', { address: a.email, name: a.name, userId: a.id }, subject, body, { rootSessionId: null, sessionId: null })
            .catch((err) => ignore(err, 'email: cert reminder failed'));
        }
      }
    }

    // Org monthly budget alert at 80% (once per month)
    if (s.orgMonthlyBudgetUsd > 0) {
      const month = now.toISOString().slice(0, 7); // spend is kept by UTC day
      const spent = this.monthSpend(month);
      const flag = `email_budget_alert_${month}`;
      if (spent >= 0.8 * s.orgMonthlyBudgetUsd && !this.store.getSetting(flag)) {
        this.store.setSetting(flag, '1');
        for (const a of status.alertRecipients) {
          await this.mailer
            .send('alert', { address: a.email, name: a.name, userId: a.id }, `[Halley: Budget] ${Math.round((100 * spent) / s.orgMonthlyBudgetUsd)}% of this month's AI budget used`,
              `Halley has used $${spent.toFixed(2)} of the $${s.orgMonthlyBudgetUsd.toFixed(2)} monthly budget for ${month}.`, { rootSessionId: null, sessionId: null })
            .catch((err) => ignore(err, 'email: budget alert failed'));
        }
      }
    }
  }

  monthSpend(month: string): number {
    const row = this.ctx.db.prepared('SELECT COALESCE(SUM(cost_usd), 0) AS c FROM daily_spend WHERE utc_date LIKE ?').get(`${month}%`) as { c: number };
    return row.c;
  }

  /** Deletes a message's content everywhere (raw copy on the NAS and the mailbox copy). */
  async purgeContent(id: string): Promise<void> {
    const row = this.store.getInbound(id);
    if (!row || row.content_purged_at) return;
    await fs.rm(this.rawPath(id), { force: true });
    const driver = this.driver();
    if (driver && row.moved && row.status !== 'left_in_junk') {
      await driver.permanentDelete(id).catch((err) => ignore(err, 'email: deleting mailbox copy failed', { id }));
    }
    this.store.updateInbound(id, { content_purged_at: new Date(this.ctx.clock.now()).toISOString(), subject: '', quoted_from: null });
  }

  private async retention(driver: MailDriver): Promise<void> {
    const now = this.ctx.clock.now();
    const staffCutoff = new Date(now - STAFF_RETENTION_MS).toISOString();
    const outsiderCutoff = new Date(now - OUTSIDER_RETENTION_MS).toISOString();
    // Unreviewed pending emails and unclaimed held mail: dismissed after 30 days
    for (const r of this.store.listInbound({ status: ['pending_review', 'held'], limit: 500 })) {
      if (r.received_at < outsiderCutoff) {
        this.store.updateInbound(r.id, { status: 'dismissed' });
        this.store.appendTrace(r.id, 'dismissed after 30 days without review');
        await this.purgeContent(r.id);
      }
    }
    const old = this.ctx.db
      .prepared('SELECT id FROM inbound_emails WHERE content_purged_at IS NULL AND received_at < ? LIMIT 500')
      .all(staffCutoff) as Array<{ id: string }>;
    for (const { id } of old) await this.purgeContent(id);
    for (const o of this.store.listOutboundToPurge(staffCutoff)) {
      await driver.deleteSentCopy(o.message_id).catch((err) => ignore(err, 'email: deleting sent copy failed'));
      this.store.markOutboundPurged(o.message_id);
    }
    this.ctx.db.prepared("DELETE FROM inbound_emails WHERE status = 'left_in_junk' AND received_at < ?").run(outsiderCutoff);
  }

  /** Admin "Delete now": the same purge as retention, immediately. */
  async deleteNow(id: string): Promise<void> {
    const row = this.store.getInbound(id);
    if (!row) return;
    if (row.status === 'held' || row.status === 'pending_review') this.store.updateInbound(id, { status: 'dismissed' });
    await this.purgeContent(id);
  }

  // --- webhook / subscription ----------------------------------------------------------------
  webhookUrl(): string {
    return `${this.ctx.config.publicUrl}/api/email/notifications`;
  }

  private webhookHealthy(): boolean {
    const sub = this.store.getJson<{ id: string; expiresAt: string; clientState: string }>(SUB_KEY, { id: '', expiresAt: '', clientState: '' });
    return Boolean(this.settings().webhookEnabled && sub.id && Date.parse(sub.expiresAt) > this.ctx.clock.now());
  }

  private async maintainSubscription(driver: MailDriver): Promise<void> {
    const s = this.settings();
    const sub = this.store.getJson<{ id: string; expiresAt: string; clientState: string }>(SUB_KEY, { id: '', expiresAt: '', clientState: '' });
    if (!s.webhookEnabled || !/^https:\/\//.test(this.ctx.config.publicUrl)) {
      if (sub.id) await this.dropSubscription();
      if (s.webhookEnabled) {
        const msg = 'Push notifications need HALLEY_PUBLIC_URL to be an https:// address reachable from the internet. Polling is used instead.';
        if (this.webhookError !== msg) this.recordEvent('subscription', 'warn', msg, { publicUrl: this.ctx.config.publicUrl });
        this.webhookError = msg;
      }
      return;
    }
    const target = new Date(this.ctx.clock.now() + 2.5 * 86_400_000);
    if (sub.id && Date.parse(sub.expiresAt) - this.ctx.clock.now() > 36 * 3_600_000) return;
    if (sub.id) {
      try {
        const renewed = await driver.renewSubscription(sub.id, target);
        this.store.setJson(SUB_KEY, { ...sub, expiresAt: renewed.expiresAt });
        this.webhookError = null;
        this.recordEvent('subscription', 'info', 'Renewed the push subscription', { id: sub.id, expiresAt: renewed.expiresAt });
        return;
      } catch (err) {
        this.recordEvent('subscription', 'warn', `Renewing the push subscription failed; creating a new one: ${(err as Error).message}`, { id: sub.id, ...errorDetail(err) });
      }
    }
    const clientState = crypto.randomBytes(24).toString('base64url');
    let created: { id: string; expiresAt: string };
    try {
      created = await driver.createSubscription(this.webhookUrl(), clientState, target);
    } catch (err) {
      // Graph calls the notification URL before answering; a failure here usually means it could not reach Halley
      this.recordEvent('subscription', 'error', `Creating the push subscription failed: ${(err as Error).message}`, {
        notificationUrl: this.webhookUrl(),
        hint: `Microsoft must reach this URL from the internet over HTTPS within 10 seconds. Open ${this.webhookUrl()} on a phone using mobile data (not the church Wi-Fi): it should say the endpoint is reachable. If not, check the reverse proxy, check the certificate, and make sure /api/email/notifications is not behind sign-in.`,
        lastValidationAt: this.store.getSetting('email_last_validation_at'),
        ...errorDetail(err),
      });
      throw err;
    }
    this.store.setJson(SUB_KEY, { id: created.id, expiresAt: created.expiresAt, clientState });
    this.webhookError = null;
    this.recordEvent('subscription', 'info', 'Created the push subscription', { id: created.id, expiresAt: created.expiresAt, notificationUrl: this.webhookUrl() });
  }

  private async dropSubscription(): Promise<void> {
    const sub = this.store.getJson<{ id: string; expiresAt: string; clientState: string }>(SUB_KEY, { id: '', expiresAt: '', clientState: '' });
    if (!sub.id) return;
    const driver = this.driver();
    if (driver) await driver.deleteSubscription(sub.id).catch((err) => ignore(err, 'email: deleting subscription failed'));
    this.store.setSetting(SUB_KEY, null);
    this.recordEvent('subscription', 'info', 'Removed the push subscription', { id: sub.id });
  }

  /**
   * Handles a Graph change/lifecycle notification. The payload is only a wake-up call: its
   * clientState must match, and mail is always re-read from the mailbox and classified.
   */
  handleNotification(body: unknown): { accepted: number } {
    const sub = this.store.getJson<{ id: string; expiresAt: string; clientState: string }>(SUB_KEY, { id: '', expiresAt: '', clientState: '' });
    const values = (body as { value?: Array<{ clientState?: string; subscriptionId?: string; lifecycleEvent?: string }> })?.value;
    if (!Array.isArray(values) || !sub.clientState) {
      this.noteNotification('warn', `Ignored a notification: ${!Array.isArray(values) ? 'no value array in the body' : 'Halley has no active subscription'}`, { count: Array.isArray(values) ? values.length : 0 });
      return { accepted: 0 };
    }
    let accepted = 0;
    const rejected: Record<string, number> = {};
    const lifecycle: string[] = [];
    for (const v of values.slice(0, 100)) {
      const why = !v.clientState || !safeEq(v.clientState, sub.clientState) ? 'clientState does not match' : v.subscriptionId !== sub.id ? `unknown subscription ${String(v.subscriptionId).slice(0, 60)}` : null;
      if (why) {
        rejected[why] = (rejected[why] ?? 0) + 1;
        continue;
      }
      accepted++;
      if (v.lifecycleEvent) lifecycle.push(v.lifecycleEvent);
      if (v.lifecycleEvent === 'subscriptionRemoved' || v.lifecycleEvent === 'reauthorizationRequired') {
        this.store.setJson(SUB_KEY, { ...sub, expiresAt: new Date(0).toISOString() });
        this.lastHousekeepingAt = 0;
      }
    }
    if (Object.keys(rejected).length) {
      const n = values.length - accepted;
      this.noteNotification('warn', `Rejected ${n} ${n === 1 ? 'notification' : 'notifications'}`, { rejected, accepted });
    }
    if (lifecycle.length) this.recordEvent('webhook', 'warn', `Lifecycle notification: ${lifecycle.join(', ')}`, { subscriptionId: sub.id });
    if (accepted > 0) {
      this.store.setSetting('email_last_notification_at', new Date(this.ctx.clock.now()).toISOString());
      this.requestPoll();
    }
    return { accepted };
  }

  /** Rejected notifications: recorded at most once a minute so a flood cannot fill the log. */
  private lastNotificationNoteAt = 0;
  private noteNotification(level: EmailEventLevel, summary: string, detail: Record<string, unknown>): void {
    const now = this.ctx.clock.now();
    if (now - this.lastNotificationNoteAt < 60_000) return;
    this.lastNotificationNoteAt = now;
    this.recordEvent('webhook', level, summary, detail);
  }

  /** Graph's validation handshake reached Halley (the route answers it). */
  noteValidation(): void {
    this.store.setSetting('email_last_validation_at', new Date(this.ctx.clock.now()).toISOString());
    this.recordEvent('webhook', 'info', 'Microsoft validated the notification URL (handshake reached Halley)', { url: this.webhookUrl() });
  }

  // --- setup report / diagnostics bundle -----------------------------------------------------
  /** Stores an uploaded setup-mail.ps1 report and cross-checks it against Halley's settings. */
  async importSetupReport(input: unknown): Promise<{ report: SetupReport; checks: SetupCheck[] }> {
    const report = parseSetupReport(input);
    // First-time setup: take the two IDs from the report. IDs already in use are never replaced here
    const s = this.settings();
    const { tenantId, appId } = report;
    if (!s.tenantId && !s.clientId && tenantId && appId && GUID_RE.test(tenantId) && GUID_RE.test(appId)) this.updateSettings({ tenantId, clientId: appId });
    this.store.setJson('email_setup_report', { report, importedAt: new Date(this.ctx.clock.now()).toISOString() });
    const checks = await this.setupChecks(report);
    const fails = checks.filter((c) => c.level === 'fail');
    this.recordEvent('setup', fails.length ? 'error' : 'info', `Imported a setup report (${report.outcome ?? 'unknown outcome'}, ${fails.length} ${fails.length === 1 ? 'problem' : 'problems'})`, {
      scriptVersion: report.scriptVersion,
      finishedAt: report.finishedAt,
      problems: fails.map((f) => `${f.label}: ${f.detail}`),
    });
    return { report, checks };
  }

  async setupChecks(report: SetupReport): Promise<SetupCheck[]> {
    return analyzeSetupReport(report, { settings: this.settings(), cert: await this.certInfo(), now: this.ctx.clock.now() });
  }

  async lastSetupReport(): Promise<{ report: SetupReport; importedAt: string; checks: SetupCheck[] } | null> {
    const stored = this.store.getJson<{ report: SetupReport; importedAt: string } | null>('email_setup_report', null);
    if (!stored?.report) return null;
    return { ...stored, checks: await this.setupChecks(stored.report) };
  }

  /**
   * Everything needed to debug email from outside the NAS, in one JSON file: configuration, health,
   * recent events and Graph calls (with Microsoft request ids), and the processing trail of recent
   * messages. No message bodies, attachments, keys or tokens.
   */
  async diagnostics(): Promise<Record<string, unknown>> {
    const inbound = this.store.listInbound({ limit: 100 }).map((r) => ({
      id: r.id,
      folder: r.folder,
      receivedAt: r.received_at,
      from: r.from_address,
      subject: r.subject,
      internetMessageId: r.internet_message_id,
      status: r.status,
      verdict: r.verdict,
      authenticated: Boolean(r.authenticated),
      spoof: Boolean(r.spoof),
      heldReason: r.held_reason,
      sessionId: r.session_id,
      rootSessionId: r.root_session_id,
      attempts: r.attempts,
      lastError: r.last_error,
      trace: r.trace,
      contentPurged: Boolean(r.content_purged_at),
    }));
    const outbound = this.ctx.db
      .prepared('SELECT message_id, kind, to_address, subject, sent_at, session_id, root_session_id FROM outbound_emails ORDER BY sent_at DESC LIMIT 100')
      .all();
    const counts = this.ctx.db.prepared('SELECT status, COUNT(*) AS n FROM inbound_emails GROUP BY status').all();
    const setup = await this.lastSetupReport();
    return {
      format: 'halley-email-diagnostics',
      version: 1,
      generatedAt: new Date(this.ctx.clock.now()).toISOString(),
      halley: { buildSha: (process.env.HALLEY_BUILD_SHA || '').trim() || null, publicUrl: this.ctx.config.publicUrl, node: process.version, platform: `${process.platform} ${process.arch}`, uptimeSeconds: Math.round(process.uptime()) },
      status: await this.status(),
      inboundCounts: counts,
      setupReport: setup,
      events: this.store.listEvents({ limit: 1000 }),
      graphCalls: [...this.graphCalls].reverse(),
      inbound,
      outbound,
    };
  }

  // --- status / checks ----------------------------------------------------------------------
  async status(): Promise<EmailStatus> {
    const s = this.settings();
    const cert = await this.certInfo();
    const driver = await orDefault(this.ensureDriver(), null, 'email: building driver failed');
    const users = this.ctx.db.listUsers();
    const admins = users.filter((u) => u.isAdmin);
    const staff = users.filter((u) => u.isStaffEditor || u.isAdmin);
    const oldest = this.store.oldestUnprocessed();
    const oldestMin = oldest ? Math.floor((this.ctx.clock.now() - Date.parse(oldest.received_at)) / 60_000) : null;
    const sub = this.store.getJson<{ id: string; expiresAt: string; clientState: string }>(SUB_KEY, { id: '', expiresAt: '', clientState: '' });
    const issues: EmailIssue[] = [];
    const problem = (kind: EmailIssue['kind'], text: string) => issues.push({ kind, severity: 'problem', text });
    const advice = (kind: EmailIssue['kind'], text: string) => issues.push({ kind, severity: 'advice', text });
    if (s.mode !== 'off') {
      if (!driver) problem('not_connected', 'Email requests are on but not connected: finish the setup in Admin → Email requests.');
      if (cert.active && cert.active.daysLeft <= 30) {
        problem(
          'certificate',
          cert.active.daysLeft < 0
            ? 'The Microsoft 365 certificate has expired. Mail will wait in the mailbox until you renew it.'
            : cert.active.daysLeft === 0
              ? 'The Microsoft 365 certificate expires today. After that, mail will wait in the mailbox until you renew it.'
              : `The Microsoft 365 certificate expires in ${cert.active.daysLeft} ${cert.active.daysLeft === 1 ? 'day' : 'days'}. After that, mail will wait in the mailbox until you renew it.`,
        );
      }
      if (this.lastPollOkAt && this.ctx.clock.now() - this.lastPollOkAt > 60 * 60_000) problem('mailbox', 'No successful mailbox check in over an hour.');
      if (this.lastError) problem('mailbox', `Last mailbox error: ${this.lastError}`);
      if (oldestMin !== null && oldestMin > 30) problem('waiting', `An email has been waiting ${oldestMin} minutes to be processed.`);
      const canary = this.store.getJson<{ ok: boolean; detail: string; checkedAt: string } | null>('email_canary', null);
      if (canary && !canary.ok) problem('other_mailboxes', `Mailbox scope check failed: ${canary.detail}`);
      // Admins come from HALLEY_ADMIN_EMAILS (config.ts); a listed person becomes admin at their next sign-in
      const addAdmin = "Add another person's email address to HALLEY_ADMIN_EMAILS in Halley's server settings; they become an admin the next time they sign in.";
      if (admins.length === 0) advice('admins', `No one is a Halley admin, so no one gets alerts about problems such as an expiring email certificate or mailbox errors. ${addAdmin}`);
      else if (admins.length === 1) advice('admins', `${admins[0]!.name || admins[0]!.email} is the only Halley admin, so only they get alerts about problems such as an expiring email certificate or mailbox errors. ${addAdmin}`);
      if (s.orgMonthlyBudgetUsd > 0) {
        const spent = this.monthSpend(new Date(this.ctx.clock.now()).toISOString().slice(0, 7));
        if (spent >= 0.8 * s.orgMonthlyBudgetUsd) advice('budget', `${Math.round((100 * spent) / s.orgMonthlyBudgetUsd)}% of this month's AI budget is used.`);
      }
    }
    const pendingTest = this.store.getJson<{ sentAt: number } | null>('email_selftest_pending', null);
    return {
      configured: Boolean(driver),
      mode: s.mode,
      driver: driver?.kind ?? null,
      settings: s,
      cert,
      lastPollAt: this.lastPollAt ? new Date(this.lastPollAt).toISOString() : null,
      lastPollOkAt: this.lastPollOkAt ? new Date(this.lastPollOkAt).toISOString() : null,
      lastError: this.lastError,
      oldestUnprocessedMinutes: oldestMin,
      heldCount: this.store.listHeld(null).length,
      pendingReviewCount: this.store.listInbound({ status: ['pending_review'], limit: 1000 }).length,
      junkCount: this.lastJunkCount,
      webhook: {
        enabled: s.webhookEnabled,
        subscriptionId: sub.id || null,
        expiresAt: sub.expiresAt || null,
        lastNotificationAt: this.store.getSetting('email_last_notification_at'),
        lastValidationAt: this.store.getSetting('email_last_validation_at'),
        url: this.webhookUrl(),
        error: this.webhookError,
      },
      canary: this.store.getJson<{ ok: boolean; detail: string; checkedAt: string } | null>('email_canary', null),
      selfTest: this.store.getJson<{ ok: boolean; detail: string; at: string } | null>('email_selftest_result', null),
      alertRecipients: admins.map((a) => ({ id: a.id, email: a.email, name: a.name })),
      staffEditors: staff.map((u) => ({ id: u.id, email: u.email, name: u.name, isAdmin: u.isAdmin })),
      selfTestSentAt: pendingTest?.sentAt ? new Date(pendingTest.sentAt).toISOString() : null,
      lastListPosts: this.store.lastListPosts(),
      issues,
      warnings: issues.map((i) => i.text),
    };
  }

  async testConnection(): Promise<{ access: { ok: boolean; detail: string }; canary: { ok: boolean; detail: string } | null }> {
    const driver = await this.ensureDriver();
    if (!driver) return { access: { ok: false, detail: 'Not connected yet: generate and upload a certificate, then activate it.' }, canary: null };
    const access = await driver.checkAccess();
    const s = this.settings();
    let canary: { ok: boolean; detail: string } | null = null;
    if (access.ok && s.canaryMailbox) {
      canary = await driver.checkCanary(s.canaryMailbox);
      this.store.setJson('email_canary', { ...canary, checkedAt: new Date(this.ctx.clock.now()).toISOString() });
    }
    const ok = access.ok && (canary?.ok ?? true);
    this.recordEvent('check', ok ? 'info' : 'error', `Test connection: ${ok ? 'passed' : 'failed'}`, { access, canary, tenantId: s.tenantId, clientId: s.clientId, mailbox: s.mailbox });
    return { access, canary };
  }

  /** Round-trip self-test: Halley mails itself and confirms the poller picks it up. */
  async sendSelfTest(): Promise<void> {
    const s = this.settings();
    const nonce = crypto.randomBytes(12).toString('hex');
    this.store.setJson('email_selftest_pending', { nonce, sentAt: this.ctx.clock.now() });
    this.store.setSetting('email_selftest_result', null);
    this.recordEvent('selftest', 'info', 'Self-test sent; waiting for it to arrive', { mailbox: s.mailbox });
    await this.mailer.send('selftest', { address: s.mailbox }, 'Halley self-test', 'This message checks that Halley can send, receive and process email. It is deleted automatically.', { rootSessionId: null, sessionId: null }, { 'X-Halley-Selftest': nonce });
    this.requestPoll();
  }

  /** Self-service: a signed-in user adds another address; a confirmation link is mailed to it. */
  async requestAliasConfirmation(user: UserDto, address: string): Promise<void> {
    const alias = this.store.proposeAlias(user.id, address, user.id);
    const token = this.aliasToken(alias.id);
    await this.mailer.send(
      'alias',
      { address: alias.address },
      'Confirm this address for Halley',
      `${user.name} asked to use this address with the church's Halley website assistant.\n\nIf that was you, confirm it here (you'll need to sign in): ${this.ctx.config.publicUrl}/?confirmAlias=${alias.id}&token=${token}\n\nIf it wasn't you, ignore this message.`,
      { rootSessionId: null, sessionId: null },
    );
  }

  aliasToken(aliasId: string): string {
    return crypto.createHmac('sha256', this.ctx.config.sessionSecret).update(`alias:${aliasId}`).digest('base64url');
  }
}

export class ReviewError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 410,
  ) {
    super(message);
    this.name = 'ReviewError';
  }
}

function safeEq(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function stripEmpty<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === '' || v === undefined || v === null) continue;
    if (Array.isArray(v) && v.length === 0 && k === 'internalDomains') continue;
    (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** An email as the review and held-mail screens show it: the sender's words, and everything beneath. */
export function splitForDisplay(mail: ParsedMail): { request: string; quoted: string } {
  const split = splitEmailBody(mail.text, { subject: mail.subject });
  const beneath = split.earlier.map(
    (e) => `${e.kind === 'forwarded' ? 'Forwarded' : 'Quoted'}${e.attribution ? ` (${e.attribution})` : ''}:\n${tidyEmailText(e.text)}`,
  );
  // Emails forwarded as attachments (message/rfc822)
  const attached = mail.attachedMessages.map((inner) => {
    const from = inner.from ? (inner.from.name ? `${inner.from.name} <${inner.from.address}>` : inner.from.address) : '';
    const about = [from && `From: ${from}`, inner.subject && `Subject: ${inner.subject}`].filter(Boolean).join(' · ');
    return `Forwarded${about ? ` (${about})` : ''}:\n${tidyEmailText(inner.text.trim()) || '(no text)'}`;
  });
  const quoted = [...beneath, ...attached].join('\n\n');
  return { request: split.request.slice(0, 20_000), quoted: quoted.slice(0, 20_000) };
}

/** Error fields worth keeping: Graph/Entra ids, status, code, and where it was thrown. */
export function errorDetail(err: unknown): Record<string, unknown> {
  if (err instanceof MailDriverError) return { error: err.message, status: err.status, code: err.code, graph: err.diag };
  if (err instanceof Error) return { error: err.message, errorName: err.name, stack: err.stack?.split('\n').slice(0, 6).join('\n') };
  return { error: String(err) };
}

/** The headers that decide classification and threading (no body, no attachments). */
export function diagnosticHeaders(mail: ParsedMail): Record<string, string[]> {
  const names = [
    'from',
    'sender',
    'return-path',
    'message-id',
    'in-reply-to',
    'references',
    'authentication-results',
    'x-ms-exchange-organization-authas',
    'x-ms-exchange-crosstenant-id',
    'x-ms-exchange-organization-scl',
    'auto-submitted',
    'x-mailer',
  ];
  return Object.fromEntries(names.map((n) => [n, mail.headerAll(n)]).filter(([, v]) => (v as string[]).length > 0));
}
