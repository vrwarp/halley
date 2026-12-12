// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImprovedUnavailableScreen, MoveDraftDialog, MoveDraftMenuItem } from './DraftMove.js';
import { ImprovementsTestProvider, type ImprovementsValue } from './ImprovementsContext.js';
import { serveApi, statusOf } from './test-helpers.js';

let server: ReturnType<typeof serveApi>;
afterEach(() => {
  cleanup();
  server?.restore();
});

const normalDraft = { id: 'd1', title: 'Easter page', side: 'normal' as const };
const improvedDraft = { id: 'd2', title: 'Picnic', side: 'improved' as const };

function show(ui: React.ReactNode, value: Partial<ImprovementsValue> = {}) {
  const goTo = vi.fn();
  render(<ImprovementsTestProvider value={{ status: statusOf(), uiSide: 'normal', goTo, ...value }}>{ui}</ImprovementsTestProvider>);
  return { goTo };
}

describe('moving a draft', () => {
  it('to the improved version: explains that the whole conversation moves, then loads the improved editor', async () => {
    server = serveApi({ 'POST /api/sessions/d1/move': { body: { session: { ...normalDraft, side: 'improved' } } } });
    const { goTo } = show(<MoveDraftDialog draft={normalDraft} onClose={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Move this draft to the improved version?' });
    expect(dialog.textContent).toContain('Your page and the whole conversation move with it.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Move to the improved version' }));
    });
    expect(server.calls[0]).toMatchObject({ method: 'POST', path: '/api/sessions/d1/move', body: { to: 'improved' } });
    expect(goTo).toHaveBeenCalledWith('/next/?session=d1');
  });

  it('back to the normal version: explains the fresh conversation and that the earlier one stays readable', async () => {
    server = serveApi({ 'POST /api/sessions/d2/move': { body: { session: { ...improvedDraft, side: 'normal' } } } });
    const { goTo } = show(<MoveDraftDialog draft={improvedDraft} onClose={() => {}} />, { uiSide: 'improved' });
    const dialog = screen.getByRole('dialog', { name: 'Move this draft back to the normal version?' });
    expect(dialog.textContent).toContain('The conversation starts fresh from a summary of the earlier one.');
    expect(dialog.textContent).toContain('The earlier conversation stays readable');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Move back to the normal version' }));
    });
    expect(server.calls[0]!.body).toEqual({ to: 'normal' });
    expect(goTo).toHaveBeenCalledWith('/?session=d2');
  });

  it('a draft that lands on the version this screen shows is refreshed in place', async () => {
    server = serveApi({ 'POST /api/sessions/d2/move': { body: { session: { ...improvedDraft, side: 'normal' } } } });
    const onMovedHere = vi.fn();
    const onClose = vi.fn();
    const { goTo } = show(<MoveDraftDialog draft={improvedDraft} onClose={onClose} onMovedHere={onMovedHere} />, { uiSide: 'normal' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Move back to the normal version' }));
    });
    expect(goTo).not.toHaveBeenCalled();
    expect(onMovedHere).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows progress while moving and the server’s plain sentence when it fails', async () => {
    let finish: (() => void) | undefined;
    server = serveApi({});
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      await new Promise<void>((r) => {
        finish = r;
      });
      return new Response(JSON.stringify({ error: 'Halley is in the middle of answering. Wait for it to finish, then move the draft.' }), { status: 409 });
    }) as typeof fetch;
    const { goTo } = show(<MoveDraftDialog draft={normalDraft} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move to the improved version' }));
    await act(async () => {});
    expect(screen.getByRole('status').textContent).toContain('Moving your draft');
    await act(async () => {
      finish!();
    });
    expect(screen.getByRole('alert').textContent).toBe('Halley is in the middle of answering. Wait for it to finish, then move the draft.');
    expect(goTo).not.toHaveBeenCalled();
    globalThis.fetch = original;
  });

  it('503 with canContinueOnNormal: "Your page is safe", then continues on the normal version and opens the new draft', async () => {
    server = serveApi({
      'POST /api/sessions/d2/move': {
        status: 503,
        body: { error: 'The improved version cannot be reached right now.', canContinueOnNormal: true },
      },
      'POST /api/sessions/d2/continue-on-normal': { status: 201, body: { session: { id: 'd9', title: 'Picnic', side: 'normal' }, continuedFrom: 'd2' } },
    });
    const { goTo } = show(<MoveDraftDialog draft={improvedDraft} onClose={() => {}} />, { uiSide: 'improved' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Move back to the normal version' }));
    });
    const calm = screen.getByTestId('continue-on-normal');
    expect(calm.textContent).toContain('Your page is safe');
    expect(calm.textContent).toContain('Continue it on the normal version?');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue on the normal version' }));
    });
    expect(server.calls[1]).toMatchObject({ method: 'POST', path: '/api/sessions/d2/continue-on-normal' });
    expect(goTo).toHaveBeenCalledWith('/?session=d9');
  });

  it('the calm screen in the editor needs no admin, keeps the page safe on failure, and can try again', async () => {
    server = serveApi({
      'POST /api/sessions/d2/continue-on-normal': { status: 409, body: { error: 'No saved copy of this draft was found.' } },
    });
    const onRetry = vi.fn();
    const { goTo } = show(<ImprovedUnavailableScreen draft={improvedDraft} onRetry={onRetry} onBack={() => {}} />);
    expect(screen.getByRole('heading', { name: 'Your page is safe' })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue on the normal version' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('No saved copy of this draft was found.');
    expect(goTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try the improved version again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('"move" in the draft menus', () => {
  const draft = (over: object) => ({ kind: 'edit', status: 'running', isOwner: true, side: 'normal', ...over }) as never;
  const item = (d: never, value: Partial<ImprovementsValue>) => {
    cleanup();
    render(
      <ImprovementsTestProvider value={value}>
        <MoveDraftMenuItem draft={d} variant="desktop" onPick={() => {}} />
      </ImprovementsTestProvider>,
    );
    return screen.queryByRole('menuitem');
  };

  it('is offered to the owner and to editors, in the right direction, and only when the improved version exists', () => {
    expect(item(draft({}), { status: statusOf() })!.textContent).toContain('Move this draft to the improved version');
    expect(item(draft({ side: 'improved' }), { status: statusOf() })!.textContent).toContain('Move back to the normal version');
    // Someone else's draft: a contributor is not offered it, an editor is
    expect(item(draft({ isOwner: false }), { status: statusOf({ role: 'contributor' }) })).toBeNull();
    expect(item(draft({ isOwner: false }), { status: statusOf({ role: 'editor' }) })).not.toBeNull();
    // Not for Browse & Ask chats or published drafts
    expect(item(draft({ kind: 'browse' }), { status: statusOf() })).toBeNull();
    expect(item(draft({ status: 'published' }), { status: statusOf() })).toBeNull();
    // Reports only, or off: no moves at all
    expect(item(draft({}), { status: statusOf({ level: 'reports', canary: null, developer: null }) })).toBeNull();
    expect(item(draft({}), { status: null })).toBeNull();
  });

  it('while an admin has switched improvements off, drafts can only come back from the improved version', () => {
    const switchedOff = { since: '2026-12-10T09:00:00.000Z', byName: 'Sam Lee', draftsLeft: 1 };
    expect(item(draft({}), { status: statusOf({ switchedOff }) })).toBeNull();
    expect(item(draft({ side: 'improved' }), { status: statusOf({ switchedOff }) })!.textContent).toContain('Move back to the normal version');
  });
});
