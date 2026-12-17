// @vitest-environment happy-dom
/**
 * When Help fails itself, Help's own boundary says so plainly, notes the step it was on on the case
 * ("help failed at step X") and offers the broken-day page at /help with the same code (decision 58:
 * no second copy of Help drawn without React). And the scripted brain's honest status line
 * ("Simple mode: …").
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const noted: unknown[] = [];
vi.mock('./help-fallback.js', async (orig) => {
  const real = await orig<typeof import('./help-fallback.js')>();
  return { ...real, noteHelpStopped: vi.fn(async (o: unknown) => void noted.push(o)) };
});
vi.mock('./sheet/HelpSheet.js', async (orig) => {
  const real = await orig<typeof import('./sheet/HelpSheet.js')>();
  return {
    ...real,
    HelpSheet: () => {
      throw new Error('Help broke while drawing a card');
    },
  };
});

import { HelpProvider } from './HelpProvider.js';
import { setHelpStep } from './help-fallback.js';
import { memoryTrayStore, setTrayStore, trayItems } from './tray.js';
import { setRecorder } from './instance.js';
import { FlightRecorder } from './recorder.js';
import { simpleModeLine } from './sheet/HelpSheet.js';

beforeEach(() => {
  noted.length = 0;
  setRecorder(new FlightRecorder({ openStore: undefined, local: null }));
  globalThis.fetch = vi.fn(async () => new Response('{}', { status: 404 })) as typeof fetch;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('when Help fails itself', () => {
  // Changed by design (decision 58): it no longer opens Help's own bundle over the app (there is none)
  it('says Help stopped, notes the step it was on on the case, and offers the help page with the same code', async () => {
    setHelpStep({ id: 'repair.running', code: 'HLP-7K2Q-M4XA', filed: true });
    render(
      <HelpProvider>
        <div />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    await waitFor(() => expect(noted).toHaveLength(1));
    expect(noted[0]).toMatchObject({ code: 'HLP-7K2Q-M4XA', filed: true, at: 'repair.running' });
    const plain = await screen.findByTestId('help-plain-fallback');
    expect(plain.textContent).toContain('Help stopped on this screen.');
    expect(screen.getByTestId('help-plain-code').textContent).toBe('HLP-7K2Q-M4XA');
    expect(screen.getByTestId('help-plain-open-page').getAttribute('href')).toBe('/help?code=HLP-7K2Q-M4XA');
  });

  it('"help failed at step X" goes into the case: added to a filed case, or a new case with it when nothing was filed', async () => {
    const { noteHelpStopped: realNoteHelpStopped } = await vi.importActual<typeof import('./help-fallback.js')>('./help-fallback.js');
    const tray = memoryTrayStore();
    setTrayStore(tray);
    try {
      await realNoteHelpStopped({ code: 'HLP-7K2Q-M4XA', filed: true, at: 'repair.running', evidence: {} });
      await realNoteHelpStopped({ code: 'HLP-37P8-CPPW', filed: false, at: 'tab', evidence: {} });
      const items = await trayItems(tray);
      expect(items.map((i) => [i.kind, i.code])).toEqual([
        ['enrich', 'HLP-7K2Q-M4XA'],
        ['file', 'HLP-37P8-CPPW'],
        ['enrich', 'HLP-37P8-CPPW'],
      ]);
      expect(items[0]!.body).toMatchObject({ helpFailedAt: 'repair.running' });
      expect(items[1]!.body).toMatchObject({ source: 'error_card', situation: 'app_crashed', moment: 'broken' });
      expect(items[2]!.body).toEqual({ helpFailedAt: 'tab' });
    } finally {
      setTrayStore(null);
    }
  });
});

describe('simple mode', () => {
  it('says so honestly when Help runs without its AI, and who knows once it is sent', () => {
    const base = { aiAway: false, assistantDown: false, helpCapped: false, practiceAi: false, sent: false, contact: 'Joy', developer: 'the developer' };
    expect(simpleModeLine(base)).toBeNull();
    expect(simpleModeLine({ ...base, aiAway: true })).toBe('Basic help mode: the AI assistant is currently unavailable, but you can still send a report.');
    expect(simpleModeLine({ ...base, practiceAi: true, sent: true })).toBe('Basic help mode: the AI assistant is currently unavailable, but you can still send a report. Joy and the developer know. Please try again later.');
    expect(simpleModeLine({ ...base, helpCapped: true, sent: true, contact: null })).toBe('Basic help mode: the AI assistant is currently unavailable, but you can still send a report. The developer knows. Please try again later.');
  });
});
