import type { ChatServerMessage } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { createAssistantRunTracker, intentForClientMessage } from './live-trace.js';
import { FlightRecorder } from './recorder.js';
import { MemoryRecorderStore } from './recorder-store.js';

const state = (busy: boolean, runFailure?: { reason: string }): ChatServerMessage => ({
  type: 'transcript_state',
  entries: [],
  live: { busy, activeTools: [], queuedCount: 0, ...(runFailure ? { runFailure } : {}) },
  usageUsd: 0,
});

describe('live trace', () => {
  it('names client messages', () => {
    expect(intentForClientMessage({ type: 'submit_input' })).toBe('assistant.send');
    expect(intentForClientMessage({ type: 'checks_action', action: 'fix_now' })).toBe('checks.fix_now');
    expect(intentForClientMessage({ type: 'ping' })).toBeNull();
  });

  it('records assistant runs with their id and how they ended', async () => {
    const r = new FlightRecorder({ local: null, openStore: async () => new MemoryRecorderStore(), memoryUsage: () => null });
    await r.start();
    const t = createAssistantRunTracker(() => r);
    t.noteSent({ type: 'submit_input', requestId: 'run-1' });
    t.observe(state(true));
    t.observe(state(true));
    t.observe(state(false));
    t.noteSent({ type: 'submit_input', requestId: 'run-2' });
    t.observe(state(true));
    t.observe(state(false, { reason: 'The model refused for Ruth' }));
    t.noteSent({ type: 'submit_input', requestId: 'run-3' });
    t.observe(state(true));
    t.noteSent({ type: 'abort' });
    t.observe(state(false));
    const runs = r.snapshot().events.filter((e) => e.kind === 'assistant_run');
    expect(runs.map((e) => e.kind === 'assistant_run' && [e.phase, e.runId, e.outcome ?? null])).toEqual([
      ['start', 'run-1', null],
      ['end', 'run-1', 'ok'],
      ['start', 'run-2', null],
      ['end', 'run-2', 'error'],
      ['start', 'run-3', null],
      ['end', 'run-3', 'aborted'],
    ]);
    await r.stop();
  });
});
