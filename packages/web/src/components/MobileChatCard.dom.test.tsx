// @vitest-environment happy-dom
import type { LiveRunStateDto, SpendStatusDto, StagedAttachment } from '@halley/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MobileChatCard } from './MobileChatCard.js';

afterEach(() => {
  cleanup();
});

const baseSpend: SpendStatusDto = {
  spentTodayUsd: 0.25,
  dailyCapUsd: 10,
  extraGrantedUsd: 0,
  capped: false,
};

const idleLive: LiveRunStateDto = {
  busy: false,
  activeTools: [],
  streamingText: '',
  queuedCount: 0,
  queuedMessages: [],
};

function makeProps(overrides: Partial<Parameters<typeof MobileChatCard>[0]> = {}): Parameters<typeof MobileChatCard>[0] {
  return {
    open: true,
    bubblePos: { x: 20, y: 500 },
    canEdit: true,
    currentRoute: '/',
    astroBase: '',
    knownRoutes: new Set(['/']),
    persona: 'non-technical' as const,
    spend: baseSpend,
    entries: [],
    live: idleLive,
    input: '',
    onChangeInput: vi.fn(),
    chips: [],
    onRemoveChip: vi.fn(),
    onClearChips: vi.fn(),
    onFocusChip: vi.fn(),
    attachments: [] as StagedAttachment[],
    onRemoveAttachment: vi.fn(),
    uploading: false,
    onTriggerPhotoUpload: vi.fn(),
    onAttachGoogleUrl: vi.fn(() => null),
    onSend: vi.fn(),
    onAbort: vi.fn(),
    onOpenNewPage: vi.fn(),
    onNavigateRouteAndClose: vi.fn(),
    onShowHistory: vi.fn(),
    onClose: vi.fn(),
    notice: null,
    friendlyToolLabel: (name?: string) => name ?? 'Working',
    chipRowRef: createRef<HTMLDivElement>(),
    composerRef: createRef<HTMLDivElement>(),
    textareaRef: createRef<HTMLTextAreaElement>(),
    ...overrides,
  };
}

describe('MobileChatCard composer (DOM)', () => {
  it('opens + Add menu, switches label to Close, and triggers Photo/PDF or Google link', () => {
    const props = makeProps();
    render(<MobileChatCard {...props} />);

    const sendBtn = screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('menu', { name: 'Add to message' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(screen.getByText('From your photos or files')).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: /Photo or PDF/i }));
    expect(props.onTriggerPhotoUpload).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: 'Add to message' })).toBeNull();
  });

  it('has the compact "That didn\'t work" mini-button beside Send on phones', () => {
    render(<MobileChatCard {...makeProps()} />);
    const mini = screen.getByRole('button', { name: "That didn't work" });
    expect(mini.getAttribute('data-help-id')).toBe('didnt-work.assistant');
    expect(mini.textContent).toContain("Didn't work");
    // Right next to Send
    expect(mini.nextElementSibling).toBe(screen.getByRole('button', { name: 'Send message' }));
  });

  it('bypasses popover and shows direct Photo / PDF button when onAttachGoogleUrl is absent', () => {
    const props = makeProps({ onAttachGoogleUrl: undefined });
    render(<MobileChatCard {...props} />);

    const directBtn = screen.getByRole('button', { name: 'Attach photo or PDF' });
    fireEvent.click(directBtn);
    expect(props.onTriggerPhotoUpload).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: 'Add to message' })).toBeNull();
  });

  it('does not auto-submit on mobile Return key and submits via Send button', () => {
    const props = makeProps({ input: 'Make the snow slower' });
    render(<MobileChatCard {...props} />);

    const textarea = screen.getByRole('textbox');
    expect(textarea.getAttribute('enterkeyhint')).toBe('enter');
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(props.onSend).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(props.onSend).toHaveBeenCalledWith(undefined, undefined);
  });

  it('renders 1-row attachment chips with named Remove buttons', () => {
    const attachments: StagedAttachment[] = [
      {
        stagedId: 'att-1',
        filename: 'Easter_Bulletin_Final.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 12000,
      },
    ];
    const props = makeProps({ attachments });
    render(<MobileChatCard {...props} />);

    const removeBtn = screen.getByRole('button', { name: 'Remove Easter_Bulletin_Final.pdf' });
    fireEvent.click(removeBtn);
    expect(props.onRemoveAttachment).toHaveBeenCalledWith('att-1');
  });

  it('shows calm Daily AI budget reached notice instead of composer when spend is capped', () => {
    const props = makeProps({ spend: { ...baseSpend, capped: true } });
    render(<MobileChatCard {...props} />);

    expect(screen.getByRole('status').textContent).toContain('Daily AI budget reached');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows emails waiting to add, with a Review button (the desktop chat has this as a chip)', () => {
    const onOpen = vi.fn();
    const { rerender } = render(<MobileChatCard {...makeProps()} emailReview={{ count: 2, onOpen }} />);
    expect(screen.getByText('2 emails waiting to add')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    rerender(<MobileChatCard {...makeProps()} emailReview={{ count: 0, onOpen }} />);
    expect(screen.queryByText(/waiting to add/)).toBeNull();
  });

  it('renders Continue button on recoverable live.runFailure, resets on send failure, and hides when capped, busy, or nothing_to_answer', async () => {
    let resolveContinue!: (ok: boolean) => void;
    const onContinueRun = vi.fn(() => new Promise<boolean>((r) => { resolveContinue = r; }));
    const { rerender } = render(
      <MobileChatCard
        {...makeProps({
          onContinueRun,
          live: {
            ...idleLive,
            runFailure: { reason: 'model_error', detail: 'Upstream SSE stream timed out' },
          },
        })}
      />,
    );
    const continueBtn = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    fireEvent.click(continueBtn);
    fireEvent.click(continueBtn);
    expect(onContinueRun).toHaveBeenCalledTimes(1);
    expect(continueBtn.disabled).toBe(true);
    expect(continueBtn.textContent).toBe('Continuing…');

    // If send fails (returns false), button re-enables instead of staying stuck on "Continuing…"
    resolveContinue(false);
    await new Promise((r) => setTimeout(r, 0));
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(false);

    // Hidden when reason is nothing_to_answer
    rerender(
      <MobileChatCard
        {...makeProps({
          onContinueRun,
          live: {
            ...idleLive,
            runFailure: { reason: 'nothing_to_answer' },
          },
        })}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();

    // Hidden when spend is capped
    rerender(
      <MobileChatCard
        {...makeProps({
          onContinueRun,
          spend: { ...baseSpend, capped: true },
          live: {
            ...idleLive,
            runFailure: { reason: 'model_error', detail: 'Timed out' },
          },
        })}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();

    // Hidden when live.busy is true
    rerender(
      <MobileChatCard
        {...makeProps({
          onContinueRun,
          live: {
            ...idleLive,
            busy: true,
            runFailure: { reason: 'model_error', detail: 'Timed out' },
          },
        })}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });
});
