// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
            reportOf({ id: 'r2', number: 13, title: 'Bigger text on phones', kind: 'feature' }),
            reportOf({ id: 'r1', number: 12, status: 'closed', statusLabel: 'Closed' }),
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
    expect(row.textContent).toContain('Received');
    expect(screen.getByTestId('report-row-12').textContent).toContain('Closed');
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
  const open = detailOf({
    thread: [{ id: 'm1', authorKind: 'user', person: person('Edith'), kind: 'message', body: 'Which page was it on?', createdAt: '2026-12-01T10:05:00.000Z' }],
  });

  it('shows the thread and sends a message', async () => {
    server = serveApi({
      'GET /api/improvements/reports/r1': { body: { report: open } },
      'POST /api/improvements/reports/r1/messages': (call) => ({
        status: 201,
        body: {
          report: detailOf({
            thread: [
              ...open.thread,
              { id: 'm2', authorKind: 'user', person: person('Linda Park'), kind: 'message', body: (call.body as { body: string }).body, createdAt: '2026-12-01T11:00:00.000Z' },
            ],
          }),
        },
      }),
    });
    const refreshStatus = vi.fn(async () => {});
    withContext(<ReportPage reportId="r1" onBack={() => {}} onOpenSession={() => {}} />, { refreshStatus });

    const thread = await screen.findByTestId('report-thread');
    expect(thread.textContent).toContain('Edith');
    expect(thread.textContent).toContain('Which page was it on?');
    expect(screen.getByTestId('report-status').textContent).toBe('Received');

    const box = screen.getByLabelText('Add a message');
    expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'The Easter page.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    });
    await waitFor(() => expect(screen.getByTestId('report-thread').textContent).toContain('The Easter page.'));
    expect(server.calls.find((c) => c.method === 'POST')!.body).toEqual({ body: 'The Easter page.' });
    expect((screen.getByLabelText('Add a message') as HTMLTextAreaElement).value).toBe('');
    expect(refreshStatus).toHaveBeenCalled();
  });

  it('closes a report after asking, and shows attachments', async () => {
    const attachments = [
      { id: 'a1', kind: 'draft' as const, label: 'Easter page', url: null, ref: 'd1' },
      { id: 'a2', kind: 'screen_capture' as const, label: 'Screen capture', url: '/api/improvements/reports/r1/attachments/a2', ref: null },
    ];
    const closed = detailOf({
      status: 'closed',
      statusLabel: 'Closed',
      sessionId: 'd1',
      attachments,
      thread: [{ id: 'm1', authorKind: 'system', person: null, kind: 'status', body: 'Linda Park closed this report.', createdAt: '2026-12-01T10:00:00.000Z' }],
    });
    server = serveApi({
      'GET /api/improvements/reports/r1': { body: { report: detailOf({ sessionId: 'd1', attachments }) } },
      'POST /api/improvements/reports/r1/close': { body: { report: closed } },
    });
    const onOpenSession = vi.fn();
    withContext(<ReportPage reportId="r1" onBack={() => {}} onOpenSession={onOpenSession} />, {});
    fireEvent.click(await screen.findByRole('button', { name: 'Close this report' }));
    const confirm = screen.getByRole('dialog', { name: 'Close Report 12?' });
    expect(confirm).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Close this report' }).find((b) => confirm.contains(b))!);
    });
    expect((await screen.findByTestId('report-status')).textContent).toBe('Closed');
    expect(screen.getByTestId('report-thread').textContent).toContain('Linda Park closed this report.');
    expect(screen.getByAltText('Screen capture').getAttribute('src')).toBe('/api/improvements/reports/r1/attachments/a2');
    // A closed report offers no "close" any more
    expect(screen.queryByRole('button', { name: 'Close this report' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Draft: Easter page/ }));
    expect(onOpenSession).toHaveBeenCalledWith('d1');
  });

  it('is kind about a report that is not there', async () => {
    server = serveApi({});
    withContext(<ReportPage reportId="nope" onBack={() => {}} onOpenSession={() => {}} />, {});
    expect((await screen.findByRole('alert')).textContent).toContain('This report is not available');
  });
});
