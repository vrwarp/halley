// @vitest-environment happy-dom
import type { SpendStatusDto, UserDto } from '@halley/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serveApi, statusOf } from './test-helpers.js';

vi.mock('../api.js', () => ({ api: { emailLog: vi.fn(async () => ({ emails: [] })) } }));

const { AccountMenu } = await import('../components/AccountMenu.js');
const { ImprovementsProvider, STATUS_POLL_MS, useImprovements } = await import('./ImprovementsContext.js');

const user = { id: 'u1', name: 'Linda Park', email: 'linda@church.example', isAdmin: false, isStaffEditor: false, role: 'contributor' } as UserDto;
const spend = { spentTodayUsd: 0, dailyCapUsd: 5, extraGrantedUsd: 0, capped: false } as SpendStatusDto;

let server: ReturnType<typeof serveApi>;
const flush = () => act(async () => {});
const statusCalls = () => server.calls.filter((c) => c.path === '/api/improvements/status').length;

function Probe() {
  const { status, ready } = useImprovements();
  return <p data-testid="probe">{ready ? (status ? `${status.level}/${status.role}` : 'off') : 'loading'}</p>;
}

const menu = () => {
  render(
    <ImprovementsProvider user={user}>
      <AccountMenu user={user} spend={spend} onOpenAdmin={() => {}} onLogout={() => {}} />
      <Probe />
    </ImprovementsProvider>,
  );
};
const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
const items = () => screen.getAllByRole('menuitem').map((i) => i.textContent);

afterEach(() => {
  cleanup();
  server.restore();
  vi.useRealTimers();
});

describe('level off (the status answers 404)', () => {
  it('shows nothing new anywhere', async () => {
    server = serveApi({}); // every /api/improvements path answers 404
    menu();
    await flush();
    expect(statusCalls()).toBe(1);
    expect(screen.getByTestId('probe').textContent).toBe('off');
    openMenu();
    expect(items()).toEqual(['Sign out']);
    expect(screen.queryByText(/Report a problem/)).toBeNull();
  });

describe('level reports', () => {
  it('offers reporting and "My reports", and nothing about versions', async () => {
    server = serveApi({ 'GET /api/improvements/status': { body: statusOf() } });
    menu();
    await flush();
    openMenu();
    expect(items()).toEqual(['Report a problem or suggest an improvement', 'My reports', 'Sign out']);
    expect(screen.queryByText(/improved version/i)).toBeNull();
    expect(screen.queryByText(/What changed/)).toBeNull();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Report a problem or suggest an improvement' }));
    expect(screen.getByRole('dialog', { name: 'Report a problem or suggest an improvement' })).toBeTruthy();
  });
});

  it('editors also get "Improvements"', async () => {
    server = serveApi({ 'GET /api/improvements/status': { body: statusOf({ role: 'editor' }) } });
    menu();
    await flush();
    openMenu();
    expect(screen.getByRole('menuitem', { name: /Improvements/ }).textContent).toBe('Improvements');
  });

});

describe('keeping the status fresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  const setVisibility = (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('asks every 45 seconds and on focus, and not at all while the tab is hidden', async () => {
    server = serveApi({ 'GET /api/improvements/status': { body: statusOf() } });
    menu();
    await flush();
    expect(statusCalls()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATUS_POLL_MS);
    });
    expect(statusCalls()).toBe(2);

    await act(async () => setVisibility('hidden'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATUS_POLL_MS * 4);
    });
    expect(statusCalls()).toBe(2);

    await act(async () => setVisibility('visible'));
    expect(statusCalls()).toBe(3);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(statusCalls()).toBe(4);
  });

  it('keeps what it knew when one check fails', async () => {
    server = serveApi({ 'GET /api/improvements/status': { body: statusOf() } });
    menu();
    await flush();
    expect(screen.getByTestId('probe').textContent).toBe('reports/contributor');
    server.set('GET /api/improvements/status', { status: 502, body: {} });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATUS_POLL_MS);
    });
    expect(screen.getByTestId('probe').textContent).toBe('reports/contributor');
  });
});

describe('a status this page cannot read', () => {
  const editor = { ...user, id: 'u2', role: 'editor' } as UserDto;
  const show = (who: UserDto) =>
    render(
      <ImprovementsProvider user={who}>
        <AccountMenu user={who} spend={spend} onOpenAdmin={() => {}} onLogout={() => {}} />
        <Probe />
      </ImprovementsProvider>,
    );
  const unreadable = { body: { level: 'everything', somethingNew: true } };
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('tells an editor in a small note instead of hiding everything silently', async () => {
    server = serveApi({ 'GET /api/improvements/status': unreadable });
    show(editor);
    await flush();
    const note = screen.getByTestId('improvements-status-error');
    expect(note.textContent).toContain('Reports and improvements could not be loaded');
    expect(note.textContent).toContain('Reloading the page may help');
    expect(screen.getByTestId('probe').textContent).toBe('off');
    fireEvent.click(within(note).getByRole('button', { name: 'Hide' }));
    expect(screen.queryByTestId('improvements-status-error')).toBeNull();
  });

  it('does not bother a contributor with it', async () => {
    server = serveApi({ 'GET /api/improvements/status': unreadable });
    show(user);
    await flush();
    expect(screen.queryByTestId('improvements-status-error')).toBeNull();
  });

  it('keeps the last status that could be read, in this tab and after a reload', async () => {
    const good = statusOf({ role: 'contributor' });
    server = serveApi({ 'GET /api/improvements/status': { body: good } });
    show(user);
    await flush();
    expect(screen.getByTestId('probe').textContent).toBe('reports/contributor');
    // The next answer cannot be read: what is on screen stays
    server.set('GET /api/improvements/status', unreadable);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(screen.getByTestId('probe').textContent).toBe('reports/contributor');

    // A reload (a new provider) with the same unreadable answer still has the menu entries
    cleanup();
    show(user);
    await flush();
    expect(screen.getByTestId('probe').textContent).toBe('reports/contributor');
    openMenu();
    expect(items().join('|')).toContain('My reports');
    expect(screen.queryByTestId('improvements-status-error')).toBeNull();
  });

  it('forgets the remembered status once the feature is switched off', async () => {
    server = serveApi({ 'GET /api/improvements/status': { body: statusOf({ role: 'contributor' }) } });
    show(user);
    await flush();
    cleanup();
    server.restore();
    server = serveApi({}); // 404: off
    show(user);
    await flush();
    expect(screen.getByTestId('probe').textContent).toBe('off');
    cleanup();
    server.restore();
    server = serveApi({ 'GET /api/improvements/status': unreadable });
    show(user);
    await flush();
    expect(screen.getByTestId('probe').textContent).toBe('off');
  });
});
