// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrokenDayKit, OfficeCard, PracticeSwitch } from './BrokenDays.js';

const calls: Array<{ method: string; url: string; body: unknown }> = [];
let practice: unknown = null;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  calls.length = 0;
  practice = null;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === '/api/help/practice') {
      if (method === 'PUT') practice = { state: 'server_502', label: "Halley's server answers with an error page (502)", since: '2026-12-15T10:00:00Z', until: '2026-12-15T10:15:00Z', by: 'Mark' };
      if (method === 'DELETE') practice = null;
      return json({ practice });
    }
    if (url === '/api/help/office-card') return json({ helpPageUrl: 'https://halley.church.org/help' });
    if (url === '/api/help/outages') return json({ outages: [{ id: 'o1', from: '2026-12-15T09:10:00Z', to: '2026-12-15T09:40:00Z', cases: 3, people: 2, issueId: null, message: 'Halley was down from 9:10 to 9:40. Halley is working again. Thank you for telling us.', toldAt: '2026-12-15T09:52:00Z' }] });
    return json({}, 404);
  }) as typeof fetch;
});

afterEach(() => cleanup());

describe('broken days for admins and Joy', () => {
  it('the practice switch: pick what breaks, it says it is on, turn it off (never on by default)', async () => {
    render(<PracticeSwitch />);
    const pick = await screen.findByTestId('help-practice-state');
    expect((pick as HTMLSelectElement).options.length).toBe(7);
    fireEvent.change(pick, { target: { value: 'server_502' } });
    fireEvent.click(screen.getByTestId('help-practice-turn-on'));
    expect((await screen.findByTestId('help-practice-on')).textContent).toContain("On: Halley's server answers with an error page (502). Off by itself at");
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ state: 'server_502', minutes: 15 });
    fireEvent.click(screen.getByTestId('help-practice-turn-off'));
    await waitFor(() => expect(screen.queryByTestId('help-practice-on')).toBeNull());
  });

  it('the office card: email only, printed in one tap, no "printed" mark (decisions 51, 69)', async () => {
    render(<OfficeCard refreshKey={0} />);
    await waitFor(() => expect(screen.getByTestId('help-office-card').textContent).toContain('https://halley.church.org/help'));
    expect(screen.getByTestId('help-office-card').textContent).not.toMatch(/who to call|numbers|Not printed yet/);
    expect(screen.queryByTestId('help-office-card-stale')).toBeNull();
  });

  it("Joy's kit: the office log, what to do with a Copy report, and the outage message drafted for her", async () => {
    render(<BrokenDayKit />);
    // Changed by design (decision 58): the office log is the case form on the one page at /help
    expect(screen.getByTestId('help-office-log-link').getAttribute('href')).toBe('/help#office-log');
    // Decision 69: no paper call sheet
    expect(screen.queryByTestId('help-call-sheet-print')).toBeNull();
    expect(screen.getByTestId('help-digest-note').textContent).not.toContain('HLPD1');
    expect((await screen.findByTestId('help-outage-message')).textContent).toBe('Halley was down from 9:10 to 9:40. Halley is working again. Thank you for telling us.');
    expect(screen.getByTestId('help-outage').textContent).toContain('3 reports from 2 people');
  });
});
