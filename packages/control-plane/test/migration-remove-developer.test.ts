import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ControlPlaneDb, LATEST_SCHEMA_VERSION } from '../src/db.js';
import { IMPROVEMENTS_SCHEMA_SQL } from '../src/improvements/schema.js';

const tmpDirs: string[] = [];
afterEach(async () => {
  while (tmpDirs.length > 0) await fs.rm(tmpDirs.pop()!, { recursive: true, force: true });
});

const tables = (db: ControlPlaneDb) =>
  new Set((db.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name));

/**
 * A database as the release with the AI developer left it: migration 17 not applied, the tables
 * and columns of migrations 13 to 16 present and holding data.
 */
async function databaseBeforeMigration17(): Promise<{ dbPath: string; cfg: ReturnType<typeof loadConfig> }> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-mig17-'));
  tmpDirs.push(tmp);
  const dbPath = path.join(tmp, 'halley.sqlite');
  const cfg = { ...loadConfig(), dataDir: tmp };
  const db = new ControlPlaneDb(dbPath, cfg);
  const user = db.upsertUser({ email: 'ann@church.org', name: 'Ann', picture: null });
  db.createSession({
    id: 's1',
    title: 'Easter',
    slug: 'easter',
    ownerUserId: user.id,
    repo: 'church/site',
    baseBranch: 'main',
    workingBranch: 'halley/easter-s1',
    volumeName: 'v1',
    workspaceTokenHash: 'h1',
  });
  db.db.exec(`
    ALTER TABLE editor_sessions ADD COLUMN side TEXT NOT NULL DEFAULT 'normal';
    ALTER TABLE users ADD COLUMN side TEXT NOT NULL DEFAULT 'normal';
    CREATE TABLE transcript_captures (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, transcript_json TEXT NOT NULL, captured_at TEXT NOT NULL);
    CREATE TABLE draft_handoffs (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, from_session_id TEXT NOT NULL,
      from_title TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL, source TEXT NOT NULL, note TEXT NOT NULL, transcript_json TEXT,
      head_sha TEXT, created_at TEXT NOT NULL);
    DROP TABLE improvement_reports;
    DROP TABLE improvement_messages;
  `);
  db.db.exec(IMPROVEMENTS_SCHEMA_SQL);
  db.db.exec(`
    ALTER TABLE improvement_changes ADD COLUMN verified_sha TEXT;
    UPDATE users SET side = 'improved';
    UPDATE editor_sessions SET side = 'improved';
    INSERT INTO transcript_captures (session_id, transcript_json, captured_at) VALUES ('s1', '{}', '2026-12-01');
    INSERT INTO draft_handoffs (session_id, from_session_id, reason, source, note, created_at) VALUES ('s1', 's1', 'move', 'git', 'n', '2026-12-01');
    INSERT INTO improvement_reports (id, number, kind, title, body, reporter_email, status, triage_outcome, question_stage, created_at, updated_at) VALUES
      ('r1', 1, 'bug', 'Open one', 'x', 'ann@church.org', 'question', 'cannot_reproduce', 'triage', '2026-12-01', '2026-12-01'),
      ('r2', 2, 'bug', 'Live one', 'x', 'ann@church.org', 'live', 'ready', NULL, '2026-12-01', '2026-12-01'),
      ('r3', 3, 'feature', 'Merged', 'x', 'ann@church.org', 'released', 'ready', NULL, '2026-12-01', '2026-12-01'),
      ('r4', 4, 'feature', 'Taken back', 'x', 'ann@church.org', 'withdrawn', 'ready', NULL, '2026-12-01', '2026-12-01'),
      ('r5', 5, 'bug', 'Stuck', 'x', 'ann@church.org', 'needs_maintainer', 'needs_control_plane', NULL, '2026-12-01', '2026-12-01'),
      ('r6', 6, 'bug', 'Closed', 'x', 'ann@church.org', 'closed', 'duplicate', NULL, '2026-12-01', '2026-12-01'),
      ('r7', 7, 'bug', 'Received', 'x', 'ann@church.org', 'filed', NULL, NULL, '2026-12-01', '2026-12-01');
    INSERT INTO improvement_messages (id, seq, report_id, author, kind, body, audience, created_at) VALUES
      ('m1', 1, 'r1', 'developer', 'question', 'Which page?', 'all', '2026-12-01'),
      ('m2', 2, 'r1', 'user:ann@church.org', 'answer', 'Easter.', 'all', '2026-12-01'),
      ('m3', 3, 'r1', 'developer', 'question', 'Which of the two?', 'editors', '2026-12-01'),
      ('m4', 4, 'r1', 'system', 'status', 'Ann closed this report.', 'all', '2026-12-01');
    INSERT INTO improvement_followers (report_id, email, created_at) VALUES ('r1', 'bob@church.org', '2026-12-01');
    INSERT INTO improvement_uploads (id, owner_email, file_name, mime, report_id, created_at) VALUES ('u1', 'ann@church.org', 'a.png', 'image/png', 'r1', '2026-12-01');
    INSERT INTO improvement_audit (id, seq, action, summary, created_at) VALUES ('a1', 1, 'report.filed', 'Ann filed Report 1.', '2026-12-01');
    INSERT INTO improvement_spend (utc_date, purpose, cost_usd, created_at) VALUES ('2026-12-01', 'developer', 1, '2026-12-01');
    INSERT INTO settings (key, value) VALUES ('improvements.daily_cap_usd', '5'), ('improvements.flag.cleanup_at', '1'), ('daily_cost_cap_usd_keep', 'x');
    DELETE FROM schema_version WHERE version = 17;
  `);
  db.close();
  return { dbPath, cfg };
}

describe('migration 17: the AI developer, the improved version and draft moves are removed', () => {
  it('drops their tables and columns and keeps the reports, their threads, uploads and the activity log', async () => {
    const { dbPath, cfg } = await databaseBeforeMigration17();
    const db = new ControlPlaneDb(dbPath, cfg);
    expect(LATEST_SCHEMA_VERSION).toBe(17);
    expect(db.schemaVersion()).toBe(17);

    const have = tables(db);
    for (const gone of [
      'improvement_changes',
      'improvement_builds',
      'improvement_jobs',
      'improvement_spend',
      'improvement_invitations',
      'improvement_user_state',
      'improvement_answer_tokens',
      'transcript_captures',
      'draft_handoffs',
    ]) {
      expect(have.has(gone), gone).toBe(false);
    }
    for (const kept of ['improvement_reports', 'improvement_messages', 'improvement_followers', 'improvement_uploads', 'improvement_audit']) {
      expect(have.has(kept), kept).toBe(true);
    }
    expect(db.tableColumns('editor_sessions').has('side')).toBe(false);
    expect(db.tableColumns('users').has('side')).toBe(false);
    expect([...db.tableColumns('improvement_reports')].sort()).toEqual(
      [
        'attachments_json',
        'attachments_removed_at',
        'body',
        'created_at',
        'filed_by_email',
        'id',
        'inbound_email_id',
        'kind',
        'number',
        'on_behalf_of',
        'reporter_email',
        'session_id',
        'status',
        'title',
        'updated_at',
      ].sort(),
    );
    expect(db.tableColumns('improvement_messages').has('audience')).toBe(false);

    // Every report is open or closed now
    const statuses = Object.fromEntries(
      (db.db.prepare('SELECT id, status FROM improvement_reports').all() as Array<{ id: string; status: string }>).map((r) => [r.id, r.status]),
    );
    expect(statuses).toEqual({ r1: 'filed', r2: 'filed', r3: 'closed', r4: 'closed', r5: 'filed', r6: 'closed', r7: 'filed' });
    // The thread keeps everything but the question meant for the editors only; questions and answers are messages
    expect(db.db.prepare('SELECT id, kind FROM improvement_messages ORDER BY seq').all()).toEqual([
      { id: 'm1', kind: 'message' },
      { id: 'm2', kind: 'message' },
      { id: 'm4', kind: 'status' },
    ]);
    expect((db.db.prepare('SELECT COUNT(*) AS n FROM improvement_followers').get() as { n: number }).n).toBe(1);
    expect((db.db.prepare('SELECT COUNT(*) AS n FROM improvement_uploads').get() as { n: number }).n).toBe(1);
    expect((db.db.prepare('SELECT COUNT(*) AS n FROM improvement_audit').get() as { n: number }).n).toBe(1);
    // The developer's settings are gone, nothing else
    expect(db.db.prepare("SELECT key FROM settings WHERE key LIKE 'improvements.%'").all()).toEqual([]);
    expect(db.db.prepare("SELECT value FROM settings WHERE key = 'daily_cost_cap_usd_keep'").get()).toEqual({ value: 'x' });
    // Drafts and users still work
    expect(db.getSession('s1')).toMatchObject({ title: 'Easter' });
    expect(db.getUserByEmail('ann@church.org')).not.toHaveProperty('side');
    db.close();

    // Opening it again changes nothing
    const again = new ControlPlaneDb(dbPath, cfg);
    expect(again.schemaVersion()).toBe(17);
    again.close();
  });

  it('a new database ends up the same way', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-mig17-new-'));
    tmpDirs.push(tmp);
    const db = new ControlPlaneDb(path.join(tmp, 'halley.sqlite'), { ...loadConfig(), dataDir: tmp });
    expect(tables(db).has('improvement_jobs')).toBe(false);
    expect(tables(db).has('improvement_reports')).toBe(true);
    expect(db.tableColumns('editor_sessions').has('side')).toBe(false);
    db.close();
  });
});
