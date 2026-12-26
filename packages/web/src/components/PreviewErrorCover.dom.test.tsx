// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixPagePrompt, isBrokenPreviewPage, readPreviewError } from '../lib/preview-error.js';
import { PreviewErrorCover } from './PreviewErrorCover.js';

afterEach(cleanup);

describe('PreviewErrorCover', () => {
  it('only says that Halley is working while it is', () => {
    render(<PreviewErrorCover working isDraft hasDetails onAskFix={async () => true} />);
    expect(screen.getByText(/Halley is working at the moment/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('asks once, and again when it was not sent', async () => {
    const ask = vi.fn().mockResolvedValue(false);
    render(<PreviewErrorCover working={false} isDraft hasDetails={false} onAskFix={ask} />);
    const button = screen.getByRole('button', { name: 'Ask Halley to fix it' }) as HTMLButtonElement;
    fireEvent.click(button);
    fireEvent.click(button);
    expect(ask).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(button.disabled).toBe(false));
  });

  it('does not speak of an error before it is sure of one', () => {
    render(<PreviewErrorCover checking working={false} isDraft hasDetails={false} onAskFix={async () => true} />);
    expect(screen.getByRole('status').textContent).toContain('Loading the page…');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('can be asked again when nothing started', async () => {
    vi.useFakeTimers();
    try {
      render(<PreviewErrorCover working={false} isDraft hasDetails={false} onAskFix={async () => true} />);
      const button = screen.getByRole('button', { name: 'Ask Halley to fix it' }) as HTMLButtonElement;
      await act(async () => void fireEvent.click(button));
      expect(button.disabled).toBe(true);
      await act(async () => void vi.advanceTimersByTime(15_000));
      expect(button.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers no fix to people who cannot ask, and claims nothing about the live site outside drafts', () => {
    render(<PreviewErrorCover working={false} isDraft={false} hasDetails />);
    expect(screen.queryByText('Ask Halley to fix it')).toBeNull();
    expect(screen.queryByText(/live site/)).toBeNull();
    fireEvent.click(screen.getByText('Show technical details'));
    expect(screen.queryByTestId('preview-error-cover')).toBeNull();
    fireEvent.click(screen.getByText('Hide technical details'));
    expect(screen.getByTestId('preview-error-cover')).toBeTruthy();
  });
});

describe('recognising a broken preview page', () => {
  const VITE = '<script type="module" src="/p/s/@vite/client"></script>';
  const BRIDGE = '<div id="__halley-bridge-host"></div>';
  const page = (head: string, body: string) => {
    const doc = document.implementation.createHTMLDocument('');
    doc.head.innerHTML = head;
    doc.body.innerHTML = body;
    return doc;
  };

  it.each([
    ['an error before anything was sent', page(`<title>E</title>${VITE}`, ''), true],
    ['a page that stops halfway', page(VITE, `<h1>Hi</h1>${VITE}${BRIDGE}`), true],
    ['a normal page', page(VITE, `<h1>Hi</h1>${BRIDGE}`), false],
    ['a normal page without text', page(VITE, BRIDGE), false],
    ['another page, such as the starting page', page('', 'Preview server is starting…'), false],
  ])('%s', (_name, doc, broken) => {
    expect(isBrokenPreviewPage(doc)).toBe(broken);
  });

  it('reads the error for the request to Halley', () => {
    const doc = page('', '<vite-error-overlay></vite-error-overlay>');
    doc.querySelector('vite-error-overlay')!.attachShadow({ mode: 'open' }).innerHTML =
      '<h2 id="name">ReferenceError</h2><div id="message-content">x is\n not defined</div><section id="code"><header><h2>pages/a.astro:3:5</h2></header></section>';
    const message = readPreviewError(doc);
    expect(message).toBe('ReferenceError: x is not defined (pages/a.astro:3:5)');
    expect(fixPagePrompt({ route: '/a', message, checking: false })).toContain("The preview for /a isn't loading properly.");
  });
});
