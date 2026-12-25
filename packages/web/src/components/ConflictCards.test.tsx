// @vitest-environment happy-dom
import type { MergeReviewStateDto } from '@halley/shared';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api.js', () => ({ api: {} }));

const { ConflictCards } = await import('./ConflictCards.js');

afterEach(cleanup);

const RAW = 'halley-checkpoint: Inline edit in src/pages/index.astro';

const review: MergeReviewStateDto = {
  mergeId: 'm1',
  kind: 'publish',
  status: 'needs_choices',
  preSyncSha: 'aaa',
  prevBaseSha: 'bbb',
  newBaseSha: 'ccc',
  summary: '1 conflict needs your choice.',
  records: [
    {
      id: 'r1',
      path: 'src/pages/index.astro',
      category: 'true_contradiction',
      confidence: 'low',
      status: 'needs_choice',
      explanation: 'Both your draft and the live site changed this section.',
      evidenceUsed: [],
      modelUsed: 'deterministic',
      options: [
        { id: 'theirs', label: "Keep Grace's version", description: RAW, previewText: '<h1>Easter at 9am</h1>', recommended: true, source: 'theirs' },
        { id: 'ours', label: 'Keep your version', description: 'Inline edit in src/pages/events/index.astro', previewText: '<h1>Easter at 10am</h1>', source: 'ours' },
        { id: 'combined', label: 'Combine both updates', description: 'Keep the intent of both changes together', previewText: '<h1>Easter at 9am and 10am</h1>', source: 'combined' },
      ],
    },
  ],
  upstreamCommits: [
    { sha: 'abc1234', shortSha: 'abc1234', author: 'Halley Bot', date: '2026-12-20T10:00:00Z', subject: RAW },
    { sha: 'def5678', shortSha: 'def5678', author: 'Grace', date: '2026-12-21T10:00:00Z', subject: 'Added the Christmas Eve service times' },
  ],
  touchedUserFiles: ['src/pages/index.astro'],
};

const show = (persona?: 'non-technical' | 'developer') =>
  render(<ConflictCards sessionId="s1" review={review} onUpdated={() => {}} {...(persona ? { persona } : {})} />);

describe('ConflictCards wording', () => {
  it('with Everyday wording (the default), puts live updates and options in plain words and shows no page source', () => {
    const view = show();
    expect(screen.getByText('1 conflict needs your choice.')).toBeTruthy();
    expect(screen.getByText('Latest live updates: Direct edit to the Homepage (Halley Bot) · Added the Christmas Eve service times (Grace)')).toBeTruthy();
    // Each option's description
    expect(screen.getByText('Direct edit to the Homepage')).toBeTruthy();
    expect(screen.getByText('Direct edit to the Events page')).toBeTruthy();
    expect(screen.getByText('Keep the intent of both changes together')).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/halley-checkpoint|Inline edit|\.astro|<h1>/);
  });

  it('with Developer wording, keeps the summaries as recorded and the source preview of each option', () => {
    show('developer');
    expect(screen.getByText(`Latest live updates: ${RAW} (Halley Bot) · Added the Christmas Eve service times (Grace)`)).toBeTruthy();
    expect(screen.getByText(RAW)).toBeTruthy();
    expect(screen.getByText('Inline edit in src/pages/events/index.astro')).toBeTruthy();
    expect(screen.getByText('<h1>Easter at 9am</h1>')).toBeTruthy();
    expect(screen.getByText('<h1>Easter at 10am</h1>')).toBeTruthy();
    expect(screen.getByText('<h1>Easter at 9am and 10am</h1>')).toBeTruthy();
  });
});
