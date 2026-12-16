// @vitest-environment happy-dom
/**
 * The three renderings of one case file and the boards, in the DOM: the person's "Here's what I'll
 * send" with the meter, one more question and the "what leaves" note; the tracker with the "fixed"
 * message and Try again, "Still happening?" and a question from the developer; Joy's 10-second card,
 * replies in two lengths and one reply for everyone; the developer's brief, the fixed-message
 * approval; Joy's board by stage and the issue health board with the outbox's reasons.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Receipt } from '../sheet/Receipt.js';
import { DeveloperPanel, JoyPanel, PersonPanel } from './FeedbackPanels.js';
import { IssueHealthBoard, JoyBoard } from './HelpBoard.js';

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];
let routes: Record<string, unknown> = {};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

const CODE = 'HLP-7K2Q-M4XA';
const fixed = { text: 'The problem you found on Tuesday (“Publishing didn’t finish”) is fixed. Thank you for spotting it.', thanks: 'Your report helped fix this for 6 people.', draftedBy: 'template', draftedAt: '2026-12-15T10:00:00Z', approvedAt: '2026-12-15T11:00:00Z', approvedBy: 'Sam', tryAgain: { sessionId: 's1', route: '/?session=:x', goalId: 'publish', step: 1 } };
const ask = { id: 'a1', code: CODE, question: 'Did it happen on another draft too?', choices: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }], viaContact: false, state: 'open', answer: null, createdAt: '2026-12-15T10:00:00Z' };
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
  outward: { line: 'Going to GitHub: the steps, codes and timings, under a number, not your name. Staying in Halley: your words, your name.', title: '[help][broken][publish] Publish does not finish', labels: ['help', 'help:broken'], body: '**Triage:** Likely cause (likely): server error PUBLISH_FAILED', state: 'will_send' },
  attachments: [],
  confirmed: false,
  ...over,
});
const detail = { id: 'c1', code: CODE, moment: 'broken', source: 'error_card', situation: 'publish_failed', summary: "Publishing didn't finish", stage: 'told', stageLabel: "You've been told", person: { email: 'ruth@church.org', name: 'Ruth' }, filedBy: null, onBehalfOf: null, sessionId: 's1', sentByPerson: true, mine: true, createdAt: '2026-12-15T10:00:00Z', updatedAt: '2026-12-15T10:00:00Z', answers: [], goal: null, subject: null, words: null, lights: null, route: null, device: { events: 0, trigger: null, recorder: null }, server: null, thread: [] } as never;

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
    // At most one more question: the gap that can be filled
    expect(screen.getByTestId('help-fill').textContent).toContain('One more thing: what were you hoping to do?');
    r = receipt({ completeness: { ...receipt().completeness, items: receipt().completeness.items.map((i) => (i.id === 'failing_step' ? { ...i, ok: true, why: null, fill: null } : i)) } });
    fireEvent.click(screen.getByTestId('help-fill-publish'));
    await waitFor(() => expect(screen.queryByTestId('help-fill')).toBeNull());
    const enrich = calls.find((c) => c.url.endsWith('/enrich'))!.body as { goal: { words: string; confirmed: boolean } };
    expect(enrich.goal).toEqual({ words: 'Publish your changes', confirmed: true });
    // The "what leaves" note, and the exact text behind it
    expect(screen.getByTestId('help-what-leaves').textContent).toContain('Staying in Halley: your words');
    fireEvent.click(screen.getByTestId('help-what-leaves'));
    expect(screen.getByTestId('help-what-leaves-exact').textContent).toContain('[help][broken][publish] Publish does not finish');
    expect(screen.getByTestId('help-screenshot')).toBeTruthy();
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
    expect(screen.getByTestId('help-fill').textContent).toContain('One more thing: what were you hoping to do?');
  });

  it('fix round 3 (theme J): a stuck note\'s receipt says what stays in Halley, never "What Sam will get"', async () => {
    const r = receipt({ outward: { line: 'Nothing goes to GitHub: this stays in Halley.', title: null, labels: [], body: null, state: 'not_sent' } });
    render(<Receipt code={CODE} developer="Sam" fallback={[]} load={async () => r as never} />);
    expect((await screen.findByTestId('help-meter-title')).textContent).toBe('What stays in Halley for the office:');
    expect(screen.getByTestId('help-receipt').textContent).not.toContain('What Sam will get');
  });

  it('fix round 3 (theme H): a goal Help is fairly sure of is one tap ("Right? Yes / No, something else"); the list only after No', async () => {
    const base = receipt();
    const r = { ...base, likelyGoal: { id: 'publish', title: 'Publish your changes' } };
    routes[`POST /api/help/cases/${CODE}/enrich`] = { case: detail };
    render(<Receipt code={CODE} developer="Sam" fallback={[]} load={async () => r as never} />);
    expect((await screen.findByTestId('help-fill-likely')).textContent).toContain('You were trying to publish your changes. Right?');
    expect(screen.queryByTestId('help-fill')).toBeNull();
    fireEvent.click(screen.getByTestId('help-fill-likely-no'));
    expect(screen.getByTestId('help-fill').textContent).toContain('One more thing: what were you hoping to do?');
    cleanup();
    render(<Receipt code={CODE} developer="Sam" fallback={[]} load={async () => r as never} />);
    fireEvent.click(await screen.findByTestId('help-fill-likely-yes'));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/enrich'))).toBe(true));
    expect((calls.find((c) => c.url.endsWith('/enrich'))!.body as { goal: unknown }).goal).toEqual({ words: 'Publish your changes', confirmed: true });
  });

  it('the tracker: the "fixed" message with Try again and the thank-you trail; the developer\'s question as one tap', async () => {
    routes[`/api/help/cases/${CODE}/tracker`] = () => ({ stage: 'told', stageLabel: "You've been told", line: "Fixed, and you've been told. Thank you.", outcome: null, outcomeLabel: null, fixed, stillHappening: true, ask: calls.some((c) => c.url.includes('/answer')) ? null : ask, easierWay: null, people: 6 });
    routes[`/api/help/cases/${CODE}/receipt`] = receipt({ outward: { ...receipt().outward, state: 'sent' } });
    routes['POST /api/help/asks/a1/answer'] = { ask: { ...ask, state: 'answered', answer: 'Yes' } };
    routes[`POST /api/help/cases/${CODE}/still`] = { stage: 'told', stageLabel: '', line: '', outcome: null, outcomeLabel: null, fixed, stillHappening: false, ask: null, easierWay: null, people: 6 };
    const opened: string[] = [];
    render(<PersonPanel detail={detail} onOpenSession={(id) => opened.push(id)} onChanged={() => {}} />);
    expect((await screen.findByTestId('help-tracker-line')).textContent).toBe("Fixed, and you've been told. Thank you.");
    expect(screen.getByTestId('help-fixed-message').textContent).toContain('Fixed, try again');
    expect(screen.getByTestId('help-thanks').textContent).toBe('Your report helped fix this for 6 people.');
    fireEvent.click(screen.getByTestId('help-try-again'));
    expect(opened).toEqual(['s1']);
    expect(screen.getByTestId('help-ask').textContent).toContain('Did it happen on another draft too?');
    fireEvent.click(screen.getByTestId('help-ask-yes'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/help/asks/a1/answer')).toBe(true));
    fireEvent.click(screen.getByTestId('help-still-yes'));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/still'))?.body).toEqual({ still: true }));
    expect((await screen.findByTestId('help-case-receipt')).textContent).toContain('You were trying to post the Easter notice.');
  });
});

describe('for Joy', () => {
  it('the 10-second card, steps as sentences, replies in two lengths, and one reply for everyone with the names', async () => {
    routes[`/api/help/cases/${CODE}/card`] = {
      caseId: 'c1',
      code: CODE,
      tenSeconds: "Ruth couldn't post the announcement. Tried: restart preview (worked). Sent to Sam. Workaround given: post now and add the picture later.",
      who: 'Ruth',
      steps: ['Opened the editor.', 'Pressed Publish.', 'It failed.'],
      tried: ['restart preview (worked)'],
      workaround: 'post now and add the picture later',
      stage: 'sent',
      stageLabel: 'Sent to the developer',
      outcome: null,
      replies: { text: 'Hi Ruth, thanks for telling me. Sam has it.', email: 'Hi Ruth,\n\nThank you for letting us know about this.' },
      same: [{ caseId: 'c2', code: 'HLP-7K2Q-M4XB', who: 'Tom' }],
      issue: { id: 'i1', people: 2, times: 2 },
      ask: null,
      fixed: null,
      askedPerson: true,
      createdAt: '2026-12-15T10:00:00Z',
      updatedAt: '2026-12-15T10:00:00Z',
    };
    routes['POST /api/help/board/reply'] = { replied: 2 };
    render(<JoyPanel detail={detail} onChanged={() => {}} />);
    expect((await screen.findByTestId('help-joy-ten-seconds')).textContent).toMatch(/^Ruth couldn't post the announcement\. Tried: /);
    expect([...screen.getByTestId('help-joy-steps').querySelectorAll('li')].map((l) => l.textContent)).toEqual(['Opened the editor.', 'Pressed Publish.', 'It failed.']);
    expect(screen.getByTestId('help-joy-reply-text').textContent).toBe('Hi Ruth, thanks for telling me. Sam has it.');
    expect(screen.getByTestId('help-joy-reply-email').textContent).toContain('Thank you for letting us know');
    // Sent already: no "Send to the developer"
    expect(screen.queryByTestId('help-joy-send')).toBeNull();
    fireEvent.change(screen.getByLabelText(/Reply in Halley/), { target: { value: 'It is being looked at.' } });
    expect(screen.getByTestId('help-joy-reply-everyone').textContent).toBe('One reply for everyone (Ruth, Tom)');
    fireEvent.click(screen.getByTestId('help-joy-reply-everyone'));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/help/board/reply')?.body).toEqual({ caseIds: ['c1', 'c2'], body: 'It is being looked at.' }));
  });

  it('fix round 3: a /help report from someone not signed in offers no "Reply to Someone"; it says what to ask for if they ring', async () => {
    routes[`/api/help/cases/${CODE}/card`] = {
      caseId: 'c1', code: CODE, tenSeconds: 'Someone had trouble.', who: 'Someone (not signed in)', steps: [], tried: [], workaround: null, stage: 'received', stageLabel: 'Received', outcome: null,
      replies: { text: '', email: '' }, same: [], issue: null, ask: null, fixed: null, askedPerson: false, createdAt: '2026-12-15T10:00:00Z', updatedAt: '2026-12-15T10:00:00Z',
    };
    render(<JoyPanel detail={detail} onChanged={() => {}} />);
    expect((await screen.findByTestId('help-joy-no-reply')).textContent).toBe(`No one to reply to in Halley: they weren't signed in. If they ring, ask for code ${CODE}.`);
    expect(screen.queryByText(/Reply to Someone/)).toBeNull();
  });

  it('the board: stages oldest first, Check now in one sentence', async () => {
    const card = (code: string, stage: string, ten: string) => ({ caseId: code, code, tenSeconds: ten, who: 'X', steps: [], tried: [], workaround: null, stage, stageLabel: stage, outcome: stage === 'received' ? 'sorted' : null, replies: { text: '', email: '' }, same: [], issue: null, ask: null, fixed: null, askedPerson: false, createdAt: '2026-12-15T10:00:00Z', updatedAt: '2026-12-15T10:00:00Z' });
    routes['/api/help/board'] = { cards: [card('HLP-7K2Q-M4XA', 'sent', 'First sent'), card('HLP-7K2Q-M4XB', 'sent', 'Second sent'), card('HLP-7K2Q-M4XC', 'received', 'A stuck one')]};
    routes['POST /api/help/board/check'] = { sentence: 'Halley is fine right now: the server, the assistant, email and the link to the developer all answered.', others: '2 people had trouble in the last hour.', lenses: [] };
    routes['/api/help/board/people'] = { people: [{ email: 'ruth@church.org', name: 'Ruth' }] };
    const opened: string[] = [];
    render(<JoyBoard onOpenCase={(id) => opened.push(id)} />);
    await screen.findAllByTestId('help-board-card');
    const sent = document.querySelector('[data-stage="sent"]')!;
    expect([...sent.querySelectorAll('[data-testid="help-board-card"]')].map((b) => b.textContent)).toEqual([expect.stringContaining('First sent'), expect.stringContaining('Second sent')]);
    expect(document.querySelector('[data-stage="received"]')!.textContent).toContain('Sorted, not sent');
    // Decision 57 (descoped): no "Known problems right now" list
    expect(screen.queryByTestId('help-known-now')).toBeNull();
    fireEvent.click(screen.getByTestId('help-check-now-button'));
    expect((await screen.findByTestId('help-check-sentence')).textContent).toMatch(/^Halley is fine right now/);
    expect(screen.getByTestId('help-check-now').textContent).toContain('2 people had trouble in the last hour.');
  });
});

describe('for the developer', () => {
const devCase = (issue: Record<string, unknown> = {}) => ({
    brief: { code: CODE, moment: 'broken', triage: 'Likely cause (likely): server error PUBLISH_FAILED in control-plane · Evidence: evidence.serverLines[0] · Reproduced: not attempted', goal: { text: 'post the Easter notice', confidence: 'confirmed' }, whatHappened: 'POST /api/sessions/:x/publish → 502.', expected: 'publish.start completes.', steps: ['Opened the editor.'], evidence: [{ text: 'POST … 502', seen: 'live', ref: 'evidence.requests[0]' }], alreadyTried: [], component: 'control-plane', likelyCause: { text: 'server error PUBLISH_FAILED', confidence: 'likely', refs: [], codeArea: 'control-plane/publish-service.ts' }, questions: [], personThinks: null, confirmedBy: 'reporter', wouldProve: 'A test', severity: { level: 'high', words: 'Blocks: Publish your changes. Workaround given: no.' }, sinceLastGood: null, summary: null, writtenAfterRecovery: false, fingerprint: { v: 1, hash: 'abcdef123456' } },
    completeness: receipt().completeness,
    trace: [{ at: '2026-12-15T10:00:00.000Z', side: 'device', text: 'POST /api/sessions/:x/publish → 502', requestId: 'b-a-1' }, { at: '2026-12-15T10:00:00.010Z', side: 'server', text: 'control-plane error PUBLISH_FAILED publish failed for Ruth', requestId: 'b-a-1' }],
    trail: ['Opened the editor.', 'In their words: the Easter notice'],
    issue: { id: 'i1', number: 42, url: 'https://github.com/vrwarp/halley/issues/42', title: '[help][broken][publish] Publish does not finish', state: 'open', closedReason: null, fingerprint: 'abcdef123456', fingerprintV: 1, rootKey: null, labels: [], people: 1, times: 1, firstAt: null, lastAt: null, stage: 'fixed_live', hypothesis: null, stillHappening: true, prNumber: 7, fixCommit: 'abc', fixLiveAt: '2026-12-15T10:00:00Z', confirmedFixed: null, fixedMessage: { ...fixed, approvedAt: null, approvedBy: null }, useful: null, cases: [{ id: 'c1', code: CODE }], ...issue },
    outward: receipt().outward,
    asks: [ask],
    forCodingAgent: 'Halley Help case HLP-7K2Q-M4XA (issue #42). pnpm repro --case HLP-7K2Q-M4XA',
    attachments: [],
  });

  it('the brief in its fixed shape, the GitHub number (here only), approving the "fixed" message, copy for a coding agent', async () => {
    routes[`/api/help/cases/${CODE}/developer`] = devCase();
    routes['POST /api/help/issues/i1/fixed-message/approve'] = { fixedMessage: fixed };
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<DeveloperPanel detail={detail} onChanged={() => {}} />);
    expect((await screen.findByTestId('help-brief-triage')).textContent).toContain('Reproduced: not attempted');
    const brief = screen.getByTestId('help-brief').textContent!;
    for (const label of ['Goal', 'What happened', 'Expected', 'Steps', 'Evidence', 'Already tried', 'Suspected component', 'Likely cause', 'Questions', 'They think', 'Brief', 'Would prove it', 'Severity', 'Since last good']) expect(brief).toContain(label);
    expect(brief).toContain('seen live');
    expect(screen.getByTestId('help-dev-issue-number').textContent).toBe('#42');
    expect(screen.getByTestId('help-dev-trace').textContent).toContain('server control-plane error PUBLISH_FAILED');
    // Changed by design (decision 23): with no replay check, Approve and send waits; the one-tap
    // "Can't be replayed, send anyway" sends and says so
    expect((screen.getByTestId('help-approve-fixed') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('help-approve-waits').textContent).toContain('failed before ✓ · passes after ✓');
    fireEvent.click(screen.getByTestId('help-send-anyway'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/help/issues/i1/fixed-message/approve' && (c.body as { anyway?: boolean })?.anyway === true)).toBe(true));
    fireEvent.click(screen.getByTestId('help-copy-for-agent'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('pnpm repro --case HLP-7K2Q-M4XA')));
  });

  it('Approve and send is one tap once the replay check reads "failed before ✓ · passes after ✓" (decision 23)', async () => {
    // Changed by design (fix round 3): proof needs the pass on a build with the fix (onFix)
    routes[`/api/help/cases/${CODE}/developer`] = devCase({ replayCheck: { state: 'passes', at: '2026-12-15T11:00:00Z', commit: 'fix1234', by: 'GitHub (dev)', failedBefore: { commit: 'old1234', at: '2026-12-15T10:30:00Z' }, inFront: false, onFix: true, reported: 'old1234' } });
    routes['POST /api/help/issues/i1/fixed-message/approve'] = { fixedMessage: fixed };
    render(<DeveloperPanel detail={detail} onChanged={() => {}} />);
    await screen.findByTestId('help-approve-fixed');
    expect(screen.getByTestId('help-dev-replay-check').textContent).toContain('failed before ✓');
    expect((screen.getByTestId('help-approve-fixed') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId('help-send-anyway')).toBeNull();
    expect(screen.queryByTestId('help-approve-waits')).toBeNull();
    fireEvent.click(screen.getByTestId('help-approve-fixed'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/help/issues/i1/fixed-message/approve' && !(c.body as { anyway?: boolean } | null)?.anyway)).toBe(true));
  });

  it('fix round 3 (theme G): a check that proves nothing says why, in red, and Approve and send stays off', async () => {
    routes[`/api/help/cases/${CODE}/developer`] = devCase({ replayCheck: { state: 'passes', at: '2026-12-15T11:00:00Z', commit: 'a1b2c3d4e5f6', by: 'GitHub (dev)', failedBefore: { commit: 'recorded', at: '2026-12-15T10:30:00Z' }, inFront: true, onFix: false, reported: 'a1b2c3d4e5f6' } });
    render(<DeveloperPanel detail={detail} onChanged={() => {}} />);
    await screen.findByTestId('help-approve-fixed');
    const line = screen.getByTestId('help-dev-replay-check').textContent!;
    expect(line).toContain("simulated: the recorded failure was replayed; the reported build wasn't run");
    expect(line).toContain("Not proof: it came from in front of Halley, so this can't show a code fix.");
    expect((screen.getByTestId('help-approve-fixed') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('help-send-anyway')).toBeTruthy();
  });

  it('decision 43: in front of Halley, one plain message for the people, with no replay check', async () => {
    routes[`/api/help/cases/${CODE}/developer`] = devCase({ hypothesis: { text: 'GET /api/auth/me answered 502 with no server line for its request id: the answer came from in front of Halley (a proxy or gateway)', confidence: 'possible' }, fixedMessage: null, state: 'open' });
    routes['POST /api/help/issues/i1/answering-again'] = { told: true };
    render(<DeveloperPanel detail={detail} onChanged={() => {}} />);
    const button = await screen.findByTestId('help-answering-again');
    expect(button.textContent).toBe('Tell them: “Halley is answering again; please try once more.”');
    fireEvent.click(button);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/help/issues/i1/answering-again')).toBe(true));
  });

  it('the issue health board: open issues, people, still happening, and why the outbox waits', async () => {
    routes['/api/help/health-board'] = {
      issues: [{ id: 'i1', number: 42, url: null, title: '[help][broken][publish] Publish does not finish (x3)', state: 'open', closedReason: null, fingerprint: 'abcdef123456', fingerprintV: 1, rootKey: null, labels: [], people: 2, times: 3, firstAt: null, lastAt: '2026-12-15T10:00:00Z', stage: 'sent', hypothesis: { text: 'server error PUBLISH_FAILED', confidence: 'near_certain' }, stillHappening: true, prNumber: null, fixCommit: null, fixLiveAt: null, confirmedFixed: null, fixedMessage: null, useful: null, cases: [] }],
      outbox: [{ id: 'o1', kind: 'open_issue', caseCode: CODE, state: 'waiting', attempts: 3, reason: 'Waiting to reach the developer, tried 3 times — GitHub said 401: token expired or not accepted', nextAt: '2026-12-15T11:00:00Z', createdAt: '2026-12-15T10:00:00Z' }],
      repo: 'vrwarp/halley',
      usage: { bytes: 50 * 1024 * 1024, capBytes: 2048 * 1024 * 1024, cases: 4, logsBytes: 40 * 1024 * 1024, replaysBytes: 0, logs: [{ component: 'control-plane', files: 3, bytes: 30 * 1024 * 1024 }, { component: 'runner', files: 1, bytes: 2048 }] },
      retention: { deviceMinutes: 10, deviceMb: 5, frozenCaseDays: 7, logDays: 14, logMb: 200, caseDays: 90, caseDaysAfterClose: 30, replayDays: 90, helpCapMb: 2048 },
      briefExamples: { up: 1, down: 0 },
    };
    render(<IssueHealthBoard />);
    expect((await screen.findByTestId('help-issues-table')).textContent).toContain('#42');
    expect(screen.getByTestId('help-issues-table').textContent).toContain('2 · 3×');
    expect(screen.getByTestId('help-outbox-item').textContent).toContain('GitHub said 401: token expired or not accepted');
    expect(screen.getByTestId('help-retention').textContent).toContain('Help uses 50 MB of 2048 MB');
    // Per part of Halley (fix round 1 leftover)
    expect(screen.getByTestId('help-log-files').textContent).toBe('Log files: control-plane 3 files (30 MB), runner 1 file (2 KB).');
    expect(screen.getByTestId('help-sync-github')).toBeTruthy();
    expect(screen.queryByTestId('help-dev-sections-readonly')).toBeNull();
  });

  it('decision 33: an editor sees the same sections, read only (only admins change them)', async () => {
    routes['/api/help/health-board'] = {
      issues: [],
      outbox: [{ id: 'o1', kind: 'open_issue', caseCode: CODE, state: 'waiting', attempts: 3, reason: 'Waiting to reach the developer', nextAt: null, createdAt: '2026-12-15T10:00:00Z' }],
      repo: 'vrwarp/halley',
      usage: { bytes: 1024, capBytes: 2048 * 1024 * 1024, cases: 1, logsBytes: 1024, replaysBytes: 0 },
      retention: { deviceMinutes: 10, deviceMb: 5, frozenCaseDays: 7, logDays: 14, logMb: 200, caseDays: 90, caseDaysAfterClose: 30, replayDays: 90, helpCapMb: 2048 },
      briefExamples: { up: 0, down: 0 },
    };
    render(<IssueHealthBoard canChange={false} />);
    expect((await screen.findByTestId('help-outbox-item')).textContent).toContain('Waiting to reach the developer');
    expect(screen.queryByTestId('help-sync-github')).toBeNull();
    expect(screen.queryByTestId('help-outbox-retry')).toBeNull();
    expect(screen.getByTestId('help-dev-sections-readonly').textContent).toBe('Only admins can change these.');
    // Fix round 3: for editors the numbers are plain text, not boxes that look editable
    expect(screen.getByTestId('help-health-board').querySelectorAll('input[type="number"]').length).toBe(0);
    expect(screen.getByTestId('help-retention-logDays').textContent).toBe('Logs: days: 14');
    // Changed by design (fix round 3): read only means plain text for editors, not a read-only box
    expect(screen.getByTestId('help-retention').querySelector('input')).toBeNull();
  });
});
