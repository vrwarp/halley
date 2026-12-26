// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const me = vi.fn();
const listSessions = vi.fn();
const logout = vi.fn();
vi.mock('./api.js', () => ({
  api: {
    me: (...a: unknown[]) => me(...a),
    listSessions: (...a: unknown[]) => listSessions(...a),
    logout: (...a: unknown[]) => logout(...a),
    devLogin: vi.fn(),
  },
}));
// The dashboard is not what these tests are about: a stand-in with the two things they press
vi.mock('./pages/DashboardPage.js', () => ({
  DashboardPage: ({ onLogout, onRefresh }: { onLogout: () => Promise<void>; onRefresh: () => Promise<void> }) => (
    <>
      <button type="button" onClick={() => void onLogout()}>
        Sign out
      </button>
      <button type="button" onClick={() => void onRefresh()}>
        Refresh
      </button>
    </>
  ),
}));

const { App } = await import('./App.js');

/** Let pending promise callbacks (and the React updates they trigger) run. */
const flush = () => act(async () => {});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  me.mockReset();
  listSessions.mockReset();
  logout.mockReset();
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
    expect(screen.getByText(/Trying again automatically in 1 second\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();

    // First backoff is 1s: nothing happens before it elapses.
    await advance(999);
    expect(me).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(me).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('load-error').textContent).toContain('Still down');
    expect(screen.getByText(/Trying again automatically in 2 seconds/)).toBeTruthy();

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
    expect(screen.getByText(/Trying again automatically in 2 seconds/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    expect(me).toHaveBeenCalledTimes(3);
    // Backoff reset by the manual retry: back to 1s, and the old 2s timer was cancelled.
    expect(screen.getByText(/Trying again automatically in 1 second\./)).toBeTruthy();
    await advance(1000);
    expect(me).toHaveBeenCalledTimes(4);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('App sign out', () => {
  const signedInUser = { authenticated: true, repo: 'acme/site', user: { id: 'u1', name: 'Ruth', email: 'ruth@church.example', isAdmin: false, isStaffEditor: false, role: 'editor' } };
  const start = async () => {
    listSessions.mockResolvedValue({ sessions: [], spend: { spentTodayUsd: 0, dailyCapUsd: 10, extraGrantedUsd: 0, capped: false } });
    render(<App />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await flush();
  };

  it('says so in its own bar when signing out fails, and Try again signs out again', async () => {
    me.mockResolvedValueOnce(signedInUser).mockResolvedValue({ authenticated: false, repo: 'acme/site' });
    logout.mockRejectedValueOnce(new Error('Request failed (HTTP 502)')).mockRejectedValueOnce(new Error('Request failed (HTTP 503)')).mockResolvedValue({ ok: true });
    await start();

    const bar = screen.getByRole('alert');
    const line = screen.getByTestId('sign-out-error-bar-line');
    expect(line.textContent).toBe("Signing out didn't work.");
    // The technical message is there for whoever wants it, in the tooltip
    expect(line.getAttribute('title')).toBe('Sign out failed: Request failed (HTTP 502)');
    // Not reported as something that didn't load, and nothing is retried by itself
    expect(screen.queryByTestId('load-error-bar-line')).toBeNull();
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Try again', '×']);
    await advance(60_000);
    expect(logout).toHaveBeenCalledTimes(1);
    expect(me).toHaveBeenCalledTimes(1);

    // Try again signs out again (it does not just reload): still failing, so the bar stays
    fireEvent.click(within(bar).getByRole('button', { name: 'Try again' }));
    await flush();
    expect(logout).toHaveBeenCalledTimes(2);
    expect(me).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('sign-out-error-bar-line').getAttribute('title')).toBe('Sign out failed: Request failed (HTTP 503)');

    // This time it works: signed out, and the bar is gone
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    expect(logout).toHaveBeenCalledTimes(3);
    expect(me).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Sign in with your Google account/)).toBeTruthy();
  });

  it('× dismisses the sign-out bar and leaves the person signed in', async () => {
    me.mockResolvedValue(signedInUser);
    logout.mockRejectedValue(new Error('Network down'));
    await start();
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('keeps a load failure and a sign-out failure as two bars, each with its own button', async () => {
    me.mockResolvedValueOnce(signedInUser).mockRejectedValue(new Error('Network down'));
    logout.mockRejectedValue(new Error('Network down'));
    await start();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await flush();
    const [loadBar, signOutBar] = screen.getAllByRole('alert');
    expect([loadBar, signOutBar].map((bar) => bar.querySelector('span')!.textContent)).toEqual([
      "Something didn't load. Halley will try again by itself.",
      "Signing out didn't work.",
    ]);
    // Load bar's Try again reloads; sign-out bar's Try again signs out
    fireEvent.click(within(loadBar).getByRole('button', { name: 'Try again' }));
    await flush();
    expect(me).toHaveBeenCalledTimes(3);
    expect(logout).toHaveBeenCalledTimes(1);
    fireEvent.click(within(signOutBar).getByRole('button', { name: 'Try again' }));
    await flush();
    expect(logout).toHaveBeenCalledTimes(2);
    expect(me).toHaveBeenCalledTimes(3);
  });
});
