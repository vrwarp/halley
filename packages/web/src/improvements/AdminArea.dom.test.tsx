// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAppRoute } from '../lib/app-route.js';
import { ImprovementScreens } from './ImprovementScreens.js';
import { ImprovementsTestProvider, type ImprovementsValue } from './ImprovementsContext.js';
import { person, reportOf, serveApi, statusOf } from './test-helpers.js';

let server: ReturnType<typeof serveApi>;
afterEach(() => {
  cleanup();
  server?.restore();
});

const routes = {
  'GET /api/improvements/reports': {
    body: { reports: [reportOf(), reportOf({ id: 'r2', number: 13, kind: 'feature' as const, title: 'Bigger text', status: 'closed' as const, statusLabel: 'Closed' })] },
  },
  'GET /api/improvements/audit': {
    body: { rows: [{ id: 'a1', at: '2026-12-03T10:00:00.000Z', actor: person('Sam Lee'), action: 'report.close', summary: 'Sam Lee closed Report 12.', reportNumber: 12 }] },
  },
};

function show(href: string, value: Partial<ImprovementsValue>) {
  const openImprovementsAdmin = vi.fn();
  render(
    <ImprovementsTestProvider value={{ openImprovementsAdmin, ...value }}>
      <ImprovementScreens route={parseAppRoute(href)} fallback={<p>The dashboard</p>} onBack={() => {}} onOpenSession={() => {}} />
    </ImprovementsTestProvider>,
  );
  return { openImprovementsAdmin };
}

const tabs = () => screen.queryAllByRole('tab').map((t) => t.textContent);

describe('who gets the improvements area', () => {
  it('a contributor gets the dashboard instead, whatever the address says', () => {
    server = serveApi(routes);
    show('/?view=improvements&section=log', { status: statusOf({ role: 'contributor' }) });
    expect(screen.getByText('The dashboard')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    // and nothing was asked of the server on their behalf
    expect(server.calls).toHaveLength(0);
  });

  it('editors and admins get the reports and the activity log', async () => {
    server = serveApi(routes);
    for (const role of ['editor', 'admin'] as const) {
      cleanup();
      show('/?view=improvements', { status: statusOf({ role }) });
      expect(tabs()).toEqual(['Reports', 'Activity log']);
      expect(await screen.findByTestId('report-row-12')).toBeTruthy();
    }
    expect(server.calls.every((c) => c.path === '/api/improvements/reports')).toBe(true);
  });

  it('a removed section falls back to the reports', async () => {
    server = serveApi(routes);
    show('/?view=improvements&section=settings', { status: statusOf({ role: 'admin' }) });
    expect(screen.getByRole('tab', { name: 'Reports' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByTestId('report-row-12')).toBeTruthy();
  });

  it('with the feature off the addresses show the dashboard', () => {
    server = serveApi({});
    for (const href of ['/?view=improvements', '/?view=reports', '/?view=changes', '/?view=reports&report=r1']) {
      cleanup();
      show(href, { status: null });
      expect(screen.getByText('The dashboard')).toBeTruthy();
    }
    expect(server.calls).toHaveLength(0);
  });
});

describe('improvements area', () => {
  it('reports: filters by state and kind', async () => {
    server = serveApi(routes);
    show('/?view=improvements&section=reports', { status: statusOf({ role: 'editor' }) });
    await screen.findByTestId('report-row-12');
    expect(server.calls[0]!.path).toBe('/api/improvements/reports');
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'done' } });
    expect(screen.queryByTestId('report-row-12')).toBeNull();
    expect(screen.getByTestId('report-row-13')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'bug' } });
    expect(screen.getByText('No reports match these filters.')).toBeTruthy();
  });

  it('activity log: who did what', async () => {
    server = serveApi(routes);
    show('/?view=improvements&section=log', { status: statusOf({ role: 'editor' }) });
    expect((await screen.findByTestId('audit-log')).textContent).toContain('Sam Lee closed Report 12.');
  });
});
