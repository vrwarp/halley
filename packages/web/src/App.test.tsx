// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const me = vi.fn();
const listSessions = vi.fn();
vi.mock('./api.js', () => ({
  api: {
    me: (...a: unknown[]) => me(...a),
    listSessions: (...a: unknown[]) => listSessions(...a),
    logout: vi.fn(),
    devLogin: vi.fn(),
  },
}));

const { App } = await import('./App.js');

/** Let pending promise callbacks (and the React updates they trigger) run. */
const flush = () => act(async () => {});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  me.mockReset();
  listSessions.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('App initial load', () => {
  it('shows the error + Retry, retries with exponential backoff, then recovers', async () => {
    me.mockRejectedValueOnce(new Error('Network down'))
      .mockRejectedValueOnce(new Error('Still down'))
      .mockResolvedValue({ authenticated: false, repo: 'acme/site' });

    render(<App />);
    await flush();
    expect(me).toHaveBeenCalledTimes(1);
    // Changed by design with Halley Help: the calm error card replaced "Couldn't load Halley"
    expect(screen.getByText("That didn't work.")).toBeTruthy();
    // Changed by design (fix round 1): plain words first; the technical message is folded under "Technical details"
    expect(screen.getByTestId('load-error').textContent).toContain("Halley didn't load.");
    expect(screen.getByTestId('help-error-details').textContent).toContain('Network down');
    expect(screen.getByText(/Retrying automatically in 1 second\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();

    // First backoff is 1s: nothing happens before it elapses.
    await advance(999);
    expect(me).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(me).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('load-error').textContent).toContain('Still down');
    expect(screen.getByText(/Retrying automatically in 2 seconds/)).toBeTruthy();

    // Second backoff doubles to 2s.
    await advance(1999);
    expect(me).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(me).toHaveBeenCalledTimes(3);

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Sign in with your Google account/)).toBeTruthy();
    // No further retries once recovered.
    await advance(60_000);
    expect(me).toHaveBeenCalledTimes(3);
  });

  it('manual Retry retries immediately and resets the backoff', async () => {
    me.mockRejectedValueOnce(new Error('down 1'))
      .mockRejectedValueOnce(new Error('down 2'))
      .mockRejectedValueOnce(new Error('down 3'))
      .mockResolvedValue({ authenticated: false, repo: 'acme/site' });

    render(<App />);
    await flush();
    await advance(1000); // auto retry #1 -> next delay 2s
    expect(me).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Retrying automatically in 2 seconds/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    expect(me).toHaveBeenCalledTimes(3);
    // Backoff reset by the manual retry: back to 1s, and the old 2s timer was cancelled.
    expect(screen.getByText(/Retrying automatically in 1 second\./)).toBeTruthy();
    await advance(1000);
    expect(me).toHaveBeenCalledTimes(4);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
