// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MyHelpPage, ParcelTracker } from './HelpPages.js';

beforeEach(() => {
  globalThis.fetch = vi.fn(async () =>
    new Response(
      JSON.stringify({
        cases: [
          {
            id: 'c1',
            code: 'HLP-7K2Q-M4XA',
            moment: 'broken',
            source: 'error_card',
            situation: 'publish_failed',
            summary: "Publishing didn't finish",
            stage: 'received',
            stageLabel: 'Received',
            person: { email: 'ruth@church.org', name: 'Ruth' },
            filedBy: null,
            onBehalfOf: null,
            sessionId: null,
            sentByPerson: true,
            mine: true,
            createdAt: '2026-12-15T10:00:00Z',
            updatedAt: '2026-12-15T10:00:00Z',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  ) as typeof fetch;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('My help', () => {
  it('lists each case with its code and the parcel tracker', async () => {
    render(<MyHelpPage onBack={() => {}} onOpenCase={() => {}} />);
    expect(await screen.findByText("Publishing didn't finish")).toBeTruthy();
    expect(screen.getByTestId('help-case-code').textContent).toBe('HLP-7K2Q-M4XA');
    const steps = [...screen.getByTestId('help-tracker').querySelectorAll('li')].map((li) => li.textContent);
    expect(steps).toEqual(['Received', 'Understood', 'Sent to the developer', 'Being worked on', 'Fixed', 'Fixed, try again', "You've been told"]);
    expect(screen.getByTestId('help-tracker').querySelector('[aria-current="step"]')!.textContent).toBe('Received');
  });

  it('the tracker marks the stage a case is at', () => {
    render(<ParcelTracker stage="working" />);
    expect(screen.getByTestId('help-tracker').querySelector('[aria-current="step"]')!.textContent).toBe('Being worked on');
  });

  it('on a phone the tracker is one line of words; the dots carry no visible labels; helpers see their own words (fix round 1)', () => {
    const { unmount } = render(<ParcelTracker stage="sent" developer="Sam" />);
    expect(screen.getByTestId('help-tracker-words').textContent).toBe("Sent to Sam. You'll see here when it moves.");
    // The labels are for wider screens only (hidden below the phone breakpoint), and read aloud
    const label = screen.getByTestId('help-tracker').querySelector('li span:last-child')!;
    expect(label.className).toContain('hidden');
    expect(label.className).toContain('sm:block');
    unmount();
    render(<ParcelTracker stage="told" developer="Sam" helper />);
    expect(screen.queryByTestId('help-tracker-words')).toBeNull();
    expect(screen.getByTestId('help-tracker').querySelector('[aria-current="step"]')!.textContent).toBe('Person told');
  });
});
