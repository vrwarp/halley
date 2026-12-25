// @vitest-environment happy-dom
import type { HelpStatus, SpendStatusDto, UserDto } from '@halley/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { HELP_OFF, HelpContext } from '../help/HelpProvider.js';
import { AccountMenu } from './AccountMenu.js';

afterEach(cleanup);

const user = { id: 'u1', email: 'editor@example.com', name: 'Dev Editor', isAdmin: false } as unknown as UserDto;
const spend = { dailyCapUsd: 10, extraGrantedUsd: 0, spentTodayUsd: 0, capped: false } as unknown as SpendStatusDto;
const status = (news: number): HelpStatus => ({ signedIn: true, role: 'editor', developerName: 'the developer', news, build: null });

function menu(news: number | null) {
  return render(
    <HelpContext.Provider value={{ ...HELP_OFF, status: news === null ? null : status(news) }}>
      <AccountMenu user={user} spend={spend} onOpenAdmin={() => {}} onLogout={() => {}} />
    </HelpContext.Provider>,
  );
}

describe('the account menu: something new in My help', () => {
  it('shows a dot on the button and beside My help when a report has something unread', () => {
    menu(2);
    const button = screen.getByRole('button', { name: 'Account menu' });
    // On the closed button, so it is seen without opening the menu; said in words for a screen reader
    expect(screen.getByTestId('account-menu-help-news')).toBeTruthy();
    expect(document.getElementById(button.getAttribute('aria-describedby')!)!.textContent).toBe('Something new in My help');

    fireEvent.click(button);
    const item = screen.getByRole('menuitem', { name: /My help/ });
    const dot = screen.getByTestId('my-help-news');
    expect(item.contains(dot)).toBe(true);
    expect(dot.getAttribute('title')).toBe('Something new');
    expect(item.textContent).toBe('My helpSomething new');
    // Only My help carries it
    expect(screen.getByRole('menuitem', { name: 'Help' }).textContent).toBe('Help');
  });

  it('shows no dot when nothing is new, or before Help has answered', () => {
    for (const news of [0, null]) {
      const { unmount } = menu(news);
      const button = screen.getByRole('button', { name: 'Account menu' });
      expect(screen.queryByTestId('account-menu-help-news')).toBeNull();
      expect(button.getAttribute('aria-describedby')).toBeNull();
      fireEvent.click(button);
      expect(screen.queryByTestId('my-help-news')).toBeNull();
      expect(screen.getByRole('menuitem', { name: 'My help' }).textContent).toBe('My help');
      unmount();
    }
  });
});
