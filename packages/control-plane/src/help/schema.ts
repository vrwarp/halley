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

/**
 * Migration 19 (walking alongside): columns added to `help_cases`.
 *
 * - `fingerprint`: the fingerprint-lite (`code|route|step`) of the case's failure, for the
 *   known-problems shelf.
 * - `goal_state_json`: the goal card (`HelpGoalState`); a paused one is the badge on the Help
 *   button, resumable on any device.
 * - `repairs_json`: every repair with its probes ("Already tried").
 * - `asked_person_at`, `asked_person_name`: "Ask Joy now".
 * - `last_card_json`: the card the person last saw (Joy opens the same goal card).
 * - `brain`: `agent`, `scripted` or `mixed`; `after_recovery` = 1 when the agent's write-up is to
 *   be completed after the AI is back.
 * - `clarify_json`: what the person thinks happened beside what the evidence shows.
 * - `workaround`: the workaround Help gave.
 * - `watch_json`: "Try it while I watch" (`later`, `running`, `done`, the request-id prefix).
 */
export const HELP_CASE_COLUMNS_V19: ReadonlyArray<[string, string]> = [
  ['fingerprint', 'TEXT'],
  ['goal_state_json', 'TEXT'],
  ['repairs_json', "TEXT NOT NULL DEFAULT '[]'"],
  ['asked_person_at', 'TEXT'],
  ['asked_person_name', 'TEXT'],
  ['last_card_json', 'TEXT'],
  ['brain', 'TEXT'],
  ['after_recovery', 'INTEGER NOT NULL DEFAULT 0'],
  ['clarify_json', 'TEXT'],
  ['workaround', 'TEXT'],
  ['watch_json', 'TEXT'],
];
