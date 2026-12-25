// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopComposer, type DesktopComposerProps } from './DesktopComposer.js';

afterEach(() => {
  cleanup();
});

function makeProps(overrides: Partial<DesktopComposerProps> = {}): DesktopComposerProps {
  return {
    composerRef: createRef<HTMLDivElement>(),
    textareaRef: createRef<HTMLTextAreaElement>(),
    fileInputRef: createRef<HTMLInputElement>(),
    input: '',
    onChangeInput: vi.fn(),
    onPasteText: vi.fn(() => false),
    onHandleFiles: vi.fn(),
    currentRoute: '/',
    chipsCount: 0,
    googleChipsCount: 0,
    attachmentsCount: 0,
    liveBusy: false,
    sendingPrompt: false,
    uploading: false,
    capturingScreenshot: false,
    spendCapped: false,
    canCapturePreview: true,
    isPreviewPaused: false,
    markupActive: false,
    onOpenAddGooglePopover: vi.fn(),
    onTriggerScreenshot: vi.fn(),
    onCloseOtherPopovers: vi.fn(),
    persona: 'non-technical',
    onChangePersona: vi.fn(),
    onSend: vi.fn(),
    ...overrides,
  };
}

describe('DesktopComposer (DOM)', () => {
  it('renders disabled Send when empty and opens/closes the + Add menu with Escape', () => {
    const props = makeProps();
    render(<DesktopComposer {...props} />);

    const sendBtn = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);

    const addBtn = screen.getByRole('button', { name: 'Add' });
    fireEvent.click(addBtn);
    expect(props.onCloseOtherPopovers).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('menu', { name: 'Add to message' })).toBeTruthy();
    // it also takes Word files and fonts, so the entry is not called "Photo or PDF"
    expect(screen.getByRole('menuitem', { name: 'Photo or file A photo, PDF, Word document or font' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Screenshot preview/i })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Google link/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Add to message' })).toBeNull();
  });

  it('disables Screenshot preview row with explanatory subtitle when preview is paused', () => {
    const props = makeProps({ isPreviewPaused: true });
    render(<DesktopComposer {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const screenshotItem = screen.getByRole('menuitem', {
      name: /Screenshot preview/i,
    }) as HTMLButtonElement;
    expect(screenshotItem.disabled).toBe(true);
    expect(screenshotItem.textContent).toContain('Resume preview to capture');
  });

  it('triggers Google link popover from + Add menu', () => {
    const props = makeProps();
    render(<DesktopComposer {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Google link/i }));
    expect(props.onOpenAddGooglePopover).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: 'Add to message' })).toBeNull();
  });

  it('enables Send when input has text and submits on Enter but not Shift+Enter', () => {
    const props = makeProps({ input: 'Update Easter times' });
    render(<DesktopComposer {...props} />);

    const sendBtn = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(false);

    const textarea = screen.getByRole('textbox');
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(props.onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(props.onSend).toHaveBeenCalledWith(undefined);
  });

  it('shows single muted Send next when busy+empty and Redirect+Send next when busy+filled', () => {
    const emptyBusy = makeProps({ liveBusy: true, input: '' });
    const { rerender } = render(<DesktopComposer {...emptyBusy} />);

    const queueDisabled = screen.getByRole('button', { name: 'Send next' }) as HTMLButtonElement;
    expect(queueDisabled.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Redirect' })).toBeNull();

    const filledBusy = makeProps({ liveBusy: true, input: 'Use warm amber instead' });
    rerender(<DesktopComposer {...filledBusy} />);

    fireEvent.click(screen.getByRole('button', { name: 'Redirect' }));
    expect(filledBusy.onSend).toHaveBeenCalledWith('steer');

    fireEvent.click(screen.getByRole('button', { name: 'Send next' }));
    expect(filledBusy.onSend).toHaveBeenCalledWith('followUp');
  });

  it('opens 2-option Editor wording popover and switches between Everyday and Developer', () => {
    const props = makeProps({ persona: 'non-technical' });
    const { rerender } = render(<DesktopComposer {...props} />);

    const toneBtn = screen.getByRole('button', { name: 'Editor wording: Everyday' });
    fireEvent.click(toneBtn);
    expect(screen.getByRole('menu', { name: 'Editor wording' })).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitemradio', { name: /Developer/i }));
    expect(props.onChangePersona).toHaveBeenCalledWith('developer');
    expect(screen.queryByRole('menu', { name: 'Editor wording' })).toBeNull();

    rerender(<DesktopComposer {...makeProps({ persona: 'developer' })} />);
    expect(screen.getByRole('button', { name: 'Editor wording: Developer' })).toBeTruthy();
  });

  it('opens Diagnostics (for support) from the Editor wording menu when provided', () => {
    const onOpenDiagnostics = vi.fn();
    render(<DesktopComposer {...makeProps({ onOpenDiagnostics })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Editor wording: Everyday' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Diagnostics \(for support\)/i }));
    expect(onOpenDiagnostics).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: 'Editor wording' })).toBeNull();
  });

  it('shows calm budget reached status when spendCapped is true', () => {
    render(<DesktopComposer {...makeProps({ spendCapped: true })} />);
    const status = screen.getByRole('status');
    // the same two sentences as on a phone
    expect(status.textContent).toBe('Daily AI budget reachedAsk an admin to grant extra allowance to keep sending requests.');
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
