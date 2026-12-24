// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminHelpPanel, MyHelpPage } from './HelpPages.js';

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
            line: 'Sent to the developer.',
            issue: { number: 119, url: 'https://github.com/vrwarp/halley/issues/119', state: 'open' },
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
  it('lists each case with its code and one line saying where it is; no progress steps', async () => {
    render(<MyHelpPage onBack={() => {}} onOpenCase={() => {}} />);
    expect(await screen.findByText("Publishing didn't finish")).toBeTruthy();
    expect(screen.getByTestId('help-case-code').textContent).toBe('HLP-7K2Q-M4XA');
    expect(screen.getByTestId('help-case-line').textContent).toBe('Sent to the developer.');
    expect(screen.queryByTestId('help-tracker')).toBeNull();
    expect(screen.getByTestId('my-help-list').textContent).not.toMatch(/Understood|Being worked on|Changed, try again/);
  });
});

describe('My help leads editors and admins to the Help board', () => {
  it('shows Help board only when the app gives a way there', async () => {
    const onOpenBoard = vi.fn();
    const first = render(<MyHelpPage onBack={() => {}} onOpenCase={() => {}} />);
    await screen.findByText("Publishing didn't finish");
    expect(screen.queryByTestId('my-help-open-board')).toBeNull();
    first.unmount();
    render(<MyHelpPage onBack={() => {}} onOpenCase={() => {}} onOpenBoard={onOpenBoard} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Help board' }));
    expect(onOpenBoard).toHaveBeenCalledTimes(1);
  });
});

describe("Halley Help's settings in one place (fix round 1 leftover)", () => {
  it('the Help panel names the model in use and takes you to the model picker', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/help/settings')) return new Response(JSON.stringify({ helpDailyCapUsd: 0.5, developerName: null, model: null, modelInUse: 'anthropic/haiku-latest', repo: null, repoInUse: 'vrwarp/halley', helpCapMb: 2048 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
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
    // No people to ask and no practice switch
    expect(screen.queryByTestId('help-contacts')).toBeNull();
    expect(screen.queryByTestId('admin-help-practice-close')).toBeNull();
    expect(screen.getByTestId('admin-help-panel').textContent).not.toMatch(/practice|rehears|People to ask/i);
  });
});
