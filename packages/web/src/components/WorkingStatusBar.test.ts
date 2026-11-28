import type { LiveRunStateDto, TranscriptEntryDto } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { computeTurnProgress } from './WorkingStatusBar.js';

const idleLive: LiveRunStateDto = {
  busy: false,
  queuedCount: 0,
  streamingText: '',
  activeTools: [],
};

function makeEntry(role: TranscriptEntryDto['role'], id: string): TranscriptEntryDto {
  return {
    id,
    kind: role === 'tool' ? 'tool' : 'message',
    role,
    text: role === 'user' ? 'Update homepage' : '',
    createdAt: 1700000000000,
  };
}

describe('computeTurnProgress', () => {
  it('shows Sending… with 0 steps immediately after submit before live.busy starts', () => {
    const entries = [makeEntry('user', 'u1'), makeEntry('tool', 't1')];
    const progress = computeTurnProgress(entries, idleLive, true);
    expect(progress).toEqual({
      isWorking: true,
      label: 'Sending…',
      stepCount: 0,
      hasActiveTool: false,
    });
  });

  it('stays visible with Thinking… and accumulated step count between tool calls', () => {
    const entries = [
      makeEntry('user', 'u1'),
      makeEntry('tool', 't-old'),
      makeEntry('user', 'u2'),
      makeEntry('tool', 't1'),
      makeEntry('tool', 't2'),
      makeEntry('tool', 't3'),
      makeEntry('tool', 't4'),
    ];
    const progress = computeTurnProgress(entries, { ...idleLive, busy: true }, false);
    expect(progress).toEqual({
      isWorking: true,
      label: 'Thinking…',
      stepCount: 4,
      hasActiveTool: false,
    });
  });

  it('shows active tool label and includes the in-flight tool in stepCount', () => {
    const entries = [
      makeEntry('user', 'u1'),
      makeEntry('tool', 't1'),
      makeEntry('tool', 't2'),
    ];
    const live: LiveRunStateDto = {
      ...idleLive,
      busy: true,
      activeTools: [
        { callId: 'c1', name: 'read', summary: '', status: 'done' },
        { callId: 'c2', name: 'edit', summary: '', status: 'running' },
      ],
    };
    const progress = computeTurnProgress(entries, live, false);
    expect(progress.isWorking).toBe(true);
    expect(progress.hasActiveTool).toBe(true);
    expect(progress.stepCount).toBe(3);
    expect(progress.label).toContain('…');
  });

  it('reports not working when neither busy nor sending', () => {
    const progress = computeTurnProgress([makeEntry('user', 'u1')], idleLive, false);
    expect(progress.isWorking).toBe(false);
  });
});
