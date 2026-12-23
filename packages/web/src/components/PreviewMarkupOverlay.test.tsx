// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PreviewMarkupOverlay } from './PreviewMarkupOverlay.js';

vi.mock('../lib/markup-strokes.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/markup-strokes.js')>();
  return {
    ...actual,
    compositeAnnotatedScreenshot: vi.fn(async () => new File(['jpg'], 'screenshot-mobile-home.jpg', { type: 'image/jpeg' })),
  };
});

describe('PreviewMarkupOverlay', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    container?.remove();
    container = null;
  });

  const renderOverlay = (opts?: { onAttach?: (f: File) => Promise<void>; onCancel?: () => void }) => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const frame = {
      canvas: document.createElement('canvas'),
      previewDataUrl: 'data:image/jpeg;base64,abc',
      width: 390,
      height: 844,
    };
    const onAttach = opts?.onAttach ?? vi.fn(async () => undefined);
    const onCancel = opts?.onCancel ?? vi.fn();

    act(() => {
      root!.render(
        <PreviewMarkupOverlay
          frame={frame}
          route="/"
          viewport="mobile"
          onAttach={onAttach}
          onCancel={onCancel}
        />,
      );
    });
    return { container, onAttach, onCancel };
  };

  it('renders markup tools with Arrow active by default and switches between tools', () => {
    const { container } = renderOverlay();
    const arrowBtn = container.querySelector('button[title="Draw arrow"]') as HTMLButtonElement;
    const circleBtn = container.querySelector('button[title="Draw circle"]') as HTMLButtonElement;
    expect(arrowBtn.getAttribute('aria-pressed')).toBe('true');
    expect(circleBtn.getAttribute('aria-pressed')).toBe('false');

    act(() => circleBtn.click());
    expect(circleBtn.getAttribute('aria-pressed')).toBe('true');
    expect(arrowBtn.getAttribute('aria-pressed')).toBe('false');

    const boxBtn = container.querySelector('button[title="Draw box"]') as HTMLButtonElement;
    act(() => boxBtn.click());
    expect(boxBtn.getAttribute('aria-pressed')).toBe('true');
    expect(circleBtn.getAttribute('aria-pressed')).toBe('false');
  });

  it('calls onCancel on Escape and onAttach on Enter', async () => {
    const onCancel = vi.fn();
    const onAttach = vi.fn<(file: File) => Promise<void>>(async () => undefined);
    renderOverlay({ onAttach, onCancel });

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await Promise.resolve();
    });
    expect(onAttach).toHaveBeenCalledTimes(1);
    const attachedFile = onAttach.mock.calls[0]![0];
    expect(attachedFile.name).toBe('screenshot-mobile-home.jpg');
  });
});
