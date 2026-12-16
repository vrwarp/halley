// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminHelpPanel, MyHelpPage, ParcelTracker } from './HelpPages.js';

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
    // Decision 41: the code sits on Help's ticket stub, read out spelled
    expect(screen.getByTestId('help-case-stub').getAttribute('aria-label')).toBe('Your reference code: H L P, 7 K 2 Q, M 4 X A');
    const steps = [...screen.getByTestId('help-tracker').querySelectorAll('li')].map((li) => li.textContent);
    expect(steps).toEqual(['Received', 'Understood', 'Sent to the developer', 'Being worked on', 'Changed', 'Changed, try again', "You've been told"]);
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

  it('after "Halley is answering again" the tracker says so, never "It\'s fixed" (decision 43, fix round 4; changed by design in fix round 6: the server sends the ending)', () => {
    render(<ParcelTracker stage="sent" ending="Halley is answering again. Please try once more." developer="Sam" />);
    expect(screen.getByTestId('help-tracker-words').textContent).toBe('Halley is answering again. Please try once more.');
    expect(screen.getByTestId('help-tracker-wrap').textContent).not.toMatch(/fixed/i);
  });

  it('after an outage the tracker ends on the outage\'s own words, never decision 72\'s "changed Halley" (decision 81)', () => {
    render(<ParcelTracker stage="told" ending="Halley was down from 9:10 to 9:40. Halley is working again. Thank you for telling us." developer="Sam" />);
    expect(screen.getByTestId('help-tracker-words').textContent).toBe('Halley was down from 9:10 to 9:40. Halley is working again. Thank you for telling us.');
    expect(screen.getByTestId('help-tracker-wrap').textContent).not.toMatch(/fixed|changed Halley/i);
  });

  it("decision 91: Sam's one sentence of what changed sits under the ending on My help; nothing when there is none", () => {
    const { unmount } = render(<ParcelTracker stage="told" line="Sam changed Halley because of what you told us. Please try it again." changed="The New edit button now works when a draft title is long." developer="Sam" />);
    expect(screen.getByTestId('help-tracker-changed').textContent).toBe('The New edit button now works when a draft title is long.');
    expect(screen.getByTestId('help-tracker-words').compareDocumentPosition(screen.getByTestId('help-tracker-changed')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmount();
    render(<ParcelTracker stage="told" line="Sam changed Halley because of what you told us. Please try it again." developer="Sam" />);
    expect(screen.queryByTestId('help-tracker-changed')).toBeNull();
  });
});

describe("Halley Help's settings in one place (fix round 1 leftover)", () => {
  it('the Help panel names the model in use and takes you to the model picker', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/help/settings')) return new Response(JSON.stringify({ helpDailyCapUsd: 0.5, developerName: null, contacts: [], model: null, modelInUse: 'anthropic/haiku-latest', repo: null, repoInUse: 'vrwarp/halley', practiceCloseIssues: true, helpCapMb: 2048 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify({ available: false, why: 'no', last: null, practice: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const picker = document.createElement('select');
    picker.id = 'admin-help-model';
    document.body.appendChild(picker);
    render(<AdminHelpPanel onOpenCases={() => {}} />);
    const link = await screen.findByTestId('admin-help-model-link');
    expect(link.textContent).toContain('anthropic/haiku-latest');
    fireEvent.click(screen.getByText("Change Help's model"));
    expect(document.activeElement).toBe(picker);
    picker.remove();
    // Decision 64 (fix round 4): the disk cap is here, saved with Save Help settings
    expect((screen.getByTestId('admin-help-disk-cap').querySelector('input') as HTMLInputElement).value).toBe('2048');
    expect(link.textContent).not.toContain('Retention and disk are on the Help board');
  });
});
