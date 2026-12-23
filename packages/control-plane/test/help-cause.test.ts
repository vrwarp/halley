/** The brief's cause line for a workspace the control plane could not reach (case HLP-37TN-36D7). */
import { describe, expect, it } from 'vitest';
import { aiKeyLine, buildBrief, failedRequestId, fingerprintOf, serverLinesOutward, hypothesis, noCheckWords, type CaseFile } from '../src/help/brief.js';
import { supervisorUnreachable } from '../src/drivers/workspace-host-driver.js';

function caseWith(lines: Array<{ level: string; code?: string }>): CaseFile {
  return {
    row: { moment: 'broken', situation: 'draft_wont_open', outage_id: null },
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

/** Case HLP-383N-3NW9: the assistant had no working key; an old 502 from a restart got the blame. */
describe('the cause of an assistant that does not answer', () => {
  const events = (action: string) => [
    { v: 1, t: 1, seq: 1, kind: 'request', requestId: 'b-x-0', method: 'GET', route: '/api/sessions/:x/transcript', outcome: 'http_error', status: 502, ms: 4 },
    { v: 1, t: 2, seq: 2, kind: 'request', requestId: 'b-x-1', method: 'GET', route: '/api/sessions/:x/transcript', outcome: 'ok', status: 200, ms: 4 },
    { v: 1, t: 3, seq: 3, kind: 'intent', action },
  ];
  const withEvents = (action: string, lines: Array<{ level: string; code?: string; raw?: object }>) => ({ ...caseWith(lines), events: events(action), modelRoute: 'anthropic/haiku-latest' }) as unknown as CaseFile;
  for (const line of [
    { level: 'warn', code: 'AI_KEY_REJECTED', raw: {} },
    { level: 'warn', code: 'HELP_AGENT_AI_FAILED', raw: { status: 401, provider: 'anthropic' } },
  ]) {
    it(`is the refused key, not an older 502 (${line.code})`, () => {
      const f = withEvents('assistant.continue', [{ level: 'info' }, line]);
      expect(hypothesis(f)).toMatchObject({ confidence: 'likely', refs: ['evidence.serverLines[1]'] });
      expect(hypothesis(f).text).toContain("refused Halley's key");
      expect(buildBrief(f).whatHappened).toContain("refused Halley's key");
      expect(noCheckWords(f)).toContain("refused Halley's key");
      expect(fingerprintOf(f).parts).toMatchObject({ code: 'AI_KEY_REJECTED', route: '' });
      expect(failedRequestId(f)).toBeNull();
    });
  }

  it('is not the key when something else failed, or the AI failed for another reason', () => {
    expect(hypothesis(withEvents('publish.start', [{ level: 'warn', code: 'AI_KEY_REJECTED', raw: {} }])).text).toContain('answered 502');
    expect(hypothesis(withEvents('assistant.send', [{ level: 'warn', code: 'HELP_AGENT_AI_FAILED', raw: { status: 529 } }])).text).toContain('answered 502');
  });

  it('is not an older refusal, nor one of a service the assistant does not use', () => {
    const key = { level: 'warn', code: 'AI_KEY_REJECTED', raw: {} };
    const f = withEvents('assistant.send', [key]);
    expect(aiKeyLine(f)).not.toBeNull();
    // asked again a minute after the refusal
    f.events.at(-1)!.t = Date.parse('2026-12-18T08:05:00.000Z');
    expect(aiKeyLine(f)).toBeNull();
    expect(aiKeyLine(withEvents('assistant.send', [key, { level: 'warn', code: 'ASSISTANT_RUN_FAILED' }]))).toBeNull();
    const help = { level: 'warn', code: 'HELP_AGENT_AI_FAILED', raw: { status: 401, provider: 'anthropic' } };
    expect(aiKeyLine(withEvents('assistant.send', [{ level: 'warn', code: 'ASSISTANT_RUN_FAILED' }, help]))).toBeNull();
    expect(aiKeyLine({ ...withEvents('assistant.send', [help]), modelRoute: 'opencode-go/x' })).toBeNull();
    const crashed = withEvents('assistant.send', [key]);
    crashed.server!.crashNotes = [{ component: 'runner', oom: true }] as never;
    expect(aiKeyLine(crashed)).toBeNull();
    expect(hypothesis(crashed).text).toContain('killed for memory');
  });

  it('keeps the line it points at among the lines that leave', () => {
    const f = withEvents('assistant.send', [...Array.from({ length: 400 }, () => ({ level: 'info', raw: {} })), { level: 'warn', code: 'AI_KEY_REJECTED', raw: { code: 'AI_KEY_REJECTED' } }]);
    f.server!.lines.forEach((l, i) => (l.ts = new Date(Date.parse(l.ts) + i).toISOString()));
    const n = Number(/\[(\d+)\]/.exec(hypothesis(f).refs[0]!)![1]);
    expect(serverLinesOutward(f)[n]).toMatchObject({ code: 'AI_KEY_REJECTED' });
  });

  it('says that a restart explains a 502 nobody logged', () => {
    const f = withEvents('publish.start', [{ level: 'info' }]);
    f.server!.restarts = { 'control-plane': { restartsInWindow: 1 } } as never;
    expect(hypothesis(f).text).toContain('Halley restarted in this window');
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
