// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImprovementsTestProvider, type ImprovementsValue } from './ImprovementsContext.js';
import { changeOf, person, serveApi, statusOf } from './test-helpers.js';
import { WhatChangedPage } from './WhatChangedPage.js';

let server: ReturnType<typeof serveApi>;
afterEach(() => {
  cleanup();
  server.restore();
});

const show = (value: Partial<ImprovementsValue> = {}) =>
  render(
    <ImprovementsTestProvider value={{ status: statusOf({ side: 'improved', unseenChanges: 1 }), uiSide: 'improved', ...value }}>
      <WhatChangedPage onBack={() => {}} />
    </ImprovementsTestProvider>,
  );

const changes = [
  changeOf({ id: 'c2', reportId: 'r2', reportNumber: 14, summary: 'Bigger text on phones', kind: 'feature', askedBy: person('Sam Lee'), seen: false, state: 'reworking' }),
  changeOf({ id: 'c1', seen: true }),
];

describe('what changed', () => {
  it('on the normal version it offers the improved one, unless an admin has switched improvements off', async () => {
    server = serveApi({ 'GET /api/improvements/changes': { body: { changes } }, 'POST /api/improvements/changes/seen': { body: { ok: true } } });
    show({ status: statusOf({ side: 'normal' }), uiSide: 'normal' });
    await screen.findByTestId('change-14');
    expect(screen.getByRole('button', { name: 'Try the improved version' })).toBeTruthy();
    cleanup();
    show({ status: statusOf({ side: 'normal', switchedOff: { since: '2026-12-10T09:00:00.000Z', byName: 'Sam Lee', draftsLeft: 0 } }), uiSide: 'normal' });
    await screen.findByTestId('change-14');
    expect(screen.queryByRole('button', { name: 'Try the improved version' })).toBeNull();
  });

  it('highlights what is new since the last visit, says who asked and when, and marks the list as seen', async () => {
    server = serveApi({ 'GET /api/improvements/changes': { body: { changes } }, 'POST /api/improvements/changes/seen': { body: { ok: true } } });
    const refreshStatus = vi.fn(async () => {});
    show({ refreshStatus });
    const fresh = await screen.findByTestId('change-14');
    expect(screen.getByText('New since your last visit (1)')).toBeTruthy();
    expect(fresh.getAttribute('data-new')).toBe('true');
    expect(fresh.textContent).toContain('Bigger text on phones');
    expect(fresh.textContent).toContain('Idea asked for by Sam Lee');
    expect(fresh.textContent).toContain('Being reworked');
    expect(fresh.textContent).toContain('Trial, may change');
    expect(screen.getByTestId('change-12').getAttribute('data-new')).toBeNull();
    await act(async () => {});
    expect(server.calls.filter((c) => c.path === '/api/improvements/changes/seen')).toHaveLength(1);
    expect(refreshStatus).toHaveBeenCalled();
  });

  it('turning a change off asks first, says it is logged with your name and affects everyone, then shows who turned it off', async () => {
    server = serveApi({
      'GET /api/improvements/changes': { body: { changes: [changeOf()] } },
      'POST /api/improvements/changes/c1/off': {
        body: { change: changeOf({ enabled: false, disabledBy: person('Linda Park'), disabledAt: '2026-12-05T09:00:00.000Z', stateLabel: 'Turned off' }) },
      },
    });
    show();
    const card = await screen.findByTestId('change-12');
    fireEvent.click(within(card).getByRole('button', { name: /Turn off/ }));
    // Nothing happens before the person confirms
    expect(server.calls.some((c) => c.path.endsWith('/off'))).toBe(false);
    const confirm = screen.getByRole('dialog', { name: 'Turn this change off?' });
    expect(confirm.textContent).toContain('everyone');
    expect(confirm.textContent).toContain('noted with your name');
    await act(async () => {
      fireEvent.click(within(confirm).getByRole('button', { name: 'Turn it off' }));
    });
    expect(server.calls.find((c) => c.path.endsWith('/c1/off'))!.method).toBe('POST');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('turned-off-by').textContent).toContain('Turned off by Linda Park');
    expect(screen.getByTestId('change-12').textContent).toContain('Turned off');
    // A contributor cannot turn it back on
    expect(screen.queryByRole('button', { name: /Turn back on/ })).toBeNull();
  });

  it('cancelling the confirmation changes nothing, and a failure is said in plain words', async () => {
    server = serveApi({
      'GET /api/improvements/changes': { body: { changes: [changeOf()] } },
      'POST /api/improvements/changes/c1/off': { status: 404, body: { error: 'Not found' } },
    });
    show();
    const card = await screen.findByTestId('change-12');
    fireEvent.click(within(card).getByRole('button', { name: /Turn off/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(server.calls.some((c) => c.path.endsWith('/off'))).toBe(false);

    fireEvent.click(within(card).getByRole('button', { name: /Turn off/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Turn it off' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('Not found');
  });

  it('editors and admins can turn a change back on', async () => {
    const off = changeOf({ enabled: false, disabledBy: person('Sam Lee'), disabledAt: '2026-12-05T09:00:00.000Z' });
    server = serveApi({
      'GET /api/improvements/changes': { body: { changes: [off] } },
      'POST /api/improvements/changes/c1/on': { body: { change: changeOf() } },
    });
    show({ status: statusOf({ role: 'editor', side: 'improved' }) });
    const card = await screen.findByTestId('change-12');
    expect(within(card).getByTestId('turned-off-by').textContent).toContain('Sam Lee');
    fireEvent.click(within(card).getByRole('button', { name: /Turn back on/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Turn it back on' }));
    });
    expect(server.calls.find((c) => c.path.endsWith('/c1/on'))).toBeTruthy();
    expect(screen.queryByTestId('turned-off-by')).toBeNull();
  });

  it('has an empty state', async () => {
    server = serveApi({ 'GET /api/improvements/changes': { body: { changes: [] } } });
    show();
    expect(await screen.findByText('Nothing has changed yet.')).toBeTruthy();
    expect(server.calls.some((c) => c.path.endsWith('/seen'))).toBe(false);
  });
});
