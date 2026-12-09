// @vitest-environment happy-dom
import type { SpendStatusDto, UserDto } from '@halley/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serveApi, statusOf } from './test-helpers.js';

vi.mock('../api.js', () => ({ api: { emailLog: vi.fn(async () => ({ emails: [] })) } }));

const { AccountMenu } = await import('../components/AccountMenu.js');
const { HandoffNotice } = await import('./HandoffNotice.js');
const { ImprovedLabel, ImprovedVersionNotice } = await import('./ImprovedLabel.js');
const { ImprovementsProvider, ImprovementsTestProvider, STATUS_POLL_MS, useImprovements } = await import('./ImprovementsContext.js');

const user = { id: 'u1', name: 'Linda Park', email: 'linda@church.example', isAdmin: false, isStaffEditor: false, role: 'contributor' } as UserDto;
const spend = { spentTodayUsd: 0, dailyCapUsd: 5, extraGrantedUsd: 0, capped: false } as SpendStatusDto;

let server: ReturnType<typeof serveApi>;
const flush = () => act(async () => {});
const statusCalls = () => server.calls.filter((c) => c.path === '/api/improvements/status').length;

function Probe() {
  const { status, ready } = useImprovements();
  return <p data-testid="probe">{ready ? (status ? `${status.level}/${status.role}` : 'off') : 'loading'}</p>;
}

const menu = (fullPageLoad = vi.fn(), uiSide: 'normal' | 'improved' = 'normal') => {
  render(
    <ImprovementsProvider user={user} uiSide={uiSide} onFullPageLoad={fullPageLoad}>
      <AccountMenu user={user} spend={spend} onOpenAdmin={() => {}} onLogout={() => {}} />
      <ImprovedLabel variant="bar" />
      <ImprovedVersionNotice />
      <Probe />
    </ImprovementsProvider>,
  );
  return fullPageLoad;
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
    expect(screen.queryByTestId('improved-label')).toBeNull();
    expect(screen.queryByTestId('account-attention')).toBeNull();
    expect(screen.queryByText(/improved version/i)).toBeNull();
    expect(screen.queryByText(/Report a problem/)).toBeNull();
  });
});

describe('level reports', () => {
  it('offers reporting and "My reports", and nothing about versions', async () => {
    server = serveApi({ 'GET /api/improvements/status': { body: statusOf({ level: 'reports', canary: null, developer: null, openQuestions: 1 }) } });
    menu();
    await flush();
    expect(screen.getByTestId('account-attention').textContent).toBe('1');
    openMenu();
    expect(items()).toEqual(['Report a problem or suggest an improvement', 'My reports1', 'Sign out']);
    expect(screen.queryByText(/improved version/i)).toBeNull();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Report a problem or suggest an improvement' }));
    expect(screen.getByRole('dialog', { name: 'Report a problem or suggest an improvement' })).toBeTruthy();
  });
});

describe('level full', () => {
  it('"Try the improved version" explains, saves the choice and loads the improved address', async () => {
    server = serveApi({
      'GET /api/improvements/status': { body: statusOf() },
      'POST /api/improvements/side': { body: { side: 'improved' } },
    });
    const load = menu();
    await flush();
    openMenu();
    expect(items()).toEqual([
      'Report a problem or suggest an improvement',
      'My reports',
      'What changed',
      'Try the improved versionChanges where your new drafts start',
      'Sign out',
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: /Try the improved version/ }));
    const confirm = screen.getByRole('dialog', { name: 'Try the improved version?' });
    expect(confirm.textContent).toContain('New drafts you start will open on the improved version.');
    expect(confirm.textContent).toContain('Drafts you already have stay where they are');
    await act(async () => {
      fireEvent.click(within(confirm).getByRole('button', { name: 'Try the improved version' }));
    });
    expect(server.calls.find((c) => c.path === '/api/improvements/side')!.body).toEqual({ side: 'improved' });
    expect(load).toHaveBeenCalledWith('/next/');
  });

  it('on the improved version: the label, the unseen count, and the way back', async () => {
    server = serveApi({
      'GET /api/improvements/status': { body: statusOf({ side: 'improved', unseenChanges: 2 }) },
      'POST /api/improvements/side': { body: { side: 'normal' } },
    });
    const load = menu(vi.fn(), 'improved');
    await flush();
    const label = screen.getByTestId('improved-label');
    expect(label.textContent).toContain('Improved version · trial, may change');
    expect(within(label).getByRole('button', { name: /What changed/ }).textContent).toContain('2');
    expect(screen.getByTestId('account-attention').textContent).toBe('2');
    fireEvent.click(within(label).getByRole('button', { name: 'Go back to the normal version' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Go back to the normal version?' })).getByRole('button', { name: 'Go back to the normal version' }));
    });
    expect(load).toHaveBeenCalledWith('/');
    openMenu();
    expect(screen.getByRole('menuitem', { name: /Go back to the normal version/ })).toBeTruthy();
  });

  it('no label on the normal version; editors also get "Improvements"', async () => {
    server = serveApi({ 'GET /api/improvements/status': { body: statusOf({ role: 'editor', editorQuestions: 1 }) } });
    menu();
    await flush();
    expect(screen.queryByTestId('improved-label')).toBeNull();
    openMenu();
    expect(screen.getByRole('menuitem', { name: /Improvements/ }).textContent).toBe('Improvements1');
  });

  it('frozen is a quiet note for editors and admins only; down is told to the people who use the improved version', () => {
    const frozen = { state: 'frozen' as const, buildId: 'b', frozenReason: 'Halley was updated.', since: null };
    const down = { state: 'down' as const, buildId: null, frozenReason: null, since: null };
    const note = (value: Parameters<typeof statusOf>[0]) => {
      cleanup();
      render(
        <ImprovementsTestProvider value={{ status: statusOf(value) }}>
          <ImprovedVersionNotice />
        </ImprovementsTestProvider>,
      );
    };
    server = serveApi({});
    note({ canary: frozen, role: 'contributor', side: 'improved' });
    expect(screen.queryByRole('status')).toBeNull();
    note({ canary: frozen, role: 'editor' });
    expect(screen.getByTestId('improved-frozen-note').textContent).toContain('not taking new changes until Halley is updated');
    note({ canary: down, role: 'contributor', side: 'improved' });
    expect(screen.getByTestId('improved-down-note').textContent).toContain('Your pages are safe');
    note({ canary: down, role: 'contributor', side: 'normal' });
    expect(screen.queryByRole('status')).toBeNull();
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
    server = serveApi({ 'GET /api/improvements/status': { body: statusOf({ level: 'reports', canary: null, developer: null }) } });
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

describe('after a draft came back to the normal version', () => {
  beforeEach(() => {
    server = serveApi({});
  });
  it('says the conversation starts from a summary and that the earlier one is above', () => {
    render(<HandoffNotice handoff={{ reason: 'move', source: 'capture' }} at="2026-12-03T10:00:00.000Z" hasEarlierThread />);
    const note = screen.getByTestId('handoff-notice');
    expect(note.textContent).toContain('Summary of the earlier conversation');
    expect(note.textContent).toContain('moved back from the improved version');
    expect(note.textContent).toContain('The earlier conversation is above, to read.');
    expect(screen.queryByTestId('handoff-source-note')).toBeNull();
  });
  it('says when the summary had to be pieced together', () => {
    render(<HandoffNotice handoff={{ reason: 'canary_down', source: 'salvage' }} hasEarlierThread={false} />);
    expect(screen.getByTestId('handoff-source-note').textContent).toContain('pieced together');
    expect(screen.getByTestId('handoff-source-note').textContent).toContain('may be imprecise');
    expect(screen.getByTestId('handoff-notice').textContent).toContain('cannot be shown here');
  });
});
