// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

describe("Halley Help's settings in one place", () => {
  const saved = { helpDailyCapUsd: 0.5, developerName: null, model: null, modelInUse: 'anthropic/haiku-latest', repo: null, repoInUse: 'vrwarp/halley', helpCapMb: 2048 };
  const model = (provider: string, id: string, name: string) => ({ provider, id, name, contextWindow: 200_000, cost: { input: 1, output: 5 } });
  const catalog = {
    providers: {
      anthropic: { configured: true, models: [model('anthropic', 'haiku-latest', 'Haiku')] },
      'opencode-go': { configured: true, models: [model('opencode-go', 'glm-5', 'GLM 5')], catalogSource: 'live', fetchedAt: null },
    },
  };
  /** Help's settings and the list of AI models, as the server answers; every save is kept in `puts`. */
  const serve = (settings: object = saved, models: object | null = catalog) => {
    const puts: unknown[] = [];
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/help/settings')) {
        if (init?.method !== 'PUT') return json(settings);
        const sent = JSON.parse(String(init.body)) as { model?: string | null };
        puts.push(sent);
        return json({ ...settings, ...sent, modelInUse: sent.model ?? 'anthropic/haiku-latest' });
      }
      if (url.startsWith('/api/admin/models') && models) return json(models);
      return json({ error: 'Not found' }, 404);
    }) as typeof fetch;
    return puts;
  };
  const picker = async () => (await screen.findByTestId('admin-help-model')).querySelector('select') as HTMLSelectElement;
  const field = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

  it("the Help panel has Help's model picker, with the same choices as the other model pickers", async () => {
    serve();
    render(<AdminHelpPanel onOpenCases={() => {}} />);
    const select = await picker();
    await waitFor(() => expect(select.options).toHaveLength(3));
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['', 'Follow the install (now: anthropic/haiku-latest)'],
      ['anthropic/haiku-latest', 'Haiku (200k · $1/$5 per MTok)'],
      ['opencode-go/glm-5', 'GLM 5 (200k · $1/$5 per MTok (notional cap))'],
    ]);
    expect(select.value).toBe('');
    // The picker is here, so there is no link to another tab
    expect(screen.queryByText("Change Help's model")).toBeNull();
    // Decision 64 (fix round 4): the disk cap is here, saved with Save Help settings
    expect((screen.getByTestId('admin-help-disk-cap').querySelector('input') as HTMLInputElement).value).toBe('2048');
    // No people to ask and no practice switch
    expect(screen.queryByTestId('help-contacts')).toBeNull();
    expect(screen.queryByTestId('admin-help-practice-close')).toBeNull();
    expect(screen.getByTestId('admin-help-panel').textContent).not.toMatch(/practice|rehears|People to ask|Retention and disk are on the Help board/i);
  });

  it('saving Help settings sends the chosen model with the allowance and the name in one call', async () => {
    const puts = serve();
    render(<AdminHelpPanel />);
    const select = await picker();
    await waitFor(() => expect(select.options).toHaveLength(3));
    fireEvent.change(select, { target: { value: 'opencode-go/glm-5' } });
    // Help's thinking level sits beside its model and goes in the same call
    const thinking = screen.getByLabelText(/Help Thinking/) as HTMLSelectElement;
    expect([...thinking.options].map((o) => o.textContent)).toEqual(['Off', 'Low', 'Medium', 'High']);
    expect(thinking.value).toBe('medium');
    fireEvent.change(thinking, { target: { value: 'high' } });
    fireEvent.change(field(/daily AI allowance/), { target: { value: '0.75' } });
    fireEvent.change(field(/Name the developer as/), { target: { value: ' Benson ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Help settings' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(puts).toEqual([{ helpDailyCapUsd: 0.75, developerName: 'Benson', repo: null, model: 'opencode-go/glm-5', thinkingLevel: 'high', helpCapMb: 2048 }]);
    expect(select.value).toBe('opencode-go/glm-5');
    expect(thinking.value).toBe('high');

    // Back to following the install: the model is cleared, in the same one call
    fireEvent.change(select, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Help settings' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toMatchObject({ helpDailyCapUsd: 0.75, developerName: 'Benson', model: null, thinkingLevel: 'high' });
  });

  it('keeps a saved model the list does not have, and says so when the list did not load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const puts = serve({ ...saved, model: 'anthropic/retired-model', modelInUse: 'anthropic/retired-model' }, null);
    render(<AdminHelpPanel />);
    const select = await picker();
    expect(await screen.findByText(/The list of AI models didn't load\./)).toBeTruthy();
    expect([...select.options].map((o) => o.value)).toEqual(['', 'anthropic/retired-model']);
    expect(select.value).toBe('anthropic/retired-model');
    fireEvent.click(screen.getByRole('button', { name: 'Save Help settings' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ model: 'anthropic/retired-model' });
  });
});
