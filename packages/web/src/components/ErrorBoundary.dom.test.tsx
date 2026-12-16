// @vitest-environment happy-dom
// Changed by design with Halley Help: the fallback is the calm error card with a reference code.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HelpContext, type HelpApi } from '../help/HelpProvider.js';
import { ErrorBoundary } from './ErrorBoundary.js';

let shouldThrow = true;
function Flaky() {
  if (shouldThrow) throw new Error('Render exploded');
  return <p>Recovered content</p>;
}

beforeEach(() => {
  shouldThrow = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function withHelp(open: HelpApi['open']) {
  const value = { open, close: () => {}, isOpen: false, setPlace: () => {}, place: { screen: null, route: null, sessionId: null, signedIn: true }, status: null, setNavigator: () => {}, walk: () => {}, failed: null } satisfies HelpApi;
  return render(
    <HelpContext.Provider value={value}>
      <ErrorBoundary>
        <Flaky />
      </ErrorBoundary>
    </HelpContext.Provider>,
  );
}

describe('ErrorBoundary (DOM)', () => {
  it('shows the calm card with a reference code instead of a blank page', () => {
    withHelp(() => {});
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain("That didn't work.");
    expect(alert.textContent).toContain("You didn't break anything.");
    expect(alert.textContent).not.toContain('Render exploded');
    expect(screen.getByTestId('help-reference-code').textContent).toMatch(/^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/);
    expect(console.error).toHaveBeenCalledWith('[halley] Unhandled render error', expect.any(Error), expect.anything());
  });

  it('"Try again" re-renders the children once the cause is gone', () => {
    withHelp(() => {});
    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Recovered content')).toBeTruthy();
  });

  it('after a second failed Try again, Get help becomes the big button', () => {
    withHelp(() => {});
    const firstButton = () => screen.getByTestId('help-error-card').querySelectorAll('button')[0]!;
    expect(firstButton().textContent).toBe('Try again');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(firstButton().textContent).toBe('Try again');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByTestId('help-error-card').getAttribute('data-help-tries')).toBe('2');
    expect(firstButton().textContent).toBe('Get help');
  });

  it('"Get help" opens Help with the same reference code', () => {
    const open = vi.fn();
    withHelp(open);
    const code = screen.getByTestId('help-reference-code').textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Get help' }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ source: 'error_card', code, situation: 'app_crashed' }));
  });
});
