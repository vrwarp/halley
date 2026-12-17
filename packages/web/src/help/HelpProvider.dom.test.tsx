// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ErrorBoundary } from '../components/ErrorBoundary.js';
import { HelpProvider, useHelpPlace } from './HelpProvider.js';
import { setRecorder } from './instance.js';
import { FlightRecorder } from './recorder.js';
import { endUndoNow, setUndoMs } from './sheet/undo.js';
import { ThatDidntWork } from './ThatDidntWork.js';
import { memoryTrayStore, setTrayStore, trayItems } from './tray.js';

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];

function caseDetail(code: string) {
  return {
    id: 'c1',
    code,
    moment: 'broken',
    source: 'button',
    situation: null,
    summary: 'x',
    stage: 'received',
    stageLabel: 'Received',
    person: null,
    filedBy: null,
    onBehalfOf: null,
    sessionId: null,
    sentByPerson: false,
    mine: true,
    createdAt: '2026-12-15T10:00:00Z',
    updatedAt: '2026-12-15T10:00:00Z',
    answers: [],
    goal: null,
    subject: null,
    words: null,
    lights: null,
    route: null,
    device: { events: 0, trigger: null, recorder: null },
    server: null,
    thread: [],
  };
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  calls = [];
  setRecorder(new FlightRecorder({ openStore: undefined, local: null }));
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, body });
    if (url.startsWith('/api/help/status')) return json({ signedIn: true, role: 'editor', developerName: 'Sam' });
    if (url.startsWith('/api/help/lens/')) {
      const lens = url.split('/').pop()!.split('?')[0];
      return json({ lens, state: lens === 'preview' ? 'down' : 'ok', code: lens === 'preview' ? 'preview_stopped' : 'fine', ms: 2, checkedAt: '', facts: {} });
    }
    if (url.startsWith('/api/help/allowance')) {
      const resetsAt = '2026-12-16T00:00:00.000Z';
      return json({ assistant: { capped: false, spentTodayUsd: 0, dailyCapUsd: 10, resetsAt }, help: { capped: false, spentTodayUsd: 0, dailyCapUsd: 0.5, resetsAt } });
    }
    if (url === '/api/help/cases' && method === 'POST') return json({ case: caseDetail((body as { code: string }).code) }, 201);
    if (/\/api\/help\/cases\/.+\/enrich$/.test(url)) return json({ case: caseDetail(decodeURIComponent(url.split('/')[4]!)) });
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
});

function Place({ children, sessionId = 's1' }: { children?: React.ReactNode; sessionId?: string | null }) {
  useHelpPlace({ screen: 'editor', route: '/?session=:x', sessionId, signedIn: true });
  return <>{children}</>;
}

const filed = () => calls.filter((c) => c.method === 'POST' && c.url === '/api/help/cases');
const enriched = () => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/enrich'));

describe('Halley Help (DOM)', () => {
  it('a Help button on the screen opens the sheet over it, starting from a question, never a blank box', async () => {
    render(
      <HelpProvider>
        <Place>
          <p>The editor</p>
        </Place>
      </HelpProvider>,
    );
    const button = screen.getByTestId('help-button');
    expect(button.textContent).toBe('Help');
    fireEvent.click(button);
    expect(await screen.findByText('What were you hoping to do?')).toBeTruthy();
    // The person keeps their place: the screen is still there under the sheet
    expect(screen.getByText('The editor')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Halley Help' })).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByTestId('help-answer-not_sure').textContent).toBe("I'm not sure");
    // Changed by design (fix round 1): nothing went wrong yet, so nothing to send; one quiet footer row
    expect(screen.queryByTestId('help-send-now')).toBeNull();
    expect(screen.queryByTestId('help-skip-send')).toBeNull();
    expect(screen.getByTestId('help-footer').textContent).toContain("I'll do it myself");
    expect(document.body.textContent).not.toMatch(/How can I help you today/i);
    // Stuck: nothing is filed until the first answer
    expect(filed()).toHaveLength(0);
    fireEvent.click(screen.getByTestId('help-answer-publish'));
    await waitFor(() => expect(filed()).toHaveLength(1));
    expect(filed()[0]!.body).toMatchObject({ source: 'button', moment: 'stuck', answers: [{ card: 'hoping', answer: 'publish' }], goal: { words: 'Publish my changes', confirmed: true } });
    expect((filed()[0]!.body as { code: string }).code).toMatch(/^HLP-/);
    // Later answers enrich it
    fireEvent.click(await screen.findByTestId('help-answer-stopped'));
    await waitFor(() => expect(enriched()).toHaveLength(1));
    expect(enriched()[0]!.body).toMatchObject({ situation: 'publish_failed', answers: [{ answer: 'stopped' }] });
    expect(await screen.findByText("Publishing didn't finish. Your changes are still in your draft.")).toBeTruthy();
  });

  it('decision 49 on the stuck path (fix round 4): before a stuck note is sent, the one question; it goes with the answer', async () => {
    render(
      <HelpProvider>
        <Place>
          <p>The editor</p>
        </Place>
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    await screen.findByText('What were you hoping to do?');
    // "I'm not sure" until Help offers to send what it saw
    for (let i = 0; i < 6 && !screen.queryByTestId('help-answer-send_it'); i++) {
      // "I'm not sure" on a question, "Skip this" on a statement (fix round 4)
      fireEvent.click(screen.queryByTestId('help-answer-not_sure') ?? screen.getByTestId('help-answer-skip_this'));
      await new Promise((r) => setTimeout(r, 20));
    }
    const before = enriched().length + filed().length;
    fireEvent.click(screen.getByTestId('help-answer-send_it'));
    expect(await screen.findByTestId('help-goal-first')).toBeTruthy();
    // Fix round 5: the question stands alone: no "Noted", no ticket saying "Received", no "Ready to send"
    expect(screen.getByTestId('help-card').getAttribute('data-card')).toBe('goal_first');
    expect(screen.queryByTestId('help-card-line')).toBeNull();
    expect(screen.getByTestId('help-status').textContent).toBe('One question first');
    await new Promise((r) => setTimeout(r, 50));
    const sentNow = () => [...filed(), ...enriched()].filter((c) => (c.body as { sentByPerson?: boolean }).sentByPerson === true);
    expect(sentNow()).toHaveLength(0);
    fireEvent.click(screen.getByTestId('help-goal-first-start_draft'));
    await waitFor(() => expect(sentNow()).toHaveLength(1));
    expect(enriched().length + filed().length).toBeGreaterThan(before);
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && /\/goal$/.test(c.url) && JSON.stringify(c.body).includes('start_draft'))).toBe(true));
    expect(screen.queryByTestId('help-goal-first')).toBeNull();
  });

  it('news sits on the Help tab as a small badge, not a pill over the page (fix round 1)', async () => {
    const inner = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('/api/help/status')) return json({ signedIn: true, role: 'editor', developerName: 'Sam', news: 1 });
      return inner(input, init);
    }) as typeof fetch;
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    // Changed by design (fix round 3): a dot on the tab itself (the "New" badge covered buttons), said
    // in words in the sheet, with the way to My help
    await screen.findByTestId('help-news-dot');
    expect(screen.queryByText('New')).toBeNull();
    expect(screen.getByTestId('help-button').getAttribute('aria-label')).toBe('Help (something new in My help)');
    expect(screen.getByTestId('help-button').contains(screen.getByTestId('help-news-dot'))).toBe(true);
    fireEvent.click(screen.getByTestId('help-button'));
    expect((await screen.findByTestId('help-sheet-news')).textContent).toContain('Something new in My help.');
    expect(screen.getByTestId('help-news').textContent).toBe('Open My help');
  });

  it('the lights: one sentence first, the chain behind Show me', async () => {
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    fireEvent.click(await screen.findByTestId('help-answer-edit'));
    fireEvent.click(await screen.findByTestId('help-answer-preview'));
    expect(await screen.findByTestId('help-lights-sentence')).toBeTruthy();
    // Changed by design (fix round 6): this browser is a computer, never "your phone"
    expect(screen.getByTestId('help-lights-sentence').textContent).toBe("This computer and the server are fine; your draft's preview stopped.");
    expect(screen.queryByTestId('help-lights-chain')).toBeNull();
    fireEvent.click(screen.getByText('Show me'));
    const chain = screen.getByTestId('help-lights-chain');
    expect([...chain.querySelectorAll('[data-lens]')].map((e) => `${e.getAttribute('data-lens')}:${e.getAttribute('data-state')}`)).toEqual([
      'phone:ok',
      'server:ok',
      'draft:ok',
      'preview:down',
      'assistant:ok',
      'email:ok',
      'github:ok',
    ]);
    expect(chain.textContent).toMatch(/\d+ ms/);
  });

  it('an error card files the case at once, with the code shown on the card', async () => {
    let explode = true;
    function Flaky() {
      if (explode) throw new Error('boom');
      return <p>fine</p>;
    }
    render(
      <HelpProvider>
        <ErrorBoundary>
          <Flaky />
        </ErrorBoundary>
      </HelpProvider>,
    );
    const code = screen.getByTestId('help-reference-code').textContent!;
    fireEvent.click(screen.getByRole('button', { name: 'Get help' }));
    // Changed by design (decision 49): the goal isn't known, so the one question comes first and nothing goes yet
    expect(await screen.findByText("That didn't work. I'll tell Sam once you've answered.")).toBeTruthy();
    expect(screen.getByTestId('help-goal-first')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(filed()).toHaveLength(0);
    fireEvent.click(screen.getByTestId('help-goal-first-start_draft'));
    expect(await screen.findByText("That didn't work. I've told Sam.")).toBeTruthy();
    expect(screen.queryByTestId('help-goal-first')).toBeNull();
    expect(screen.getByTestId('help-reassure').textContent).toBe("You didn't break anything.");
    // Changed by design (fix round 1): "I've told Sam" never sits above a Send button
    expect(screen.queryByTestId('help-send-now')).toBeNull();
    expect(screen.getByTestId('help-sent-note').textContent).toContain('Sent to Sam');
    expect(screen.getByTestId('help-tell-dev-more').textContent).toBe('See what I sent');
    await waitFor(() => expect(filed()).toHaveLength(1));
    expect(filed()[0]!.body).toMatchObject({ code, source: 'error_card', situation: 'app_crashed', evidence: { frozenCase: { code, trigger: { kind: 'error_boundary' } } } });
    // The first report is complete: it carries the goal she picked
    expect(filed()[0]!.body).toMatchObject({ goal: { words: 'Start a new draft', confirmed: true } });
    expect(screen.getByTestId('help-sheet-code').textContent).toBe(code);
    explode = false;
  });

  // Changed by design (fix round 1): Send it appears once a problem is named; the receipt shows the code once
  it('Send it ends on the ticket with the code', async () => {
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    fireEvent.click(await screen.findByTestId('help-answer-publish'));
    fireEvent.click(await screen.findByTestId('help-answer-stopped'));
    fireEvent.click(await screen.findByTestId('help-send-now'));
    const ticket = await screen.findByTestId('help-ticket-code');
    // Decision 41: the ticket stub, read out as "Your reference code" spelled out
    expect(screen.getByTestId('help-ticket').getAttribute('aria-label')).toMatch(/^Your reference code: H L P, /);
    await waitFor(() => expect(filed()).toHaveLength(1));
    expect(filed()[0]!.body).toMatchObject({ code: ticket.textContent });
    await waitFor(() => expect(enriched().some((e) => (e.body as { sentByPerson?: boolean }).sentByPerson === true)).toBe(true));
    expect(screen.getByTestId('help-card-line').textContent).toBe('Sent. Sam has it.');
    expect(screen.queryByTestId('help-footer')).toBeNull();
  });

  it('a disabled control explains itself when tapped', async () => {
    render(
      <HelpProvider>
        <Place>
          <button type="button" disabled data-help-id="publish-confirm" data-help-reason="no_changes">
            Publish to Live Site
          </button>
        </Place>
      </HelpProvider>,
    );
    const btn = screen.getByText('Publish to Live Site');
    fireEvent.pointerDown(btn, { clientX: 5, clientY: 5 });
    fireEvent.pointerUp(btn, { clientX: 5, clientY: 5 });
    expect(await screen.findByText('There are no changes to publish yet. Make a change and it will light up.')).toBeTruthy();
    expect(screen.getByText('From the help page “Publishing, site checks and going live”.')).toBeTruthy();
    expect(filed()).toHaveLength(0);
  });

  it('a long-press on a control offers "This isn\'t working", with the control as the subject', async () => {
    render(
      <HelpProvider>
        <Place>
          <button type="button" data-help-id="chat.undo">
            Undo
          </button>
        </Place>
      </HelpProvider>,
    );
    const btn = screen.getByText('Undo');
    fireEvent.pointerDown(btn, { clientX: 5, clientY: 5 });
    fireEvent.click(await screen.findByTestId('help-not-working', {}, { timeout: 2000 }));
    expect(await screen.findByText('What happened when you tapped it?')).toBeTruthy();
    fireEvent.click(screen.getByTestId('help-answer-nothing'));
    await waitFor(() => expect(filed()).toHaveLength(1));
    expect(filed()[0]!.body).toMatchObject({ source: 'long_press', subject: { helpId: 'chat.undo', role: 'button' } });
  });

  it('"That didn\'t work" marks the moment and takes the short path', async () => {
    // Changed by design (decision 28): nothing leaves during the undo; the test ends it itself
    setUndoMs(9_000);
    onTestFinished(() => setUndoMs(10_000));
    render(
      <HelpProvider>
        <Place>
          <ThatDidntWork action="upload" />
        </Place>
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('didnt-work-upload'));
    // Changed by design (fix round 1): Halley saw no failed request, so Help thanks rather than asserting a failure
    // Changed by design (fix round 3): during the undo nothing says it went
    // Fix round 4: the countdown is said once, in the bar with Undo
    expect(await screen.findByText("Thanks for telling me. I'll tell Sam.")).toBeTruthy();
    expect(screen.getByTestId('help-undo').textContent).toMatch(/Sending to Sam in \d s\./);
    expect(screen.getByTestId('help-status').textContent).toBe('');
    expect(document.body.textContent!.match(/Sending to Sam in \d s/g)).toHaveLength(1);
    expect(screen.getByTestId('help-sheet').textContent).not.toMatch(/I've told|✓|Sent to Sam|Told Sam/);
    expect(filed()).toHaveLength(0);
    act(() => endUndoNow());
    await waitFor(() => expect(filed()).toHaveLength(1));
    expect(screen.queryByTestId('help-undo')).toBeNull();
    // Once it has gone, it says so
    expect(await screen.findByText("Thanks for telling me. I've told Sam.")).toBeTruthy();
    expect(filed()[0]!.body).toMatchObject({ source: 'mini_button', situation: 'upload_failed', evidence: { frozenCase: { trigger: { kind: 'manual', action: 'image.upload' } } } });
    fireEvent.click(screen.getByTestId('help-answer-what_now'));
    expect(await screen.findByText("Here's what you can do now.")).toBeTruthy();
  });

  it('fix round 3 (theme K): "Didn\'t work" beside the assistant asks what didn\'t work; the quick card asks nothing to be unsure of', async () => {
    // The question is asked during the undo countdown; keep the countdown open while it is checked
    // (a 50 ms countdown could run out first on a slow machine and the card would already say it went)
    setUndoMs(5_000);
    onTestFinished(() => setUndoMs(10_000));
    render(
      <HelpProvider>
        <Place>
          <ThatDidntWork action="assistant" />
        </Place>
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('didnt-work-assistant'));
    expect((await screen.findByTestId('help-card-line')).textContent).toMatch(/What didn't work\?$/);
    expect(screen.getByTestId('help-answer-wrong_thing').textContent).toBe('It changed the wrong thing');
    expect(screen.getByTestId('help-answer-changed_nothing').textContent).toBe('It changed nothing');
    expect(screen.getByTestId('help-answer-said_couldnt').textContent).toBe("It said it couldn't");
    expect(screen.queryByTestId('help-answer-not_sure')).toBeNull();
    // Still counting down while the question is shown; take it back so nothing is left running
    expect(filed()).toHaveLength(0);
    fireEvent.click(screen.getByTestId('help-undo-button'));
    expect((await screen.findByTestId('help-withdrawn')).textContent).toContain('Canceled. Nothing was sent.');
  });

  it('decision 76: answering "What didn\'t work?" during the countdown sends nothing early; the answer goes with the report when it runs out', async () => {
    setUndoMs(9_000);
    onTestFinished(() => setUndoMs(10_000));
    render(
      <HelpProvider>
        <Place>
          <ThatDidntWork action="assistant" />
        </Place>
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('didnt-work-assistant'));
    fireEvent.click(await screen.findByTestId('help-answer-changed_nothing'));
    await new Promise((r) => setTimeout(r, 100));
    expect(filed()).toHaveLength(0);
    expect(screen.getByTestId('help-undo')).toBeTruthy();
    act(() => endUndoNow());
    await waitFor(() => expect(filed()).toHaveLength(1));
    await waitFor(() => expect([...filed(), ...enriched(), ...calls.filter((c) => c.url.endsWith('/send'))].some((c) => JSON.stringify(c.body).includes('changed_nothing'))).toBe(true));
  });

  it('fix round 3 (theme B): "That didn\'t work" right after a failure files that failure\'s case, with the code the error card showed', async () => {
    setUndoMs(9_000);
    onTestFinished(() => setUndoMs(10_000));
    const recorder = new FlightRecorder({ openStore: undefined, local: null });
    setRecorder(recorder);
    const shown = recorder.freezeCase({ kind: 'http_5xx', status: 502, route: '/api/sessions/:x/publish', method: 'POST', requestId: 'b-one1-1', action: 'publish.start' })!;
    render(
      <HelpProvider>
        <Place>
          <ThatDidntWork action="publish" />
        </Place>
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('didnt-work-publish'));
    expect((await screen.findByTestId('help-sheet-code')).textContent).toBe(shown.code);
    act(() => endUndoNow());
    await waitFor(() => expect(filed()).toHaveLength(1));
    expect((filed()[0]!.body as { code: string }).code).toBe(shown.code);
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/send'))).toBe(true));
  });

  it('decision 28: Undo after a mis-tapped "That didn\'t work": nothing is filed or sent; only a quiet note stays in Halley', async () => {
    setUndoMs(5_000);
    onTestFinished(() => setUndoMs(10_000));
    render(
      <HelpProvider>
        <Place>
          <ThatDidntWork action="publish" />
        </Place>
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('didnt-work-publish'));
    fireEvent.click(await screen.findByTestId('help-undo-button'));
    expect((await screen.findByTestId('help-withdrawn')).textContent).toContain('Canceled. Nothing was sent.');
    // Fix round 3: the status line never says "Sent" after Undo
    expect(screen.getByTestId('help-status').textContent).toBe('Taken back: nothing was sent');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/help/notes')).toBe(true));
    expect(calls.find((c) => c.url === '/api/help/notes')!.body).toMatchObject({ kind: 'withdrawn', helpId: 'didnt-work.publish' });
    await new Promise((r) => setTimeout(r, 50));
    expect(filed()).toHaveLength(0);
    expect(calls.some((c) => c.url.includes('/send'))).toBe(false);
    fireEvent.click(screen.getByTestId('help-withdrawn-done'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('decision 27: a failure the person just caused only pulses the Help button and its pill; nothing opens by itself', async () => {
    const recorder = new FlightRecorder({ openStore: undefined, local: null });
    setRecorder(recorder);
    render(
      <HelpProvider>
        <Place>
          <ThatDidntWork action="publish" />
        </Place>
      </HelpProvider>,
    );
    act(() => {
      recorder.freezeCase({ kind: 'http_5xx', route: '/api/sessions/:x/publish', method: 'POST', status: 502, action: 'publish.start' });
    });
    await waitFor(() => expect(screen.getByTestId('help-button').getAttribute('data-help-pulse')).toBe('failure'));
    expect(screen.getByTestId('didnt-work-publish').getAttribute('data-help-pulse')).toBe('failure');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('help-sheet')).toBeNull();
    expect(filed()).toHaveLength(0);
  });

  it('typing is a side door: it fills one answer and is reflected back as a card', async () => {
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    fireEvent.click(await screen.findByTestId('help-type-instead'));
    fireEvent.change(screen.getByTestId('help-typed'), { target: { value: 'I want to publish the website' } });
    fireEvent.click(screen.getByText('Use these words'));
    // Changed by design (fix round 3): her own words come back; the category is said quietly under them
    expect(screen.getByTestId('help-reflect-line').textContent).toBe('Use “I want to publish the website” as your answer?');
    expect(screen.getByTestId('help-reflect-means').textContent).toBe("I'll look at it as: publish my changes.");
    fireEvent.click(screen.getByText('Yes'));
    await waitFor(() => expect(filed()).toHaveLength(1));
    expect(filed()[0]!.body).toMatchObject({ answers: [{ answer: 'publish', typed: 'I want to publish the website' }] });
  });

  it('fix round 3 (theme M): words that fit no answer come back as they were typed, never as an unrelated guess', async () => {
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    fireEvent.click(await screen.findByTestId('help-type-instead'));
    fireEvent.change(screen.getByTestId('help-typed'), { target: { value: '  The Harvest Supper notice for Saturday will not go on the front page.  ' } });
    fireEvent.click(screen.getByText('Use these words'));
    expect(screen.getByTestId('help-reflect-line').textContent).toBe('Use “The Harvest Supper notice for Saturday will not go on the front page” as your answer?');
  });

  it('struggle: the button pulses gently and a quiet note is filed, never a pop-up', async () => {
    const recorder = new FlightRecorder({ openStore: undefined, local: null });
    setRecorder(recorder);
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    for (let i = 0; i < 4; i++) recorder.record({ kind: 'tap', role: 'button', label: 'publish-confirm' });
    expect(await screen.findByTestId('help-pulse-note')).toBeTruthy();
    expect(screen.getByTestId('help-pulse-note').textContent).toBe('Need help with this?');
    expect(screen.getByTestId('help-button').getAttribute('data-help-pulse')).toBe('repeated_taps');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/help/notes')).toBe(true));
    expect(calls.find((c) => c.url === '/api/help/notes')!.body).toEqual({ kind: 'repeated_taps', helpId: 'publish-confirm' });
  });

  it('when Halley is away, steps wait on the device and Help says so', async () => {
    const tray = memoryTrayStore();
    setTrayStore(tray);
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    render(
      <HelpProvider>
        <Place />
      </HelpProvider>,
    );
    fireEvent.click(screen.getByTestId('help-button'));
    fireEvent.click(await screen.findByTestId('help-answer-publish'));
    fireEvent.click(await screen.findByTestId('help-answer-stopped'));
    fireEvent.click(await screen.findByTestId('help-send-now'));
    expect(await screen.findByTestId('help-waiting')).toBeTruthy();
    // The waiting tray (shared with the help bundle and the Service Worker) keeps the case
    await waitFor(async () => expect((await trayItems(tray)).map((i) => i.kind)).toEqual(['file', 'enrich', 'enrich']));
    // …and the sheet says what waits, when it goes, and how to tell someone now
    // One line per report (its later steps wait with it)
    expect((await screen.findByTestId('help-waiting-tray')).getAttribute('data-waiting')).toBe('1');
    // Changed by design (decision 62): the page sends the tray, so the line is the same everywhere
    expect(screen.getByTestId('help-waiting-when').textContent).toBe("I'll send this as soon as Halley is back while this page is open, or next time you open Halley.");
    expect(screen.getByTestId('help-copy-report')).toBeTruthy();
    setTrayStore(null);
  });
});
