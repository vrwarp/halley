// @vitest-environment happy-dom
// Fix round 3, theme C: Help never breaks the app. Malformed data reaching Help's hooks leaves the
// host screen (and the Help tab) working; the failure becomes a quiet device note.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../components/ErrorBoundary.js';
import { HelpProvider, useHelpPlace, type HelpPlace } from './HelpProvider.js';
import { getRecorder, setRecorder } from './instance.js';
import { FlightRecorder } from './recorder.js';
import { helpSafe, placeKey, resetHelpFailedNotes, saneDrafts } from './safe.js';

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  resetHelpFailedNotes();
  setRecorder(new FlightRecorder({ openStore: undefined, local: null }));
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('/api/help/status')) return json({ signedIn: true, role: 'editor', developerName: 'Sam' });
    return json({ error: 'Not found' }, 404);
  }) as typeof fetch;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  setRecorder(null);
  vi.restoreAllMocks();
});

function Screen({ place }: { place: Partial<HelpPlace> }) {
  useHelpPlace(place);
  return <p>The dashboard</p>;
}

const cyclic: Record<string, unknown> = { id: 'd1' };
cyclic.self = cyclic;

const malformed: [string, unknown][] = [
  ['a number', 7],
  ['an object', { sessions: [] }],
  ['a string', 'drafts'],
  ['null', null],
  ['undefined', undefined],
  ['a list of odd things', [null, 3, 'x', { id: 5 }, { nope: true }]],
  ['a cyclic draft', [cyclic]],
];

describe('Help never breaks the app (fix round 3)', () => {
  for (const [name, drafts] of malformed) {
    it(`a drafts list that is ${name} leaves the screen and the Help tab working`, () => {
      render(
        <ErrorBoundary>
          <HelpProvider>
            <Screen place={{ screen: 'dashboard', route: '/', sessionId: null, signedIn: true, userId: 'u1', drafts: drafts as never }} />
          </HelpProvider>
        </ErrorBoundary>,
      );
      expect(screen.getByText('The dashboard')).toBeTruthy();
      expect(screen.getByTestId('help-button')).toBeTruthy();
    });
  }

  it('a place that cannot be turned into JSON is noted once, never thrown', () => {
    const place: Record<string, unknown> = { screen: 'dashboard' };
    place.loop = place;
    render(
      <HelpProvider>
        <Screen place={place as Partial<HelpPlace>} />
      </HelpProvider>,
    );
    expect(screen.getByText('The dashboard')).toBeTruthy();
    const notes = getRecorder()
      .snapshot()
      .events.filter((e) => e.kind === 'error' && e.name === 'HELP_INSTRUMENT_FAILED');
    expect(notes.length).toBe(1);
    expect(notes[0]).toMatchObject({ source: 'caught', code: 'placeKey' });
  });

  it('saneDrafts keeps only drafts, and helpSafe returns the fallback after noting the failure', () => {
    expect(saneDrafts(7)).toEqual([]);
    expect(saneDrafts(undefined)).toBeUndefined();
    expect(saneDrafts([{ id: 'a' }, null, { id: 3 }])).toEqual([{ id: 'a' }]);
    expect(
      helpSafe(
        'test',
        () => {
          throw new TypeError('x.map is not a function');
        },
        'fallback',
      ),
    ).toBe('fallback');
    expect(getRecorder().snapshot().events.some((e) => e.kind === 'error' && e.name === 'HELP_INSTRUMENT_FAILED' && e.code === 'test')).toBe(true);
    expect(placeKey({ a: 1 })).toBe('{"a":1}');
  });
});

describe('the waiting-tray pill says where the report went (fix round 3, theme J)', () => {
  it('"reached Sam" only when it did; a stuck note is kept in Halley for the office', async () => {
    const { trayPillWords } = await import('./HelpProvider.js');
    const item = { code: 'HLP-37PE-4AKX', at: Date.UTC(2026, 11, 16, 3, 43) };
    expect(trayPillWords('kept', item, 'Sam', 'Joy')).toMatch(/^Saved\. Your note from \d\d:\d\d \(HLP-37PE-4AKX\) is in Halley for Joy\. It didn't go to Sam\.$/);
    expect(trayPillWords('kept', item, 'Sam', 'Joy')).not.toContain('reached');
    expect(trayPillWords('sent', item, 'Sam', null)).toContain('reached Sam.');
    expect(trayPillWords('with_help', item, 'Sam', null)).toContain('is in Halley. My help shows where it goes next.');
    expect(trayPillWords(null, item, 'Sam', null)).not.toContain('reached');
  });
});

describe('with Help\'s notes off (fix round 3, theme L; decision 65: only when the recorder turned itself off)', () => {
  it('"Want to see what happened?" is not offered: nothing was kept', async () => {
    const { OwnReplay } = await import('./replay/OwnReplay.js');
    getRecorder().turnOff('own_errors');
    render(<OwnReplay code="HLP-7K2Q-M4XA" frozen={null} onOpenFull={null} />);
    expect(screen.queryByTestId('help-own-replay')).toBeNull();
    cleanup();
    setRecorder(new FlightRecorder({ openStore: undefined, local: null }));
    render(<OwnReplay code="HLP-7K2Q-M4XA" frozen={null} onOpenFull={null} />);
    expect(screen.getByTestId('help-own-replay').textContent).toBe('Want to see what happened?');
  });
});
