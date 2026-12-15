/**
 * Tables as migration 14 in db.ts created them (applied migrations are never edited). Migration 17
 * drops the ones only the removed AI developer and improved version used, and their columns: what
 * remains is described by `improvements/store.ts`. Kept here, without imports, so db.ts can run it
 * without pulling the improvements module in. Every statement is idempotent.
 */
export const IMPROVEMENTS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS improvement_reports (
    id TEXT PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    reporter_email TEXT NOT NULL,
    filed_by_email TEXT,
    on_behalf_of TEXT,
    inbound_email_id TEXT,
    session_id TEXT,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'filed',
    triage_outcome TEXT,
    duplicate_of TEXT,
    spend_usd REAL NOT NULL DEFAULT 0,
    question_stage TEXT,
    question_audience TEXT,
    question_asked_at TEXT,
    best_guess INTEGER NOT NULL DEFAULT 0,
    progress_text TEXT,
    feedback TEXT,
    hold_note_day TEXT,
    attachments_removed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_improvement_reports_reporter ON improvement_reports(reporter_email);
  CREATE INDEX IF NOT EXISTS idx_improvement_reports_status ON improvement_reports(status);

  CREATE TABLE IF NOT EXISTS improvement_followers (
    report_id TEXT NOT NULL,
    email TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(report_id, email)
  );

  CREATE TABLE IF NOT EXISTS improvement_messages (
    id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    report_id TEXT NOT NULL,
    author TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'message',
    body TEXT NOT NULL,
    audience TEXT NOT NULL DEFAULT 'all',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_improvement_messages_report ON improvement_messages(report_id, seq);

  CREATE TABLE IF NOT EXISTS improvement_changes (
    id TEXT PRIMARY KEY,
    report_id TEXT NOT NULL UNIQUE,
    branch TEXT NOT NULL DEFAULT '',
    head_sha TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    problem TEXT NOT NULL DEFAULT '',
    files_json TEXT NOT NULL DEFAULT '[]',
    changed_tests_json TEXT NOT NULL DEFAULT '[]',
    stats_json TEXT,
    state TEXT NOT NULL DEFAULT 'building',
    slow_lane INTEGER NOT NULL DEFAULT 0,
    blocked_json TEXT,
    disabled_at TEXT,
    disabled_by TEXT,
    pr_number INTEGER,
    pr_url TEXT,
    pr_node_id TEXT,
    pr_draft INTEGER NOT NULL DEFAULT 1,
    pr_head_sha TEXT,
    pr_review_seen TEXT,
    upstream_pr_url TEXT,
    merge_sha TEXT,
    in_deployed INTEGER NOT NULL DEFAULT 0,
    repair_attempts INTEGER NOT NULL DEFAULT 0,
    checks_json TEXT,
    reviewer_json TEXT,
    live_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_improvement_changes_state ON improvement_changes(state);

  CREATE TABLE IF NOT EXISTS improvement_builds (
    id TEXT PRIMARY KEY,
    commit_sha TEXT NOT NULL DEFAULT '',
    changes_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'current',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS improvement_jobs (
    id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    report_id TEXT,
    change_id TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    payload_json TEXT NOT NULL DEFAULT '{}',
    attempts INTEGER NOT NULL DEFAULT 0,
    events_json TEXT NOT NULL DEFAULT '[]',
    missing_checks INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    sent_at TEXT,
    finished_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_improvement_jobs_status ON improvement_jobs(status, seq);

  CREATE TABLE IF NOT EXISTS improvement_spend (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id TEXT,
    reporter_email TEXT,
    utc_date TEXT NOT NULL,
    purpose TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    cost_usd REAL NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_improvement_spend_day ON improvement_spend(utc_date);
  CREATE INDEX IF NOT EXISTS idx_improvement_spend_report ON improvement_spend(report_id);

  CREATE TABLE IF NOT EXISTS improvement_audit (
    id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    actor_email TEXT,
    action TEXT NOT NULL,
    summary TEXT NOT NULL,
    report_id TEXT,
    detail_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_improvement_audit_seq ON improvement_audit(seq);

  CREATE TABLE IF NOT EXISTS improvement_invitations (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    report_id TEXT NOT NULL,
    change_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    answered_at TEXT,
    accepted INTEGER,
    UNIQUE(email, change_id)
  );

  CREATE TABLE IF NOT EXISTS improvement_user_state (
    user_id TEXT PRIMARY KEY,
    changes_seen_at TEXT
  );

  CREATE TABLE IF NOT EXISTS improvement_answer_tokens (
    token_hash TEXT PRIMARY KEY,
    report_id TEXT NOT NULL,
    email TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS improvement_uploads (
    id TEXT PRIMARY KEY,
    owner_email TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mime TEXT NOT NULL,
    report_id TEXT,
    created_at TEXT NOT NULL
  );
`;
