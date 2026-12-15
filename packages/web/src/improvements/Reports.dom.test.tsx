// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImprovementsTestProvider, type ImprovementsValue } from './ImprovementsContext.js';
import { ReportPage } from './ReportPage.js';
import { ReportsPage } from './ReportsPage.js';
import { detailOf, person, reportOf, serveApi, statusOf } from './test-helpers.js';

let server: ReturnType<typeof serveApi>;
afterEach(() => {
  cleanup();
  server.restore();
});

const flush = () => act(async () => {});

function withContext(ui: React.ReactNode, value: Partial<ImprovementsValue>) {
  return render(<ImprovementsTestProvider value={{ status: statusOf(), ...value }}>{ui}</ImprovementsTestProvider>);
}

describe('my reports', () => {
  beforeEach(() => {
    server = serveApi({
      'GET /api/improvements/reports': {
        body: {
          reports: [
            reportOf({ id: 'r2', number: 13, title: 'Bigger text on phones', kind: 'feature', status: 'question', waitingForAnswer: true }),
            reportOf({ id: 'r1', number: 12, status: 'live' }),
          ],
        },
      },
    });
  });

  it('lists the reports with plain status words and opens one', async () => {
    const openReport = vi.fn();
    withContext(<ReportsPage onBack={() => {}} />, { openReport });
    expect(screen.getByRole('status').textContent).toContain('Loading');
    const row = await screen.findByTestId('report-row-13');
    expect(row.textContent).toContain('Report 13 · Idea');
    expect(row.textContent).toContain('We have a question for you');
    expect(row.textContent).toContain('Please answer');
    expect(screen.getByTestId('report-row-12').textContent).toContain('Ready to try on the improved version');
    fireEvent.click(row);
    expect(openReport).toHaveBeenCalledWith('r2');
  });

  it('contributors have no "All reports"; editors can switch to it', async () => {
    withContext(<ReportsPage onBack={() => {}} />, {});
    await screen.findByTestId('report-row-12');
    expect(screen.queryByRole('tab', { name: 'All reports' })).toBeNull();
    cleanup();

    withContext(<ReportsPage onBack={() => {}} />, { status: statusOf({ role: 'editor' }) });
    await screen.findByTestId('report-row-12');
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'All reports' }));
    });
    await flush();
    expect(server.calls.some((c) => c.path === '/api/improvements/reports')).toBe(true);
    expect(screen.getByRole('heading', { name: 'All reports' })).toBeTruthy();
  });

  it('has an empty state and an error state with a way to try again', async () => {
    server.set('GET /api/improvements/reports', { body: { reports: [] } });
    withContext(<ReportsPage onBack={() => {}} />, {});
    expect(await screen.findByText('You have not reported anything yet.')).toBeTruthy();
    cleanup();

    server.set('GET /api/improvements/reports', { status: 500, body: { error: 'Halley is busy.' } });
    withContext(<ReportsPage onBack={() => {}} />, {});
    expect((await screen.findByRole('alert')).textContent).toContain('Halley is busy.');
    server.set('GET /api/improvements/reports', { body: { reports: [reportOf()] } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(await screen.findByTestId('report-row-12')).toBeTruthy();
  });
});

describe('report page', () => {
  const question = detailOf({
    status: 'question',
    waitingForAnswer: true,
    triageOutcome: 'cannot_reproduce',
    thread: [
      { id: 'm1', authorKind: 'system', person: null, kind: 'status', body: 'Report received.', audience: 'all', createdAt: '2026-12-01T10:00:00.000Z' },
      { id: 'm2', authorKind: 'developer', person: null, kind: 'question', body: 'Which page was it on?', audience: 'all', createdAt: '2026-12-01T10:05:00.000Z' },
    ],
  });

  it('shows the thread and sends the answer to an open question', async () => {
    server = serveApi({
      'GET /api/improvements/reports/r1': { body: { report: question } },
      'POST /api/improvements/reports/r1/messages': (call) => ({
        status: 201,
        body: {
          report: detailOf({
            status: 'queued',
            thread: [
              ...question.thread,
              { id: 'm3', authorKind: 'user', person: person('Linda Park'), kind: 'answer', body: (call.body as { body: string }).body, audience: 'all', createdAt: '2026-12-01T11:00:00.000Z' },
            ],
          }),
        },
      }),
    });
    const refreshStatus = vi.fn(async () => {});
    withContext(<ReportPage reportId="r1" onBack={() => {}} onOpenSession={() => {}} />, { refreshStatus });

    const thread = await screen.findByTestId('report-thread');
    expect(thread.textContent).toContain('Halley’s developer (AI)');
    expect(thread.textContent).toContain('Which page was it on?');
    expect(screen.getByTestId('report-status').textContent).toBe('We have a question for you');
    // What looking into it found, in plain words
    expect(screen.getByText(/We could not make this happen ourselves/)).toBeTruthy();

    const box = screen.getByLabelText('Your answer');
    expect((screen.getByRole('button', { name: 'Send answer' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'The Easter page.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    });
    await waitFor(() => expect(screen.getByTestId('report-thread').textContent).toContain('The Easter page.'));
    expect(server.calls.find((c) => c.method === 'POST')!.body).toEqual({ body: 'The Easter page.' });
    expect(screen.getByTestId('report-status').textContent).toBe('Waiting its turn');
    // The question is answered: the box is for ordinary messages again, and it was emptied
    expect((screen.getByLabelText('Add a message') as HTMLTextAreaElement).value).toBe('');
    expect(refreshStatus).toHaveBeenCalled();
  });

  it('asks "Is your problem fixed?" when the change can be tried, and sends "Not quite" with a note', async () => {
    const live = detailOf({
      status: 'live',
      change: { id: 'c1', state: 'live', summary: 'Photos now appear as soon as they are added', enabled: true, prUrl: null },
    });
    server = serveApi({
      'GET /api/improvements/reports/r1': { body: { report: live } },
      'POST /api/improvements/reports/r1/feedback': { body: { report: { ...live, feedback: 'not_quite', status: 'reworking' } } },
    });
    withContext(<ReportPage reportId="r1" onBack={() => {}} onOpenSession={() => {}} />, {});
    expect(await screen.findByRole('heading', { name: 'Is your problem fixed?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Yes' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Not quite' }));
    fireEvent.change(screen.getByLabelText('What is still not right?'), { target: { value: 'Still grey on my phone.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    expect(server.calls.find((c) => c.path.endsWith('/feedback'))!.body).toEqual({ fixed: false, note: 'Still grey on my phone.' });
    expect((await screen.findByTestId('feedback-given')).textContent).toContain('not quite right yet');
    expect(screen.getByTestId('report-status').textContent).toBe('Being reworked');
  });

  it('closes a report after asking, shows attachments, and offers the site assistant for a website matter', async () => {
    const report = detailOf({
      status: 'closed',
      triageOutcome: 'site_content',
      sessionId: 'd1',
      attachments: [
        { id: 'a1', kind: 'draft', label: 'Easter page', url: null, ref: 'd1' },
        { id: 'a2', kind: 'screen_capture', label: 'Screen capture', url: '/api/improvements/reports/r1/attachments/a2', ref: null },
      ],
      siteAgentSuggestion: { sessionId: 'd1', message: 'Please make the Easter photo show.' },
    });
    const open = detailOf({ status: 'filed' });
    server = serveApi({
      'GET /api/improvements/reports/r1': { body: { report: open } },
      'POST /api/improvements/reports/r1/close': { body: { report } },
    });
    const onOpenSession = vi.fn();
    withContext(<ReportPage reportId="r1" onBack={() => {}} onOpenSession={onOpenSession} />, {});
    fireEvent.click(await screen.findByRole('button', { name: 'Close this report' }));
    const confirm = screen.getByRole('dialog', { name: 'Close Report 12?' });
    expect(confirm).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Close this report' }).find((b) => confirm.contains(b))!);
    });
    expect((await screen.findByTestId('report-status')).textContent).toBe('A matter for the website itself');
    expect(screen.getByAltText('Screen capture').getAttribute('src')).toBe('/api/improvements/reports/r1/attachments/a2');
    expect(screen.getByRole('button', { name: /Draft: Easter page/ })).toBeTruthy();
    // A closed report offers no "close" any more
    expect(screen.queryByRole('button', { name: 'Close this report' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Ask the site assistant' }));
    expect(onOpenSession).toHaveBeenCalledWith('d1');
    expect(window.localStorage.getItem('halley:prompt-draft:d1')).toBe('Please make the Easter photo show.');
    window.localStorage.clear();
  });

  it('editors see what went wrong after the developer gave up, and can try the report again', async () => {
    const cause = 'Error: Model "opencode-go/glm-5.3" is not in the model catalog.';
    const stuck = detailOf({ status: 'needs_maintainer', spendUsd: 0, lastProblem: { at: '2026-12-14T21:02:00.000Z', detail: cause }, canRetry: true });
    server = serveApi({
      'GET /api/improvements/reports/r1': { body: { report: stuck } },
      'POST /api/improvements/reports/r1/retry': { body: { report: detailOf({ status: 'triage', spendUsd: 0, lastProblem: stuck.lastProblem, canRetry: false }) } },
    });
    withContext(<ReportPage reportId="r1" onBack={() => {}} onOpenSession={() => {}} />, { status: statusOf({ role: 'admin' }) });
    const box = await screen.findByTestId('report-problem');
    expect(box.textContent).toContain('For editors: what went wrong');
    expect(box.textContent).toContain(cause);
    await act(async () => {
      fireEvent.click(within(box).getByRole('button', { name: 'Try again' }));
    });
    expect(server.calls.find((c) => c.method === 'POST')!.path).toBe('/api/improvements/reports/r1/retry');
    // Started over: the cause stays readable, the button is gone
    expect(within(screen.getByTestId('report-problem')).queryByRole('button', { name: 'Try again' })).toBeNull();

    // The person who reported it never sees the technical part (the server leaves it out for them)
    cleanup();
    server.restore();
    server = serveApi({ 'GET /api/improvements/reports/r1': { body: { report: detailOf({ status: 'needs_maintainer', mine: true }) } } });
    withContext(<ReportPage reportId="r1" onBack={() => {}} onOpenSession={() => {}} />, {});
    await screen.findByTestId('report-status');
    expect(screen.queryByTestId('report-problem')).toBeNull();
  });

  it('is kind about a report that is not there', async () => {
    server = serveApi({});
    withContext(<ReportPage reportId="nope" onBack={() => {}} onOpenSession={() => {}} />, {});
    expect((await screen.findByRole('alert')).textContent).toContain('This report is not available');
  });
});
