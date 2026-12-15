// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAppRoute } from '../lib/app-route.js';
import { DeveloperModelsPanel } from './admin/DeveloperModels.js';
import { ImprovementScreens } from './ImprovementScreens.js';
import { ImprovementsTestProvider, type ImprovementsValue } from './ImprovementsContext.js';
import { changeOf, person, reportOf, serveApi, statusOf } from './test-helpers.js';

let server: ReturnType<typeof serveApi>;
afterEach(() => {
  cleanup();
  server?.restore();
});

const reviewItem = {
  order: 1,
  changeId: 'c1',
  reportId: 'r1',
  reportNumber: 12,
  title: 'The photo I added does not show up',
  summary: 'Photos now appear as soon as they are added',
  state: 'ready' as const,
  prNumber: 41,
  prUrl: 'https://github.com/church/halley/pull/41',
  prDraft: false,
  files: 3,
  additions: 40,
  deletions: 5,
  paths: ['packages/web/src/x.tsx'],
  changedTests: ['packages/web/src/x.test.tsx'],
  openedAt: '2026-12-02T10:00:00.000Z',
  ageDays: 3,
  disabled: true,
  disabledBy: person('Sam Lee'),
  checksPassed: true,
  reviewerOk: false,
  reviewerConcerns: ['The new option is not covered by a test.'],
  overlapsWith: [14],
  blocked: false,
};

const settings = {
  developerPaused: false,
  pausedUntil: null,
  dailyCapUsd: 5,
  dailyCapDefaultUsd: 5,
  spentTodayUsd: 1.25,
  workingHours: null,
  subscriptionShare: 1,
  questionTimeoutDays: 7,
  questionTimeoutAction: 'proceed' as const,
  codeRepo: 'church/halley',
  upstreamRepo: 'vrwarp/halley',
  models: {
    developer: { ref: 'opencode-go/glm-5.3', defaultRef: 'opencode-go/glm-5.3', chosen: false, problem: null },
    triage: { ref: 'anthropic/claude-haiku-5-5', defaultRef: 'anthropic/claude-haiku-5-5', chosen: false, problem: null },
    review: { ref: 'anthropic/claude-sonnet-5-5', defaultRef: 'anthropic/claude-sonnet-5-5', chosen: false, problem: null },
  },
  availableModels: [
    { ref: 'anthropic/claude-haiku-5-5', name: 'Claude Haiku 5.5' },
    { ref: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
    { ref: 'opencode-go/glm-5.3', name: 'GLM-5.3' },
    { ref: 'opencode-go/kimi-k3', name: 'Kimi K3' },
  ],
};

const routes = {
  'GET /api/improvements/reports': { body: { reports: [reportOf(), reportOf({ id: 'r2', number: 13, kind: 'feature' as const, title: 'Bigger text', status: 'question' as const })] } },
  'GET /api/improvements/changes': { body: { changes: [changeOf({ prUrl: reviewItem.prUrl, prNumber: 41 })] } },
  'GET /api/improvements/review': {
    body: {
      groups: [{ chained: false, items: [reviewItem] }, { chained: true, items: [{ ...reviewItem, order: 2, changeId: 'c2', reportNumber: 14 }, { ...reviewItem, order: 3, changeId: 'c3', reportNumber: 15 }] }],
      needsMaintainer: [{ reportId: 'r9', reportNumber: 19, title: 'Sign-in page', message: 'This needs a change to the control plane.', since: '2026-12-01T00:00:00.000Z' }],
      codeRepo: 'church/halley',
    },
  },
  'GET /api/improvements/settings': { body: settings },
  'GET /api/improvements/spend': {
    body: {
      month: '2026-12',
      monthTotalUsd: 12.5,
      todayUsd: 1.25,
      dailyCapUsd: 5,
      byReport: [{ reportId: 'r1', reportNumber: 12, title: 'The photo', reporter: person('Linda Park'), usd: 8 }],
      byPerson: [{ person: person('Linda Park'), usd: 8, reports: 1 }],
    },
  },
  'GET /api/improvements/audit': { body: { rows: [{ id: 'a1', at: '2026-12-03T10:00:00.000Z', actor: person('Sam Lee'), action: 'change.off', summary: 'Sam Lee turned off the change for Report 12.', reportNumber: 12 }] } },
  'GET /api/improvements/snapshots': { body: { snapshots: [{ id: 'b-12', createdAt: '2026-12-02T09:00:00.000Z', drafts: [{ sessionId: 'd1', title: 'Easter page' }, { sessionId: 'd2', title: null }] }] } },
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
    show('/?view=improvements&section=settings', { status: statusOf({ role: 'contributor' }) });
    expect(screen.getByText('The dashboard')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    // and nothing was asked of the server on their behalf
    expect(server.calls).toHaveLength(0);
  });

  it('an editor gets overview, reports, changes, review, spend and the log, but not settings or the improved version', async () => {
    server = serveApi(routes);
    show('/?view=improvements', { status: statusOf({ role: 'editor' }) });
    expect(tabs()).toEqual(['Overview', 'Reports', 'Changes', 'Review', 'Spend', 'Activity log']);
    expect(screen.getByRole('button', { name: 'Pause the developer' })).toBeTruthy();
    cleanup();
    // An admin-only section falls back to the first one for an editor
    show('/?view=improvements&section=settings', { status: statusOf({ role: 'editor' }) });
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
    expect(server.calls.some((c) => c.path === '/api/improvements/settings')).toBe(false);
  });

  it('an admin also gets settings and the improved version', () => {
    server = serveApi(routes);
    show('/?view=improvements', { status: statusOf({ role: 'admin' }) });
    expect(tabs()).toEqual(['Overview', 'Reports', 'Changes', 'Review', 'Spend', 'Activity log', 'Settings', 'Improved version']);
  });

  it('at the reports-only level there are just the reports and the log', async () => {
    server = serveApi(routes);
    show('/?view=improvements', { status: statusOf({ role: 'admin', level: 'reports', canary: null, developer: null }) });
    expect(tabs()).toEqual(['Reports', 'Activity log']);
    expect(await screen.findByTestId('report-row-12')).toBeTruthy();
    expect(server.calls.every((c) => c.path === '/api/improvements/reports')).toBe(true);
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
  it('overview: says when invitations are held back after a failed test move', () => {
    server = serveApi(routes);
    show('/?view=improvements', {
      status: statusOf({ role: 'admin', canary: { state: 'ok', buildId: 'b1', frozenReason: null, since: null, invitationsHeld: true } }),
    });
    expect(screen.getByTestId('invitations-held').textContent).toContain('nobody is invited to try new changes for now');
  });

  it('overview: an admin switches improvements off after confirming, and can switch them on again', async () => {
    const switchedOff = { since: '2026-12-10T09:00:00.000Z', byName: 'Sam Lee', draftsLeft: 2 };
    server = serveApi({ ...routes, 'POST /api/improvements/switch': (c) => ({ body: { switchedOff: (c.body as { off: boolean }).off ? switchedOff : null } }) });
    const refreshStatus = vi.fn(async () => {});
    show('/?view=improvements', { status: statusOf({ role: 'admin' }), refreshStatus });
    fireEvent.click(screen.getByRole('button', { name: 'Switch improvements off' }));
    const dialog = screen.getByRole('dialog', { name: 'Switch improvements off?' });
    expect(dialog.textContent).toContain('every draft on the improved version is moved back to it');
    expect(dialog.textContent).toContain('noted in the activity log with your name');
    // Nothing happens before the confirmation
    expect(server.calls.some((c) => c.path === '/api/improvements/switch')).toBe(false);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Switch off' }));
    });
    expect(server.calls.find((c) => c.path === '/api/improvements/switch')!.body).toEqual({ off: true });
    expect(refreshStatus).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();

    cleanup();
    show('/?view=improvements', { status: statusOf({ role: 'admin', switchedOff }), refreshStatus });
    const note = screen.getByTestId('switched-off');
    expect(note.textContent).toContain('Sam Lee switched them off');
    expect(screen.getByTestId('switched-off-drafts').textContent).toContain('2 drafts are still being moved back');
    fireEvent.click(screen.getByRole('button', { name: 'Switch improvements on again' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Switch improvements on again?' })).getByRole('button', { name: 'Switch on' }));
    });
    expect(server.calls.filter((c) => c.path === '/api/improvements/switch')[1]!.body).toEqual({ off: false });
  });

  it('overview: an editor sees that improvements are switched off but has no switch', () => {
    server = serveApi(routes);
    show('/?view=improvements', { status: statusOf({ role: 'editor' }) });
    expect(screen.queryByRole('button', { name: 'Switch improvements off' })).toBeNull();
    cleanup();
    show('/?view=improvements', { status: statusOf({ role: 'editor', switchedOff: { since: '2026-12-10T09:00:00.000Z', byName: 'Sam Lee', draftsLeft: 0 } }) });
    expect(screen.getByTestId('switched-off').textContent).toContain('Improvements are switched off');
    expect(screen.queryByTestId('switched-off-drafts')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Switch improvements on again' })).toBeNull();
  });

  it('overview: says what the developer is doing and pauses it', async () => {
    server = serveApi({ ...routes, 'POST /api/improvements/pause': { body: { developerPaused: true, pausedUntil: null } } });
    const refreshStatus = vi.fn(async () => {});
    show('/?view=improvements', {
      status: statusOf({ role: 'editor', developer: { state: 'working', currentReportNumber: 12, queued: 2, message: null } }),
      refreshStatus,
    });
    expect(screen.getByTestId('developer-state').textContent).toBe('Working on Report 12');
    expect(screen.getByTestId('canary-state').textContent).toBe('Running');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause the developer' }));
    });
    expect(server.calls.find((c) => c.path === '/api/improvements/pause')!.body).toEqual({ developerPaused: true });
    expect(refreshStatus).toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Pause improvements until'), { target: { value: '2027-01-10' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause until this date' }));
    });
    expect(server.calls.filter((c) => c.path === '/api/improvements/pause')[1]!.body).toEqual({ pausedUntil: '2027-01-10' });
  });

  it('reports: filters by state and kind', async () => {
    server = serveApi(routes);
    show('/?view=improvements&section=reports', { status: statusOf({ role: 'editor' }) });
    await screen.findByTestId('report-row-12');
    expect(server.calls[0]!.path).toBe('/api/improvements/reports');
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'waiting' } });
    expect(screen.queryByTestId('report-row-12')).toBeNull();
    expect(screen.getByTestId('report-row-13')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'bug' } });
    expect(screen.getByText('No reports match these filters.')).toBeTruthy();
  });

  it('changes: ask for rework with a note, link to the pull request, technical details collapsed', async () => {
    server = serveApi({ ...routes, 'POST /api/improvements/changes/c1/rework': { body: { change: changeOf({ state: 'reworking' }) } } });
    show('/?view=improvements&section=changes', { status: statusOf({ role: 'editor' }) });
    const card = await screen.findByTestId('change-12');
    // The admin area asks for every change, not only the ones on the improved version
    expect(server.calls.find((c) => c.path === '/api/improvements/changes')!.query).toBe('scope=all');
    expect(within(card).getByRole('link', { name: /Pull request #41/ }).getAttribute('href')).toBe(reviewItem.prUrl);
    const details = await within(card).findByTestId('technical-details');
    expect((details as HTMLDetailsElement).open).toBe(false);
    expect(details.textContent).toContain('The new option is not covered by a test.');
    expect(details.textContent).toContain('Checks passed');
    // An editor is not offered "offer upstream" and the settings are not asked for
    expect(within(card).queryByRole('button', { name: 'Offer upstream' })).toBeNull();
    expect(server.calls.some((c) => c.path === '/api/improvements/settings')).toBe(false);

    fireEvent.click(within(card).getByRole('button', { name: 'Ask for rework' }));
    fireEvent.change(screen.getByLabelText('What should be different?'), { target: { value: 'Make the button smaller.' } });
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Ask for rework' }));
    });
    expect(server.calls.find((c) => c.path.endsWith('/rework'))!.body).toEqual({ note: 'Make the button smaller.' });
    expect(screen.getByTestId('change-12').textContent).toContain('Being reworked');
  });

  it('changes: ones that are not on the improved version are listed in plain words, without switches', async () => {
    server = serveApi({
      ...routes,
      'GET /api/improvements/changes': {
        body: {
          changes: [
            changeOf({ id: 'c2', reportNumber: 13, state: 'blocked', stateLabel: 'Waiting for the maintainer', liveAt: null }),
            changeOf({ id: 'c3', reportNumber: 14, state: 'withdrawn', stateLabel: 'Taken back for now' }),
            changeOf({ id: 'c4', reportNumber: 15, state: 'building', stateLabel: 'Being built', liveAt: null }),
          ],
        },
      },
    });
    show('/?view=improvements&section=changes', { status: statusOf({ role: 'editor' }) });
    const blocked = await screen.findByTestId('change-13');
    expect(blocked.textContent).toContain('Waiting for the maintainer');
    expect(blocked.textContent).not.toContain('Trial, may change');
    expect(within(blocked).queryByRole('button', { name: /Turn off/ })).toBeNull();
    expect(within(blocked).queryByRole('button', { name: 'Ask for rework' })).toBeNull();
    const takenBack = screen.getByTestId('change-14');
    expect(takenBack.textContent).toContain('Taken back off');
    expect(takenBack.textContent).not.toContain('Trial, may change');
    const beingMade = screen.getByTestId('change-15');
    expect(beingMade.textContent).toContain('Being prepared');
    expect(within(beingMade).getByRole('button', { name: /Turn off/ })).toBeTruthy();
  });

  it('changes: an admin can offer a change upstream when a main repository is set up', async () => {
    server = serveApi({
      ...routes,
      'POST /api/improvements/changes/c1/offer-upstream': { body: { change: changeOf({ upstreamPrUrl: 'https://github.com/vrwarp/halley/pull/7' }) } },
    });
    show('/?view=improvements&section=changes', { status: statusOf({ role: 'admin' }) });
    const card = await screen.findByTestId('change-12');
    fireEvent.click(await within(card).findByRole('button', { name: 'Offer upstream' }));
    const confirm = screen.getByRole('dialog', { name: 'Offer this change upstream?' });
    expect(confirm.textContent).toContain('vrwarp/halley');
    await act(async () => {
      fireEvent.click(within(confirm).getByRole('button', { name: 'Offer upstream' }));
    });
    expect(screen.getByRole('link', { name: /Offered to the main repository/ })).toBeTruthy();
  });

  it('review: merge order, size, age, who turned it off, chains grouped, links out', async () => {
    server = serveApi(routes);
    show('/?view=improvements&section=review', { status: statusOf({ role: 'editor' }) });
    const first = await screen.findByTestId('review-item-12');
    expect(first.textContent).toContain('3 files, +40 −5');
    expect(first.textContent).toContain('3 days ago');
    expect(first.textContent).toContain('Turned off by Sam Lee');
    expect(first.textContent).toContain('Changes 1 existing test');
    expect(first.textContent).toContain('Touches the same files as Report 14');
    expect(within(first).getByRole('link', { name: /Pull request #41 on GitHub/ }).getAttribute('href')).toBe(reviewItem.prUrl);
    const chain = screen.getByTestId('review-chain');
    expect(chain.textContent).toContain('A chain of 2: merge these together, in this order');
    expect(within(chain).getAllByTestId(/review-item-/)).toHaveLength(2);
    expect(screen.getByText('Report 19: Sign-in page')).toBeTruthy();
    expect(screen.getByRole('link', { name: /church\/halley on GitHub/ }).getAttribute('href')).toBe('https://github.com/church/halley/pulls');
  });

  it('spend: today against the daily cap, the month, per report and per person', async () => {
    server = serveApi(routes);
    show('/?view=improvements&section=spend', { status: statusOf({ role: 'editor' }) });
    expect((await screen.findByTestId('spend-today')).textContent).toBe('$1.25 of $5.00');
    expect(screen.getByTestId('spend-month-total').textContent).toBe('$12.50');
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('1.25');
    expect(screen.getByText('Report 12: The photo')).toBeTruthy();
    expect(screen.getAllByText('Linda Park').length).toBeGreaterThan(0);
  });

  it('activity log: who did what', async () => {
    server = serveApi(routes);
    show('/?view=improvements&section=log', { status: statusOf({ role: 'editor' }) });
    expect((await screen.findByTestId('audit-log')).textContent).toContain('Sam Lee turned off the change for Report 12.');
  });

  it('settings (admin): saves the daily cap, working hours, share and the question timeout', async () => {
    server = serveApi({ ...routes, 'PUT /api/improvements/settings': (call) => ({ body: { ...settings, ...(call.body as object), dailyCapUsd: 8 } }) });
    show('/?view=improvements&section=settings', { status: statusOf({ role: 'admin' }) });
    const form = await screen.findByTestId('improvement-settings');
    fireEvent.change(within(form).getByLabelText('Dollars a day'), { target: { value: '8' } });
    fireEvent.click(within(form).getByRole('checkbox', { name: 'Only start work between these hours' }));
    fireEvent.change(within(form).getByLabelText('Time zone'), { target: { value: 'America/Los_Angeles' } });
    fireEvent.change(within(form).getByLabelText('Share of the subscription, in percent'), { target: { value: '40' } });
    fireEvent.change(within(form).getByLabelText('Wait this many days'), { target: { value: '10' } });
    fireEvent.change(within(form).getByLabelText('Then'), { target: { value: 'close' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    });
    expect(server.calls.find((c) => c.method === 'PUT')!.body).toEqual({
      dailyCapUsd: 8,
      workingHours: { start: '18:00', end: '07:00', timeZone: 'America/Los_Angeles' },
      subscriptionShare: 0.4,
      questionTimeoutDays: 10,
      questionTimeoutAction: 'close',
    });
    expect(screen.getByRole('status').textContent).toBe('Saved');
  });

  it('settings (admin): chooses the developer\'s model from the list, sends only the models that changed, and says when one cannot be used', async () => {
    const broken = { ...settings, models: { ...settings.models, developer: { ref: 'opencode-go/glm-5.3', defaultRef: 'opencode-go/glm-5.3', chosen: false, problem: 'opencode-go/glm-5.3 is not in the list of models Halley can use.' } } };
    server = serveApi({
      ...routes,
      'GET /api/improvements/settings': { body: broken },
      'PUT /api/improvements/settings': { body: { ...settings, models: { ...settings.models, developer: { ref: 'opencode-go/kimi-k3', defaultRef: 'opencode-go/glm-5.3', chosen: true, problem: null } } } },
    });
    show('/?view=improvements&section=settings', { status: statusOf({ role: 'admin' }) });
    const form = await screen.findByTestId('improvement-settings');
    const picker = within(form).getByLabelText('The developer') as HTMLSelectElement;
    expect(picker.value).toBe('');
    expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Default (opencode-go/glm-5.3)',
      'Claude Haiku 5.5 (anthropic/claude-haiku-5-5)',
      'Claude Sonnet 5.5 (anthropic/claude-sonnet-5-5)',
      'GLM-5.3 (opencode-go/glm-5.3)',
      'Kimi K3 (opencode-go/kimi-k3)',
    ]);
    expect(within(form).getByTestId('model-problem-developer').textContent).toContain('is not in the list of models Halley can use');
    fireEvent.change(picker, { target: { value: 'opencode-go/kimi-k3' } });
    // The problem belongs to the saved model, not to the one just picked
    expect(within(form).queryByTestId('model-problem-developer')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    });
    const sent = server.calls.find((c) => c.method === 'PUT')!.body as Record<string, unknown>;
    expect(sent.developerModel).toBe('opencode-go/kimi-k3');
    expect('triageModel' in sent || 'reviewModel' in sent).toBe(false);
    expect((within(form).getByLabelText('The developer') as HTMLSelectElement).value).toBe('opencode-go/kimi-k3');
  });

  it('admin page: the developer\'s models can be changed there too, for admins at the full level only', async () => {
    server = serveApi({
      ...routes,
      'PUT /api/improvements/settings': { body: { ...settings, models: { ...settings.models, review: { ref: 'opencode-go/kimi-k3', defaultRef: 'anthropic/claude-sonnet-5-5', chosen: true, problem: null } } } },
    });
    const refreshStatus = vi.fn(async () => {});
    render(
      <ImprovementsTestProvider value={{ status: statusOf({ role: 'admin' }), refreshStatus }}>
        <DeveloperModelsPanel />
      </ImprovementsTestProvider>,
    );
    const panel = await screen.findByTestId('admin-developer-models');
    await within(panel).findByLabelText('The reviewer');
    fireEvent.change(within(panel).getByLabelText('The reviewer'), { target: { value: 'opencode-go/kimi-k3' } });
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'Save developer models' }));
    });
    expect(server.calls.find((c) => c.method === 'PUT')!.body).toEqual({ reviewModel: 'opencode-go/kimi-k3' });
    expect(within(panel).getByRole('status').textContent).toBe('Saved');
    expect(refreshStatus).toHaveBeenCalled();

    for (const status of [statusOf({ role: 'editor' }), statusOf({ role: 'admin', level: 'reports', canary: null, developer: null }), null]) {
      cleanup();
      render(
        <ImprovementsTestProvider value={{ status }}>
          <DeveloperModelsPanel />
        </ImprovementsTestProvider>,
      );
      expect(screen.queryByTestId('admin-developer-models')).toBeNull();
    }
  });

  it('overview: says when a developer model cannot be used, and sends an admin to the settings', () => {
    server = serveApi(routes);
    const { openImprovementsAdmin } = show('/?view=improvements', {
      status: statusOf({
        role: 'admin',
        developer: { state: 'idle', currentReportNumber: null, queued: 0, message: null, modelProblems: ['The developer’s model: opencode-go/glm-5.3 is not in the list of models Halley can use.'] },
      }),
    });
    expect(screen.getByTestId('model-problems').textContent).toContain('The developer cannot work until this is fixed');
    fireEvent.click(screen.getByRole('button', { name: 'Choose another model' }));
    expect(openImprovementsAdmin).toHaveBeenCalledWith('settings');
  });

  it('improved version (admin): every action asks first; a snapshot is restored by picking it, then the draft, then confirming', async () => {
    server = serveApi({
      ...routes,
      'POST /api/improvements/canary/everyone-normal': { body: { ok: true, moved: 3 } },
      'POST /api/improvements/snapshots/b-12/restore': { body: { ok: true } },
    });
    show('/?view=improvements&section=version', { status: statusOf({ role: 'admin' }) });
    expect(screen.getByRole('button', { name: 'Restart the improved version' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Roll back to the last good build' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Move everyone to the normal version' }));
    expect(server.calls.some((c) => c.path.includes('/canary/'))).toBe(false);
    const confirm = screen.getByRole('dialog', { name: 'Move everyone to the normal version?' });
    await act(async () => {
      fireEvent.click(within(confirm).getByRole('button', { name: 'Move everyone' }));
    });
    expect(server.calls.find((c) => c.path === '/api/improvements/canary/everyone-normal')!.method).toBe('POST');
    expect(screen.getByText('Done. 3 people were moved to the normal version.')).toBeTruthy();

    const list = await screen.findByTestId('snapshot-list');
    fireEvent.click(within(list).getByRole('button', { name: 'Restore…' }));
    const dialog = screen.getByTestId('restore-dialog');
    expect((within(dialog).getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Easter page' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));
    expect(screen.getByTestId('restore-dialog').textContent).toContain('The draft is stopped first');
    expect(screen.getByTestId('restore-dialog').textContent).toContain('The page itself is not changed');
    expect(server.calls.some((c) => c.path.endsWith('/restore'))).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore the conversation' }));
    });
    expect(server.calls.find((c) => c.path === '/api/improvements/snapshots/b-12/restore')!.body).toEqual({ sessionId: 'd1' });
    expect(screen.getByRole('dialog', { name: 'The conversation was restored' })).toBeTruthy();
  });
});
