import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeReferenceCode } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ControlPlaneDb, LATEST_SCHEMA_VERSION } from '../src/db.js';
import { IMPROVEMENTS_SCHEMA_SQL } from '../src/help/legacy-improvements-schema.js';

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
    DROP TABLE IF EXISTS improvement_reports;
    DROP TABLE IF EXISTS improvement_messages;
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
    DELETE FROM schema_version WHERE version >= 17;
  `);
  db.close();
  return { dbPath, cfg };
}

describe('migration 17: the AI developer, the improved version and draft moves are removed', () => {
  it('drops their tables and columns; migration 18 then turns the reports into help cases', async () => {
    // Changed by design with Halley Help (migration 18): the report tables migration 17 kept are
    // now turned into help cases and dropped, so this checks where everything ended up.
    const { dbPath, cfg } = await databaseBeforeMigration17();
    const db = new ControlPlaneDb(dbPath, cfg);
    // Later migrations (19: Help walking alongside) only add to the help tables
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(18);
    expect(db.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);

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
      'improvement_reports',
      'improvement_messages',
      'improvement_followers',
      'improvement_uploads',
      'improvement_audit',
    ]) {
      expect(have.has(gone), gone).toBe(false);
    }
    for (const kept of ['help_cases', 'help_case_messages', 'help_stuck_notes', 'help_spend']) {
      expect(have.has(kept), kept).toBe(true);
    }
    expect(db.tableColumns('editor_sessions').has('side')).toBe(false);
    expect(db.tableColumns('users').has('side')).toBe(false);

    // Every report is a case now, each with its own valid code; ideas stay ideas
    const cases = db.db.prepare('SELECT id, code, moment, source, person_email, words FROM help_cases ORDER BY created_at, id').all() as Array<Record<string, string>>;
    expect(cases.map((c) => c.id).sort()).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7']);
    expect(new Set(cases.map((c) => c.code)).size).toBe(7);
    for (const c of cases) expect(normalizeReferenceCode(c.code)).toBe(c.code);
    expect(Object.fromEntries(cases.map((c) => [c.id, c.moment]))).toMatchObject({ r1: 'broken', r3: 'idea', r4: 'idea' });
    expect(cases.every((c) => c.source === 'migrated' && c.person_email === 'ann@church.org')).toBe(true);
    expect(cases.find((c) => c.id === 'r6')!.words).toMatch(/^Closed\n\nx\n\n\(This report was closed\.\)$/);
    // The thread keeps everything but the question meant for the editors only (dropped by 17)
    expect(db.db.prepare('SELECT id, case_id FROM help_case_messages ORDER BY seq').all()).toEqual([
      { id: 'm1', case_id: 'r1' },
      { id: 'm2', case_id: 'r1' },
      { id: 'm4', case_id: 'r1' },
    ]);
    // The developer's settings are gone, nothing else
    expect(db.db.prepare("SELECT key FROM settings WHERE key LIKE 'improvements.%'").all()).toEqual([]);
    expect(db.db.prepare("SELECT value FROM settings WHERE key = 'daily_cost_cap_usd_keep'").get()).toEqual({ value: 'x' });
    // Drafts and users still work
    expect(db.getSession('s1')).toMatchObject({ title: 'Easter' });
    expect(db.getUserByEmail('ann@church.org')).not.toHaveProperty('side');
    db.close();

    // Opening it again changes nothing
    const again = new ControlPlaneDb(dbPath, cfg);
    expect(again.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);
    expect((again.db.prepare('SELECT COUNT(*) AS n FROM help_cases').get() as { n: number }).n).toBe(7);
    again.close();
  });

  it('a new database ends up the same way', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-mig17-new-'));
    tmpDirs.push(tmp);
    const db = new ControlPlaneDb(path.join(tmp, 'halley.sqlite'), { ...loadConfig(), dataDir: tmp });
    expect(tables(db).has('improvement_jobs')).toBe(false);
    expect(tables(db).has('improvement_reports')).toBe(false);
    expect(tables(db).has('help_cases')).toBe(true);
    expect(db.tableColumns('editor_sessions').has('side')).toBe(false);
    db.close();
  });
});
