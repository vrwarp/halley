// @vitest-environment happy-dom
/**
 * A case in the DOM: the case page, the developer's brief, and the Help board with its status line,
 * the outbox line and every report with its GitHub issue.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeveloperPanel } from './FeedbackPanels.js';
import { HelpBoard } from './HelpBoard.js';
import { HelpContext } from '../HelpProvider.js';
import { HelpCasePage } from './HelpPages.js';

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];
let routes: Record<string, unknown> = {};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

const CODE = 'HLP-7K2Q-M4XA';
const ISSUE = { number: 42, url: 'https://github.com/vrwarp/halley/issues/42', state: 'open' as const };
const detail = { id: 'c1', code: CODE, moment: 'broken', source: 'error_card', situation: 'publish_failed', summary: "Publishing didn't finish", line: 'Sent to Sam.', issue: ISSUE, outcome: null, person: { email: 'ruth@church.org', name: 'Ruth' }, filedBy: null, onBehalfOf: null, sessionId: 's1', sentByPerson: true, mine: true, ownProblem: true, news: false, createdAt: '2026-12-15T10:00:00Z', updatedAt: '2026-12-15T10:00:00Z', answers: [{ card: 'ai.1', answer: 'typed', label: 'Typed', typed: 'The notice did not go up', at: 1 }], words: null, route: null, device: { events: 0, trigger: null, recorder: null }, server: null, repairs: [], fingerprint: null, deviceStorage: null } as never;
const helpValue = (role: 'editor' | 'admin') => ({ open: () => {}, close: () => {}, isOpen: false, setPlace: () => {}, place: { screen: null, route: null, sessionId: null, signedIn: true }, status: { role, developerName: 'Sam' }, setNavigator: () => {} }) as never;

beforeEach(() => {
  calls = [];
  routes = {};
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const hit = routes[`${method} ${url}`] ?? routes[url];
    if (hit !== undefined) return json(typeof hit === 'function' ? (hit as () => unknown)() : hit);
    return json({ error: 'Not found' }, 404);
  }) as typeof fetch;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the Help board', () => {
  const row = (code: string, summary: string, issue: unknown, over: Record<string, unknown> = {}) => ({ ...(detail as object), id: code, code, summary, issue, line: '', ...over });
  const board = (outbox: unknown[] = []) => ({
    cases: [
      row('HLP-7K2Q-M4XC', 'Picture looks wrong', null, { person: null, onBehalfOf: null }),
      row('HLP-7K2Q-M4XB', 'Change does not save', { number: null, url: null, state: 'pending' }),
      row('HLP-7K2Q-M4XA', "Publishing didn't finish", { number: 119, url: 'https://github.com/vrwarp/halley/issues/119', state: 'open' }),
      row('HLP-7K2Q-M4XD', 'Preview never loads', { number: 7, url: 'https://github.com/vrwarp/halley/issues/7', state: 'closed' }),
    ],
    outbox,
    repo: 'vrwarp/halley',
  });

  it('checks Halley by itself, lists every report newest first with its GitHub issue, and opens a case', async () => {
    routes['/api/help/board'] = board();
    routes['POST /api/help/board/check'] = { sentence: 'Halley is fine right now: the server, the assistant, email and the link to the developer all answered.', lenses: [] };
    const opened: string[] = [];
    render(
      <HelpContext.Provider value={helpValue('editor')}>
        <HelpBoard onOpenCase={(id) => opened.push(id)} />
      </HelpContext.Provider>,
    );
    expect(screen.getByTestId('help-board-status').textContent).toBe('Checking Halley…');
    await waitFor(() => expect(screen.getByTestId('help-board-status').textContent).toMatch(/^Halley is fine right now/));
    expect(calls.filter((c) => c.url === '/api/help/board/check')).toHaveLength(1);
    expect(screen.queryByText('Check now')).toBeNull();
    const rows = await screen.findAllByTestId('help-board-row');
    expect(rows.map((r) => r.querySelector('[data-testid="help-board-issue"]')!.textContent)).toEqual(['Not sent', 'Waiting to reach GitHub', '#119 · Open', '#7 · Closed']);
    expect(rows[0]!.textContent).toContain('Not signed in');
    expect(rows[2]!.textContent).toContain('Ruth');
    expect(rows[2]!.querySelector('a')!.getAttribute('href')).toBe('https://github.com/vrwarp/halley/issues/119');
    // Nothing waiting: no outbox line; an editor has no GitHub buttons
    expect(screen.queryByTestId('help-board-outbox')).toBeNull();
    expect(screen.queryByTestId('help-sync-github')).toBeNull();
    fireEvent.click(screen.getAllByTestId('help-board-open')[2]!);
    expect(opened).toEqual(['HLP-7K2Q-M4XA']);
  });

  it('one line about the outbox when something waits, with Try now for admins only', async () => {
    const waiting = [{ id: 'o1', kind: 'open_issue', caseCode: 'HLP-7K2Q-M4XB', state: 'waiting', attempts: 3, reason: 'Waiting to reach the developer, tried 3 times — GitHub said 401: token expired or not accepted', nextAt: '2026-12-15T11:00:00Z', createdAt: '2026-12-15T10:00:00Z' }];
    routes['/api/help/board'] = board(waiting);
    routes['POST /api/help/board/check'] = { sentence: 'Halley has trouble right now: the link to the developer is not answering properly.', lenses: [] };
    routes['POST /api/help/outbox/o1/retry'] = board();
    const { unmount } = render(
      <HelpContext.Provider value={helpValue('editor')}>
        <HelpBoard onOpenCase={() => {}} />
      </HelpContext.Provider>,
    );
    expect((await screen.findByTestId('help-board-outbox')).textContent).toBe('1 report is waiting to reach GitHub: Waiting to reach the developer, tried 3 times — GitHub said 401: token expired or not accepted');
    expect(screen.queryByTestId('help-outbox-retry')).toBeNull();
    unmount();
    render(
      <HelpContext.Provider value={helpValue('admin')}>
        <HelpBoard onOpenCase={() => {}} />
      </HelpContext.Provider>,
    );
    fireEvent.click(await screen.findByTestId('help-outbox-retry'));
    await waitFor(() => expect(screen.queryByTestId('help-board-outbox')).toBeNull());
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/help/outbox/o1/retry')).toBe(true);
    expect(screen.getByTestId('help-sync-github').textContent).toBe('Check GitHub now');
  });
});

describe('for the developer', () => {
  const devCase = () => ({
    brief: { code: CODE, moment: 'broken', triage: 'Likely cause (likely): server error PUBLISH_FAILED in control-plane · Evidence: evidence.serverLines[0] · Reproduced: not attempted', whatHappened: 'POST /api/sessions/:x/publish → 502.', expected: 'publish.start completes.', steps: ['Opened the editor.'], evidence: [{ text: 'POST … 502', seen: 'live', ref: 'evidence.requests[0]' }], alreadyTried: [], component: 'control-plane', likelyCause: { text: 'server error PUBLISH_FAILED', confidence: 'likely', refs: [], codeArea: 'control-plane/publish-service.ts' }, wouldProve: 'A test', severity: { level: 'high', words: 'Blocks: Publish your changes.' }, sinceLastGood: null, fingerprint: { v: 1, hash: 'abcdef123456' } },
    trace: [{ at: '2026-12-15T10:00:00.000Z', side: 'device', text: 'POST /api/sessions/:x/publish → 502', requestId: 'b-a-1' }, { at: '2026-12-15T10:00:00.010Z', side: 'server', text: 'control-plane error PUBLISH_FAILED publish failed for Ruth', requestId: 'b-a-1' }],
    trail: ['Opened the editor.', 'In their words: the Easter notice'],
    forCodingAgent: 'Halley Help case HLP-7K2Q-M4XA (issue #42). pnpm repro --case HLP-7K2Q-M4XA',
  });

  it('the brief, the stitched trace and copy for a coding agent; no confidence words, no fingerprint', async () => {
    routes[`/api/help/cases/${CODE}/developer`] = devCase();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<DeveloperPanel detail={detail} />);
    expect((await screen.findByTestId('help-brief-triage')).textContent).toContain('Reproduced: not attempted');
    const brief = screen.getByTestId('help-brief').textContent!;
    for (const label of ['What happened', 'Expected', 'Steps', 'Evidence', 'Already tried', 'Suspected component', 'Likely cause', 'What would prove it', 'Severity', 'Since last working']) expect(brief).toContain(label);
    expect(brief).toContain('server error PUBLISH_FAILED · control-plane/publish-service.ts');
    expect(brief).not.toMatch(/\(likely\)\s*·|seen live|abcdef123456|Completeness/);
    expect(screen.getByTestId('help-dev-trace').textContent).toContain('server control-plane error PUBLISH_FAILED');
    fireEvent.click(screen.getByTestId('help-copy-for-agent'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('pnpm repro --case HLP-7K2Q-M4XA')));
  });
});

describe('the case page', () => {
  it('one line for where it is, the GitHub issue for helpers, and how to close it for admins', async () => {
    routes[`/api/help/cases/${CODE}`] = { case: detail };
    render(
      <HelpContext.Provider value={helpValue('admin')}>
        <HelpCasePage caseId={CODE} onBack={() => {}} onOpenSession={() => {}} />
      </HelpContext.Provider>,
    );
    // The page is titled for what it is, also while it loads; the code is in the card, once
    const title = () => screen.getByRole('heading', { level: 1 }).textContent;
    expect(title()).toBe('Help report');
    expect((await screen.findByTestId('help-case-line')).textContent).toBe('Sent to Sam.');
    expect(title()).toBe('Help report');
    expect(screen.getByTestId('help-case-page-code').textContent).toBe(CODE);
    const issue = screen.getByTestId('help-case-issue');
    expect(issue.textContent).toBe('GitHub: #42 · Open. Close the issue on GitHub to close this report.');
    expect(issue.querySelector('a')!.getAttribute('href')).toBe('https://github.com/vrwarp/halley/issues/42');
    expect(screen.queryByText('Conversation')).toBeNull();
    expect(screen.getByTestId('help-case-noted').textContent).toBe('Typed: "The notice did not go up"');
    expect(screen.queryByText(/What they saw in Help|Help them now|Try it while I watch/)).toBeNull();
  });

});
