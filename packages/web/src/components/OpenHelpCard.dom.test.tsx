// @vitest-environment happy-dom
import type { TranscriptEntryDto } from '@halley/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HelpContext, HELP_OFF, type HelpApi } from '../help/HelpProvider.js';
import { DesktopTranscriptBlocks, groupTranscriptEntries, placeHelpOffers } from './TranscriptBlocks.js';

afterEach(cleanup);

const user = (id: string, text: string): TranscriptEntryDto => ({ id, kind: 'user', role: 'user', text });
const reply = (id: string, text: string, isIntermediate = false): TranscriptEntryDto => ({ id, kind: 'assistant', role: 'assistant', text, ...(isIntermediate ? { isIntermediate } : {}) });
const offer = (id: string, summary: string): TranscriptEntryDto => ({ id, kind: 'tool', role: 'tool', text: 'shown', toolName: 'user_frustrated', toolStatus: 'done', toolArgsSummary: summary, helpOffer: { summary } });

/** A transcript as the runner replays it after a reload: the tool call comes before the reply it belongs to. */
const replayed: TranscriptEntryDto[] = [user('u1', 'Publish is broken again'), reply('a0', 'Let me look.', true), offer('t1', 'Publish failed twice'), reply('a1', "I'm sorry. Try Publish once more."), user('u2', 'ok')];

function renderBlocks(entries: TranscriptEntryDto[], open = vi.fn()) {
  const help: HelpApi = { ...HELP_OFF, open };
  render(
    <HelpContext.Provider value={help}>
      <DesktopTranscriptBlocks
        blocks={groupTranscriptEntries(entries, true)}
        expandedTool={null}
        setExpandedTool={() => {}}
        pageRequestsMap={{}}
        liveVisibilityByRoute={new Map()}
        knownRoutes={new Set()}
        persona="non-technical"
        canEdit
        spendCapped={false}
        astroBase="/"
        sessionId="s1"
        onOpenImage={() => {}}
        onNavigateRoute={() => {}}
        onRetry={async () => {}}
        onDelete={async () => {}}
      />
    </HelpContext.Provider>,
  );
  return open;
}

describe('the Open Help card in the chat', () => {
  it('goes under the assistant reply that follows the tool call', () => {
    expect(placeHelpOffers(replayed).map((e) => e.id)).toEqual(['u1', 'a0', 'a1', 't1', 'u2']);
    // While the reply is still coming, it waits at the end of the turn
    expect(placeHelpOffers(replayed.slice(0, 3)).map((e) => e.id)).toEqual(['u1', 'a0', 't1']);
    expect(placeHelpOffers([offer('t1', 'x'), user('u2', 'next')]).map((e) => e.id)).toEqual(['t1', 'u2']);
  });

  it('shows from a replayed transcript and opens Help with the summary', () => {
    const open = renderBlocks(replayed);
    const cardEl = screen.getByTestId('open-help-card');
    expect(cardEl.textContent).toContain('Want to tell the developer? Help will collect what happened.');
    // Under the reply, not folded into the steps
    const replyEl = screen.getByText("I'm sorry. Try Publish once more.");
    expect(replyEl.compareDocumentPosition(cardEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Help' }));
    expect(open).toHaveBeenCalledWith({ source: 'chat', summary: 'Publish failed twice' });
  });
});
