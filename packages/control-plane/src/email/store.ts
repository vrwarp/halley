/**
 * Typed access to the email-intake tables (schema in db.ts migration 6).
 */
import type { ControlPlaneDb } from '../db.js';

export type InboundStatus =
  | 'processing'
  | 'session_created'
  | 'delivered'
  /** Run, and Halley found nothing to change: the sender was told and the draft was removed. */
  | 'nothing_to_do'
  | 'pending_review'
  /** The next message of a conversation with Halley, waiting for its turn. */
  | 'queued'
  /** Read, and nothing needed an answer (thanks, or people talking to each other): no email went out. */
  | 'no_reply'
  | 'added'
  | 'held'
  | 'claimed'
  | 'dismissed'
  | 'dropped'
  | 'failed'
  | 'dry_run'
  | 'left_in_junk'
  | 'self_test'
  /** A reply to an email Halley Help sent about a case (numbered answers, a reply to the ending message). */
  | 'help_reply'
  /** Halley Help: an email saying Halley is broken became (or joined) a help case. */
  | 'help_case';

export interface InboundEmailRow {
  id: string;
  internet_message_id: string | null;
  folder: string;
  from_address: string;
  from_name: string;
  subject: string;
  received_at: string;
  verdict: string | null;
  user_id: string | null;
  authenticated: number;
  spoof: number;
  claimed_address: string | null;
  status: InboundStatus;
  held_for_user_id: string | null;
  held_reason: string | null;
  session_id: string | null;
  root_session_id: string | null;
  attempts: number;
  last_error: string | null;
  trace: string;
  moved: number;
  content_purged_at: string | null;
  courtesy_sent: number;
  quoted_from: string | null;
  /** The watched mailing list it came through, if any (verdict 'list'). */
  list_address: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EmailAliasRow {
  id: string;
  user_id: string;
  address: string;
  status: 'pending' | 'confirmed';
  proposed_by: string | null;
  created_at: string;
  confirmed_at: string | null;
}

export interface OutboundEmailRow {
  message_id: string;
  root_session_id: string | null;
  session_id: string | null;
  to_user_id: string | null;
  to_address: string;
  kind: string;
  subject: string;
  sent_at: string;
  purged_at: string | null;
}

export type EmailEventKind = 'graph' | 'signin' | 'poll' | 'message' | 'webhook' | 'subscription' | 'send' | 'config' | 'cert' | 'check' | 'setup' | 'selftest';
export type EmailEventLevel = 'info' | 'warn' | 'error';

export interface EmailEventRow {
  id: number;
  at: string;
  kind: EmailEventKind;
  level: EmailEventLevel;
  summary: string;
  detail: Record<string, unknown> | null;
}

export class EmailStore {
  constructor(
    private db: ControlPlaneDb,
    private randomUUID: () => string,
  ) {}

  private now(): string {
    return this.db.nowIso();
  }

  // --- settings -------------------------------------------------------------------------------
  getSetting(key: string): string | null {
    const row = this.db.prepared('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string | null): void {
    if (value === null) {
      this.db.prepared('DELETE FROM settings WHERE key = ?').run(key);
      return;
    }
    this.db
      .prepared('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  getJson<T>(key: string, fallback: T): T {
    const raw = this.getSetting(key);
    if (!raw) return fallback;
    try {
      return { ...fallback, ...(JSON.parse(raw) as T) };
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      return fallback; // a corrupt settings blob falls back to defaults; the wizard rewrites it
    }
  }

  setJson(key: string, value: unknown): void {
    this.setSetting(key, JSON.stringify(value));
  }

  // --- inbound --------------------------------------------------------------------------------
  getInbound(id: string): InboundEmailRow | null {
    return (this.db.prepared('SELECT * FROM inbound_emails WHERE id = ?').get(id) as InboundEmailRow | undefined) ?? null;
  }

  findInboundByMessageId(internetMessageId: string, excludeId: string): InboundEmailRow | null {
    return (
      (this.db
        .prepared('SELECT * FROM inbound_emails WHERE internet_message_id = ? AND id != ? LIMIT 1')
        .get(internetMessageId, excludeId) as InboundEmailRow | undefined) ?? null
    );
  }

  insertInbound(row: Pick<InboundEmailRow, 'id' | 'folder' | 'received_at'> & Partial<InboundEmailRow>): void {
    const now = this.now();
    this.db
      .prepared(
        `INSERT INTO inbound_emails (id, internet_message_id, folder, from_address, from_name, subject, received_at, status, trace, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      )
      .run(
        row.id,
        row.internet_message_id ?? null,
        row.folder,
        row.from_address ?? '',
        row.from_name ?? '',
        row.subject ?? '',
        row.received_at,
        row.status ?? 'processing',
        row.trace ?? '',
        now,
        now,
      );
  }

  updateInbound(id: string, patch: Partial<InboundEmailRow>): void {
    const entries = Object.entries(patch).filter(([k, v]) => v !== undefined && k !== 'id');
    if (entries.length === 0) return;
    const sets = entries.map(([k]) => `${k} = ?`);
    sets.push('updated_at = ?');
    this.db
      .prepared(`UPDATE inbound_emails SET ${sets.join(', ')} WHERE id = ?`)
      .run(...entries.map(([, v]) => v as string | number | null), this.now(), id);
  }

  appendTrace(id: string, line: string): void {
    const row = this.getInbound(id);
    if (!row) return;
    this.updateInbound(id, { trace: row.trace ? `${row.trace} → ${line}` : line });
  }

  deleteInbound(id: string): void {
    this.db.prepared('DELETE FROM inbound_emails WHERE id = ?').run(id);
  }

  listInbound(opts: { status?: InboundStatus[]; limit?: number; rootSessionId?: string } = {}): InboundEmailRow[] {
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (opts.status?.length) {
      where.push(`status IN (${opts.status.map(() => '?').join(',')})`);
      args.push(...opts.status);
    }
    if (opts.rootSessionId) {
      where.push('root_session_id = ?');
      args.push(opts.rootSessionId);
    }
    const sql = `SELECT * FROM inbound_emails ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY received_at DESC, created_at DESC, rowid DESC LIMIT ?`;
    return this.db.prepared(sql).all(...args, opts.limit ?? 200) as unknown as InboundEmailRow[];
  }

  listPendingForThread(rootSessionId: string): InboundEmailRow[] {
    return this.db
      .prepared("SELECT * FROM inbound_emails WHERE root_session_id = ? AND status = 'pending_review' ORDER BY received_at ASC, created_at ASC")
      .all(rootSessionId) as unknown as InboundEmailRow[];
  }

  /** Held items a person must look at: `forUserId` → owner-held; null → the staff list. */
  listHeld(forUserId: string | null): InboundEmailRow[] {
    const sql =
      forUserId === null
        ? "SELECT * FROM inbound_emails WHERE status = 'held' AND held_for_user_id IS NULL ORDER BY received_at ASC"
        : "SELECT * FROM inbound_emails WHERE status = 'held' AND held_for_user_id = ? ORDER BY received_at ASC";
    return (forUserId === null ? this.db.prepared(sql).all() : this.db.prepared(sql).all(forUserId)) as unknown as InboundEmailRow[];
  }

  /** Drafts this person started by email today; more emails about the same draft count once. */
  countSessionsCreatedToday(userId: string, dayPrefix: string): number {
    const row = this.db
      .prepared("SELECT COUNT(DISTINCT COALESCE(session_id, id)) AS n FROM inbound_emails WHERE user_id = ? AND status IN ('session_created', 'delivered', 'nothing_to_do', 'no_reply') AND created_at LIKE ?")
      .get(userId, `${dayPrefix}%`) as { n: number };
    return row.n;
  }

  /** Oldest message that arrived but has not finished processing (stuck queue alarm). */
  oldestUnprocessed(): InboundEmailRow | null {
    return (
      (this.db
        .prepared("SELECT * FROM inbound_emails WHERE (status = 'processing' OR (moved = 0 AND status NOT IN ('dry_run','left_in_junk','failed'))) ORDER BY received_at ASC LIMIT 1")
        .get() as InboundEmailRow | undefined) ?? null
    );
  }

  // --- threads --------------------------------------------------------------------------------
  /**
   * direction: 'in' an email to Halley, 'out' an email Halley sent, 'ref' a message an incoming email
   * pointed to (In-Reply-To/References), such as the original of a forwarded conversation.
   */
  addThreadMessage(messageId: string, rootSessionId: string, direction: 'in' | 'out' | 'ref'): void {
    // First writer wins: a message id can never be re-pointed at another thread
    this.db
      .prepared('INSERT INTO thread_messages (message_id, root_session_id, direction, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(message_id) DO NOTHING')
      .run(messageId.toLowerCase(), rootSessionId, direction, this.now());
  }

  lookupThreadRoots(messageIds: string[]): Array<{ message_id: string; root_session_id: string; direction: string }> {
    if (messageIds.length === 0) return [];
    const ids = messageIds.map((m) => m.toLowerCase());
    return this.db
      .prepared(`SELECT message_id, root_session_id, direction FROM thread_messages WHERE message_id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as Array<{ message_id: string; root_session_id: string; direction: string }>;
  }

  touchThread(rootSessionId: string): void {
    const now = this.now();
    this.db
      .prepared(
        'INSERT INTO email_threads (root_session_id, last_activity_at, created_at) VALUES (?, ?, ?) ON CONFLICT(root_session_id) DO UPDATE SET last_activity_at = excluded.last_activity_at',
      )
      .run(rootSessionId, now, now);
  }

  getThread(rootSessionId: string): { root_session_id: string; last_activity_at: string; muted: number; list_address: string | null; shown_card: string | null } | null {
    return (
      (this.db.prepared('SELECT * FROM email_threads WHERE root_session_id = ?').get(rootSessionId) as
        | { root_session_id: string; last_activity_at: string; muted: number; list_address: string | null; shown_card: string | null }
        | undefined) ?? null
    );
  }

  /** Marks a thread as started by a post to a watched list: only posts to that list continue it by themselves. */
  setThreadList(rootSessionId: string, address: string): void {
    this.touchThread(rootSessionId);
    this.db.prepared('UPDATE email_threads SET list_address = ? WHERE root_session_id = ?').run(address, rootSessionId);
  }

  /** The draft content the last card in this conversation showed (`<session>:<tree>`). */
  setShownCard(rootSessionId: string, key: string): void {
    this.touchThread(rootSessionId);
    this.db.prepared('UPDATE email_threads SET shown_card = ? WHERE root_session_id = ?').run(key, rootSessionId);
  }

  /** Emails of a thread waiting for their turn with the agent, oldest first. */
  listWaitingForTurn(rootSessionId: string, status: 'queued' | 'session_created'): InboundEmailRow[] {
    return this.db
      .prepared('SELECT * FROM inbound_emails WHERE root_session_id = ? AND status = ? ORDER BY received_at ASC, created_at ASC, rowid ASC')
      .all(rootSessionId, status) as unknown as InboundEmailRow[];
  }

  /** What Halley wrote in this conversation so far, oldest first. */
  listAnswers(rootSessionId: string): OutboundEmailRow[] {
    return this.db
      .prepared("SELECT * FROM outbound_emails WHERE root_session_id = ? AND kind = 'status' ORDER BY sent_at ASC, rowid ASC")
      .all(rootSessionId) as unknown as OutboundEmailRow[];
  }

  /** Posts to a watched list that Halley ran today (its daily limit). */
  countListRunsToday(address: string, dayPrefix: string): number {
    const row = this.db
      .prepared("SELECT COUNT(*) AS n FROM inbound_emails WHERE list_address = ? AND status IN ('session_created', 'delivered', 'nothing_to_do') AND created_at LIKE ?")
      .get(address, `${dayPrefix}%`) as { n: number };
    return row.n;
  }

  /** When the newest post of each mailing list arrived. */
  lastListPosts(): Record<string, string> {
    const rows = this.db
      .prepared('SELECT list_address, MAX(received_at) AS at FROM inbound_emails WHERE list_address IS NOT NULL GROUP BY list_address')
      .all() as Array<{ list_address: string; at: string }>;
    return Object.fromEntries(rows.map((r) => [r.list_address, r.at]));
  }

  setThreadMuted(rootSessionId: string, muted: boolean): void {
    this.touchThread(rootSessionId);
    this.db.prepared('UPDATE email_threads SET muted = ? WHERE root_session_id = ?').run(muted ? 1 : 0, rootSessionId);
  }

  /** Forgets a thread whose only draft is being removed: a later reply then starts a new one. */
  forgetThread(rootSessionId: string): void {
    this.db.prepared('DELETE FROM thread_messages WHERE root_session_id = ?').run(rootSessionId);
    this.db.prepared('DELETE FROM email_threads WHERE root_session_id = ?').run(rootSessionId);
  }

  /** Newest session in a thread chain (pending mail attaches here). */
  newestSessionInThread(rootSessionId: string): string | null {
    const row = this.db
      .prepared('SELECT id FROM editor_sessions WHERE email_thread_root = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(rootSessionId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  // --- outbound -------------------------------------------------------------------------------
  recordOutbound(row: Omit<OutboundEmailRow, 'sent_at' | 'purged_at'>): void {
    this.db
      .prepared(
        'INSERT INTO outbound_emails (message_id, root_session_id, session_id, to_user_id, to_address, kind, subject, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(message_id) DO NOTHING',
      )
      .run(row.message_id, row.root_session_id, row.session_id, row.to_user_id, row.to_address, row.kind, row.subject, this.now());
  }

  isOutboundMessageId(messageIds: string[]): boolean {
    if (messageIds.length === 0) return false;
    const ids = messageIds.map((m) => m.toLowerCase());
    const row = this.db
      .prepared(`SELECT 1 FROM outbound_emails WHERE message_id IN (${ids.map(() => '?').join(',')}) LIMIT 1`)
      .get(...ids);
    return Boolean(row);
  }

  countOutboundSince(opts: { toAddress?: string; kind?: string; sinceIso: string }): number {
    const where = ['sent_at >= ?'];
    const args: string[] = [opts.sinceIso];
    if (opts.toAddress) {
      where.push('to_address = ?');
      args.push(opts.toAddress.toLowerCase());
    }
    if (opts.kind) {
      where.push('kind = ?');
      args.push(opts.kind);
    }
    const row = this.db.prepared(`SELECT COUNT(*) AS n FROM outbound_emails WHERE ${where.join(' AND ')}`).get(...args) as { n: number };
    return row.n;
  }

  listOutboundToPurge(beforeIso: string): OutboundEmailRow[] {
    return this.db
      .prepared('SELECT * FROM outbound_emails WHERE purged_at IS NULL AND sent_at < ? LIMIT 200')
      .all(beforeIso) as unknown as OutboundEmailRow[];
  }

  markOutboundPurged(messageId: string): void {
    this.db.prepared('UPDATE outbound_emails SET purged_at = ?, subject = ? WHERE message_id = ?').run(this.now(), '', messageId);
  }

  // --- aliases --------------------------------------------------------------------------------
  findUserByAddress(address: string): { userId: string; via: 'primary' | 'alias' } | null {
    const a = address.trim().toLowerCase();
    const user = this.db.prepared('SELECT id FROM users WHERE email = ?').get(a) as { id: string } | undefined;
    if (user) return { userId: user.id, via: 'primary' };
    const alias = this.db
      .prepared("SELECT user_id FROM email_aliases WHERE address = ? AND status = 'confirmed'")
      .get(a) as { user_id: string } | undefined;
    return alias ? { userId: alias.user_id, via: 'alias' } : null;
  }

  listAliases(userId?: string): EmailAliasRow[] {
    return (
      userId
        ? this.db.prepared('SELECT * FROM email_aliases WHERE user_id = ? ORDER BY created_at').all(userId)
        : this.db.prepared('SELECT * FROM email_aliases ORDER BY created_at').all()
    ) as unknown as EmailAliasRow[];
  }

  getAlias(id: string): EmailAliasRow | null {
    return (this.db.prepared('SELECT * FROM email_aliases WHERE id = ?').get(id) as EmailAliasRow | undefined) ?? null;
  }

  /** Proposes `address` for `userId` (pending until that user confirms while signed in). */
  proposeAlias(userId: string, address: string, proposedBy: string): EmailAliasRow {
    const a = address.trim().toLowerCase();
    const existing = this.db.prepared('SELECT * FROM email_aliases WHERE address = ?').get(a) as EmailAliasRow | undefined;
    if (existing) {
      if (existing.user_id !== userId) throw new Error(`${a} is already linked to another person`);
      return existing;
    }
    const primary = this.db.prepared('SELECT id FROM users WHERE email = ?').get(a) as { id: string } | undefined;
    if (primary) throw new Error(`${a} is already a Halley sign-in address`);
    const id = this.randomUUID();
    this.db
      .prepared("INSERT INTO email_aliases (id, user_id, address, status, proposed_by, created_at) VALUES (?, ?, ?, 'pending', ?, ?)")
      .run(id, userId, a, proposedBy, this.now());
    return this.getAlias(id)!;
  }

  confirmAlias(id: string): void {
    this.db.prepared("UPDATE email_aliases SET status = 'confirmed', confirmed_at = ? WHERE id = ?").run(this.now(), id);
  }

  deleteAlias(id: string): void {
    this.db.prepared('DELETE FROM email_aliases WHERE id = ?').run(id);
  }

  // --- notification throttle ------------------------------------------------------------------
  lastNotified(userId: string, kind: string): string | null {
    const row = this.db.prepared('SELECT last_sent_at FROM email_notify_state WHERE user_id = ? AND kind = ?').get(userId, kind) as
      | { last_sent_at: string }
      | undefined;
    return row?.last_sent_at ?? null;
  }

  markNotified(userId: string, kind: string): void {
    this.db
      .prepared(
        'INSERT INTO email_notify_state (user_id, kind, last_sent_at) VALUES (?, ?, ?) ON CONFLICT(user_id, kind) DO UPDATE SET last_sent_at = excluded.last_sent_at',
      )
      .run(userId, kind, this.now());
  }

  // --- diagnostics events -----------------------------------------------------------------------
  addEvent(kind: EmailEventKind, level: EmailEventLevel, summary: string, detail?: Record<string, unknown> | null): void {
    this.db
      .prepared('INSERT INTO email_events (at, kind, level, summary, detail) VALUES (?, ?, ?, ?, ?)')
      .run(this.now(), kind, level, summary.slice(0, 2000), detail ? JSON.stringify(detail).slice(0, 20_000) : null);
  }

  listEvents(opts: { limit?: number; kinds?: EmailEventKind[]; minLevel?: EmailEventLevel } = {}): EmailEventRow[] {
    const where: string[] = [];
    const args: string[] = [];
    if (opts.kinds?.length) {
      where.push(`kind IN (${opts.kinds.map(() => '?').join(',')})`);
      args.push(...opts.kinds);
    }
    if (opts.minLevel === 'warn') where.push("level IN ('warn','error')");
    if (opts.minLevel === 'error') where.push("level = 'error'");
    const rows = this.db
      .prepared(`SELECT * FROM email_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ${Math.max(1, Math.min(5000, opts.limit ?? 200))}`)
      .all(...args) as Array<Omit<EmailEventRow, 'detail'> & { detail: string | null }>;
    return rows.map((r) => ({ ...r, detail: r.detail ? (JSON.parse(r.detail) as Record<string, unknown>) : null }));
  }

  /** Keeps 30 days and at most 5,000 events. */
  pruneEvents(before: string): void {
    this.db.prepared('DELETE FROM email_events WHERE at < ?').run(before);
    this.db.prepared('DELETE FROM email_events WHERE id <= (SELECT id FROM email_events ORDER BY id DESC LIMIT 1 OFFSET 5000)').run();
  }
}
