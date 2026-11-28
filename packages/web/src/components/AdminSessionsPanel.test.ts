import type { EditorSessionDto } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import {
  formatRelativeTime,
  parseTitleTokens,
  partitionAdminSessions,
} from './AdminSessionsPanel.js';

function makeSession(overrides: Partial<EditorSessionDto>): EditorSessionDto {
  return {
    id: 's1',
    title: 'Sample',
    slug: 'sample',
    kind: 'edit',
    parentSessionId: null,
    revertsSha: null,
    revertReason: null,
    ownerUserId: 'u1',
    ownerName: 'Benson Tsai',
    ownerEmail: 'btsai@example.com',
    ownerPicture: null,
    isOwner: true,
    canEdit: true,
    repo: 'vrwarp/thecrossing.website',
    baseBranch: 'main',
    workingBranch: 'halley/sample-123456',
    baseSha: 'abc',
    prevBaseSha: null,
    status: 'published',
    publishState: 'idle',
    publishError: null,
    prNumber: null,
    prUrl: null,
    mergedSha: null,
    mergedAt: null,
    archivedAt: null,
    volumeExpired: false,
    astroBase: '/p/s1',
    changedFilesCount: 0,
    lastActiveAt: '2026-11-28T10:00:00Z',
    createdAt: '2026-11-28T09:00:00Z',
    ...overrides,
  };
}

describe('AdminSessionsPanel helpers', () => {
  it('parses inline backtick spans into code tokens without raw backticks', () => {
    const tokens = parseTitleTokens('Optimize: Move 2 CI-only checks in `ci.yml` into `verify:*` scripts');
    expect(tokens).toEqual([
      { text: 'Optimize: Move 2 CI-only checks in ', code: false },
      { text: 'ci.yml', code: true },
      { text: ' into ', code: false },
      { text: 'verify:*', code: true },
      { text: ' scripts', code: false },
    ]);
  });

  it('partitions active vs published sessions with running workspaces sorted first', () => {
    const sessions = [
      makeSession({ id: 'p1', status: 'published', mergedAt: '2026-11-26T10:00:00Z' }),
      makeSession({ id: 's1', status: 'sleeping', lastActiveAt: '2026-11-28T11:00:00Z' }),
      makeSession({ id: 'r1', status: 'running', lastActiveAt: '2026-11-28T09:00:00Z' }),
      makeSession({ id: 'p2', status: 'published', mergedAt: '2026-11-28T12:00:00Z' }),
    ];
    const { active, published } = partitionAdminSessions(sessions);
    expect(active.map((s) => s.id)).toEqual(['r1', 's1']);
    expect(published.map((s) => s.id)).toEqual(['p2', 'p1']);
  });

  it('formats relative timestamps cleanly', () => {
    const now = Date.parse('2026-11-28T12:00:00Z');
    expect(formatRelativeTime('2026-11-28T11:59:30Z', now)).toBe('just now');
    expect(formatRelativeTime('2026-11-28T11:48:00Z', now)).toBe('12m ago');
    expect(formatRelativeTime('2026-11-28T09:00:00Z', now)).toBe('3h ago');
    expect(formatRelativeTime('2026-11-26T12:00:00Z', now)).toBe('2d ago');
  });
});
