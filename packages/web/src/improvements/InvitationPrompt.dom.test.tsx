// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_MENU_EVENT } from '../components/AccountMenu.js';
import { INVITATION_QUIET_MS, InvitationPrompt, isTypingNow } from './InvitationPrompt.js';
import { serveApi } from './test-helpers.js';

const invitation = {
  id: 'inv1',
  reportId: 'r1',
  reportNumber: 12,
  reportTitle: 'The photo I added does not show up',
  changeId: 'c1',
  summary: 'Photos now appear as soon as they are added.',
  createdAt: '2026-12-02T10:00:00.000Z',
};

let server: ReturnType<typeof serveApi>;
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  server = serveApi({ 'POST /api/improvements/invitations/inv1/respond': { body: { side: 'improved' } } });
});
afterEach(() => {
  cleanup();
  server.restore();
  vi.useRealTimers();
});

const shown = () => screen.queryByTestId('improvement-invitation');

describe('invitation to the improved version', () => {
  it('knows when someone is typing', () => {
    render(
      <>
        <textarea aria-label="composer" />
        <button type="button">Plain button</button>
        <input type="checkbox" aria-label="tick" />
      </>,
    );
    expect(isTypingNow()).toBe(false);
    screen.getByLabelText('composer').focus();
    expect(isTypingNow()).toBe(true);
    screen.getByRole('button', { name: 'Plain button' }).focus();
    expect(isTypingNow()).toBe(false);
    screen.getByLabelText('tick').focus();
    expect(isTypingNow()).toBe(false);
  });

  it('does not appear while a text box has focus, and appears once the person has left it', async () => {
    const { rerender } = render(<textarea aria-label="composer" />);
    const composer = screen.getByLabelText('composer');
    composer.focus();
    // The invitation arrives while the person is writing
    rerender(
      <>
        <textarea aria-label="composer" />
        <InvitationPrompt invitation={invitation} turnRunning={false} onAccepted={() => {}} onDeclined={() => {}} />
      </>,
    );
    expect(isTypingNow()).toBe(true);
    await advance(INVITATION_QUIET_MS * 3);
    expect(shown()).toBeNull();

    composer.blur();
    await advance(1100);
    expect(shown()).not.toBeNull();
  });

  it('appears at once when nothing is going on', () => {
    render(<InvitationPrompt invitation={invitation} turnRunning={false} onAccepted={() => {}} onDeclined={() => {}} />);
    expect(shown()).not.toBeNull();
  });

  it('does not appear while the assistant is in the middle of a turn', async () => {
    const { rerender } = render(<InvitationPrompt invitation={invitation} turnRunning onAccepted={() => {}} onDeclined={() => {}} />);
    await advance(INVITATION_QUIET_MS * 3);
    expect(shown()).toBeNull();
    fireEvent.keyDown(document, { key: 'a' });
    rerender(<InvitationPrompt invitation={invitation} turnRunning={false} onAccepted={() => {}} onDeclined={() => {}} />);
    // The turn ended, but a key was pressed a moment ago
    await advance(1100);
    expect(shown()).toBeNull();
    await advance(INVITATION_QUIET_MS);
    expect(shown()).not.toBeNull();
  });

  it('says what accepting means, is not a modal, and "Try it" accepts', async () => {
    const onAccepted = vi.fn();
    render(<InvitationPrompt invitation={invitation} turnRunning={false} onAccepted={onAccepted} onDeclined={() => {}} />);
    const card = shown()!;
    expect(card.getAttribute('aria-modal')).toBeNull();
    expect(card.textContent).toContain('Your change is ready to try');
    expect(card.textContent).toContain('Report 12');
    expect(card.textContent).toContain('every change people have asked for, not only yours');
    expect(card.textContent).toContain('The screen will reload');
    expect(card.textContent).toContain('You can go back to the normal version');
    // It never takes the keyboard away from what the person was doing
    expect(card.contains(document.activeElement)).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try it' }));
    });
    expect(server.calls[0]).toMatchObject({ method: 'POST', path: '/api/improvements/invitations/inv1/respond', body: { accept: true } });
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it('steps aside while the account menu is open, and comes back when it closes', async () => {
    render(<InvitationPrompt invitation={invitation} turnRunning={false} onAccepted={() => {}} onDeclined={() => {}} />);
    expect(shown()).not.toBeNull();
    await act(async () => {
      document.body.dataset.halleyAccountMenu = 'open';
      document.dispatchEvent(new Event(ACCOUNT_MENU_EVENT));
    });
    expect(shown()).toBeNull();
    await act(async () => {
      delete document.body.dataset.halleyAccountMenu;
      document.dispatchEvent(new Event(ACCOUNT_MENU_EVENT));
    });
    expect(shown()).not.toBeNull();
  });

  it('on a phone it sits at the bottom of the screen, with what switching means one tap away', () => {
    render(<InvitationPrompt invitation={invitation} turnRunning={false} onAccepted={() => {}} onDeclined={() => {}} />);
    const card = shown()!;
    // Not under the header any more, where it covered what the person came to read
    expect(card.className).not.toMatch(/(^|\s)top-/);
    expect(card.className).toContain('bottom-');
    const more = screen.getByTestId('invitation-what-it-means');
    expect(more.querySelector('summary')!.textContent).toBe('What happens when I switch?');
    expect(more.textContent).toContain('The screen will reload when you switch.');
  });

  it('"Not now" declines and the invitation goes away', async () => {
    const onDeclined = vi.fn();
    render(<InvitationPrompt invitation={invitation} turnRunning={false} onAccepted={() => {}} onDeclined={onDeclined} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    });
    expect(server.calls[0]!.body).toEqual({ accept: false });
    expect(onDeclined).toHaveBeenCalledTimes(1);
    expect(shown()).toBeNull();
  });
});
