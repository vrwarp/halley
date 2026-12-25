// @vitest-environment happy-dom
import type { LiveRunStateDto, TranscriptEntryDto } from '@halley/shared';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api.js', () => ({ api: { getTranscript: vi.fn() } }));

import { api } from '../api.js';
import { useTranscript } from './useTranscript.js';

type TranscriptResponse = Awaited<ReturnType<typeof api.getTranscript>>;

const entry = (id: string): TranscriptEntryDto => ({ id, role: 'assistant', text: id, createdAt: 0 }) as TranscriptEntryDto;
const live = (busy: boolean): LiveRunStateDto => ({ busy, activeTools: [], queuedCount: 0 });
const snapshot = (busy: boolean, ...ids: string[]) => ({ entries: ids.map(entry), live: live(busy) }) as TranscriptResponse;

describe('useTranscript', () => {
  let respond: (t: TranscriptResponse) => void;
  beforeEach(() => {
    vi.mocked(api.getTranscript).mockImplementation(() => new Promise((resolve) => (respond = resolve)));
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });
  // No session status: only the refresh under test asks for the transcript
  const setup = () => renderHook(() => useTranscript({ sessionId: 's1', sessionStatus: null, wsConnected: true, crashLoop: false })).result;

  it('keeps the end of a run that arrived while an older snapshot was still on its way', async () => {
    const hook = setup();
    let refreshed!: Promise<void>;
    act(() => void (refreshed = hook.current.refreshTranscript()));
    act(() => hook.current.applyTranscriptFrame({ entries: [entry('question'), entry('answer')], live: live(false) }));
    await act(async () => {
      respond(snapshot(true, 'question'));
      await refreshed;
    });
    expect(hook.current.live.busy).toBe(false);
    expect(hook.current.entries.map((e) => e.id)).toEqual(['question', 'answer']);
  });

  it('applies a snapshot when no frame arrived since it was requested', async () => {
    const hook = setup();
    act(() => hook.current.applyTranscriptFrame({ entries: [entry('question')], live: live(true) }));
    let refreshed!: Promise<void>;
    act(() => void (refreshed = hook.current.refreshTranscript()));
    await act(async () => {
      respond(snapshot(false, 'question', 'answer'));
      await refreshed;
    });
    expect(hook.current.live.busy).toBe(false);
    expect(hook.current.entries.map((e) => e.id)).toEqual(['question', 'answer']);
  });
});
