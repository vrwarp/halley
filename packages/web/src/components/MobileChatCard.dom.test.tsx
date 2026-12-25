// @vitest-environment happy-dom
import type { ElementContext, LiveRunStateDto, PageRequestMetadata, SpendStatusDto, StagedAttachment, TranscriptEntryDto } from '@halley/shared';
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
  it('opens + Add menu, switches label to Close, and triggers Photo or file or Google link', () => {
    const props = makeProps();
    render(<MobileChatCard {...props} />);

    const sendBtn = screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('menu', { name: 'Add to message' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    // it also takes Word files and fonts, so the entry is not called "Photo or PDF"
    expect(screen.getByText('A photo, PDF, Word document or font')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Google link/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: /Photo or file/ }));
    expect(props.onTriggerPhotoUpload).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: 'Add to message' })).toBeNull();
  });

  it('has one way to attach a file: the Add menu, also where Google links cannot be attached', () => {
    const props = makeProps({ onAttachGoogleUrl: undefined });
    render(<MobileChatCard {...props} />);

    expect(screen.queryByRole('button', { name: 'Attach photo or PDF' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.queryByRole('menuitem', { name: /Google link/ })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: /Photo or file/ }));
    expect(props.onTriggerPhotoUpload).toHaveBeenCalledTimes(1);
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

  it('names an attached earlier edit as its tag reads after sending, and still removes it by its file name', () => {
    const attachments: StagedAttachment[] = [
      { stagedId: 'att-2', filename: 'Earlier edit - Easter service times.md', mimeType: 'text/markdown', sizeBytes: 900 },
    ];
    const props = makeProps({ attachments });
    render(<MobileChatCard {...props} />);

    expect(screen.getByText('Earlier edit: Easter service times')).toBeTruthy();
    expect(screen.queryByText('Earlier edit - Easter service times.md')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Earlier edit - Easter service times.md' }));
    expect(props.onRemoveAttachment).toHaveBeenCalledWith('att-2');
  });

  it('shows calm Daily AI budget reached notice instead of composer when spend is capped', () => {
    const props = makeProps({ spend: { ...baseSpend, capped: true } });
    render(<MobileChatCard {...props} />);

    // the same two sentences as on a computer
    expect(screen.getByRole('status').textContent).toBe(
      'Daily AI budget reachedAsk an admin to grant extra allowance to keep sending requests.',
    );
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('words the budget line as the computer layout does', () => {
    render(<MobileChatCard {...makeProps({ spend: { ...baseSpend, spentTodayUsd: 8 } })} />);
    expect(screen.getByText('Daily AI budget 80% used ($8.00 / $10.00)')).toBeTruthy();
  });

  it('shows new emails, with a Review button (the desktop chat has this as a chip)', () => {
    const onOpen = vi.fn();
    const { rerender } = render(<MobileChatCard {...makeProps()} emailReview={{ count: 2, onOpen }} />);
    expect(screen.getByText('2 new emails')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    rerender(<MobileChatCard {...makeProps()} emailReview={{ count: 0, onOpen }} />);
    expect(screen.queryByText(/new email/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
  });

  it('labels each starter with the message it sends', () => {
    const props = makeProps({ currentRoute: '/events' });
    render(<MobileChatCard {...props} />);

    fireEvent.click(screen.getByRole('button', { name: "What's on this page (/events)?" }));
    expect(props.onSend).toHaveBeenLastCalledWith(undefined, "What's on this page (/events)?");
    cleanup();

    const again = makeProps({ currentRoute: '/events' });
    render(<MobileChatCard {...again} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a new upcoming event' }));
    expect(again.onSend).toHaveBeenLastCalledWith(undefined, 'Add a new upcoming event');
  });

  it('shows at once, with nothing typed, the message that is really sent', () => {
    const pdf: StagedAttachment = { stagedId: 'a1', filename: 'bulletin.pdf', mimeType: 'application/pdf', sizeBytes: 1 };
    const photo: StagedAttachment = { stagedId: 'a2', filename: 'choir.jpg', mimeType: 'image/jpeg', sizeBytes: 1 };
    const chip: ElementContext = {
      file: 'src/pages/index.astro',
      loc: '4:3',
      route: '/',
      tagName: 'h1',
      renderedText: 'Welcome',
      outerHTML: '<h1>Welcome</h1>',
      reason: 'selected',
    };

    render(<MobileChatCard {...makeProps({ attachments: [pdf] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(screen.getByText('Please use the attached file.')).toBeTruthy();
    cleanup();

    render(<MobileChatCard {...makeProps({ attachments: [photo] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(screen.getByText('Please use the attached photo.')).toBeTruthy();
    cleanup();

    render(<MobileChatCard {...makeProps({ chips: [chip] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(screen.getByText('What is this section on the page and how could I update or improve it?')).toBeTruthy();
  });

  it('shows a new-page request by its card alone, not by a bubble saying the same above it', () => {
    const pageRequest: PageRequestMetadata = {
      pageRequestId: 'pr-1',
      title: 'Easter Concert',
      route: '/easter-concert',
      file: 'src/pages/easter-concert.astro',
      section: 'pages',
      nav: { mode: 'none' },
      unlisted: false,
      status: 'writing',
    };
    const entries: TranscriptEntryDto[] = [
      { id: 'u1', kind: 'message', role: 'user', text: 'Create the page', pageRequest },
    ];
    const props = makeProps({ entries, onRetryPageRequest: vi.fn(async () => {}), onDeletePageRequest: vi.fn(async () => {}) });
    render(<MobileChatCard {...props} />);

    expect(screen.getByText('Easter Concert')).toBeTruthy();
    expect(screen.getByRole('button', { name: /\/easter-concert/ })).toBeTruthy();
    expect(screen.queryByText(/New page:/)).toBeNull();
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
    // the same lead-in as on a computer, not "Error:"
    expect(screen.getByText("Couldn't complete request:")).toBeTruthy();
    expect(screen.queryByText('Error:')).toBeNull();
    const continueBtn = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    fireEvent.click(continueBtn);
    fireEvent.click(continueBtn);
    expect(onContinueRun).toHaveBeenCalledTimes(1);
    expect(continueBtn.disabled).toBe(true);
    expect(continueBtn.textContent).toBe('Continuing…');

    // If send fails (returns false), button re-enables instead of staying stuck on "Continuing…"
    resolveContinue(false);
    expect(((await screen.findByRole('button', { name: 'Continue' })) as HTMLButtonElement).disabled).toBe(false);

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
