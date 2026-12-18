/** The brief's cause line for a workspace the control plane could not reach (case HLP-37TN-36D7). */
import { describe, expect, it } from 'vitest';
import { hypothesis, type CaseFile } from '../src/help/brief.js';
import { supervisorUnreachable } from '../src/drivers/workspace-host-driver.js';

function caseWith(lines: Array<{ level: string; code?: string }>): CaseFile {
  return {
    row: { moment: 'broken', situation: 'draft_wont_open', outage_id: null, practice_json: null },
    events: [],
    frozen: null,
    server: { matchedBy: 'ids', span: null, crashNotes: [], restarts: {}, partial: [], truncated: false, filesRead: 1, lines: lines.map((l) => ({ ts: '2026-12-18T08:04:00.000Z', component: 'control-plane', requestId: 'b-x-1', ...l })) },
    answers: [],
    repairs: [],
  } as unknown as CaseFile;
}

describe('the cause of a draft that would not open', () => {
  it('names the workspaces container when the control plane could not reach it, from a warn line too', () => {
    const h = hypothesis(caseWith([{ level: 'warn', code: 'WORKSPACE_HOST_UNREACHABLE' }]));
    expect(h.text).toContain("Halley couldn't reach the workspaces container");
    expect(h.text).not.toContain('not enough evidence');
    expect(h.confidence).toBe('likely');
    expect(h.codeArea).toBe('control-plane/src/drivers/workspace-host-driver.ts');
  });

  it('a warn line without a known code is still not a cause', () => {
    expect(hypothesis(caseWith([{ level: 'warn' }])).text).toBe('not enough evidence for a cause yet');
  });
});

describe('supervisorUnreachable', () => {
  it('is true for no answer at all, false for an answer with an error', () => {
    expect(supervisorUnreachable(new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 172.18.0.3:4000'), { code: 'ECONNREFUSED' }) }))).toBe(true);
    expect(supervisorUnreachable(new TypeError('fetch failed'))).toBe(true);
    expect(supervisorUnreachable(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))).toBe(true);
    expect(supervisorUnreachable(new Error('Supervisor /start failed: 500 Internal Server Error'))).toBe(false);
    expect(supervisorUnreachable('fetch failed')).toBe(false);
  });
});
