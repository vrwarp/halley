// @vitest-environment happy-dom
import type { HelpAgentCard } from '@halley/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenHelpCard } from '../components/OpenHelpCard.js';
import { HelpProvider, useHelp, useHelpPlace, type HelpNavigator } from './HelpProvider.js';
import { setRecorder } from './instance.js';
import { FlightRecorder } from './recorder.js';

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];
/** What the agent answers, in order (the last one repeats). */
let agentAnswers: unknown[] = [];
let failCases = 0;

function caseDetail(code: string) {
  return {
    id: 'c1',
    code,
    moment: 'broken',
    source: 'menu',
    situation: null,
    summary: 'x',
    line: 'Received. Help has it.',
    person: null,
    filedBy: null,
    onBehalfOf: null,
    sessionId: null,
    sentByPerson: false,
    mine: true,
    createdAt: '2026-12-15T10:00:00Z',
    updatedAt: '2026-12-15T10:00:00Z',
    answers: [],
    words: null,
    route: null,
    device: { events: 0, trigger: null, recorder: null },
    server: null,
  };
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

const card = (over: Partial<HelpAgentCard> = {}): { ok: true; card: HelpAgentCard; tools: string[] } => ({
  ok: true,
  tools: ['show_card'],
  card: {
    line: 'The preview stopped answering a minute ago.',
    more: 'Your changes are saved in your draft.',
    answers: [
      { label: 'Restart my draft', do: { kind: 'repair', repair: 'restart_workspace' } },
      { label: 'It happened again', do: { kind: 'next' } },
      { label: 'Tell the developer', do: { kind: 'send' } },
      { label: 'Never mind', do: { kind: 'close' } },
    ],
    ...over,
  },
});

beforeEach(() => {
  calls = [];
  agentAnswers = [card()];
  failCases = 0;
  setRecorder(new FlightRecorder({ openStore: undefined, local: null }));
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, body });
    if (url.startsWith('/api/help/status')) return json({ signedIn: true, role: 'editor', developerName: 'Sam' });
    if (url === '/api/help/agent') {
      const n = calls.filter((c) => c.url === '/api/help/agent').length;
      return json(agentAnswers[Math.min(n - 1, agentAnswers.length - 1)]);
    }
    if (url === '/api/help/cases' && method === 'POST') {
      if (failCases > 0) {
        failCases -= 1;
        throw new TypeError('Failed to fetch');
      }
      return json({ case: caseDetail((body as { code: string }).code) }, 201);
    }
    if (/\/api\/help\/cases\/.+\/send$/.test(url)) return json({ result: 'sent' });
    if (/\/api\/help\/cases\/.+\/repairs\/restart_workspace$/.test(url)) {
      return json({ repair: { repair: 'restart_workspace', at: '2026-12-15T10:00:00Z', where: 'server', outcome: 'fixed', before: { state: 'down', code: 'preview_stopped', ms: 3 }, after: { state: 'ok', code: 'ready', ms: 900 }, note: null, reportQuietly: true } });
    }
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

function Screen({ signedIn = true, nav }: { signedIn?: boolean; nav?: HelpNavigator }) {
  useHelpPlace({ screen: 'editor', route: '/?session=:x', sessionId: 's1', signedIn });
  const help = useHelp();
  if (nav) help.setNavigator(nav);
  return (
    <>
      <p>The editor</p>
      <button type="button" onClick={() => help.open({ source: 'menu' })}>
        Help
      </button>
      <button type="button" data-help-id="chat.undo" disabled>
        Undo
      </button>
    </>
  );
}

function SignedIn() {
  useHelpPlace({ signedIn: true });
  return null;
}

const agentCalls = () => calls.filter((c) => c.url === '/api/help/agent');
const filed = () => calls.filter((c) => c.method === 'POST' && c.url === '/api/help/cases');
const sent = () => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/send'));

function openHelp(props: { signedIn?: boolean; nav?: HelpNavigator } = {}) {
  render(
    <HelpProvider>
      <Screen {...props} />
    </HelpProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Help' }));
}

describe('who the person is to Help', () => {
  it('is asked again on each move to another screen, so the dot on My help follows what was read', async () => {
    let news = 1;
    const base = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('/api/help/status')) {
        calls.push({ method: 'GET', url: String(input), body: null });
        return json({ signedIn: true, role: 'editor', developerName: 'Sam', news });
      }
      return base(input, init);
    }) as typeof fetch;
    const statusCalls = () => calls.filter((c) => c.url.startsWith('/api/help/status')).length;
    function At({ screen: where }: { screen: string }) {
      useHelpPlace({ screen: where, route: '/', sessionId: null, signedIn: true });
      return <p data-testid="news">{useHelp().status?.news ?? 'none'}</p>;
    }
    const { rerender } = render(
      <HelpProvider>
        <At screen="dashboard" />
      </HelpProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('news').textContent).toBe('1'));
    const before = statusCalls();

    // The person opens My help and reads the report (the server then counts none), and comes back
    news = 0;
    rerender(
      <HelpProvider>
        <At screen="my-help" />
      </HelpProvider>,
    );
    await waitFor(() => expect(statusCalls()).toBe(before + 1));
    rerender(
      <HelpProvider>
        <At screen="dashboard" />
      </HelpProvider>,
    );
    await waitFor(() => expect(statusCalls()).toBe(before + 2));
    await waitFor(() => expect(screen.getByTestId('news').textContent).toBe('0'));
  });
});

describe('closing Help keeps the conversation (doing a step means leaving Help)', () => {
  it('opened again from the menu, it carries on: same code, same card, the reply kept, no new look; Start over begins afresh', async () => {
    agentAnswers = [card({ line: 'Start a new website edit first.' }), card({ line: 'Now tap + Page at the top.' })];
    openHelp();
    await screen.findByText('Start a new website edit first.');
    const code = screen.getByTestId('help-sheet-code').textContent;
    fireEvent.change(screen.getByTestId('help-typed'), { target: { value: 'How do I add a page?' } });
    fireEvent.click(screen.getByTestId('help-typed-send'));
    await screen.findByText('Now tap + Page at the top.');
    fireEvent.click(screen.getByTestId('help-close'));
    expect(screen.queryByTestId('help-sheet')).toBeNull();
    // The person does the step, then opens Help again
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    expect(screen.getByTestId('help-card-line').textContent).toBe('Now tap + Page at the top.');
    expect(screen.getByTestId('help-sheet-code').textContent).toBe(code);
    expect(agentCalls()).toHaveLength(2);
    // Asking again carries the whole conversation
    fireEvent.click(screen.getByTestId('help-answer-1'));
    await waitFor(() => expect(agentCalls()).toHaveLength(3));
    expect((agentCalls()[2]!.body as { context: { turns: Array<{ reply: string }> } }).context.turns.map((t) => t.reply)).toEqual(['How do I add a page?', 'It happened again']);
    // Start over: a fresh Help with a new code
    fireEvent.click(await screen.findByTestId('help-start-over'));
    await waitFor(() => expect(screen.getByTestId('help-sheet-code').textContent).not.toBe(code));
    await waitFor(() => expect(agentCalls()).toHaveLength(4));
    expect((agentCalls()[3]!.body as { context: { turns: unknown[] } }).context.turns).toEqual([]);
  });

  it('once the report went, opening Help again starts fresh', async () => {
    openHelp();
    await screen.findByTestId('help-card-line');
    const code = screen.getByTestId('help-sheet-code').textContent;
    fireEvent.click(screen.getByTestId('help-answer-2'));
    await screen.findByTestId('help-sent-line');
    fireEvent.click(screen.getByTestId('help-close'));
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    await waitFor(() => expect(screen.getByTestId('help-sheet-code').textContent).not.toBe(code));
    expect(screen.queryByTestId('help-sent-line')).toBeNull();
  });
});

describe('the Help sheet (DOM)', () => {
  it('opens over the screen, looks at what happened, then shows the agent card with its detail and up to four answers', async () => {
    openHelp();
    expect(screen.getByRole('dialog', { name: 'Halley Help' })).toBeTruthy();
    expect(screen.getByText('The editor')).toBeTruthy();
    expect(screen.getByTestId('help-thinking').textContent).toBe('Looking at what happened…');
    expect((await screen.findByTestId('help-card-line')).textContent).toBe('The preview stopped answering a minute ago.');
    expect(screen.getAllByTestId(/^help-answer-\d$/).map((b) => b.textContent)).toEqual(['Restart my draft', 'It happened again', 'Tell the developer', 'Never mind']);
    // The detail is shown under the line, never folded behind a tap
    expect(screen.getByTestId('help-card-more').textContent).toBe('Your changes are saved in your draft.');
    expect(screen.queryByText('More')).toBeNull();
    expect(screen.getByText('Type a reply instead')).toBeTruthy();
    expect(screen.getByTestId('help-sheet-code').textContent).toMatch(/^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/);
    // What the agent was told: the place, as codes; nothing filed yet
    expect(agentCalls()[0]!.body).toMatchObject({ code: screen.getByTestId('help-sheet-code').textContent, context: { source: 'menu', route: '/?session=:x', sessionId: 's1', summary: null, turns: [], tried: [] } });
    // Where they are, in plain words, so a "how do I" answer starts from there
    expect((agentCalls()[0]!.body as { context: { where: string } }).context.where).toMatch(/^In a draft \(the editor\)/);
    expect(filed()).toHaveLength(0);
  });

  it('Type it instead: the words go to the agent as the person’s reply', async () => {
    agentAnswers = [card(), card({ line: 'Thanks. Is the preview blank or grey?', more: undefined, answers: [{ label: 'Blank', do: { kind: 'next' } }] })];
    openHelp();
    await screen.findByTestId('help-card-line');
    fireEvent.change(screen.getByTestId('help-typed'), { target: { value: 'The page went white' } });
    fireEvent.click(screen.getByTestId('help-typed-send'));
    expect((await screen.findByText('Thanks. Is the preview blank or grey?')).textContent).toBeTruthy();
    expect(agentCalls()[1]!.body).toMatchObject({ context: { turns: [{ line: 'The preview stopped answering a minute ago.', reply: 'The page went white' }] } });
    // A tapped answer is the reply too
    fireEvent.click(screen.getByTestId('help-answer-0'));
    await waitFor(() => expect(agentCalls()).toHaveLength(3));
    expect(agentCalls()[2]!.body).toMatchObject({ context: { turns: [{ reply: 'The page went white' }, { line: 'Thanks. Is the preview blank or grey?', reply: 'Blank' }] } });
  });

  it('a repair answer runs the repair once, shows its one-line result, then asks the agent again', async () => {
    agentAnswers = [card(), card({ line: 'It answers again now.', answers: [{ label: 'Thanks', do: { kind: 'close' } }] })];
    openHelp();
    await screen.findByTestId('help-card-line');
    fireEvent.click(screen.getByTestId('help-answer-0'));
    expect((await screen.findByTestId('help-repair-line')).textContent).toBe('Restart my draft: fixed it.');
    await screen.findByText('It answers again now.');
    const repairs = calls.filter((c) => c.url.includes('/repairs/'));
    expect(repairs).toHaveLength(1);
    expect(repairs[0]!.body).toEqual({ sessionId: 's1' });
    // The case is there before the repair (quietly: not sent by the person)
    expect(filed()).toHaveLength(1);
    expect(filed()[0]!.body).toMatchObject({ source: 'menu', sentByPerson: false, sessionId: 's1' });
    expect(agentCalls()[1]!.body).toMatchObject({ context: { tried: ['restart_workspace: fixed'] } });
    expect(sent()).toHaveLength(0);
  });

  it('Send from an agent card files the case with the replies and says where to find it', async () => {
    const nav = { openMyHelp: vi.fn() };
    openHelp({ nav });
    await screen.findByTestId('help-card-line');
    fireEvent.click(screen.getByTestId('help-answer-2'));
    expect((await screen.findByTestId('help-sent-line')).textContent).toBe("Sent. You'll see it in My help.");
    expect(filed()).toHaveLength(1);
    expect(filed()[0]!.body).toMatchObject({ sentByPerson: true, answers: [{ card: 'ai.1', answer: 'ai_2', label: 'Tell the developer' }], evidence: { frozenCase: { trigger: { kind: 'manual' } } } });
    expect(sent()).toHaveLength(1);
    fireEvent.click(screen.getByTestId('help-open-my-help'));
    expect(nav.openMyHelp).toHaveBeenCalled();
    expect(screen.queryByTestId('help-sheet')).toBeNull();
  });

  it('when the AI is unavailable, a plain "What happened?" form still sends a report', async () => {
    agentAnswers = [{ ok: false, reason: 'no_ai' }];
    openHelp();
    expect((await screen.findByText('What happened?')).tagName).toBe('LABEL');
    fireEvent.change(screen.getByTestId('help-words'), { target: { value: 'Publish did nothing' } });
    fireEvent.click(screen.getByTestId('help-send'));
    await screen.findByTestId('help-sent-line');
    expect(filed()[0]!.body).toMatchObject({ words: 'Publish did nothing', sentByPerson: true });
  });

  it('an answer the voice guide forbids, a failed call and being signed out all show the plain form', async () => {
    agentAnswers = [card({ line: 'Error 502 from the server!' })];
    openHelp();
    await screen.findByTestId('help-fallback');
    cleanup();
    calls = [];
    openHelp({ signedIn: false });
    await screen.findByTestId('help-fallback');
    expect(agentCalls()).toHaveLength(0);
  });

  it("Couldn't reach Halley: the person is told, and Try again sends it", async () => {
    agentAnswers = [{ ok: false, reason: 'ai_failed' }];
    failCases = 1;
    openHelp();
    await screen.findByTestId('help-fallback');
    fireEvent.click(screen.getByTestId('help-send'));
    expect((await screen.findByTestId('help-send-failed')).textContent).toContain("Halley's server didn't answer. Try again.");
    fireEvent.click(screen.getByTestId('help-send-retry'));
    await screen.findByTestId('help-sent-line');
    expect(filed()).toHaveLength(2);
    expect(sent()).toHaveLength(1);
  });

  it('a greyed-out control explains itself beside it, from the help documents, and nothing is filed', async () => {
    render(
      <HelpProvider>
        <Screen />
      </HelpProvider>,
    );
    fireEvent.pointerUp(screen.getByRole('button', { name: 'Undo' }), { clientX: 40, clientY: 40 });
    expect((await screen.findByTestId('help-disabled-line')).textContent).toBe('There is nothing to undo yet. Undo lights up after your first change.');
    expect(screen.getByText('From the help page "The editor screen and chatting with Halley."')).toBeTruthy();
    expect(screen.queryByTestId('help-sheet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('help-disabled-note')).toBeNull();
    expect(filed()).toHaveLength(0);
  });

  it("the chat's Open Help card opens Help with the assistant's summary for the agent", async () => {
    render(
      <HelpProvider>
        <SignedIn />
        <OpenHelpCard summary="Publish failed twice" />
      </HelpProvider>,
    );
    expect(screen.getByTestId('open-help-card').textContent).toContain('Want to tell the developer? Help will collect what happened.');
    fireEvent.click(screen.getByRole('button', { name: 'Get help' }));
    await screen.findByTestId('help-card-line');
    expect(agentCalls()[0]!.body).toMatchObject({ context: { source: 'chat', summary: 'Publish failed twice' } });
  });
});
