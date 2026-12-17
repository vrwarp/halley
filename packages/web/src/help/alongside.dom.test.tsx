// @vitest-environment happy-dom
/**
 * Walking alongside in the DOM: goal guess → confirm → goal card → Not now → the badge → resumed
 * on another device; Ask … now; a repair with its probes and its confirm card; the agent's cards
 * and the fallback to the scripted brain; the ghost hand on the real button; narration.
 */
import { HELP_EVENT_SCHEMA_VERSION, type HelpGoalState } from '@halley/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { WatchStrip, setDoneStripMs } from './Alongside.js';
import { HelpProvider, useHelpPlace } from './HelpProvider.js';
import { setRecorder } from './instance.js';
import { FlightRecorder } from './recorder.js';
import { setRepairTiming } from './sheet/repair-timing.js';
import { findTarget, firstTarget, outlineBox, stripLift, stripPlacement } from './ghost/GhostHand.js';
import { onRequestPrepared, prepareRequest } from './prepare.js';
import { narrate, watchVerdict } from './ghost/narrate.js';

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];
let agentAnswer: unknown = { ok: false, reason: 'ai_failed' };
let repairs: unknown[] = [];

function caseDetail(code: string) {
  return {
    id: 'c1', code, moment: 'stuck', source: 'button', situation: null, summary: 'x', stage: 'received', stageLabel: 'Received', person: null, filedBy: null, onBehalfOf: null,
    sessionId: null, sentByPerson: false, mine: true, createdAt: '2026-12-15T10:00:00Z', updatedAt: '2026-12-15T10:00:00Z', answers: [], goal: null, subject: null, words: null,
    lights: null, route: null, device: { events: 0, trigger: null, recorder: null }, server: null, thread: [],
  };
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  calls = [];
  agentAnswer = { ok: false, reason: 'ai_failed' };
  repairs = [];
  setRepairTiming(2_000, 5);
  setRecorder(new FlightRecorder({ openStore: undefined, local: null }));
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, body });
    if (url.startsWith('/api/help/status')) return json({ signedIn: true, role: 'editor', developerName: 'Sam', contactName: 'Joy' });
    if (url === '/api/help/me') return json({ watchLater: [], memory: { goals: [], halfFinished: [], situations: [] } });
    if (url.startsWith('/api/help/lens/assistant-chat')) return json({ state: 'ok', messages: [] });
    if (url.startsWith('/api/help/lens/')) {
      const lens = url.split('/').pop()!.split('?')[0];
      return json({ lens, state: 'ok', code: 'fine', ms: 2, checkedAt: '', facts: {} });
    }
    if (url.startsWith('/api/help/allowance')) {
      const r = '2026-12-16T00:00:00.000Z';
      return json({ assistant: { capped: false, spentTodayUsd: 0, dailyCapUsd: 10, resetsAt: r }, help: { capped: false, spentTodayUsd: 0, dailyCapUsd: 0.5, resetsAt: r } });
    }
    if (url === '/api/help/agent') return json(agentAnswer);
    if (url === '/api/help/cases' && method === 'POST') return json({ case: caseDetail((body as { code: string }).code) }, 201);
    const m = /^\/api\/help\/cases\/([^/]+)\/(enrich|goal|ask-person|repairs\/[a-z_]+|repairs)$/.exec(url);
    if (m) {
      const code = decodeURIComponent(m[1]!);
      if (m[2] === 'goal') {
        return json({ case: caseDetail(code) });
      }
      if (m[2] === 'ask-person') return json({ name: 'Joy', how: 'Church office', named: true });
      if (m[2] === 'repairs') return json({ repairs });
      if (m[2]!.startsWith('repairs/')) {
        const repair = m[2]!.slice(8);
        const running = { repair, at: '2026-12-15T10:00:00Z', where: 'server', outcome: 'running', before: { state: 'degraded', code: 'preview_not_ready', ms: 4 }, after: null, note: null, reportQuietly: false };
        repairs = [{ ...running, outcome: 'fixed', after: { state: 'ok', code: 'preview_ready', ms: 1200 }, reportQuietly: true }];
        return json({ repair: running }, 202);
      }
      return json({ case: caseDetail(code) });
    }
    if (url === '/api/help/notes') return json({ ok: true }, 201);
    return json({ error: 'Not found' }, 404);
  }) as typeof fetch;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  setRecorder(null);
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function Place({ children, screen: scr = 'editor' }: { children?: React.ReactNode; screen?: string }) {
  useHelpPlace({ screen: scr, route: '/?session=:x', sessionId: 's1', signedIn: true });
  return <>{children}</>;
}

/** Pauses a "publish your changes" goal in this sitting: guess, confirm, Not now (decision 63: goals live in the page). */
async function pausePublishGoal(): Promise<void> {
  const { getRecorder } = await import('./instance.js');
  getRecorder().record({ kind: 'intent', action: 'publish.open' });
  getRecorder().record({ kind: 'tap', role: 'button', label: 'editor.publish' });
  fireEvent.click(screen.getByTestId('help-button'));
  fireEvent.click(await screen.findByTestId('help-answer-goal.publish'));
  await screen.findByTestId('help-goal-card');
  fireEvent.click(screen.getByTestId('help-goal-not-now'));
  await waitFor(() => expect(screen.queryByTestId('help-sheet')).toBeNull());
  await screen.findByTestId('help-goal-badge');
}

describe('goal first, and the goal card', () => {
  // Changed by design (decision 63): a goal lasts one sitting; another device (or a fresh page) has no badge
  it('guess → confirm → goal card → Not now → a badge on the Help button → resumed in the same sitting, never on another device', async () => {
    const { getRecorder } = await import('./instance.js');
    getRecorder().record({ kind: 'intent', action: 'publish.open' });
    getRecorder().record({ kind: 'tap', role: 'button', label: 'editor.publish' });
    const first = render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    expect(await screen.findByText("It looks like you're trying to publish your changes. Right?")).toBeTruthy();
    expect(screen.getByTestId('help-thumb-publishing')).toBeTruthy();
    fireEvent.click(screen.getByTestId('help-answer-goal.publish'));
    const goalCard = await screen.findByTestId('help-goal-card');
    expect(goalCard.textContent).toMatch(/^Goal: Publish your changes · Step 2 of 2/);
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/goal'))).toBe(true));
    const put = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/goal'))!.body as { state: HelpGoalState };
    expect(put.state).toMatchObject({ goalId: 'publish', confidence: 'confirmed', step: 1, steps: 2, paused: false });
    fireEvent.click(screen.getByTestId('help-goal-not-now'));
    await waitFor(() => expect(screen.queryByTestId('help-sheet')).toBeNull());
    const badge = await screen.findByTestId('help-goal-badge');
    expect(badge.textContent).toBe('Publish your changes · step 2 of 2');
    // Resumed in the same sitting
    fireEvent.click(badge);
    expect(await screen.findByText("Here's how: Check the list, then tap Publish to Live Site.")).toBeTruthy();
    expect(screen.getByTestId('help-goal-card').textContent).toMatch(/Goal: Publish your changes · Step 2 of 2/);
    first.unmount();

    // Another device (a fresh page): nothing to carry on with
    setRecorder(new FlightRecorder({ openStore: undefined, local: null }));
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    await waitFor(() => expect(calls.some((c) => c.url === '/api/help/me')).toBe(true));
    expect(screen.queryByTestId('help-goal-badge')).toBeNull();
  });

  // Decision 57 (descoped): "Here's an easier way" (a workaround pinned to the goal card) was removed with its test
  it('Help while a goal is paused offers "Carry on with" first and "Something new" as an equal second answer', async () => {
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    await pausePublishGoal();
    const filedBefore = calls.filter((c) => c.method === 'POST' && c.url === '/api/help/cases').length;
    fireEvent.click(screen.getByTestId('help-button'));
    const offer = await screen.findByTestId('help-goal-offer');
    const buttons = [...offer.querySelectorAll('button[data-testid^="help-offer-"]')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Carry on with: Publish your changes', 'Something new']);
    // Equal weight: the same size and look
    expect(buttons[0]!.className).toBe(buttons[1]!.className);
    // Nothing is filed by the offer itself
    expect(calls.filter((c) => c.method === 'POST' && c.url === '/api/help/cases').length).toBe(filedBefore);
    fireEvent.click(screen.getByTestId('help-offer-something_new'));
    await screen.findByTestId('help-sheet');
    await waitFor(() => expect(screen.queryByTestId('help-goal-card')).toBeNull());
    fireEvent.click(screen.getByTestId('help-close'));
    fireEvent.click(screen.getByTestId('help-button'));
    fireEvent.click(await screen.findByTestId('help-offer-carry_on'));
    expect(await screen.findByText("Here's how: Check the list, then tap Publish to Live Site.")).toBeTruthy();
  });

  it('"Show me where" puts the ghost hand on the real button, and the strip ticks steps off', async () => {
    setDoneStripMs(300);
    onTestFinished(() => setDoneStripMs(6_000));
    render(
      <HelpProvider>
        <Place>
          <button type="button" data-help-id="editor.publish">
            Publish
          </button>
        </Place>
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    fireEvent.click(await screen.findByTestId('help-show-me-how'));
    fireEvent.click(await screen.findByTestId('help-answer-goal.publish'));
    const strip = await screen.findByTestId('help-together');
    expect(strip.textContent).toContain('Tap Publish at the top right.');
    // Nothing was filed: showing how is before anything is wrong
    expect(calls.some((c) => c.url === '/api/help/cases')).toBe(false);
    const { getRecorder } = await import('./instance.js');
    getRecorder().record({ kind: 'intent', action: 'publish.open' });
    await waitFor(() => expect(screen.getByTestId('help-together-next').textContent).toBe('Check the list, then tap Publish to Live Site.'));
    getRecorder().record({ kind: 'intent', action: 'publish.start' });
    expect((await screen.findByTestId('help-goal-done')).textContent).toBe('Done: your changes are on their way to the website. Thanks for sticking with it.');
    // Fix round 3 (theme K): done, it docks at the top (never over a reply arriving below) and goes by itself
    expect(screen.getByTestId('help-together').getAttribute('data-place')).toBe('top');
    await waitFor(() => expect(screen.queryByTestId('help-together')).toBeNull());
  });
});

describe('a person, repairs, and the agent', () => {
  it('Ask Joy now hands the case over: "It\'s on Joy\'s Help board." (decision 75)', async () => {
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    fireEvent.click(await screen.findByTestId('help-answer-ask_person'));
    expect(await screen.findByText("It's on Joy's Help board.")).toBeTruthy();
    // An ending card: nothing under it
    expect(screen.queryByTestId('help-footer')).toBeNull();
    expect(screen.queryByTestId('help-answer-not_sure')).toBeNull();
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/ask-person'))).toBe(true));
    // Filed first, then handed over
    const iFile = calls.findIndex((c) => c.url === '/api/help/cases');
    const iAsk = calls.findIndex((c) => c.url.endsWith('/ask-person'));
    expect(iFile).toBeGreaterThanOrEqual(0);
    expect(iAsk).toBeGreaterThan(iFile);
  });

  it('a restart: one confirm card ("This won’t lose your words"), then the probe before and after', async () => {
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    fireEvent.click(await screen.findByTestId('help-answer-edit'));
    fireEvent.click(await screen.findByTestId('help-answer-preview'));
    fireEvent.click(await screen.findByTestId('help-answer-try'));
    fireEvent.click(await screen.findByTestId('help-answer-repair.restart_preview'));
    expect(await screen.findByText("Restart your draft's preview?")).toBeTruthy();
    expect(screen.getByTestId('help-reassure').textContent).toBe("This won't lose your words.");
    expect(calls.some((c) => c.url.includes('/repairs/'))).toBe(false);
    fireEvent.click(screen.getByTestId('help-answer-restart'));
    expect(await screen.findByText("That fixed it. I'll let Sam know anyway.")).toBeTruthy();
    expect(screen.getByTestId('help-repair-line').textContent).toBe("Restart my draft's preview: fixed it, ready in 1.2 s (it was not ready).");
    expect(calls.find((c) => c.url.includes('/repairs/restart_preview'))!.body).toMatchObject({ confirmed: true, sessionId: 's1' });
  });

  it('the agent writes the first card when it can; when it can’t, the scripted brain does', async () => {
    agentAnswer = { ok: true, tools: ['show_card'], card: { rhythm: 'hoping', line: "It looks like you're posting Sunday's notice. Right?", guess: true, useful: false, answers: [{ label: 'Yes', do: { kind: 'goal', goalId: 'ask_assistant', words: "post Sunday's notice" } }] } };
    const a = render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    expect(await screen.findByText("It looks like you're posting Sunday's notice. Right?")).toBeTruthy();
    expect(screen.getByTestId('help-card').getAttribute('data-brain')).toBe('agent');
    a.unmount();
    agentAnswer = { ok: false, reason: 'allowance_used' };
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    expect(await screen.findByText('What were you hoping to do?')).toBeTruthy();
    fireEvent.click(screen.getByTestId('help-answer-publish'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/help/cases')).toBe(true));
    // The case knows the scripted brain wrote it
    expect(calls.find((c) => c.url === '/api/help/cases')!.body).toMatchObject({ brain: 'scripted' });
  });
});

describe('walking alongside on a phone (fix round 1)', () => {
  const box = (el: Element, top: number, left = 20, width = 60, height = 30) => {
    (el as HTMLElement).getBoundingClientRect = () => ({ top, left, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });
  };

  it('a closed chat: Help points at the chat button and says to open it; the strip never sits on it', async () => {
    const view = render(
      <HelpProvider>
        <Place>
          <button type="button" data-help-id="chat.open" aria-label="Open Halley chat" />
        </Place>
      </HelpProvider>,
    );
    box(view.container.querySelector('[data-help-id="chat.open"]')!, 700, 300, 54, 54);
    fireEvent.click(screen.getByTestId('help-button'));
    fireEvent.click(await screen.findByTestId('help-show-me-how'));
    fireEvent.click(await screen.findByTestId('help-answer-goal.ask_assistant'));
    await waitFor(() => expect(screen.getByTestId('help-ghost-hand').getAttribute('data-target')).toBe('chat.open'));
    expect(screen.getByTestId('help-together-next').textContent).toBe('Open the chat with the round button, then: type what you would like in the box.');
    // The chat button is low on the screen: the strip goes to the top, never over it
    expect(screen.getByTestId('help-together').getAttribute('data-place')).toBe('top');
  });

  it('the strip lifts above a chat button at the bottom, and the first control on screen wins', () => {
    expect(stripLift({ top: 740, left: 300, width: 54, height: 54 }, 800)).toBe(68);
    expect(stripLift({ top: 200, left: 300, width: 54, height: 54 }, 800)).toBe(0);
    expect(stripLift(null, 800)).toBe(0);
    document.body.innerHTML = '<button data-help-id="chat.open"></button>';
    box(document.querySelector('button')!, 700);
    expect(firstTarget(['composer-send', 'chat.open'])).toBe('chat.open');
    document.body.innerHTML = '';
  });

  it('one goal at a time: a new goal replaces the paused one (its badge goes, the old goal is put aside)', async () => {
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    await pausePublishGoal();
    const pausedPut = calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/goal')).at(-1)!;
    fireEvent.click(screen.getByTestId('help-button'));
    fireEvent.click(await screen.findByTestId('help-offer-something_new'));
    fireEvent.click(await screen.findByTestId('help-show-me-how'));
    fireEvent.click(await screen.findByTestId('help-answer-goal.change_words'));
    await screen.findByTestId('help-together');
    expect(screen.queryByTestId('help-goal-badge')).toBeNull();
    await waitFor(() => expect(calls.some((c) => c.url === pausedPut.url && (c.body as { state: HelpGoalState }).state.goalId === 'publish' && (c.body as { state: HelpGoalState }).state.paused === false)).toBe(true));
  });

  it('a prepared request opens the phone\'s chat (the composer takes the words; the person presses Send)', () => {
    const opened: string[] = [];
    const off = onRequestPrepared('s1', () => opened.push('s1'));
    prepareRequest('s1', 'Change the welcome words');
    prepareRequest('other', 'Not this draft');
    off();
    expect(opened).toEqual(['s1']);
    window.sessionStorage.clear();
  });
});

describe('the ghost hand and narration', () => {
  it('outlines the real button without covering it, and the strip moves out of its way', () => {
    document.body.innerHTML = '<button data-help-id="composer-send">Send</button>';
    const el = document.querySelector('button')!;
    el.getBoundingClientRect = () => ({ top: 700, left: 300, width: 80, height: 30, right: 380, bottom: 730, x: 300, y: 700, toJSON: () => ({}) });
    const box = findTarget('composer-send')!;
    const o = outlineBox(box);
    expect(o.top).toBeLessThan(box.top);
    expect(o.left).toBeLessThan(box.left);
    expect(o.top + o.height).toBeGreaterThan(box.top + box.height);
    expect(o.left + o.width).toBeGreaterThan(box.left + box.width);
    // Near the bottom of a small screen: the strip goes to the top
    expect(stripPlacement(box, 800)).toBe('top');
    expect(stripPlacement({ ...box, top: 40 }, 800)).toBe('bottom');
    // Fix round 5: a target as big as the screen (the preview) keeps the strip at the bottom, clear of its words,
    // and its outline inside the screen
    const preview = { top: 60, left: 0, width: 390, height: 780 };
    expect(stripPlacement(preview, 844)).toBe('bottom');
    const po = outlineBox(preview, { width: 390, height: 844 });
    expect(po.left).toBeGreaterThanOrEqual(2);
    expect(po.left + po.width).toBeLessThanOrEqual(388);
    document.body.innerHTML = '';
  });

  it('narrates from the live events', () => {
    const t = Date.now();
    const ev = (seq: number, rest: Record<string, unknown>) => ({ v: HELP_EVENT_SCHEMA_VERSION, t, seq, ...rest }) as never;
    expect(
      narrate([
        ev(1, { kind: 'tap', role: 'button', label: 'editor.publish' }),
        ev(2, { kind: 'intent', action: 'publish.start' }),
        ev(3, { kind: 'request', requestId: 'b-x-1', method: 'POST', route: '/api/sessions/:x/publish', outcome: 'hanging' }),
      ]),
    ).toEqual(['You tapped Publish…', "It's working on publishing…", "It's waiting and not getting an answer. That's the stuck step."]);
  });

  it('decision 94: the strip\'s verdict is the last outcome it said', () => {
    expect(watchVerdict(['That went through.', 'You tapped Publish…', "It's working on publishing…"])).toBe('went_through');
    expect(watchVerdict(['That went through.', "Halley didn't finish that. That's the stuck step."])).toBe('failed');
    expect(watchVerdict(['You tapped Publish…'])).toBeNull();
  });

  it('fix round 10: the watch strip sits above the phone\'s open chat card, not over its message box', () => {
    const chat = document.createElement('div');
    chat.setAttribute('role', 'dialog');
    chat.setAttribute('aria-label', 'Halley chat');
    chat.getBoundingClientRect = () => ({ top: 560, bottom: 830, height: 270, left: 0, right: 390, width: 390, x: 0, y: 560, toJSON: () => ({}) });
    document.body.append(chat);
    onTestFinished(() => chat.remove());
    window.innerHeight = 844;
    const now = Date.now();
    render(<WatchStrip watching={{ code: 'HLP-7K2Q-M4XA', since: now, until: now + 120_000 }} onDone={() => {}} />);
    expect(screen.getByTestId('help-watch').style.bottom).toBe('292px');
    cleanup();
    // A closed card (inert) is not in the way
    chat.setAttribute('inert', '');
    render(<WatchStrip watching={{ code: 'HLP-7K2Q-M4XA', since: now, until: now + 120_000 }} onDone={() => {}} />);
    expect(screen.getByTestId('help-watch').style.bottom).toBe('');
  });
});

