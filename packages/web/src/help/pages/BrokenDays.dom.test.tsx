// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PracticeSwitch } from './BrokenDays.js';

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
    return json({}, 404);
  }) as typeof fetch;
});

afterEach(() => cleanup());

describe('the practice switch', () => {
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
});
