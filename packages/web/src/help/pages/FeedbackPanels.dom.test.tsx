// @vitest-environment happy-dom
/**
 * A case in the DOM: the person's "Here's what I'll send" with the meter and the "what leaves" note,
 * what was sent on the case page, the developer's brief, and the Help board with its status line,
 * the outbox line and every report with its GitHub issue.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Receipt } from '../sheet/Receipt.js';
import { DeveloperPanel, PersonPanel } from './FeedbackPanels.js';
import { HelpBoard } from './HelpBoard.js';
import { HelpContext } from '../HelpProvider.js';
import { HelpCasePage } from './HelpPages.js';

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];
let routes: Record<string, unknown> = {};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

const CODE = 'HLP-7K2Q-M4XA';
const receipt = (over: Record<string, unknown> = {}) => ({
  code: CODE,
  sentence: 'You were trying to post the Easter notice. When you pressed Publish, it stopped. You tried twice.',
  completeness: {
    kind: 'broken',
    items: [
      { id: 'route', label: 'where it happened', ok: true, required: true, why: null, fill: null },
      { id: 'server_lines', label: 'server logs', ok: false, required: true, why: 'Server logs: will be added when Halley is back', fill: null },
      { id: 'failing_step', label: 'the step that failed', ok: false, required: true, why: 'Help could not tell which step failed', fill: 'goal_grid' },
    ],
    enough: false,
    line: 'What the developer will get: where it happened ✓ server logs ✗ the step that failed ✗',
  },
  outward: { line: 'Going to GitHub: the steps, codes and timings, with no name. Staying in Halley: your words, your name.', title: '[help][broken][publish] Publish does not finish', labels: ['help', 'help:broken'], body: '**Triage:** Likely cause (likely): server error PUBLISH_FAILED', state: 'will_send' },
  attachments: [],
  confirmed: false,
  ...over,
});
const ISSUE = { number: 42, url: 'https://github.com/vrwarp/halley/issues/42', state: 'open' as const };
const detail = { id: 'c1', code: CODE, moment: 'broken', source: 'error_card', situation: 'publish_failed', summary: "Publishing didn't finish", line: 'Sent to Sam.', issue: ISSUE, outcome: null, person: { email: 'ruth@church.org', name: 'Ruth' }, filedBy: null, onBehalfOf: null, sessionId: 's1', sentByPerson: true, mine: true, ownProblem: true, brain: null, news: false, createdAt: '2026-12-15T10:00:00Z', updatedAt: '2026-12-15T10:00:00Z', answers: [], goal: null, subject: null, words: null, lights: null, route: null, device: { events: 0, trigger: null, recorder: null }, server: null, goalState: null, repairs: [], lastCard: null, clarify: null, fingerprint: null, watch: null, deviceStorage: null } as never;
const helpValue = (role: 'editor' | 'admin') => ({ open: () => {}, close: () => {}, isOpen: false, setPlace: () => {}, place: { screen: null, route: null, sessionId: null, signedIn: true }, status: { role, developerName: 'Sam' }, setNavigator: () => {}, walk: () => {}, failed: null }) as never;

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

describe('for the person', () => {
  it('"Here\'s what I\'ll send": the sentence, the meter, one more question to fill a gap, and the exact text that leaves', async () => {
    let r = receipt();
    routes[`POST /api/help/cases/${CODE}/enrich`] = { case: detail };
    render(<Receipt code={CODE} developer="Sam" fallback={['Help has your notes.']} load={async () => r as never} />);
    expect((await screen.findByTestId('help-receipt-sentence')).textContent).toBe('You were trying to post the Easter notice. When you pressed Publish, it stopped. You tried twice. Is that right?');
    const meter = screen.getByTestId('help-meter');
    // Changed by design (fix round 1): the person's words, and a hollow circle for "not yet" (never a cross)
    expect([...meter.querySelectorAll('li[data-ok]')].map((li) => li.textContent)).toEqual(['which screen it was ✓', "what Halley's computer saw ○", 'the step that stopped ○']);
    expect(meter.textContent).toContain('What Sam will get:');
    expect(meter.textContent).toContain('Server logs: will be added when Halley is back');
    // Changed by design (decision 49): the goal is asked before sending, never here
    expect(screen.queryByTestId('help-fill')).toBeNull();
    r = receipt();
    // The "what leaves" note, and the exact text behind it
    expect(screen.getByTestId('help-what-leaves').textContent).toContain('Staying in Halley: your words');
    fireEvent.click(screen.getByTestId('help-what-leaves'));
    expect(screen.getByTestId('help-what-leaves-exact').textContent).toContain('[help][broken][publish] Publish does not finish');
    expect(screen.getByTestId('help-screenshot')).toBeTruthy();
    // Decision 67: voice notes are gone; screenshots stay
    expect(screen.queryByTestId('help-voice-note')).toBeNull();
  });

  it('nothing of the person\'s to read back: no "Is that right?"; a broken case asks the goal when it isn\'t known (fix round 1)', async () => {
    const base = receipt();
    const r = {
      ...base,
      sentence: "I've got what your device noticed in the last few minutes.",
      completeness: { ...base.completeness, items: [...base.completeness.items.filter((i) => i.id !== 'failing_step'), { id: 'goal', label: 'goal', ok: false, required: false, why: 'The goal is not known', fill: 'goal_grid' }] },
    };
    render(<Receipt code={CODE} developer="Sam" fallback={[]} load={async () => r as never} />);
    expect((await screen.findByTestId('help-receipt-sentence')).textContent).toBe("I've got what your device noticed in the last few minutes.");
    // Changed by design (decision 49): asked before sending, not on the receipt
    expect(screen.queryByTestId('help-fill')).toBeNull();
  });

  it('on the case: "What will be sent" before it went, "What was sent" after; no meter and no list of what was kept back', async () => {
    const held = [{ field: 'summary', reason: 'words from inside the church' }];
    routes[`/api/help/cases/${CODE}/receipt`] = receipt({ confirmed: false, outward: { ...receipt().outward, held } });
    const { unmount } = render(<PersonPanel detail={{ ...(detail as object), issue: null } as never} />);
    expect((await screen.findByTestId('help-case-receipt')).textContent).toContain('What will be sent');
    expect(screen.getByTestId('help-case-receipt').textContent).not.toContain('What was sent');
    unmount();
    render(<PersonPanel detail={detail} />);
    expect((await screen.findByTestId('help-case-receipt')).textContent).toContain('What was sent');
    expect(screen.getByTestId('help-case-receipt').textContent).toContain('You were trying to post the Easter notice.');
    expect(screen.getByTestId('help-case-receipt').textContent).not.toMatch(/✓|○|Kept private/);
    // The exact text that went
    fireEvent.click(screen.getByTestId('help-case-what-leaves'));
    expect(screen.getByTestId('help-case-receipt').textContent).toContain('[help][broken][publish] Publish does not finish');
  });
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
    brief: { code: CODE, moment: 'broken', triage: 'Likely cause (likely): server error PUBLISH_FAILED in control-plane · Evidence: evidence.serverLines[0] · Reproduced: not attempted', goal: { text: 'post the Easter notice', confidence: 'confirmed' }, whatHappened: 'POST /api/sessions/:x/publish → 502.', expected: 'publish.start completes.', steps: ['Opened the editor.'], evidence: [{ text: 'POST … 502', seen: 'live', ref: 'evidence.requests[0]' }], alreadyTried: [], component: 'control-plane', likelyCause: { text: 'server error PUBLISH_FAILED', confidence: 'likely', refs: [], codeArea: 'control-plane/publish-service.ts' }, questions: [], personThinks: null, confirmedBy: 'reporter', wouldProve: 'A test', severity: { level: 'high', words: 'Blocks: Publish your changes.' }, sinceLastGood: null, fingerprint: { v: 1, hash: 'abcdef123456' } },
    trace: [{ at: '2026-12-15T10:00:00.000Z', side: 'device', text: 'POST /api/sessions/:x/publish → 502', requestId: 'b-a-1' }, { at: '2026-12-15T10:00:00.010Z', side: 'server', text: 'control-plane error PUBLISH_FAILED publish failed for Ruth', requestId: 'b-a-1' }],
    trail: ['Opened the editor.', 'In their words: the Easter notice'],
    forCodingAgent: 'Halley Help case HLP-7K2Q-M4XA (issue #42). pnpm repro --case HLP-7K2Q-M4XA',
    attachments: [],
  });

  it('the brief, the stitched trace and copy for a coding agent; no confidence words, no fingerprint', async () => {
    routes[`/api/help/cases/${CODE}/developer`] = devCase();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<DeveloperPanel detail={detail} />);
    expect((await screen.findByTestId('help-brief-triage')).textContent).toContain('Reproduced: not attempted');
    const brief = screen.getByTestId('help-brief').textContent!;
    for (const label of ['Goal', 'What happened', 'Expected', 'Steps', 'Evidence', 'Already tried', 'Suspected component', 'Likely cause', 'Questions', 'They think', 'Would prove it', 'Severity', 'Since last good']) expect(brief).toContain(label);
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
    expect((await screen.findByTestId('help-case-line')).textContent).toBe('Sent to Sam.');
    const issue = screen.getByTestId('help-case-issue');
    expect(issue.textContent).toBe('GitHub: #42 · Open. Close the issue on GitHub to close this case.');
    expect(issue.querySelector('a')!.getAttribute('href')).toBe('https://github.com/vrwarp/halley/issues/42');
    expect(screen.queryByText('Conversation')).toBeNull();
    expect(screen.queryByTestId('help-tracker')).toBeNull();
  });

  it("on a helper view the last card's choices are words, not live-looking buttons (fix round 12)", async () => {
    const office = { ...(detail as object), ownProblem: false, mine: false, person: null, onBehalfOf: 'Bea Lindqvist', source: 'email', lastCard: { id: 'watch', at: 1, line: 'Would you try it once more while I watch?', answers: ['Yes, I\'ll try it now', 'Skip'] } };
    routes[`/api/help/cases/${CODE}`] = { case: office };
    render(
      <HelpContext.Provider value={helpValue('editor')}>
        <HelpCasePage caseId={CODE} onBack={() => {}} onOpenSession={() => {}} />
      </HelpContext.Provider>,
    );
    await screen.findByTestId('help-case-page');
    // An editor sees the issue but not how to close it
    expect(screen.getByTestId('help-case-issue').textContent).toBe('GitHub: #42 · Open');
    expect(screen.getByTestId('help-case-last-card-answers').textContent).toBe("Choices: Yes, I'll try it now · Skip");
    expect(screen.getByTestId('help-case-last-card').querySelectorAll('li')).toHaveLength(0);
  });
});
