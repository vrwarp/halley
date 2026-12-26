// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorFrameText, parseServerFrame } from '../lib/client-frames.js';
import { ErrorNoticeBanner, WsConnectionIndicator } from './EditorStatusOverlays.js';

afterEach(cleanup);

describe('WsConnectionIndicator', () => {
  it('renders nothing while connecting or connected', () => {
    const { container, rerender } = render(<WsConnectionIndicator status="connecting" onRetry={() => {}} />);
    expect(container.innerHTML).toBe('');
    rerender(<WsConnectionIndicator status="open" onRetry={() => {}} />);
    expect(screen.queryByTestId('ws-connection-indicator')).toBeNull();
  });

  it('shows reconnecting with a working "Retry" and reassurance tooltip', () => {
    const onRetry = vi.fn();
    render(<WsConnectionIndicator status="reconnecting" onRetry={onRetry} />);
    const el = screen.getByTestId('ws-connection-indicator');
    expect(el.getAttribute('role')).toBe('status');
    expect(el.textContent).toContain('Reconnecting…');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Reconnecting…' }));
    expect(screen.getByRole('tooltip').textContent).toContain('Your live site is unaffected');
  });

  it('shows compact Editor offline pill without a Retry button', () => {
    render(<WsConnectionIndicator status="offline" onRetry={() => {}} />);
    const el = screen.getByTestId('ws-connection-indicator');
    expect(el.textContent).toContain('Editor offline');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Editor offline' }));
    expect(screen.getByRole('tooltip').textContent).toContain('Your work is saved.');
  });
});

describe('error frame notice', () => {
  it('a server error frame becomes a dismissible alert with its message', () => {
    const frame = parseServerFrame(JSON.stringify({ type: 'error', message: 'Runner crashed' }))!;
    expect(frame.type).toBe('error');
    const onDismiss = vi.fn();
    render(<ErrorNoticeBanner text={errorFrameText(frame as { message?: unknown })} onDismiss={onDismiss} />);
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('data-testid')).toBe('editor-error-notice');
    expect(alert.textContent).toContain('Runner crashed');
    fireEvent.click(screen.getByRole('button', { name: 'Close notice' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('falls back to a generic message for error frames without one', () => {
    expect(errorFrameText({})).toBe("That didn't work.");
    expect(errorFrameText({ message: '' })).toBe("That didn't work.");
    expect(errorFrameText({ message: 42 })).toBe("That didn't work.");
  });
});
