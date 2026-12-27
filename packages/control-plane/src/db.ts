import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type {
  AllowlistEntryDto,
  AstroAuditReportDto,
  EditorSessionDto,
  OptimizationFindingDto,
  ProposalCommentDto,
  ProposalCommentKind,
  ProposalLastCommentDto,
  ProposalStatus,
  PublishState,
  SessionArchiveDto,
  SessionKind,
  SessionStatus,
  SessionTitleSource,
  SpendStatusDto,
  UserDto,
  UserRole,
} from '@halley/shared';
import { makeReferenceCode } from '@halley/shared';
import { deriveWorkspaceToken, hashWorkspaceToken, safeEqualToken } from '@halley/shared/auth';
import { realClock, type Clock } from './clock.js';
import type { HalleyConfig } from './config.js';
import { HELP_CASE_COLUMNS_V19, HELP_CASE_COLUMNS_V20, HELP_CASE_COLUMNS_V21, HELP_CASE_COLUMNS_V22, HELP_CASE_COLUMNS_V23, HELP_ISSUE_COLUMNS_V22, HELP_ISSUE_COLUMNS_V23, HELP_ISSUE_COLUMNS_V24, HELP_CUT_COLUMNS_V25, HELP_CUT_SETTINGS_V25, HELP_CUT_SETTINGS_V26, HELP_CUT_COLUMNS_V27, HELP_CUT_COLUMNS_V28, HELP_CUT_TABLES_V25, HELP_OUTAGE_COLUMNS_V23, HELP_SCHEMA_SQL, HELP_SCHEMA_V20_SQL, HELP_SCHEMA_V21_SQL } from './help/schema.js';
import { IMPROVEMENTS_SCHEMA_SQL } from './help/legacy-improvements-schema.js';
import { ignore } from './log.js';
import {
  ALLOWED_STATUS_SOURCES,
  IN_FLIGHT_PUBLISH_STATES_SQL,
  PUBLISH_STATE_SET,
  SESSION_STATUS_SET,
  isExpiredDraft,
} from './session-state.js';

export interface SessionRecord {
  id: string;
  title: string;
  slug: string;
  kind: SessionKind;
  parent_session_id: string | null;
  reverts_sha: string | null;
  revert_reason: string | null;
  initial_revert_sha: string | null;
  /** Pending revert-start inputs (JSON {shas, targetTitle, srcSessionId}) until it succeeds (Undo drafts only). */
  revert_pending_json?: string | null;
  /** Last revert-start failure; a `retryable:` prefix means the request never reached the runner. */
  revert_start_error?: string | null;
  owner_user_id: string;
  /** Owner before a staff editor took the session over (keeps editing rights). */
  original_owner_user_id?: string | null;
  original_owner_name?: string | null;
  /** Address of the person whose email started this session. */
  requested_by_email?: string | null;
  /** inbound_emails.id of the email that started this session (unique: retries cannot duplicate). */
  inbound_email_id?: string | null;
  /** Root session of the email thread this session belongs to. */
  email_thread_root?: string | null;
  /** Who started the latest publish (kept after the publish run row is deleted). */
  published_by_user_id?: string | null;
  published_by_name?: string | null;
  proposal_status?: ProposalStatus;
  proposal_note?: string | null;
  proposal_submitted_at?: string | null;
  proposal_feedback?: string | null;
  proposal_reviewed_by_user_id?: string | null;
  proposal_reviewed_by_name?: string | null;
  proposal_reviewed_at?: string | null;
  proposal_verified_sha?: string | null;
  owner_name?: string;
  owner_email?: string;
  owner_picture?: string | null;
  owner_role?: UserRole;
  repo: string;
  base_branch: string;
  working_branch: string;
  base_sha: string;
  prev_base_sha: string | null;
  status: SessionStatus;
  publish_state: PublishState;
  publish_error: string | null;
  pr_number: number | null;
  pr_url: string | null;
  merged_sha: string | null;
  merged_at: string | null;
  volume_name: string;
  container_id: string | null;
  runner_url: string | null;
  astro_url: string | null;
  workspace_token_hash: string;
  astro_base: string;
  changed_files_count: number;
  changed_files_json: string | null;
  optimize_escalation_allowed: number;
  active_model_label: string | null;
  /** Who last set the title: generated automatically, typed by a user, or chosen by the agent. */
  title_source?: SessionTitleSource;
  /** 1 once at least one user message has been sent (used to hide/discard empty browse chats). */
  has_messages?: number;
  /** Short 1-line snippet of the agent's latest answer (shown on Dashboard Browse & Ask cards). */
  last_summary?: string | null;
  state_version: number;
  lease_epoch: number;
  token_epoch: number;
  last_active_at: string;
  archived_at: string | null;
  node_modules_pruned_at: string | null;
  volume_expired_at: string | null;
  created_at: string;
}

export interface PublishRunRecord {
  session_id: string;
  run_id: string;
  actor_user_id: string;
  title: string | null;
  summary: string | null;
  exclude_paths_json: string | null;
  step: PublishState;
  local_head_sha: string | null;
  pre_exclude_sha: string | null;
  pr_number: number | null;
  pr_url: string | null;
  merged_sha: string | null;
  native_auto_merge: number;
  error: string | null;
  started_at: string;
  updated_at: string;
}

/** Persisted crash-loop breaker state for one session (see CrashLoopTracker). */
export interface CrashLoopRecord {
  failures: number[];
  openCount: number;
  openUntil: number;
  lastError: string;
  oom: boolean;
}

function parseFailures(json: string): number[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [];
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return []; // a corrupt row only loses the failure history, never blocks a boot
  }
}

/** Deduplicates, trims, and sorts repo-relative file paths for deterministic overlap checks. */
export function normalizeChangedFiles(files: readonly unknown[]): string[] {
  const unique = new Set<string>();
  for (const item of files) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed) unique.add(trimmed);
  }
  return Array.from(unique).sort();
}

export function parseChangedFilesJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeChangedFiles(parsed) : [];
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return []; // corrupt cache only hides overlap hints until the next change report
  }
}

export function extractChangedFilePaths(changes: readonly unknown[]): string[] {
  const paths: string[] = [];
  for (const entry of changes) {
    if (entry && typeof entry === 'object' && typeof (entry as { path?: unknown }).path === 'string') {
      paths.push((entry as { path: string }).path);
    }
  }
  return normalizeChangedFiles(paths);
}

/**
 * Builds a SessionRecord patch for changed_files_count and changed_files_json from a runner
 * payload. Supports rolling updates where older runners only send changedFilesCount.
 */
export function changedFilesPatch(data: {
  changedFilesCount?: unknown;
  changedFiles?: unknown;
}): Partial<SessionRecord> {
  const hasCount =
    typeof data.changedFilesCount === 'number' && Number.isFinite(data.changedFilesCount);
  if (Array.isArray(data.changedFiles)) {
    const paths = normalizeChangedFiles(data.changedFiles);
    return {
      changed_files_count: hasCount ? (data.changedFilesCount as number) : paths.length,
      changed_files_json: JSON.stringify(paths),
    };
  }
  if (hasCount) {
    const count = data.changedFilesCount as number;
    return count === 0
      ? { changed_files_count: 0, changed_files_json: '[]' }
      : { changed_files_count: count };
  }
  return {};
}

/** Limited-access contributor: can propose changes, cannot publish, cannot see others' unpublished drafts. */
export function isContributorUser(
  user: Partial<Pick<UserDto, 'isAdmin' | 'isStaffEditor' | 'role'>>,
): boolean {
  return !user.isAdmin && user.isStaffEditor !== true && user.role === 'contributor';
}

/** True when a contributor's edits are paused because their proposal is submitted for review. */
export function isProposalLockedForUser(
  s: Pick<SessionRecord, 'proposal_status'>,
  user: Partial<Pick<UserDto, 'isAdmin' | 'isStaffEditor' | 'role'>>,
): boolean {
  return isContributorUser(user) && (s.proposal_status ?? 'none') === 'submitted';
}

/**
 * Owner, the original owner after a takeover (when not locked for review), any staff editor/admin,
 * or any regular Editor reviewing a Contributor's `submitted` proposal (Browse & edit — safe
 * because the Contributor is locked while `submitted`, and reverts to read-only once withdrawn
 * or sent back for changes).
 */
export function canSteerSession(
  s: Pick<SessionRecord, 'owner_user_id' | 'original_owner_user_id' | 'proposal_status' | 'owner_role'>,
  user: Pick<UserDto, 'id' | 'isAdmin'> & { isStaffEditor?: boolean; role?: UserRole },
): boolean {
  if (isProposalLockedForUser(s, user)) return false;
  if (
    !isContributorUser(user) &&
    (s.proposal_status ?? 'none') === 'submitted' &&
    s.owner_role === 'contributor'
  ) {
    return true;
  }
  return (
    s.owner_user_id === user.id ||
    (Boolean(s.original_owner_user_id) && s.original_owner_user_id === user.id) ||
    user.isAdmin ||
    user.isStaffEditor === true
  );
}

/**
 * Owner (if editor), reviewer on a submitted proposal (any editor/staff/admin), or any staff editor/admin.
 * Contributors can NEVER publish, even their own drafts.
 */
export function canPublishSession(
  s: Pick<SessionRecord, 'owner_user_id' | 'proposal_status'>,
  user: Pick<UserDto, 'id' | 'isAdmin'> & { isStaffEditor?: boolean; role?: UserRole },
): boolean {
  if (isContributorUser(user)) return false;
  if (user.isAdmin || user.isStaffEditor === true) return true;
  if (s.owner_user_id === user.id) return true;
  if ((s.proposal_status ?? 'none') === 'submitted') return true;
  return false;
}

/**
 * Owner can delete/discard their own drafts (including Contributors on their own proposals).
 * Regular Editors cannot delete a Contributor's proposal (must Request Changes instead).
 * Staff Editors and Admins can delete any non-browse draft.
 */
export function canDeleteSession(
  s: Pick<SessionRecord, 'kind' | 'owner_user_id'>,
  user: Pick<UserDto, 'id' | 'isAdmin'> & { isStaffEditor?: boolean },
): boolean {
  if (s.kind === 'browse') return s.owner_user_id === user.id;
  return s.owner_user_id === user.id || user.isAdmin || user.isStaffEditor === true;
}

/**
 * Browse & Ask sessions are strictly private to their owner (even admins/staff cannot view them).
 * For limited-access Contributors, only their own sessions (including after staff takeover) and
 * publicly published (`status === 'published'`) sessions are visible — never other users'
 * unpublished or pending-deploy (`merged`) sessions.
 * For Editors, Staff Editors, and Admins, all non-browse sessions are visible.
 */
export function canViewSession(
  s: Pick<SessionRecord, 'kind' | 'owner_user_id' | 'original_owner_user_id' | 'status'>,
  user: Pick<UserDto, 'id'> & Partial<Pick<UserDto, 'isAdmin' | 'isStaffEditor' | 'role'>>,
): boolean {
  if (s.kind === 'browse') return s.owner_user_id === user.id;
  if (isContributorUser(user)) {
    return (
      s.owner_user_id === user.id ||
      (Boolean(s.original_owner_user_id) && s.original_owner_user_id === user.id) ||
      s.status === 'published'
    );
  }
  return true;
}

/** Owner of a browse session, or anyone who can steer a non-frozen edit/draft session. */
export function canChatSession(
  s: Pick<
    SessionRecord,
    'kind' | 'status' | 'owner_user_id' | 'original_owner_user_id' | 'proposal_status' | 'owner_role'
  >,
  user: Pick<UserDto, 'id' | 'isAdmin'> & { isStaffEditor?: boolean; role?: UserRole },
): boolean {
  if (s.status === 'published' || s.status === 'merged') return false;
  if (s.kind === 'browse') return s.owner_user_id === user.id;
  return canSteerSession(s, user);
}

export class InvalidSessionStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSessionStateError';
  }
}

function assertValidSessionPatch(patch: Partial<SessionRecord>): void {
  if (patch.status !== undefined && !SESSION_STATUS_SET.has(patch.status)) {
    throw new InvalidSessionStateError(`Unknown session status ${JSON.stringify(patch.status)}`);
  }
  if (patch.publish_state !== undefined && !PUBLISH_STATE_SET.has(patch.publish_state)) {
    throw new InvalidSessionStateError(`Unknown publish_state ${JSON.stringify(patch.publish_state)}`);
  }
}

const MAX_CACHED_STATEMENTS = 512;
export const ACTIVITY_WRITE_INTERVAL_MS = 15_000;

interface Migration {
  version: number;
  name: string;
  up: (db: ControlPlaneDb) => void;
}

const BASELINE_SCHEMA_SQL = `

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        picture TEXT,
        is_admin INTEGER NOT NULL DEFAULT 0,
        persona TEXT NOT NULL DEFAULT 'non-technical',
        created_at TEXT NOT NULL,
        last_login_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS allowlist (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('email', 'domain')),
        value TEXT NOT NULL,
        added_by TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(kind, value)
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_spend (
        user_id TEXT NOT NULL,
        utc_date TEXT NOT NULL,
        cost_usd REAL NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        extra_granted_usd REAL NOT NULL DEFAULT 0,
        PRIMARY KEY(user_id, utc_date)
      );

      CREATE TABLE IF NOT EXISTS editor_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        slug TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'edit',
        parent_session_id TEXT,
        reverts_sha TEXT,
        revert_reason TEXT,
        initial_revert_sha TEXT,
        owner_user_id TEXT NOT NULL REFERENCES users(id),
        repo TEXT NOT NULL,
        base_branch TEXT NOT NULL,
        working_branch TEXT NOT NULL,
        base_sha TEXT NOT NULL DEFAULT '',
        prev_base_sha TEXT,
        status TEXT NOT NULL DEFAULT 'starting',
        publish_state TEXT NOT NULL DEFAULT 'idle',
        publish_error TEXT,
        pr_number INTEGER,
        pr_url TEXT,
        merged_sha TEXT,
        merged_at TEXT,
        volume_name TEXT NOT NULL,
        container_id TEXT,
        runner_url TEXT,
        astro_url TEXT,
        workspace_token_hash TEXT NOT NULL,
        astro_base TEXT NOT NULL DEFAULT '/',
        changed_files_count INTEGER NOT NULL DEFAULT 0,
        changed_files_json TEXT,
        last_active_at TEXT NOT NULL,
        archived_at TEXT,
        node_modules_pruned_at TEXT,
        volume_expired_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_archives (
        session_id TEXT PRIMARY KEY REFERENCES editor_sessions(id) ON DELETE CASCADE,
        transcript_json TEXT NOT NULL,
        handoff_summary TEXT,
        diff_summary TEXT NOT NULL DEFAULT '[]',
        merged_sha TEXT,
        pr_url TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS spend_events (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        session_id TEXT,
        utc_date TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'chat',
        model TEXT NOT NULL DEFAULT '',
        cost_usd REAL NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS publish_runs (
        session_id TEXT PRIMARY KEY REFERENCES editor_sessions(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        actor_user_id TEXT NOT NULL,
        title TEXT,
        summary TEXT,
        exclude_paths_json TEXT,
        step TEXT NOT NULL,
        local_head_sha TEXT,
        pre_exclude_sha TEXT,
        pr_number INTEGER,
        pr_url TEXT,
        merged_sha TEXT,
        native_auto_merge INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS astro_audit_reports (
        sha TEXT PRIMARY KEY,
        base_branch TEXT NOT NULL,
        score INTEGER NOT NULL,
        inline_editable_pct REAL NOT NULL DEFAULT 0,
        report_json TEXT NOT NULL,
        digest_text TEXT NOT NULL DEFAULT '',
        ai_reviewed_at TEXT,
        ai_summary TEXT,
        ai_findings_json TEXT,
        ai_cost_usd REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
`;

/**
 * Ordered schema migrations. Append only; never edit an applied one. Each must be idempotent
 * against a database that already has its effect (pre-versioning databases replay them).
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'baseline schema + pre-versioning column additions',
    up: (d) => {
      d.db.exec(BASELINE_SCHEMA_SQL);
      const cols = d.tableColumns('editor_sessions');
      const addCol = (name: string, def: string) => {
        if (!cols.has(name)) d.db.exec(`ALTER TABLE editor_sessions ADD COLUMN ${name} ${def}`);
      };
      addCol('kind', "TEXT NOT NULL DEFAULT 'edit'");
      addCol('parent_session_id', 'TEXT');
      addCol('reverts_sha', 'TEXT');
      addCol('revert_reason', 'TEXT');
      addCol('initial_revert_sha', 'TEXT');
      addCol('prev_base_sha', 'TEXT');
      addCol('node_modules_pruned_at', 'TEXT');
      addCol('volume_expired_at', 'TEXT');
      addCol('optimize_escalation_allowed', 'INTEGER NOT NULL DEFAULT 0');
      addCol('active_model_label', 'TEXT');
      addCol('state_version', 'INTEGER NOT NULL DEFAULT 1');
      addCol('lease_epoch', 'INTEGER NOT NULL DEFAULT 0');
      addCol('token_epoch', 'INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 2,
    name: 'indexes for hot lookups',
    up: (d) => {
      d.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON editor_sessions(workspace_token_hash);
        CREATE INDEX IF NOT EXISTS idx_sessions_status_active ON editor_sessions(status, last_active_at);
        CREATE INDEX IF NOT EXISTS idx_sessions_last_active ON editor_sessions(last_active_at);
        CREATE INDEX IF NOT EXISTS idx_sessions_owner ON editor_sessions(owner_user_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_reverts_sha ON editor_sessions(reverts_sha) WHERE reverts_sha IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_spend_events_user_day ON spend_events(user_id, utc_date);
        CREATE INDEX IF NOT EXISTS idx_spend_events_day_purpose ON spend_events(utc_date, purpose);
        CREATE INDEX IF NOT EXISTS idx_publish_runs_step ON publish_runs(step, updated_at);
      `);
    },
  },
  {
    version: 3,
    name: 'spend_daily_purpose rollup for spend_events retention',
    up: (d) => {
      d.db.exec(`
        CREATE TABLE IF NOT EXISTS spend_daily_purpose (
          user_id TEXT NOT NULL,
          utc_date TEXT NOT NULL,
          purpose TEXT NOT NULL,
          request_count INTEGER NOT NULL DEFAULT 0,
          cost_usd REAL NOT NULL DEFAULT 0,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(user_id, utc_date, purpose)
        );
      `);
    },
  },
  {
    version: 4,
    name: 'durable crash-loop breaker state and revert-start markers',
    up: (d) => {
      d.db.exec(`
        CREATE TABLE IF NOT EXISTS workspace_crash_loops (
          session_id TEXT PRIMARY KEY,
          failures_json TEXT NOT NULL,
          open_count INTEGER NOT NULL DEFAULT 0,
          open_until INTEGER NOT NULL DEFAULT 0,
          last_error TEXT NOT NULL DEFAULT '',
          oom INTEGER NOT NULL DEFAULT 0
        );
      `);
      const cols = d.tableColumns('editor_sessions');
      // Undo draft whose revert-start has not succeeded yet: {shas, targetTitle, srcSessionId}
      if (!cols.has('revert_pending_json')) d.db.exec('ALTER TABLE editor_sessions ADD COLUMN revert_pending_json TEXT');
      // Last revert-start failure ('retryable:' prefix = the request never reached the runner)
      if (!cols.has('revert_start_error')) d.db.exec('ALTER TABLE editor_sessions ADD COLUMN revert_start_error TEXT');
    },
  },
  {
    version: 5,
    name: 'cache changed file paths per session for co-editor overlap detection',
    up: (d) => {
      const cols = d.tableColumns('editor_sessions');
      if (!cols.has('changed_files_json')) {
        d.db.exec('ALTER TABLE editor_sessions ADD COLUMN changed_files_json TEXT');
      }
    },
  },
  {
    version: 6,
    name: 'email intake: inbound/outbound mail, threads, aliases, staff editors',
    up: (d) => {
      const userCols = d.tableColumns('users');
      if (!userCols.has('is_staff_editor')) d.db.exec('ALTER TABLE users ADD COLUMN is_staff_editor INTEGER NOT NULL DEFAULT 0');
      const cols = d.tableColumns('editor_sessions');
      const addCol = (name: string, def: string) => {
        if (!cols.has(name)) d.db.exec(`ALTER TABLE editor_sessions ADD COLUMN ${name} ${def}`);
      };
      addCol('original_owner_user_id', 'TEXT');
      addCol('requested_by_email', 'TEXT');
      addCol('inbound_email_id', 'TEXT');
      addCol('email_thread_root', 'TEXT');
      addCol('published_by_user_id', 'TEXT');
      d.db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_inbound_email ON editor_sessions(inbound_email_id) WHERE inbound_email_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_sessions_thread_root ON editor_sessions(email_thread_root) WHERE email_thread_root IS NOT NULL;
        CREATE TABLE IF NOT EXISTS inbound_emails (
          id TEXT PRIMARY KEY,
          internet_message_id TEXT,
          folder TEXT NOT NULL DEFAULT 'inbox',
          from_address TEXT NOT NULL DEFAULT '',
          from_name TEXT NOT NULL DEFAULT '',
          subject TEXT NOT NULL DEFAULT '',
          received_at TEXT NOT NULL,
          verdict TEXT,
          user_id TEXT,
          authenticated INTEGER NOT NULL DEFAULT 0,
          spoof INTEGER NOT NULL DEFAULT 0,
          claimed_address TEXT,
          status TEXT NOT NULL DEFAULT 'processing',
          held_for_user_id TEXT,
          held_reason TEXT,
          session_id TEXT,
          root_session_id TEXT,
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          trace TEXT NOT NULL DEFAULT '',
          moved INTEGER NOT NULL DEFAULT 0,
          content_purged_at TEXT,
          courtesy_sent INTEGER NOT NULL DEFAULT 0,
          quoted_from TEXT,
          reviewed_by TEXT,
          reviewed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_inbound_status ON inbound_emails(status, received_at);
        CREATE INDEX IF NOT EXISTS idx_inbound_root ON inbound_emails(root_session_id, status);
        CREATE INDEX IF NOT EXISTS idx_inbound_msgid ON inbound_emails(internet_message_id);
        CREATE TABLE IF NOT EXISTS outbound_emails (
          message_id TEXT PRIMARY KEY,
          root_session_id TEXT,
          session_id TEXT,
          to_user_id TEXT,
          to_address TEXT NOT NULL,
          kind TEXT NOT NULL,
          subject TEXT NOT NULL DEFAULT '',
          sent_at TEXT NOT NULL,
          purged_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_outbound_to_kind ON outbound_emails(to_address, kind, sent_at);
        CREATE TABLE IF NOT EXISTS thread_messages (
          message_id TEXT PRIMARY KEY,
          root_session_id TEXT NOT NULL,
          direction TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_thread_messages_root ON thread_messages(root_session_id);
        CREATE TABLE IF NOT EXISTS email_threads (
          root_session_id TEXT PRIMARY KEY,
          last_activity_at TEXT NOT NULL,
          muted INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS email_aliases (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          address TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'pending',
          proposed_by TEXT,
          created_at TEXT NOT NULL,
          confirmed_at TEXT
        );
        CREATE TABLE IF NOT EXISTS scheduled_followups (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          run_at TEXT NOT NULL,
          instruction TEXT NOT NULL,
          created_by TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'scheduled',
          result_session_id TEXT,
          error TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_followups_due ON scheduled_followups(status, run_at);
        CREATE TABLE IF NOT EXISTS email_notify_state (
          user_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          last_sent_at TEXT NOT NULL,
          PRIMARY KEY(user_id, kind)
        );
      `);
    },
  },
  {
    version: 7,
    name: 'email diagnostics events',
    up: (d) => {
      d.db.exec(`
        CREATE TABLE IF NOT EXISTS email_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at TEXT NOT NULL,
          kind TEXT NOT NULL,
          level TEXT NOT NULL,
          summary TEXT NOT NULL,
          detail TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_email_events_at ON email_events(at);
      `);
    },
  },
  {
    version: 8,
    name: 'session title source',
    up: (d) => {
      const cols = d.tableColumns('editor_sessions');
      if (!cols.has('title_source')) {
        d.db.exec("ALTER TABLE editor_sessions ADD COLUMN title_source TEXT NOT NULL DEFAULT 'auto'");
      }
    },
  },
  {
    version: 9,
    name: 'session has_messages and last_summary',
    up: (d) => {
      const cols = d.tableColumns('editor_sessions');
      if (!cols.has('has_messages')) {
        d.db.exec('ALTER TABLE editor_sessions ADD COLUMN has_messages INTEGER NOT NULL DEFAULT 0');
        d.db.exec("UPDATE editor_sessions SET has_messages = 1 WHERE kind != 'browse'");
      }
      if (!cols.has('last_summary')) {
        d.db.exec('ALTER TABLE editor_sessions ADD COLUMN last_summary TEXT');
      }
    },
  },
  {
    version: 10,
    name: 'contributor roles and proposal workflow',
    up: (d) => {
      const userCols = d.tableColumns('users');
      if (!userCols.has('role')) {
        d.db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'editor'");
      }
      const allowCols = d.tableColumns('allowlist');
      if (!allowCols.has('role')) {
        d.db.exec("ALTER TABLE allowlist ADD COLUMN role TEXT NOT NULL DEFAULT 'editor'");
      }
      const sessCols = d.tableColumns('editor_sessions');
      if (!sessCols.has('proposal_status')) {
        d.db.exec("ALTER TABLE editor_sessions ADD COLUMN proposal_status TEXT NOT NULL DEFAULT 'none'");
      }
      if (!sessCols.has('proposal_note')) {
        d.db.exec('ALTER TABLE editor_sessions ADD COLUMN proposal_note TEXT');
      }
      if (!sessCols.has('proposal_submitted_at')) {
        d.db.exec('ALTER TABLE editor_sessions ADD COLUMN proposal_submitted_at TEXT');
      }
      if (!sessCols.has('proposal_feedback')) {
        d.db.exec('ALTER TABLE editor_sessions ADD COLUMN proposal_feedback TEXT');
      }
      if (!sessCols.has('proposal_reviewed_by_user_id')) {
        d.db.exec('ALTER TABLE editor_sessions ADD COLUMN proposal_reviewed_by_user_id TEXT');
      }
      if (!sessCols.has('proposal_reviewed_at')) {
        d.db.exec('ALTER TABLE editor_sessions ADD COLUMN proposal_reviewed_at TEXT');
      }
      if (!sessCols.has('proposal_verified_sha')) {
        d.db.exec('ALTER TABLE editor_sessions ADD COLUMN proposal_verified_sha TEXT');
      }
    },
  },
  {
    version: 11,
    name: 'proposal verified head sha',
    up: (d) => {
      const sessCols = d.tableColumns('editor_sessions');
      if (!sessCols.has('proposal_verified_sha')) {
        d.db.exec('ALTER TABLE editor_sessions ADD COLUMN proposal_verified_sha TEXT');
      }
    },
  },
  {
    version: 12,
    name: 'proposal review comments thread',
    up: (d) => {
      d.db.exec(`
        CREATE TABLE IF NOT EXISTS proposal_comments (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES editor_sessions(id) ON DELETE CASCADE,
          author_user_id TEXT NOT NULL REFERENCES users(id),
          author_role TEXT NOT NULL DEFAULT 'editor',
          kind TEXT NOT NULL DEFAULT 'comment',
          body TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_proposal_comments_session
          ON proposal_comments(session_id, created_at);
      `);
      const commentCols = d.tableColumns('proposal_comments');
      if (!commentCols.has('author_role')) {
        d.db.exec("ALTER TABLE proposal_comments ADD COLUMN author_role TEXT NOT NULL DEFAULT 'editor'");
      }
    },
  },
  {
    version: 13,
    name: 'self-improvement groundwork: sides and transcript captures',
    up: (d) => {
      const sessCols = d.tableColumns('editor_sessions');
      if (!sessCols.has('side')) {
        d.db.exec("ALTER TABLE editor_sessions ADD COLUMN side TEXT NOT NULL DEFAULT 'normal'");
      }
      const userCols = d.tableColumns('users');
      if (!userCols.has('side')) {
        d.db.exec("ALTER TABLE users ADD COLUMN side TEXT NOT NULL DEFAULT 'normal'");
      }
      d.db.exec(`
        CREATE TABLE IF NOT EXISTS transcript_captures (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL REFERENCES editor_sessions(id) ON DELETE CASCADE,
          transcript_json TEXT NOT NULL,
          captured_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_transcript_captures_session ON transcript_captures(session_id, id);
      `);
    },
  },
  {
    version: 14,
    name: 'self-improvement: reports, changes, builds, jobs, spend, audit',
    up: (d) => {
      d.db.exec(IMPROVEMENTS_SCHEMA_SQL);
    },
  },
  // ---- draft moves (removed; migration 17 drops the table): its own step, nothing else ----
  {
    version: 15,
    name: 'draft handoff notes',
    up: (d) => {
      d.db.exec(`
        CREATE TABLE IF NOT EXISTS draft_handoffs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL REFERENCES editor_sessions(id) ON DELETE CASCADE,
          from_session_id TEXT NOT NULL,
          from_title TEXT NOT NULL DEFAULT '',
          reason TEXT NOT NULL,
          source TEXT NOT NULL,
          note TEXT NOT NULL,
          transcript_json TEXT,
          head_sha TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_draft_handoffs_session ON draft_handoffs(session_id, id);
        CREATE INDEX IF NOT EXISTS idx_draft_handoffs_from ON draft_handoffs(from_session_id, id);
      `);
    },
  },
  {
    version: 16,
    name: 'self-improvement: last checked commit of a slow-lane change',
    up: (d) => {
      if (!d.tableColumns('improvement_changes').has('verified_sha')) {
        d.db.exec('ALTER TABLE improvement_changes ADD COLUMN verified_sha TEXT');
      }
    },
  },
  // ---- the AI developer, the improved version and draft moves were removed: only reports stay ----
  {
    version: 17,
    name: 'remove the AI developer, the improved version and draft moves (reports stay)',
    up: (d) => {
      // Tables only those features used. The report tables, their messages, followers, uploads
      // and the activity log (improvement_audit) stay.
      d.db.exec(`
        DROP TABLE IF EXISTS improvement_changes;
        DROP TABLE IF EXISTS improvement_builds;
        DROP TABLE IF EXISTS improvement_jobs;
        DROP TABLE IF EXISTS improvement_spend;
        DROP TABLE IF EXISTS improvement_invitations;
        DROP TABLE IF EXISTS improvement_user_state;
        DROP TABLE IF EXISTS improvement_answer_tokens;
        DROP TABLE IF EXISTS transcript_captures;
        DROP TABLE IF EXISTS draft_handoffs;
      `);
      const dropColumns = (table: string, columns: string[]) => {
        const have = d.tableColumns(table);
        for (const column of columns) {
          if (have.has(column)) d.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
        }
      };
      dropColumns('editor_sessions', ['side']);
      dropColumns('users', ['side']);
      if (d.tableColumns('improvement_reports').size > 0) {
        // A report is open (`filed`) or `closed`. What the developer had finished is closed; the
        // rest, including what waited for the maintainer, stays open for the editors to read.
        d.db.exec(`
          UPDATE improvement_reports SET status = 'closed' WHERE status IN ('released', 'withdrawn');
          UPDATE improvement_reports SET status = 'filed' WHERE status NOT IN ('filed', 'closed');
        `);
        dropColumns('improvement_reports', [
          'triage_outcome',
          'duplicate_of',
          'spend_usd',
          'question_stage',
          'question_audience',
          'question_asked_at',
          'best_guess',
          'progress_text',
          'feedback',
          'hold_note_day',
        ]);
      }
      if (d.tableColumns('improvement_messages').size > 0) {
        // Questions put to the editors only (a choice between two requests) were the developer's;
        // every other message stays, and questions and answers become ordinary messages.
        if (d.tableColumns('improvement_messages').has('audience')) {
          d.db.exec("DELETE FROM improvement_messages WHERE audience = 'editors'");
        }
        d.db.exec("UPDATE improvement_messages SET kind = 'message' WHERE kind IN ('question', 'answer')");
        dropColumns('improvement_messages', ['audience']);
      }
      // The developer's settings (pause, daily cap, working hours, models, the admin's switch) and
      // the module's markers; the clean-up marker is written again at its next run.
      d.db.exec("DELETE FROM settings WHERE key LIKE 'improvements.%'");
    },
  },
  // ---- Halley Help replaces the reports: reports become help cases, the old tables go ----
  {
    version: 18,
    name: 'Halley Help: help cases replace reports',
    up: (d) => {
      d.db.exec(HELP_SCHEMA_SQL);
      if (d.tableColumns('improvement_reports').size > 0) {
        // Every report becomes a case with a code of its own (made here, from its date), so
        // nothing anyone filed is lost. Pictures attached to reports are not kept.
        const reports = d.db
          .prepare('SELECT id, kind, title, body, reporter_email, filed_by_email, on_behalf_of, inbound_email_id, session_id, status, created_at, updated_at FROM improvement_reports ORDER BY number')
          .all() as Array<Record<string, string | null>>;
        const taken = new Set<string>();
        const insert = d.db.prepare(
          `INSERT INTO help_cases (id, code, moment, source, stage, person_email, filed_by_email, on_behalf_of, inbound_email_id, session_id, words, created_at, updated_at)
           VALUES (?, ?, ?, 'migrated', 'received', ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        let n = 0;
        for (const r of reports) {
          const at = Date.parse(r.created_at ?? '') || 0;
          const code = makeReferenceCode({ atMs: at, deviceId: 'MM', random: () => (n++ % 576) / 576, taken });
          taken.add(code);
          const words = `${r.title ?? ''}\n\n${r.body ?? ''}${r.status === 'closed' ? '\n\n(This report was closed.)' : ''}`.trim();
          const v = (k: string) => r[k] ?? null;
          insert.run(v('id'), code, r.kind === 'feature' ? 'idea' : 'broken', v('reporter_email'), v('filed_by_email'), v('on_behalf_of'), v('inbound_email_id'), v('session_id'), words, v('created_at'), v('updated_at'));
        }
        if (d.tableColumns('improvement_messages').size > 0) {
          d.db.exec(`
            INSERT INTO help_case_messages (id, seq, case_id, author, body, created_at)
              SELECT m.id, m.seq, m.report_id, m.author, m.body, m.created_at FROM improvement_messages m
              WHERE m.report_id IN (SELECT id FROM help_cases);
          `);
        }
      }
      d.db.exec(`
        DROP TABLE IF EXISTS improvement_reports;
        DROP TABLE IF EXISTS improvement_messages;
        DROP TABLE IF EXISTS improvement_followers;
        DROP TABLE IF EXISTS improvement_uploads;
        DROP TABLE IF EXISTS improvement_audit;
      `);
      d.db.exec("DELETE FROM settings WHERE key LIKE 'improvements.%'");
    },
  },
  // ---- Halley Help, walking alongside: goals, repairs, a person, watching, the agent ----
  {
    version: 19,
    name: 'Halley Help: goals, repairs, asking a person, watching, the agent',
    up: (d) => {
      const have = d.tableColumns('help_cases');
      for (const [column, type] of HELP_CASE_COLUMNS_V19) {
        if (!have.has(column)) d.db.exec(`ALTER TABLE help_cases ADD COLUMN ${column} ${type}`);
      }
      d.db.exec('CREATE INDEX IF NOT EXISTS idx_help_cases_fingerprint ON help_cases(fingerprint)');
    },
  },
  // ---- Halley Help, feedback and GitHub: issues, the outbox, email threads, retention ----
  {
    version: 20,
    name: 'Halley Help: issues, the outbox, questions from the developer, email threads',
    up: (d) => {
      d.db.exec(HELP_SCHEMA_V20_SQL);
      const have = d.tableColumns('help_cases');
      for (const [column, type] of HELP_CASE_COLUMNS_V20) {
        if (!have.has(column)) d.db.exec(`ALTER TABLE help_cases ADD COLUMN ${column} ${type}`);
      }
      d.db.exec('CREATE INDEX IF NOT EXISTS idx_help_cases_issue ON help_cases(issue_id)');
    },
  },
  // ---- Halley Help, broken days: the waiting tray, outages, (identity claims removed, decision 63) ----
  {
    version: 21,
    name: 'Halley Help: outages, the waiting tray, cases filed while signed out',
    up: (d) => {
      d.db.exec(HELP_SCHEMA_V21_SQL);
      const have = d.tableColumns('help_cases');
      for (const [column, type] of HELP_CASE_COLUMNS_V21) {
        if (!have.has(column)) d.db.exec(`ALTER TABLE help_cases ADD COLUMN ${column} ${type}`);
      }
    },
  },
  // ---- Halley Help, replay: what each case's replay keeps, and the reproduction rerun after a fix ----
  {
    version: 22,
    name: 'Halley Help: replays and "Replay now passes"',
    up: (d) => {
      const cases = d.tableColumns('help_cases');
      for (const [column, type] of HELP_CASE_COLUMNS_V22) {
        if (!cases.has(column)) d.db.exec(`ALTER TABLE help_cases ADD COLUMN ${column} ${type}`);
      }
      const issues = d.tableColumns('help_issues');
      for (const [column, type] of HELP_ISSUE_COLUMNS_V22) {
        if (!issues.has(column)) d.db.exec(`ALTER TABLE help_issues ADD COLUMN ${column} ${type}`);
      }
    },
  },
  // ---- Halley Help: columns added by earlier migrations ----
  {
    version: 23,
    name: 'Halley Help: practice marks and held-back fields',
    up: (d) => {
      const add = (table: string, cols: ReadonlyArray<[string, string]>) => {
        const have = d.tableColumns(table);
        for (const [column, type] of cols) if (!have.has(column)) d.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      };
      add('help_cases', HELP_CASE_COLUMNS_V23);
      add('help_outages', HELP_OUTAGE_COLUMNS_V23);
      add('help_issues', HELP_ISSUE_COLUMNS_V23);
    },
  },
  // ---- Halley Help, fix round 3: the build an issue opened on (the replay check's "reported build") ----
  {
    version: 24,
    name: 'Halley Help: the reported build on an issue',
    up: (d) => {
      const have = d.tableColumns('help_issues');
      for (const [column, type] of HELP_ISSUE_COLUMNS_V24) if (!have.has(column)) d.db.exec(`ALTER TABLE help_issues ADD COLUMN ${column} ${type}`);
    },
  },
  // ---- Halley Help, the owner's scope cuts (decisions 58 to 67): what was removed leaves the database ----
  {
    version: 25,
    name: 'Halley Help: scope cuts',
    up: (d) => {
      for (const table of HELP_CUT_TABLES_V25) d.db.exec(`DROP TABLE IF EXISTS ${table}`);
      for (const key of HELP_CUT_SETTINGS_V25) d.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
      for (const [table, column] of HELP_CUT_COLUMNS_V25) {
        if (!d.tableColumns(table).has(column)) continue;
        const indexes = d.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql LIKE ?`).all(table, `%${column}%`) as Array<{ name: string }>;
        for (const i of indexes) d.db.exec(`DROP INDEX IF EXISTS ${i.name}`);
        d.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      }
    },
  },
  // ---- Halley Help, fix round 4 (decision 69): the office card's "printed" mark goes ----
  {
    version: 26,
    name: 'Halley Help: no office card printed mark',
    up: (d) => {
      for (const key of HELP_CUT_SETTINGS_V26) d.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    },
  },
  // ---- Halley Help, decision 83: no automatically written technical summary ----
  {
    version: 27,
    name: 'Halley Help: no technical summary',
    up: (d) => {
      for (const [table, column] of HELP_CUT_COLUMNS_V27) if (d.tableColumns(table).has(column)) d.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    },
  },
  // ---- Halley Help, decision 83's leftover: `after_recovery` repeated `brain` ----
  {
    version: 28,
    name: 'Halley Help: no after-recovery flag',
    up: (d) => {
      for (const [table, column] of HELP_CUT_COLUMNS_V28) if (d.tableColumns(table).has(column)) d.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    },
  },
  // ---- Email: mailing lists Halley watches, and the draft a conversation last showed ----
  {
    version: 29,
    name: 'email: watched mailing lists, conversations',
    up: (d) => {
      for (const table of ['inbound_emails', 'email_threads']) {
        if (!d.tableColumns(table).has('list_address')) d.db.exec(`ALTER TABLE ${table} ADD COLUMN list_address TEXT`);
      }
      if (!d.tableColumns('email_threads').has('shown_card')) d.db.exec('ALTER TABLE email_threads ADD COLUMN shown_card TEXT');
    },
  },
  {
    version: 30,
    name: 'expired drafts that were reopened are normal drafts again',
    up: (d) => {
      // Opening an expired draft used to start a new workspace for it and leave the mark in place, so
      // new work there was neither backed up nor openable once expired drafts stopped starting.
      d.db.exec(`
        UPDATE editor_sessions SET volume_expired_at = NULL
        WHERE volume_expired_at IS NOT NULL AND last_active_at > volume_expired_at
          AND status NOT IN ('published', 'merged')
      `);
    },
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;

export class ControlPlaneDb {
  readonly db: DatabaseSync;
  /** Prepared statements cached per SQL string: preparing is the dominant cost of a point query. */
  private statementCache = new Map<string, StatementSync>();
  private txDepth = 0;
  /** sessionId → epoch ms of the last last_active_at write done via touchSessionActivity. */
  private lastActivityWriteAt = new Map<string, number>();

  readonly path: string;

  private readonly clock: Clock;
  private readonly randomUUID: () => string;

  constructor(
    dbPath: string,
    private config: HalleyConfig,
    deps: { clock?: Clock; randomUUID?: () => string } = {},
  ) {
    this.clock = deps.clock ?? realClock;
    this.randomUUID = deps.randomUUID ?? (() => crypto.randomUUID());
    this.path = dbPath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.migrate();
    this.seedAllowlist();
  }

  /** Current time as an ISO-8601 string, from the injected clock. */
  nowIso(): string {
    return new Date(this.clock.now()).toISOString();
  }

  /** Today's UTC date (YYYY-MM-DD), from the injected clock. */
  private todayUtc(): string {
    return this.nowIso().slice(0, 10);
  }

  close(): void {
    this.statementCache.clear();
    if (!this.db.isOpen) return;
    try {
      this.db.close();
    } catch (err) {
      ignore(err, 'closing the database failed');
    }
  }

  /** Cheap liveness probe: a trivial query on the shared connection. */
  ping(): boolean {
    try {
      return this.db.isOpen && (this.prepared('SELECT 1 AS ok').get() as { ok: number } | undefined)?.ok === 1;
    } catch (err) {
      ignore(err, 'database ping failed', {}, 'debug');
      return false;
    }
  }

  /** Returns a cached prepared statement for `sql` (prepared once per distinct SQL string). */
  prepared(sql: string): StatementSync {
    let stmt = this.statementCache.get(sql);
    if (!stmt) {
      if (this.statementCache.size >= MAX_CACHED_STATEMENTS) this.statementCache.clear();
      stmt = this.db.prepare(sql);
      this.statementCache.set(sql, stmt);
    }
    return stmt;
  }

  /**
   * Marks a session as active (`last_active_at = now`), writing at most once per `minIntervalMs`
   * per session. Hot paths (every preview asset, every LLM call, every chat frame) use this so
   * idle tracking costs ~0 writes per request. Returns true when a write happened.
   * Does not bump state_version: activity is not a state change.
   */
  touchSessionActivity(sessionId: string, nowMs = this.clock.now(), minIntervalMs = ACTIVITY_WRITE_INTERVAL_MS): boolean {
    const prev = this.lastActivityWriteAt.get(sessionId);
    if (prev !== undefined && nowMs - prev < minIntervalMs) return false;
    this.lastActivityWriteAt.set(sessionId, nowMs);
    if (this.lastActivityWriteAt.size > 10_000) {
      // Bound memory: drop entries old enough that they would not throttle anything anyway.
      for (const [id, at] of this.lastActivityWriteAt) {
        if (nowMs - at >= minIntervalMs) this.lastActivityWriteAt.delete(id);
      }
    }
    this.prepared('UPDATE editor_sessions SET last_active_at = ? WHERE id = ?').run(
      new Date(nowMs).toISOString(),
      sessionId,
    );
    return true;
  }

  /**
   * Runs `fn` inside a single SQLite write transaction (BEGIN IMMEDIATE). Nested calls join the
   * outer transaction. `fn` must be synchronous: never await inside a transaction.
   */
  transaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      this.txDepth += 1;
      try {
        return fn();
      } finally {
        this.txDepth -= 1;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this.txDepth = 1;
    try {
      const result = fn();
      if (result && typeof (result as { then?: unknown }).then === 'function') {
        throw new Error('db.transaction callback must be synchronous');
      }
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      if (this.db.isOpen && this.db.isTransaction) {
        try {
          this.db.exec('ROLLBACK');
        } catch (rollbackErr) {
          ignore(rollbackErr, 'rollback failed; surfacing the original error');
        }
      }
      // else: SQLite already rolled back (e.g. SQLITE_FULL) or the db was closed: nothing to undo
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  /** Applied migrations, newest last (`schema_version` holds one row per applied version). */
  schemaVersion(): number {
    const row = this.prepared('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null } | undefined;
    return row?.v ?? 0;
  }

  /**
   * Runs every migration newer than the recorded schema version, in order, each in its own
   * transaction. Migration 1 is the pre-versioning schema and is idempotent, so databases created
   * before `schema_version` existed are adopted safely.
   */
  private migrate(): void {
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)',
    );
    const current = this.schemaVersion();
    for (const m of MIGRATIONS) {
      if (m.version <= current) continue;
      this.transaction(() => {
        m.up(this);
        this.prepared('INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)').run(
          m.version,
          m.name,
          this.nowIso(),
        );
      });
    }

    const existingCap = this.prepared('SELECT value FROM settings WHERE key = ?')
      .get('daily_cost_cap_usd') as { value: string } | undefined;
    if (!existingCap) {
      this.prepared('INSERT INTO settings (key, value) VALUES (?, ?)')
        .run('daily_cost_cap_usd', String(this.config.dailyCostCapUsd));
    }
  }

  /** Columns of `table` (used by idempotent ADD COLUMN migrations). */
  tableColumns(table: string): Set<string> {
    return new Set(
      (this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name),
    );
  }

  /**
   * Retention: spend_events older than `retentionDays` are rolled up into spend_daily_purpose
   * (per user/day/purpose) and daily_spend (backfilled only where missing: recordSpend already
   * keeps it current), then deleted. Returns the number of events removed.
   */
  pruneSpendEvents(retentionDays: number, nowMs = this.clock.now()): number {
    const cutoff = new Date(nowMs - retentionDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    return this.transaction(() => {
      this.prepared(
        `INSERT INTO spend_daily_purpose (user_id, utc_date, purpose, request_count, cost_usd, input_tokens, output_tokens)
         SELECT user_id, utc_date, purpose, COUNT(*), COALESCE(SUM(cost_usd), 0), COALESCE(SUM(input_tokens), 0), COALESCE(SUM(output_tokens), 0)
         FROM spend_events WHERE utc_date < ?
         GROUP BY user_id, utc_date, purpose
         ON CONFLICT(user_id, utc_date, purpose) DO UPDATE SET
           request_count = request_count + excluded.request_count,
           cost_usd = cost_usd + excluded.cost_usd,
           input_tokens = input_tokens + excluded.input_tokens,
           output_tokens = output_tokens + excluded.output_tokens`,
      ).run(cutoff);
      this.prepared(
        `INSERT INTO daily_spend (user_id, utc_date, cost_usd, input_tokens, output_tokens, extra_granted_usd)
         SELECT user_id, utc_date, COALESCE(SUM(cost_usd), 0), COALESCE(SUM(input_tokens), 0), COALESCE(SUM(output_tokens), 0), 0
         FROM spend_events WHERE utc_date < ?
         GROUP BY user_id, utc_date
         ON CONFLICT(user_id, utc_date) DO NOTHING`,
      ).run(cutoff);
      return Number(this.prepared('DELETE FROM spend_events WHERE utc_date < ?').run(cutoff).changes);
    });
  }

  private seedAllowlist(): void {
    const now = this.nowIso();
    const insert = this.prepared(
      'INSERT OR IGNORE INTO allowlist (id, kind, value, added_by, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    for (const email of [...this.config.adminEmails, ...this.config.allowedEmails]) {
      insert.run(this.randomUUID(), 'email', email.toLowerCase(), 'env', now);
    }
    for (const domain of this.config.allowedDomains) {
      insert.run(this.randomUUID(), 'domain', domain.toLowerCase(), 'env', now);
    }
  }

  isEmailAllowed(email: string): boolean {
    const norm = email.trim().toLowerCase();
    if (this.config.adminEmails.includes(norm)) return true;
    const domain = norm.split('@')[1] ?? '';
    const row = this.prepared(
        "SELECT 1 FROM allowlist WHERE (kind = 'email' AND value = ?) OR (kind = 'domain' AND value = ?) LIMIT 1",
      )
      .get(norm, domain);
    return Boolean(row);
  }

  resolveAllowlistRole(email: string): UserRole {
    const norm = email.trim().toLowerCase();
    if (this.config.adminEmails.includes(norm)) return 'editor';
    const exact = this.prepared("SELECT role FROM allowlist WHERE kind = 'email' AND value = ? LIMIT 1")
      .get(norm) as { role?: string } | undefined;
    if (exact) return exact.role === 'contributor' ? 'contributor' : 'editor';
    const domain = norm.split('@')[1] ?? '';
    if (domain) {
      const dom = this.prepared("SELECT role FROM allowlist WHERE kind = 'domain' AND value = ? LIMIT 1")
        .get(domain) as { role?: string } | undefined;
      if (dom) return dom.role === 'contributor' ? 'contributor' : 'editor';
    }
    return 'editor';
  }

  private normalizeUserRow(row: {
    id: string;
    email: string;
    name: string;
    picture: string | null;
    is_admin: number;
    is_staff_editor?: number;
    role?: string;
    persona?: string;
  }): UserDto {
    const isAdmin = row.is_admin === 1;
    const isStaffEditor = isAdmin || row.is_staff_editor === 1;
    const role: UserRole = isAdmin || isStaffEditor ? 'editor' : row.role === 'contributor' ? 'contributor' : 'editor';
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      picture: row.picture,
      isAdmin,
      isStaffEditor,
      role,
      persona: row.persona === 'developer' ? 'developer' : 'non-technical',
    };
  }

  upsertUser(input: { email: string; name: string; picture: string | null }): UserDto {
    const email = input.email.trim().toLowerCase();
    const now = this.nowIso();
    const isAdminEnv = this.config.adminEmails.includes(email);

    const existing = this.prepared('SELECT * FROM users WHERE email = ?')
      .get(email) as
      | { id: string; email: string; name: string; picture: string | null; is_admin: number; is_staff_editor?: number; role?: string; persona?: string }
      | undefined;

    if (existing) {
      const nextAdmin = isAdminEnv ? 1 : existing.is_admin;
      const nextRole: UserRole = nextAdmin === 1 || existing.is_staff_editor === 1
        ? 'editor'
        : existing.role === 'contributor'
          ? 'contributor'
          : 'editor';
      this.prepared('UPDATE users SET name = ?, picture = ?, is_admin = ?, role = ?, last_login_at = ? WHERE id = ?')
        .run(input.name, input.picture, nextAdmin, nextRole, now, existing.id);
      return this.normalizeUserRow({
        ...existing,
        name: input.name,
        picture: input.picture,
        is_admin: nextAdmin,
        role: nextRole,
      });
    }

    const id = this.randomUUID();
    const isAdmin = isAdminEnv ? 1 : 0;
    const role: UserRole = isAdmin === 1 ? 'editor' : this.resolveAllowlistRole(email);
    this.prepared(
        'INSERT INTO users (id, email, name, picture, is_admin, role, persona, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, email, input.name, input.picture, isAdmin, role, 'non-technical', now, now);

    return {
      id,
      email,
      name: input.name,
      picture: input.picture,
      isAdmin: isAdmin === 1,
      isStaffEditor: isAdmin === 1,
      role,
      persona: 'non-technical',
    };
  }

  getUserById(id: string): UserDto | null {
    const row = this.prepared('SELECT * FROM users WHERE id = ?').get(id) as
      | { id: string; email: string; name: string; picture: string | null; is_admin: number; is_staff_editor?: number; role?: string; persona?: string }
      | undefined;
    if (!row) return null;
    return this.normalizeUserRow(row);
  }

  listUsers(): UserDto[] {
    const rows = this.prepared('SELECT * FROM users ORDER BY email ASC').all() as Array<{
      id: string;
      email: string;
      name: string;
      picture: string | null;
      is_admin: number;
      is_staff_editor?: number;
      role?: string;
      persona?: string;
    }>;
    return rows.map((r) => this.normalizeUserRow(r));
  }

  setUserPersona(userId: string, persona: 'non-technical' | 'developer'): void {
    this.prepared('UPDATE users SET persona = ? WHERE id = ?').run(persona, userId);
  }

  setUserStaffEditor(userId: string, isStaffEditor: boolean): void {
    if (isStaffEditor) {
      this.prepared("UPDATE users SET is_staff_editor = 1, role = 'editor' WHERE id = ?").run(userId);
    } else {
      this.prepared('UPDATE users SET is_staff_editor = 0 WHERE id = ?').run(userId);
    }
  }

  setUserRole(userId: string, role: UserRole): { ok: true; user: UserDto } | { ok: false; error: string } {
    const existing = this.getUserById(userId);
    if (!existing) return { ok: false, error: 'User not found.' };
    if (existing.isAdmin && role === 'contributor') {
      return { ok: false, error: 'Admins always have full access and cannot be set to Contributor.' };
    }
    if (role === 'contributor') {
      this.prepared("UPDATE users SET role = 'contributor', is_staff_editor = 0 WHERE id = ?").run(userId);
    } else {
      this.prepared("UPDATE users SET role = 'editor' WHERE id = ?").run(userId);
    }
    return { ok: true, user: this.getUserById(userId)! };
  }

  getUserByEmail(email: string): UserDto | null {
    const row = this.prepared('SELECT id FROM users WHERE email = ?').get(email.trim().toLowerCase()) as { id: string } | undefined;
    return row ? this.getUserById(row.id) : null;
  }

  setUserAdmin(userId: string, isAdmin: boolean): void {
    if (isAdmin) {
      this.prepared("UPDATE users SET is_admin = 1, role = 'editor' WHERE id = ?").run(userId);
    } else {
      this.prepared('UPDATE users SET is_admin = 0 WHERE id = ?').run(userId);
    }
  }

  listAllowlist(): AllowlistEntryDto[] {
    const rows = this.prepared('SELECT * FROM allowlist ORDER BY kind ASC, value ASC')
      .all() as Array<{
      id: string;
      kind: 'email' | 'domain';
      value: string;
      role?: string;
      added_by: string | null;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      value: r.value,
      role: r.role === 'contributor' ? 'contributor' : 'editor',
      addedBy: r.added_by,
      createdAt: r.created_at,
    }));
  }

  addAllowlist(kind: 'email' | 'domain', value: string, addedBy: string, role: UserRole = 'editor'): AllowlistEntryDto {
    const clean = value.trim().toLowerCase().replace(/^@/, '');
    const id = this.randomUUID();
    const now = this.nowIso();
    this.prepared(
      `INSERT INTO allowlist (id, kind, value, role, added_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(kind, value) DO UPDATE SET role = excluded.role`,
    ).run(id, kind, clean, role, addedBy, now);
    const saved = this.prepared('SELECT * FROM allowlist WHERE kind = ? AND value = ?').get(kind, clean) as {
      id: string;
      kind: 'email' | 'domain';
      value: string;
      role?: string;
      added_by: string | null;
      created_at: string;
    };
    return {
      id: saved.id,
      kind: saved.kind,
      value: saved.value,
      role: saved.role === 'contributor' ? 'contributor' : 'editor',
      addedBy: saved.added_by,
      createdAt: saved.created_at,
    };
  }

  removeAllowlist(id: string): void {
    this.prepared('DELETE FROM allowlist WHERE id = ?').run(id);
  }

  getDailyCapUsd(): number {
    const row = this.prepared('SELECT value FROM settings WHERE key = ?')
      .get('daily_cost_cap_usd') as { value: string } | undefined;
    return row ? Number(row.value) : this.config.dailyCostCapUsd;
  }

  setDailyCapUsd(cap: number): void {
    this.prepared('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run('daily_cost_cap_usd', String(cap));
  }

  getModelConfigOverride(): Partial<import('@halley/shared').UpdateRuntimeModelConfigRequestDto> | null {
    const row = this.prepared('SELECT value FROM settings WHERE key = ?')
      .get('llm_model_config') as { value: string } | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return parsed as Partial<import('@halley/shared').UpdateRuntimeModelConfigRequestDto>;
    } catch (err) {
      ignore(err, 'db: invalid llm_model_config JSON in settings table');
      return null;
    }
  }

  setModelConfigOverride(cfg: import('@halley/shared').UpdateRuntimeModelConfigRequestDto): void {
    this.prepared('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run('llm_model_config', JSON.stringify(cfg));
  }

  clearModelConfigOverride(): void {
    this.prepared('DELETE FROM settings WHERE key = ?').run('llm_model_config');
  }

  getSpendStatus(userId: string, utcDate = this.todayUtc()): SpendStatusDto {
    const cap = this.getDailyCapUsd();
    const row = this.prepared('SELECT cost_usd, extra_granted_usd FROM daily_spend WHERE user_id = ? AND utc_date = ?')
      .get(userId, utcDate) as { cost_usd: number; extra_granted_usd: number } | undefined;
    const spent = row?.cost_usd ?? 0;
    const extra = row?.extra_granted_usd ?? 0;
    return {
      spentTodayUsd: Number(spent.toFixed(4)),
      dailyCapUsd: cap,
      extraGrantedUsd: extra,
      capped: spent >= cap + extra,
    };
  }

  recordSpend(
    userId: string,
    costUsd: number,
    inputTokens: number,
    outputTokens: number,
    utcDate = this.todayUtc(),
    meta?: { sessionId?: string; purpose?: string; model?: string },
  ): SpendStatusDto {
    this.prepared(
        `INSERT INTO daily_spend (user_id, utc_date, cost_usd, input_tokens, output_tokens, extra_granted_usd)
         VALUES (?, ?, ?, ?, ?, 0)
         ON CONFLICT(user_id, utc_date) DO UPDATE SET
           cost_usd = cost_usd + excluded.cost_usd,
           input_tokens = input_tokens + excluded.input_tokens,
           output_tokens = output_tokens + excluded.output_tokens`,
      )
      .run(userId, utcDate, costUsd, inputTokens, outputTokens);
    if (meta) {
      this.prepared(
          `INSERT INTO spend_events (id, user_id, session_id, utc_date, purpose, model, cost_usd, input_tokens, output_tokens, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          this.randomUUID(),
          userId,
          meta.sessionId ?? null,
          utcDate,
          meta.purpose ?? 'chat',
          meta.model ?? '',
          costUsd,
          inputTokens,
          outputTokens,
          this.nowIso(),
        );
    }
    return this.getSpendStatus(userId, utcDate);
  }

  listTodaySpendByPurpose(utcDate = this.todayUtc()) {
    return this.prepared(
        `SELECT purpose,
                COUNT(*) as requestCount,
                COALESCE(SUM(cost_usd), 0) as costUsd,
                COALESCE(SUM(input_tokens), 0) as inputTokens,
                COALESCE(SUM(output_tokens), 0) as outputTokens
         FROM spend_events
         WHERE utc_date = ?
         GROUP BY purpose
         ORDER BY costUsd DESC`,
      )
      .all(utcDate) as Array<{
      purpose: string;
      requestCount: number;
      costUsd: number;
      inputTokens: number;
      outputTokens: number;
    }>;
  }

  grantExtraSpend(userId: string, extraUsd: number, utcDate = this.todayUtc()): void {
    this.prepared(
        `INSERT INTO daily_spend (user_id, utc_date, cost_usd, input_tokens, output_tokens, extra_granted_usd)
         VALUES (?, ?, 0, 0, 0, ?)
         ON CONFLICT(user_id, utc_date) DO UPDATE SET
           extra_granted_usd = extra_granted_usd + excluded.extra_granted_usd`,
      )
      .run(userId, utcDate, extraUsd);
  }

  listTodaySpendByUser(utcDate = this.todayUtc()) {
    return this.prepared(
        `SELECT u.id as userId, u.email, u.name, u.is_admin as isAdmin,
                COALESCE(d.cost_usd, 0) as costUsd,
                COALESCE(d.input_tokens, 0) as inputTokens,
                COALESCE(d.output_tokens, 0) as outputTokens,
                COALESCE(d.extra_granted_usd, 0) as extraGrantedUsd
         FROM users u
         LEFT JOIN daily_spend d ON d.user_id = u.id AND d.utc_date = ?
         ORDER BY costUsd DESC, u.email ASC`,
      )
      .all(utcDate);
  }

  createSession(input: {
    id: string;
    title: string;
    slug: string;
    kind?: SessionKind;
    parentSessionId?: string | null;
    revertsSha?: string | null;
    revertReason?: string | null;
    ownerUserId: string;
    repo: string;
    baseBranch: string;
    workingBranch: string;
    baseSha?: string;
    volumeName: string;
    workspaceTokenHash: string;
  }): SessionRecord {
    const now = this.nowIso();
    this.tokenMisses.clear();
    const kind = input.kind ?? 'edit';
    const hasMessages = kind === 'browse' ? 0 : 1;
    this.prepared(
        `INSERT INTO editor_sessions (
           id, title, slug, kind, parent_session_id, reverts_sha, revert_reason,
           owner_user_id, repo, base_branch, working_branch, base_sha,
           status, publish_state, volume_name, workspace_token_hash, has_messages, last_active_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'starting', 'idle', ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.title,
        input.slug,
        kind,
        input.parentSessionId ?? null,
        input.revertsSha ?? null,
        input.revertReason ?? null,
        input.ownerUserId,
        input.repo,
        input.baseBranch,
        input.workingBranch,
        input.baseSha ?? '',
        input.volumeName,
        input.workspaceTokenHash,
        hasMessages,
        now,
        now,
      );
    return this.getSession(input.id)!;
  }

  getSession(id: string): SessionRecord | null {
    const row = this.prepared(
        `SELECT s.*, u.name as owner_name, u.email as owner_email, u.picture as owner_picture, u.role as owner_role,
                ou.name as original_owner_name,
                ru.name as proposal_reviewed_by_name,
                pu.name as published_by_name
         FROM editor_sessions s
         JOIN users u ON u.id = s.owner_user_id
         LEFT JOIN users ou ON ou.id = s.original_owner_user_id
         LEFT JOIN users ru ON ru.id = s.proposal_reviewed_by_user_id
         LEFT JOIN users pu ON pu.id = s.published_by_user_id
         WHERE s.id = ?`,
      )
      .get(id) as SessionRecord | undefined;
    return row ?? null;
  }

  /** Returns the session only if `viewer` is allowed to see it (enforces Browse & Ask and Contributor isolation). */
  getVisibleSession(
    id: string,
    viewer: Pick<UserDto, 'id'> & Partial<Pick<UserDto, 'isAdmin' | 'isStaffEditor' | 'role'>>,
  ): SessionRecord | null {
    const row = this.getSession(id);
    if (!row || !canViewSession(row, viewer)) return null;
    return row;
  }

  /** Synchronously records that a Browse & Ask chat has received at least one user message. */
  markSessionHasMessages(sessionId: string): void {
    const now = this.nowIso();
    this.prepared(
      'UPDATE editor_sessions SET has_messages = 1, last_active_at = ? WHERE id = ? AND has_messages = 0',
    ).run(now, sessionId);
  }

  getSessionByTokenHash(hash: string): SessionRecord | null {
    const row = this.prepared(
        `SELECT s.*, u.name as owner_name, u.email as owner_email, u.picture as owner_picture
         FROM editor_sessions s
         JOIN users u ON u.id = s.owner_user_id
         WHERE s.workspace_token_hash = ?`,
      )
      .get(hash) as SessionRecord | undefined;
    return row ?? null;
  }

  /**
   * Token hashes that matched no session, with their expiry (clock ms). The token is an HKDF output
   * that does not embed the session id, so a miss on the indexed hash lookup needs an O(sessions)
   * HKDF scan (for rows whose stored hash went stale); caching misses keeps repeated bad tokens O(1).
   * Cleared whenever a session's token can change (create, token hash/epoch update, delete).
   */
  private tokenMisses = new Map<string, number>();
  static readonly TOKEN_MISS_TTL_MS = 60_000;
  static readonly TOKEN_MISS_MAX = 1024;

  resolveSessionByWorkspaceToken(rawToken: string): SessionRecord | null {
    if (!rawToken) return null;
    const hash = hashWorkspaceToken(rawToken);
    const direct = this.getSessionByTokenHash(hash);
    if (direct) return direct;
    const now = this.clock.now();
    const missUntil = this.tokenMisses.get(hash);
    if (missUntil !== undefined) {
      if (missUntil > now) return null;
      this.tokenMisses.delete(hash);
    }
    const found = this.scanForDerivedToken(rawToken);
    if (!found) {
      if (this.tokenMisses.size >= ControlPlaneDb.TOKEN_MISS_MAX) this.tokenMisses.clear();
      this.tokenMisses.set(hash, now + ControlPlaneDb.TOKEN_MISS_TTL_MS);
    }
    return found;
  }

  private scanForDerivedToken(rawToken: string): SessionRecord | null {
    for (const s of this.listSessions()) {
      const derived = deriveWorkspaceToken(this.config.sessionSecret, s.id, s.token_epoch ?? 0);
      if (safeEqualToken(rawToken, derived)) {
        const derivedHash = hashWorkspaceToken(derived);
        if (s.workspace_token_hash !== derivedHash) {
          this.updateSession(s.id, { workspace_token_hash: derivedHash });
        }
        return this.getSession(s.id);
      }
    }
    return null;
  }

  listSessions(): SessionRecord[] {
    return this.prepared(
        `SELECT s.*, u.name as owner_name, u.email as owner_email, u.picture as owner_picture, u.role as owner_role,
                ou.name as original_owner_name,
                ru.name as proposal_reviewed_by_name,
                pu.name as published_by_name
         FROM editor_sessions s
         JOIN users u ON u.id = s.owner_user_id
         LEFT JOIN users ou ON ou.id = s.original_owner_user_id
         LEFT JOIN users ru ON ru.id = s.proposal_reviewed_by_user_id
         LEFT JOIN users pu ON pu.id = s.published_by_user_id
         ORDER BY s.last_active_at DESC, s.rowid DESC`,
      )
      .all() as unknown as SessionRecord[];
  }

  /** Sessions with a PR that is not yet recorded as merged/published (manual-merge reconciliation). */
  listSessionsWithUnmergedPr(): SessionRecord[] {
    return this.prepared(
        `SELECT s.*, u.name as owner_name, u.email as owner_email, u.picture as owner_picture
         FROM editor_sessions s
         JOIN users u ON u.id = s.owner_user_id
         WHERE s.pr_number IS NOT NULL AND s.status NOT IN ('published', 'merged')
         ORDER BY s.last_active_at DESC, s.rowid DESC`,
      )
      .all() as unknown as SessionRecord[];
  }

  /** Session ids owned by `userId` (indexed; used for per-user spend broadcasts). */
  listSessionIdsByOwner(userId: string): string[] {
    return (
      this.prepared('SELECT id FROM editor_sessions WHERE owner_user_id = ?').all(userId) as Array<{ id: string }>
    ).map((r) => r.id);
  }

  listSessionsByOwner(userId: string): SessionRecord[] {
    return this.prepared(
      `SELECT s.*, u.name as owner_name, u.email as owner_email, u.picture as owner_picture, u.role as owner_role,
              ou.name as original_owner_name,
              ru.name as proposal_reviewed_by_name,
              pu.name as published_by_name
       FROM editor_sessions s
       JOIN users u ON u.id = s.owner_user_id
       LEFT JOIN users ou ON ou.id = s.original_owner_user_id
       LEFT JOIN users ru ON ru.id = s.proposal_reviewed_by_user_id
       LEFT JOIN users pu ON pu.id = s.published_by_user_id
       WHERE s.owner_user_id = ?
       ORDER BY s.last_active_at DESC, s.rowid DESC`,
    ).all(userId) as unknown as SessionRecord[];
  }

  updateSession(id: string, patch: Partial<SessionRecord>): void {
    assertValidSessionPatch(patch);
    if (patch.workspace_token_hash !== undefined || patch.token_epoch !== undefined) this.tokenMisses.clear();
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return;
    const hasStateVer = entries.some(([k]) => k === 'state_version');
    const setClauses = entries.map(([k]) => `${k} = ?`);
    if (!hasStateVer) {
      setClauses.push('state_version = state_version + 1');
    }
    const vals = entries.map(([, v]) => v as string | number | null);
    this.prepared(`UPDATE editor_sessions SET ${setClauses.join(', ')} WHERE id = ?`).run(...vals, id);
  }

  /**
   * Atomic compare-and-swap (CAS) session state transition.
   * Guards expected status/epoch in SQLite so background reapers, stale boot promises,
   * or concurrent wake/restart calls never clobber a newer lease or un-freeze a merged session.
   */
  transitionSession(
    id: string,
    opts: {
      fromStatuses?: SessionStatus[];
      expectedEpoch?: number;
      bumpEpoch?: boolean;
      allowUnfreeze?: boolean;
      patch: Partial<SessionRecord>;
    },
  ): SessionRecord | null {
    assertValidSessionPatch(opts.patch);
    if (opts.patch.workspace_token_hash !== undefined || opts.patch.token_epoch !== undefined) this.tokenMisses.clear();
    const entries = Object.entries(opts.patch).filter(
      ([k, v]) => v !== undefined && k !== 'state_version' && k !== 'lease_epoch',
    );
    const setClauses = entries.map(([k]) => `${k} = ?`);
    setClauses.push('state_version = state_version + 1');
    if (opts.bumpEpoch) {
      setClauses.push('lease_epoch = lease_epoch + 1');
    }
    const vals: Array<string | number | null> = entries.map(([, v]) => v as string | number | null);

    const whereClauses: string[] = ['id = ?'];
    vals.push(id);

    if (opts.fromStatuses && opts.fromStatuses.length > 0) {
      whereClauses.push(`status IN (${opts.fromStatuses.map(() => '?').join(', ')})`);
      vals.push(...opts.fromStatuses);
    }
    if (opts.expectedEpoch !== undefined) {
      whereClauses.push('lease_epoch = ?');
      vals.push(opts.expectedEpoch);
    }
    const nextStatus = opts.patch.status;
    if (
      !opts.allowUnfreeze &&
      nextStatus !== undefined &&
      nextStatus !== 'merged' &&
      nextStatus !== 'published'
    ) {
      whereClauses.push("status NOT IN ('merged', 'published')");
    }

    const res = this.prepared(`UPDATE editor_sessions SET ${setClauses.join(', ')} WHERE ${whereClauses.join(' AND ')}`)
      .run(...vals);
    if (res.changes === 0) return null;
    return this.getSession(id);
  }

  /**
   * The single sanctioned way to change `status` outside explicit lease CAS transitions: only
   * moves allowed by ALLOWED_STATUS_SOURCES are applied (e.g. never published → running).
   * Returns the updated row, or null when the transition was refused.
   */
  setSessionStatus(
    id: string,
    status: SessionStatus,
    patch: Omit<Partial<SessionRecord>, 'status'> = {},
  ): SessionRecord | null {
    return this.transitionSession(id, {
      fromStatuses: ALLOWED_STATUS_SOURCES[status],
      allowUnfreeze: status === 'merged' || status === 'published',
      patch: { ...patch, status },
    });
  }

  upsertPublishRun(input: {
    sessionId: string;
    runId: string;
    actorUserId: string;
    title?: string | null;
    summary?: string | null;
    excludePathsJson?: string | null;
    step: PublishState;
    localHeadSha?: string | null;
    preExcludeSha?: string | null;
    prNumber?: number | null;
    prUrl?: string | null;
    mergedSha?: string | null;
    nativeAutoMerge?: boolean;
    error?: string | null;
  }): PublishRunRecord {
    const now = this.nowIso();
    this.prepared(
        `INSERT INTO publish_runs (
           session_id, run_id, actor_user_id, title, summary, exclude_paths_json, step,
           local_head_sha, pre_exclude_sha, pr_number, pr_url, merged_sha, native_auto_merge,
           error, started_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           run_id = excluded.run_id,
           actor_user_id = excluded.actor_user_id,
           title = COALESCE(excluded.title, publish_runs.title),
           summary = COALESCE(excluded.summary, publish_runs.summary),
           exclude_paths_json = COALESCE(excluded.exclude_paths_json, publish_runs.exclude_paths_json),
           step = excluded.step,
           local_head_sha = COALESCE(excluded.local_head_sha, publish_runs.local_head_sha),
           pre_exclude_sha = COALESCE(excluded.pre_exclude_sha, publish_runs.pre_exclude_sha),
           pr_number = COALESCE(excluded.pr_number, publish_runs.pr_number),
           pr_url = COALESCE(excluded.pr_url, publish_runs.pr_url),
           merged_sha = COALESCE(excluded.merged_sha, publish_runs.merged_sha),
           native_auto_merge = CASE WHEN excluded.native_auto_merge = 1 THEN 1 ELSE publish_runs.native_auto_merge END,
           error = excluded.error,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.sessionId,
        input.runId,
        input.actorUserId,
        input.title ?? null,
        input.summary ?? null,
        input.excludePathsJson ?? null,
        input.step,
        input.localHeadSha ?? null,
        input.preExcludeSha ?? null,
        input.prNumber ?? null,
        input.prUrl ?? null,
        input.mergedSha ?? null,
        input.nativeAutoMerge ? 1 : 0,
        input.error ?? null,
        now,
        now,
      );
    return this.getPublishRun(input.sessionId)!;
  }

  getPublishRun(sessionId: string): PublishRunRecord | null {
    const row = this.prepared('SELECT * FROM publish_runs WHERE session_id = ?')
      .get(sessionId) as PublishRunRecord | undefined;
    return row ?? null;
  }

  listActivePublishRuns(): PublishRunRecord[] {
    return this.prepared(
        `SELECT * FROM publish_runs
         WHERE step IN ${IN_FLIGHT_PUBLISH_STATES_SQL}
         ORDER BY updated_at ASC`,
      )
      .all() as unknown as PublishRunRecord[];
  }

  deletePublishRun(sessionId: string): void {
    this.prepared('DELETE FROM publish_runs WHERE session_id = ?').run(sessionId);
  }

  deleteSession(id: string): void {
    this.lastActivityWriteAt.delete(id);
    this.tokenMisses.clear();
    this.transaction(() => {
      this.prepared('DELETE FROM editor_sessions WHERE id = ?').run(id);
      this.prepared('DELETE FROM workspace_crash_loops WHERE session_id = ?').run(id);
    });
  }

  // ---- crash-loop breaker state (CrashLoopTracker's durable store) ----

  listCrashLoopRecords(): Array<{ sessionId: string; record: CrashLoopRecord }> {
    const rows = this.prepared('SELECT * FROM workspace_crash_loops').all() as Array<{
      session_id: string;
      failures_json: string;
      open_count: number;
      open_until: number;
      last_error: string;
      oom: number;
    }>;
    return rows.map((r) => ({
      sessionId: r.session_id,
      record: {
        failures: parseFailures(r.failures_json),
        openCount: Number(r.open_count),
        openUntil: Number(r.open_until),
        lastError: r.last_error,
        oom: r.oom === 1,
      },
    }));
  }

  saveCrashLoopRecord(sessionId: string, rec: CrashLoopRecord): void {
    this.prepared(
      `INSERT INTO workspace_crash_loops (session_id, failures_json, open_count, open_until, last_error, oom)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         failures_json = excluded.failures_json, open_count = excluded.open_count,
         open_until = excluded.open_until, last_error = excluded.last_error, oom = excluded.oom`,
    ).run(sessionId, JSON.stringify(rec.failures), rec.openCount, rec.openUntil, rec.lastError, rec.oom ? 1 : 0);
  }

  deleteCrashLoopRecord(sessionId: string): void {
    this.prepared('DELETE FROM workspace_crash_loops WHERE session_id = ?').run(sessionId);
  }

  upsertSessionArchive(input: {
    sessionId: string;
    transcriptJson: string;
    handoffSummary?: string | null;
    diffSummary?: string;
    mergedSha?: string | null;
    prUrl?: string | null;
  }): SessionArchiveDto {
    const now = this.nowIso();
    this.prepared(
        `INSERT INTO session_archives (
           session_id, transcript_json, handoff_summary, diff_summary, merged_sha, pr_url, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           transcript_json = excluded.transcript_json,
           handoff_summary = COALESCE(excluded.handoff_summary, session_archives.handoff_summary),
           diff_summary = excluded.diff_summary,
           merged_sha = COALESCE(excluded.merged_sha, session_archives.merged_sha),
           pr_url = COALESCE(excluded.pr_url, session_archives.pr_url),
           updated_at = excluded.updated_at`,
      )
      .run(
        input.sessionId,
        input.transcriptJson,
        input.handoffSummary ?? null,
        input.diffSummary ?? '[]',
        input.mergedSha ?? null,
        input.prUrl ?? null,
        now,
        now,
      );
    return this.getSessionArchive(input.sessionId)!;
  }

  getSessionArchive(sessionId: string): SessionArchiveDto | null {
    const row = this.prepared('SELECT * FROM session_archives WHERE session_id = ?')
      .get(sessionId) as
      | {
          session_id: string;
          transcript_json: string;
          handoff_summary: string | null;
          diff_summary: string;
          merged_sha: string | null;
          pr_url: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      sessionId: row.session_id,
      transcriptJson: row.transcript_json,
      handoffSummary: row.handoff_summary,
      diffSummary: row.diff_summary,
      mergedSha: row.merged_sha,
      prUrl: row.pr_url,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  setArchiveHandoffSummary(sessionId: string, handoffSummary: string): void {
    this.prepared('UPDATE session_archives SET handoff_summary = ?, updated_at = ? WHERE session_id = ?')
      .run(handoffSummary, this.nowIso(), sessionId);
  }

  hasInFlightRevertForSha(revertsSha: string, excludeSessionId?: string): SessionRecord | null {
    const row = this.prepared(
        `SELECT s.*, u.name as owner_name, u.email as owner_email, u.picture as owner_picture
         FROM editor_sessions s
         JOIN users u ON u.id = s.owner_user_id
         WHERE s.kind = 'revert'
           AND s.reverts_sha = ?
           AND s.id != ?
           AND s.publish_state IN ${IN_FLIGHT_PUBLISH_STATES_SQL}
         LIMIT 1`,
      )
      .get(revertsSha, excludeSessionId ?? '') as SessionRecord | undefined;
    return row ?? null;
  }

  /**
   * Converts a `revert` draft into a standard `continuation` (when it has a parent session)
   * or `edit` session once files diverge from the initial full revert. Clears `reverts_sha`
   * so Live History does not badge the original commit as wholly undone, and updates an
   * untouched `Undo: <X>` title to `Continued: <X>` / `Adjusted: <X>`.
   */
  convertRevertSession(sessionId: string): SessionRecord | null {
    const existing = this.getSession(sessionId);
    if (!existing || existing.kind !== 'revert') return null;

    const nextKind: SessionKind = existing.parent_session_id ? 'continuation' : 'edit';
    let nextTitle = existing.title;
    if (existing.title.startsWith('Undo: ')) {
      const base = existing.title.slice('Undo: '.length).trim() || 'Website update';
      nextTitle = existing.parent_session_id ? `Continued: ${base}` : `Adjusted: ${base}`;
    }

    this.updateSession(sessionId, {
      kind: nextKind,
      reverts_sha: null,
      title: nextTitle,
    });
    return this.getSession(sessionId);
  }

  toSessionDto(
    row: SessionRecord,
    viewer: UserDto,
    opts?: { browseRetentionDays?: number; browseExpiringWarningDays?: number },
  ): EditorSessionDto {
    const isOwner = row.owner_user_id === viewer.id;
    const isBrowse = row.kind === 'browse';
    // Published, or expired with its files gone: nothing left to change
    const isFrozen = row.status === 'published' || row.status === 'merged' || isExpiredDraft(row);
    const staff = viewer.isAdmin || viewer.isStaffEditor === true;
    const viewerIsContributor = isContributorUser(viewer);
    const proposalStatus: ProposalStatus =
      row.proposal_status === 'submitted' || row.proposal_status === 'changes_requested'
        ? row.proposal_status
        : 'none';
    const publishInFlight = [
      'verifying',
      'rebasing',
      'resolving_conflicts',
      'pushing_pr',
      'waiting_ci',
      'deploying_pages',
    ].includes(row.publish_state);
    const lockedForReview = !isBrowse && !isFrozen && isProposalLockedForUser(row, viewer);
    let expiresAt: string | null = null;
    let expiringInDays: number | null = null;
    if (isBrowse) {
      const retentionDays = opts?.browseRetentionDays ?? 30;
      const warningDays = opts?.browseExpiringWarningDays ?? 10;
      const lastActiveMs = new Date(row.last_active_at).getTime();
      if (Number.isFinite(lastActiveMs)) {
        const expiresMs = lastActiveMs + retentionDays * 86_400_000;
        expiresAt = new Date(expiresMs).toISOString();
        const remainingDays = Math.ceil((expiresMs - this.clock.now()) / 86_400_000);
        if (remainingDays <= warningDays) {
          expiringInDays = Math.max(1, remainingDays);
        }
      }
    }
    return {
      id: row.id,
      title: row.title,
      slug: row.slug,
      kind: row.kind ?? 'edit',
      parentSessionId: row.parent_session_id ?? null,
      revertsSha: row.reverts_sha ?? null,
      revertReason: row.revert_reason ?? null,
      revertPending: Boolean(row.revert_pending_json),
      ownerUserId: row.owner_user_id,
      ownerName: row.owner_name ?? 'Editor',
      ownerEmail: row.owner_email ?? '',
      ownerPicture: row.owner_picture ?? null,
      isOwner,
      canEdit: !isBrowse && canSteerSession(row, viewer) && !isFrozen,
      canChat: isBrowse ? isOwner && !isFrozen : canSteerSession(row, viewer) && !isFrozen,
      canPublish: !isBrowse && canPublishSession(row, viewer) && !isFrozen,
      canDelete: canDeleteSession(row, viewer) && !publishInFlight,
      canTakeOver: !isBrowse && staff && !isOwner && !isFrozen,
      canReviewEmails: !isBrowse && canSteerSession(row, viewer),
      publishedByName: row.published_by_name ?? null,
      proposalStatus,
      proposalNote: row.proposal_note ?? null,
      proposalSubmittedAt: row.proposal_submitted_at ?? null,
      proposalFeedback: row.proposal_feedback ?? null,
      proposalReviewedByName: row.proposal_reviewed_by_name ?? null,
      proposalReviewedAt: row.proposal_reviewed_at ?? null,
      canSubmitProposal:
        !isBrowse && !isFrozen && !publishInFlight && isOwner && viewerIsContributor && proposalStatus !== 'submitted',
      canWithdrawProposal:
        !isBrowse && !isFrozen && !publishInFlight && isOwner && viewerIsContributor && proposalStatus === 'submitted',
      canReviewProposal:
        !isBrowse && !isFrozen && !publishInFlight && !viewerIsContributor && proposalStatus === 'submitted',
      lockedForReview,
      hasMessages: isBrowse ? Boolean(row.has_messages) : true,
      lastSummary: row.last_summary ?? null,
      expiresAt,
      expiringInDays,
      originalOwnerUserId: row.original_owner_user_id ?? null,
      originalOwnerName: row.original_owner_name ?? null,
      requestedByEmail: row.requested_by_email ?? null,
      pendingEmailCount: this.countPendingEmails(row.email_thread_root ?? null, row.id),
      repo: row.repo,
      baseBranch: row.base_branch,
      workingBranch: row.working_branch,
      baseSha: row.base_sha,
      prevBaseSha: row.prev_base_sha ?? null,
      status: row.status,
      publishState: row.publish_state,
      publishError: row.publish_error,
      prNumber: row.pr_number,
      prUrl: row.pr_url,
      mergedSha: row.merged_sha ?? null,
      mergedAt: row.merged_at ?? null,
      archivedAt: row.archived_at ?? null,
      volumeExpired: Boolean(row.volume_expired_at),
      astroBase: row.astro_base,
      changedFilesCount: row.changed_files_count,
      activeModelLabel: row.active_model_label ?? null,
      titleSource: row.title_source ?? 'auto',
      lastActiveAt: row.last_active_at,
      createdAt: row.created_at,
    };
  }

  /** Follow-up emails waiting behind the Review chip for this session's thread. */
  countPendingEmails(rootSessionId: string | null, sessionId: string): number {
    if (!rootSessionId) return 0;
    const row = this.prepared(
      "SELECT COUNT(*) AS n FROM inbound_emails WHERE root_session_id = ? AND status = 'pending_review'",
    ).get(rootSessionId) as { n: number } | undefined;
    // Pending mail belongs to the thread's newest session only
    const newest = this.prepared(
      'SELECT id FROM editor_sessions WHERE email_thread_root = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    ).get(rootSessionId) as { id: string } | undefined;
    return newest?.id === sessionId ? (row?.n ?? 0) : 0;
  }

  private hydrateAuditReportRow(row: {
    sha: string;
    base_branch: string;
    score: number;
    inline_editable_pct: number;
    report_json: string;
    digest_text: string;
    ai_reviewed_at: string | null;
    ai_summary: string | null;
    ai_findings_json: string | null;
    ai_cost_usd: number;
    created_at: string;
    updated_at: string;
  }): { report: AstroAuditReportDto; digest: string } {
    const parsed = JSON.parse(row.report_json) as AstroAuditReportDto;
    const aiFindings: OptimizationFindingDto[] = row.ai_findings_json
      ? (JSON.parse(row.ai_findings_json) as OptimizationFindingDto[])
      : [];
    const staticFindings = parsed.findings.filter((f) => f.source !== 'ai');
    const mergedFindings = [...staticFindings, ...aiFindings];

    const prevRow = this.prepared(
        `SELECT sha, score, inline_editable_pct, created_at
         FROM astro_audit_reports
         WHERE base_branch = ?
           AND sha != ?
           AND rowid < (SELECT rowid FROM astro_audit_reports WHERE sha = ?)
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(row.base_branch, row.sha, row.sha) as
      | { sha: string; score: number; inline_editable_pct: number; created_at: string }
      | undefined;

    return {
      digest: row.digest_text,
      report: {
        ...parsed,
        score: row.score,
        findings: mergedFindings,
        aiReviewedAt: row.ai_reviewed_at,
        aiSummary: row.ai_summary,
        aiCostUsd: Number((row.ai_cost_usd ?? 0).toFixed(4)),
        createdAt: row.created_at,
        previousReport: prevRow
          ? {
              sha: prevRow.sha,
              shortSha: prevRow.sha.slice(0, 7),
              score: prevRow.score,
              inlineEditablePct: prevRow.inline_editable_pct,
              createdAt: prevRow.created_at,
            }
          : null,
      },
    };
  }

  getAuditReport(sha: string): { report: AstroAuditReportDto; digest: string } | null {
    const row = this.prepared('SELECT * FROM astro_audit_reports WHERE sha = ?')
      .get(sha) as
      | {
          sha: string;
          base_branch: string;
          score: number;
          inline_editable_pct: number;
          report_json: string;
          digest_text: string;
          ai_reviewed_at: string | null;
          ai_summary: string | null;
          ai_findings_json: string | null;
          ai_cost_usd: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return this.hydrateAuditReportRow(row);
  }

  getLatestAuditReport(baseBranch: string): { report: AstroAuditReportDto; digest: string } | null {
    const row = this.prepared(
        'SELECT * FROM astro_audit_reports WHERE base_branch = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
      )
      .get(baseBranch) as
      | {
          sha: string;
          base_branch: string;
          score: number;
          inline_editable_pct: number;
          report_json: string;
          digest_text: string;
          ai_reviewed_at: string | null;
          ai_summary: string | null;
          ai_findings_json: string | null;
          ai_cost_usd: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return this.hydrateAuditReportRow(row);
  }

  upsertStaticAuditReport(input: {
    sha: string;
    baseBranch: string;
    report: AstroAuditReportDto;
    digest: string;
  }): AstroAuditReportDto {
    const now = this.nowIso();
    this.prepared(
        `INSERT INTO astro_audit_reports (
           sha, base_branch, score, inline_editable_pct, report_json, digest_text, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(sha) DO UPDATE SET
           score = excluded.score,
           inline_editable_pct = excluded.inline_editable_pct,
           report_json = excluded.report_json,
           digest_text = excluded.digest_text,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.sha,
        input.baseBranch,
        input.report.score,
        input.report.metrics.inlineEditablePct,
        JSON.stringify(input.report),
        input.digest,
        now,
        now,
      );
    return this.getAuditReport(input.sha)!.report;
  }

  saveAiAuditReview(input: {
    sha: string;
    summary: string;
    findings: OptimizationFindingDto[];
    costUsd: number;
    updatedScore?: number;
  }): AstroAuditReportDto | null {
    const now = this.nowIso();
    this.prepared(
        `UPDATE astro_audit_reports
         SET ai_reviewed_at = ?,
             ai_summary = ?,
             ai_findings_json = ?,
             ai_cost_usd = ai_cost_usd + ?,
             score = COALESCE(?, score),
             updated_at = ?
         WHERE sha = ?`,
      )
      .run(
        now,
        input.summary,
        JSON.stringify(input.findings),
        input.costUsd,
        input.updatedScore ?? null,
        now,
        input.sha,
      );
    return this.getAuditReport(input.sha)?.report ?? null;
  }

  addProposalComment(input: {
    sessionId: string;
    authorUserId: string;
    kind: ProposalCommentKind;
    body: string;
    createdAt?: string;
  }): ProposalCommentDto {
    const id = this.randomUUID();
    const createdAt = input.createdAt ?? this.nowIso();
    const author = this.getUserById(input.authorUserId);
    const authorRole: UserRole = author && isContributorUser(author) ? 'contributor' : 'editor';
    this.prepared(
      `INSERT INTO proposal_comments (id, session_id, author_user_id, author_role, kind, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, input.sessionId, input.authorUserId, authorRole, input.kind, input.body, createdAt);
    return {
      id,
      sessionId: input.sessionId,
      authorUserId: input.authorUserId,
      authorName: author?.name || 'Editor',
      authorPicture: author?.picture ?? null,
      authorRole,
      kind: input.kind,
      body: input.body,
      createdAt,
    };
  }

  listProposalComments(sessionId: string): ProposalCommentDto[] {
    const rows = this.prepared(
      `SELECT c.id, c.session_id, c.author_user_id, c.author_role, c.kind, c.body, c.created_at,
              u.name AS author_name, u.picture AS author_picture
       FROM proposal_comments c
       LEFT JOIN users u ON u.id = c.author_user_id
       WHERE c.session_id = ?
       ORDER BY c.created_at ASC, c.rowid ASC`,
    ).all(sessionId) as Array<{
      id: string;
      session_id: string;
      author_user_id: string;
      author_role: string | null;
      kind: string;
      body: string;
      created_at: string;
      author_name: string | null;
      author_picture: string | null;
    }>;
    return rows.map((r) => {
      const kind: ProposalCommentKind =
        r.kind === 'submitted' || r.kind === 'changes_requested' ? r.kind : 'comment';
      const authorRole: UserRole = r.author_role === 'contributor' ? 'contributor' : 'editor';
      return {
        id: r.id,
        sessionId: r.session_id,
        authorUserId: r.author_user_id,
        authorName: r.author_name || 'Editor',
        authorPicture: r.author_picture ?? null,
        authorRole,
        kind,
        body: r.body,
        createdAt: r.created_at,
      };
    });
  }

  /** Batch summary of proposal comment counts and latest privacy-safe comment per session (zero N+1). */
  listProposalCommentSummaries(
    sessionIds: string[],
  ): Map<string, { count: number; lastComment: ProposalLastCommentDto | null }> {
    const out = new Map<string, { count: number; lastComment: ProposalLastCommentDto | null }>();
    if (sessionIds.length === 0) return out;
    const placeholders = sessionIds.map(() => '?').join(',');
    const countRows = this.db
      .prepare(
        `SELECT session_id, COUNT(*) AS cnt
         FROM proposal_comments
         WHERE session_id IN (${placeholders})
         GROUP BY session_id`,
      )
      .all(...sessionIds) as Array<{ session_id: string; cnt: number }>;
    for (const r of countRows) {
      out.set(r.session_id, { count: Number(r.cnt) || 0, lastComment: null });
    }
    if (out.size === 0) return out;

    const latestRows = this.db
      .prepare(
        `SELECT c.session_id, c.author_role, c.kind, c.body, c.created_at, u.name AS author_name
         FROM proposal_comments c
         LEFT JOIN users u ON u.id = c.author_user_id
         WHERE c.rowid IN (
           SELECT MAX(rowid) FROM proposal_comments
           WHERE session_id IN (${placeholders})
           GROUP BY session_id
         )`,
      )
      .all(...sessionIds) as Array<{
      session_id: string;
      author_role: string | null;
      kind: string;
      body: string;
      created_at: string;
      author_name: string | null;
    }>;
    for (const r of latestRows) {
      const entry = out.get(r.session_id);
      if (!entry) continue;
      const kind: ProposalCommentKind =
        r.kind === 'submitted' || r.kind === 'changes_requested' ? r.kind : 'comment';
      entry.lastComment = {
        authorName: r.author_name || 'Editor',
        authorRole: r.author_role === 'contributor' ? 'contributor' : 'editor',
        kind,
        body: r.body,
        createdAt: r.created_at,
      };
    }
    return out;
  }

  getProposalCommentSummary(
    sessionId: string,
  ): { count: number; lastComment: ProposalLastCommentDto | null } {
    return (
      this.listProposalCommentSummaries([sessionId]).get(sessionId) ?? {
        count: 0,
        lastComment: null,
      }
    );
  }
}
