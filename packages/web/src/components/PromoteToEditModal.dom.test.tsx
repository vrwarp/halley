// @vitest-environment happy-dom
import type { EditProposalMetadata } from '@halley/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditProposalCard } from './EditProposalCard.js';
import { PromoteToEditModal, type PromoteToEditModalProps } from './PromoteToEditModal.js';

afterEach(cleanup);

const proposal: EditProposalMetadata = {
  proposalId: 'p1',
  suggestedTitle: 'Update Sunday service times',
  summary: 'Change the 9:00 service to 10:00 on the home page and the visit page.',
  files: ['src/pages/index.astro'],
  applyPrompt: 'Apply the plan.',
};

function show(overrides: Partial<PromoteToEditModalProps> = {}) {
  const onConfirm = vi.fn();
  render(<PromoteToEditModal open initialTitle="" onCancel={() => {}} onConfirm={onConfirm} {...overrides} />);
  return { onConfirm, text: () => screen.getByRole('dialog').textContent ?? '' };
}

describe('PromoteToEditModal', () => {
  it('"Start editing": asks for a name and says where the chat goes', () => {
    const { text } = show();
    expect(screen.getByRole('heading', { name: 'Start a website edit' })).toBeTruthy();
    expect(text()).toContain('Give this edit a name. Nothing goes live until you publish.');
    expect(text()).toContain('Moves this chat into Active Drafts with your full conversation preserved.');
    expect(screen.getByRole('button', { name: 'Start editing' })).toBeTruthy();
  });

  it('shows a reason given by the caller under "What happens next"', () => {
    const { text } = show({ contextMessage: 'Editing on the page needs a draft.' });
    expect(text()).toContain('Editing on the page needs a draft.');
    expect(text()).not.toContain('Moves this chat into');
  });

  it('opened from the plan card: titled for what is asked here, without the plan that is on the card behind it', () => {
    const { text, onConfirm } = show({
      isApply: true,
      initialTitle: proposal.suggestedTitle,
      contextMessage: proposal.summary,
    });
    expect(screen.getByRole('heading', { name: 'Name this edit' })).toBeTruthy();
    expect(text()).not.toContain(proposal.summary);
    // the title already asks for the name
    expect(text()).not.toContain('Give this edit a name');
    expect(text()).toContain('Nothing goes live until you publish.');
    expect(text()).toContain('Moves this chat into Active Drafts with your full conversation preserved.');

    // the button keeps the words of the card's button
    fireEvent.click(screen.getByRole('button', { name: 'Start editing & apply' }));
    expect(onConfirm).toHaveBeenCalledWith('Update Sunday service times');
  });

  it('for a contributor: a proposal that an editor reviews and publishes, kept under Your Proposals', () => {
    const { text } = show({ contributor: true });
    expect(text()).toContain('Give this proposal a name. Nothing goes live until an editor reviews and publishes it.');
    expect(text()).toContain('Moves this chat into Your Proposals with your full conversation preserved.');
    expect(text()).not.toContain('until you publish');
    expect(text()).not.toContain('Active Drafts');
    cleanup();

    const fromCard = show({ contributor: true, isApply: true, contextMessage: proposal.summary });
    expect(fromCard.text()).toContain('Nothing goes live until an editor reviews and publishes it.');
    expect(fromCard.text()).toContain('Moves this chat into Your Proposals');
    expect(fromCard.text()).not.toContain('until you publish');
  });
});

describe('EditProposalCard', () => {
  it('has the same heading before and after the edit has started', () => {
    const onStartEditing = vi.fn();
    const { rerender, container } = render(<EditProposalCard proposal={proposal} isBrowseOnly onStartEditing={onStartEditing} />);
    expect(screen.getByText('Edit plan')).toBeTruthy();
    expect(container.textContent).not.toContain('Ready to make this edit');
    fireEvent.click(screen.getByRole('button', { name: 'Start editing and apply' }));
    expect(onStartEditing).toHaveBeenCalledWith(proposal);

    rerender(<EditProposalCard proposal={proposal} isBrowseOnly={false} />);
    expect(screen.getByText('Edit plan')).toBeTruthy();
    expect(screen.getByText('Edit started. Your conversation was carried over.')).toBeTruthy();
    expect(container.textContent).not.toContain('Ready to make this edit');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
