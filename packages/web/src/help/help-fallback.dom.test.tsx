// @vitest-environment happy-dom
/**
 * Help falls to the layer below when it fails itself: Help's own boundary opens Help's own bundle
 * (Copy report, Text …) with the step Help was on, so the case says "help failed at step X". And the
 * scripted brain's honest status line ("Simple mode: …").
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const opened: unknown[] = [];
vi.mock('./lite-loader.js', async (orig) => {
  const real = await orig<typeof import('./lite-loader.js')>();
  return { ...real, openLiteHelp: vi.fn(async (req: unknown) => (opened.push(req), true)) };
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
import { setHelpStep } from './lite-loader.js';
import { setRecorder } from './instance.js';
import { FlightRecorder } from './recorder.js';
import { simpleModeLine } from './sheet/HelpSheet.js';

beforeEach(() => {
  opened.length = 0;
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
  it("drops to Help's own bundle with the step it was on, and closes the broken sheet", async () => {
    setHelpStep({ id: 'repair.running', code: 'HLP-7K2Q-M4XA', filed: true });
    render(
      <HelpProvider>
        <div />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]).toMatchObject({ mode: 'help_failed', code: 'HLP-7K2Q-M4XA', filed: true, helpFailedAt: 'repair.running' });
    await waitFor(() => expect(screen.queryByTestId('help-plain-fallback')).toBeNull());
  });
});

describe('simple mode', () => {
  it('says so honestly when Help runs without its AI, and who knows once it is sent', () => {
    const base = { agentScripted: false, assistantDown: false, helpCapped: false, practiceAi: false, sent: false, contact: 'Joy', developer: 'the developer' };
    expect(simpleModeLine(base)).toBeNull();
    expect(simpleModeLine({ ...base, agentScripted: true })).toBe('Simple mode: the assistant is resting. I can still help and send this.');
    expect(simpleModeLine({ ...base, practiceAi: true, sent: true })).toBe('Simple mode: the assistant is resting. I can still help and send this. Joy and the developer know. Try again after a while.');
    expect(simpleModeLine({ ...base, helpCapped: true, sent: true, contact: null })).toBe('Simple mode: the assistant is resting. I can still help and send this. The developer knows. Try again after a while.');
  });
});
