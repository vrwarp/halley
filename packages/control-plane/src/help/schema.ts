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

/**
 * Migration 20 (feedback and GitHub): issues, the outbox, `/ask` questions, email threads, brief
 * examples, pseudonyms; and columns on `help_cases`.
 *
 * - `help_issues`: one per fingerprint (decision 7), with its GitHub number (shown to the developer
 *   only), counters, the hypothesis, the linked pull request, the fix commit, when the running build
 *   got it, the "fixed" message and its approval.
 * - `help_outbox`: every intent to reach GitHub (already through the export gate), with retries and
 *   the reason it is waiting. Never lost.
 * - `help_asks`: a developer's `/ask`, as one tap-question for a reporter (at most one open per person).
 * - `help_email_messages`: emails Help sent about a case (numbered questions, the fixed reply), so a
 *   reply on that thread comes back to the case.
 * - `help_brief_examples`: briefs the developer marked useful (👍) or not (👎).
 * - `help_pseudonyms`: "Person #7": a stable number per person (by a hash of their address).
 */
export const HELP_SCHEMA_V20_SQL = `
  CREATE TABLE IF NOT EXISTS help_issues (
    id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    fingerprint_v INTEGER NOT NULL,
    fingerprint_parts_json TEXT NOT NULL DEFAULT '{}',
    root_key TEXT,
    number INTEGER,
    url TEXT,
    state TEXT NOT NULL DEFAULT 'pending',
    closed_reason TEXT,
    moment TEXT NOT NULL,
    area TEXT NOT NULL,
    severity TEXT NOT NULL,
    title_base TEXT NOT NULL,
    labels_json TEXT NOT NULL DEFAULT '[]',
    times INTEGER NOT NULL DEFAULT 0,
    people_json TEXT NOT NULL DEFAULT '[]',
    first_at TEXT,
    last_at TEXT,
    hypothesis_json TEXT,
    triaged INTEGER NOT NULL DEFAULT 0,
    pr_number INTEGER,
    pr_merged_at TEXT,
    fix_commit TEXT,
    fix_live_at TEXT,
    confirmed_fixed_json TEXT,
    fixed_message_json TEXT,
    useful TEXT,
    duplicate_of TEXT,
    comment_cursor TEXT,
    seen_evidence_json TEXT NOT NULL DEFAULT '{}',
    summary_written INTEGER NOT NULL DEFAULT 0,
    heartbeat_at TEXT,
    last_moved_at TEXT,
    last_polled_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_help_issues_fingerprint ON help_issues(fingerprint);
  CREATE INDEX IF NOT EXISTS idx_help_issues_root ON help_issues(root_key);

  CREATE TABLE IF NOT EXISTS help_outbox (
    id TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL,
    case_code TEXT,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'waiting',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    next_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    sent_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_help_outbox_state ON help_outbox(state, next_at);

  CREATE TABLE IF NOT EXISTS help_asks (
    id TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL,
    case_code TEXT NOT NULL,
    person_email TEXT,
    question TEXT NOT NULL,
    choices_json TEXT NOT NULL,
    via_contact INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'open',
    answer TEXT,
    answered_at TEXT,
    github_comment_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_help_asks_case ON help_asks(case_code);

  CREATE TABLE IF NOT EXISTS help_email_messages (
    message_id TEXT PRIMARY KEY,
    case_code TEXT NOT NULL,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS help_brief_examples (
    issue_id TEXT PRIMARY KEY,
    verdict TEXT NOT NULL,
    brief_json TEXT NOT NULL,
    at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS help_pseudonyms (
    hash TEXT PRIMARY KEY,
    n INTEGER NOT NULL
  );
`;

/**
 * Migration 20 columns on `help_cases`: the issue it went into, how it ended (`outcome`), when it was
 * sent and when the person was told, "Still happening?" (asked, answered), the heartbeat, "This is
 * the same as…", attachments (voice notes, screenshots), the idea's answers, the person's confirmation
 * of "Here's what I'll send".
 */
export const HELP_CASE_COLUMNS_V20: ReadonlyArray<[string, string]> = [
  ['issue_id', 'TEXT'],
  ['outcome', 'TEXT'],
  ['sent_at', 'TEXT'],
  ['told_at', 'TEXT'],
  ['still_asked_at', 'TEXT'],
  ['still_answer', 'TEXT'],
  ['heartbeat_at', 'TEXT'],
  ['same_as', 'TEXT'],
  ['attachments_json', "TEXT NOT NULL DEFAULT '[]'"],
  ['confirmed_at', 'TEXT'],
  ['news_at', 'TEXT'],
  ['seen_at', 'TEXT'],
];

/**
 * Migration 21 (broken days): outages (queued cases after an outage fold into one outage issue) and
 * the case columns for the waiting tray: what it carried when it waited on the device (`queued_json`),
 * the tray items already taken (a step sent twice is taken once), a case filed under the identity the
 * device last knew (`claimed_email`, confirmed later), "help failed at step X", and its outage.
 */
export const HELP_SCHEMA_V21_SQL = `
  CREATE TABLE IF NOT EXISTS help_outages (
    id TEXT PRIMARY KEY,
    from_at TEXT NOT NULL,
    to_at TEXT,
    state TEXT NOT NULL DEFAULT 'open',
    issue_id TEXT,
    case_codes_json TEXT NOT NULL DEFAULT '[]',
    message TEXT,
    snapshot_json TEXT,
    told_at TEXT,
    last_case_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_help_outages_state ON help_outages(state);
`;

export const HELP_CASE_COLUMNS_V21: ReadonlyArray<[string, string]> = [
  ['queued_json', 'TEXT'],
  ['tray_ids_json', "TEXT NOT NULL DEFAULT '[]'"],
  ['claimed_email', 'TEXT'],
  ['help_failed_at', 'TEXT'],
  ['outage_id', 'TEXT'],
];

/**
 * Migration 22 (replay): what a case's replay keeps (`replay_json`: per medium layer, how many events
 * and bytes, and whether a layer was shed under pressure or evicted by retention), and on an issue
 * the reproduction rerun after the fix (`replay_check_json`: "Replay now passes ✓").
 */
export const HELP_CASE_COLUMNS_V22: ReadonlyArray<[string, string]> = [['replay_json', 'TEXT']];
export const HELP_ISSUE_COLUMNS_V22: ReadonlyArray<[string, string]> = [['replay_check_json', 'TEXT']];

/**
 * Migration 23 (fix round 1): a case or outage made while the practice switch was on is marked as a
 * rehearsal (`practice_json`: the state, who turned it on, and the window), and an issue knows what
 * the export gate held back from it (`held_json`: field names and reason classes, never the words).
 */
export const HELP_CASE_COLUMNS_V23: ReadonlyArray<[string, string]> = [
  ['practice_json', 'TEXT'],
  ['held_json', 'TEXT'],
];
export const HELP_OUTAGE_COLUMNS_V23: ReadonlyArray<[string, string]> = [['practice_json', 'TEXT']];
/**
 * Migration 24 (fix round 3): the build an issue opened on (`reported_build`), so a replay check that
 * "passes after" on that same build is never taken as proof of a fix.
 */
export const HELP_ISSUE_COLUMNS_V24: ReadonlyArray<[string, string]> = [['reported_build', 'TEXT']];

export const HELP_ISSUE_COLUMNS_V23: ReadonlyArray<[string, string]> = [
  ['practice', 'INTEGER NOT NULL DEFAULT 0'],
  ['held_json', 'TEXT'],
  // The title as it went to GitHub, so Halley and the issue never disagree
  ['title', 'TEXT'],
];
