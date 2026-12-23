// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CapturePrimerModal } from './CapturePrimerModal.js';

describe('CapturePrimerModal', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container?.remove();
    container = null;
  });

  const render = (hint: string | null = null) => {
    const onCancel = vi.fn();
    const onContinue = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<CapturePrimerModal hint={hint} onCancel={onCancel} onContinue={onContinue} />));
    const button = (label: string) =>
      [...container!.querySelectorAll('button')].find((b) => b.textContent === label)!;
    return { onCancel, onContinue, button, dialog: container.querySelector<HTMLElement>('[role="dialog"]')! };
  };

  it('focuses Continue and calls onContinue synchronously within the click', () => {
    const { onContinue, button, dialog } = render();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(button('Continue'));
    button('Continue').click();
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('cancels on Not now, Escape and a backdrop click, but not on a click inside', () => {
    const { onCancel, button, dialog } = render();
    act(() => dialog.click());
    expect(onCancel).not.toHaveBeenCalled();
    act(() => button('Not now').click());
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    act(() => dialog.parentElement!.click());
    expect(onCancel).toHaveBeenCalledTimes(3);
  });

  it('shows the wrong-tab hint', () => {
    render('Please select this Halley tab');
    expect(container!.querySelector('[role="alert"]')?.textContent).toBe('Please select this Halley tab');
  });
});
