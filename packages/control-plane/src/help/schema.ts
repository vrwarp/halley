/**
 * Halley Help's tables, as migration 18 in db.ts creates them (applied migrations are never
 * edited). Kept here without imports so db.ts can run it without pulling the help module in.
 *
 * - `help_cases`: one row per case. The device's events and the server's evidence live in the
 *   case's folder (`<dataDir>/help/cases/<code>/`); the row holds what lists and pages need.
 *   `intake_seq` is the last line of the case's intake file the row reflects (intake writes the
 *   file first, then the database; on start, lines the database never saw are applied).
 * - `help_case_messages`: a case's conversation.
 * - `help_stuck_notes`: quiet "people get stuck here" notes (codes only), counted per place.
 * - `help_spend`: Help's own daily AI allowance, separate from editing.
 */
export const HELP_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS help_cases (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    moment TEXT NOT NULL,
    source TEXT NOT NULL,
    situation TEXT,
    stage TEXT NOT NULL DEFAULT 'received',
    person_email TEXT,
    filed_by_email TEXT,
    on_behalf_of TEXT,
    inbound_email_id TEXT,
    session_id TEXT,
    route TEXT,
    subject_json TEXT,
    goal_json TEXT,
    answers_json TEXT NOT NULL DEFAULT '[]',
    words TEXT,
    lights_json TEXT,
    device_trigger TEXT,
    device_events INTEGER NOT NULL DEFAULT 0,
    recorder_json TEXT,
    server_json TEXT,
    sent_by_person INTEGER NOT NULL DEFAULT 0,
    intake_seq INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_help_cases_person ON help_cases(person_email, created_at);
  CREATE INDEX IF NOT EXISTS idx_help_cases_created ON help_cases(created_at);

  CREATE TABLE IF NOT EXISTS help_case_messages (
    id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    case_id TEXT NOT NULL,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_help_case_messages_case ON help_case_messages(case_id, seq);

  CREATE TABLE IF NOT EXISTS help_stuck_notes (
    kind TEXT NOT NULL,
    route TEXT NOT NULL DEFAULT '',
    help_id TEXT NOT NULL DEFAULT '',
    count INTEGER NOT NULL DEFAULT 0,
    people_json TEXT NOT NULL DEFAULT '[]',
    last_at TEXT NOT NULL,
    PRIMARY KEY (kind, route, help_id)
  );

  CREATE TABLE IF NOT EXISTS help_spend (
    utc_date TEXT PRIMARY KEY,
    cost_usd REAL NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0
  );
`;
