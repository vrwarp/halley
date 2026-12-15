import type { EditorSessionDto } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { halfFinishedDraft, NUDGE_AFTER_MS } from './nudge.js';

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as Storage;
}

const now = Date.parse('2026-12-15T12:00:00Z');
const draft = (over: Partial<EditorSessionDto>): EditorSessionDto =>
  ({ id: 'd1', title: 'Easter', kind: 'edit', isOwner: true, status: 'sleeping', changedFilesCount: 2, archivedAt: null, lastActiveAt: new Date(now - NUDGE_AFTER_MS - 1).toISOString(), ...over }) as EditorSessionDto;

describe('the half-finished draft nudge', () => {
  it('offers one unpublished draft of your own from an earlier visit, once', () => {
    const s = memoryStorage();
    expect(halfFinishedDraft([draft({})], 'u1', now, s)?.id).toBe('d1');
    expect(halfFinishedDraft([draft({})], 'u1', now, s)).toBeNull();
  });

  it('leaves alone drafts that are fresh, empty, someone else’s, published or chats', () => {
    const s = memoryStorage();
    expect(
      halfFinishedDraft(
        [
          draft({ id: 'fresh', lastActiveAt: new Date(now - 60_000).toISOString() }),
          draft({ id: 'empty', changedFilesCount: 0 }),
          draft({ id: 'theirs', isOwner: false }),
          draft({ id: 'live', status: 'published' }),
          draft({ id: 'chat', kind: 'browse' }),
        ],
        'u1',
        now,
        s,
      ),
    ).toBeNull();
  });
});
