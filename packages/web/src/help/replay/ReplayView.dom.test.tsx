// @vitest-environment happy-dom
/**
 * The replay in Halley: the scrubber over the step strip, the storyboard with a ring and the failure,
 * replay B rebuilt from state, replay A masked until "Show words", the server's lines joined to the
 * step, the note that the site preview can't be recorded, and why a layer is missing.
 */
import { HELP_EVENT_SCHEMA_VERSION, buildHelpReplay, maskReplay, parseHelpEvent, type HelpEvent } from '@halley/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReplaySection, ReplayView, Storyboard } from './ReplayView.js';

afterEach(cleanup);

const T = Date.parse('2026-12-15T10:00:00Z');
let seq = 0;
const ev = (e: Record<string, unknown>) => parseHelpEvent({ v: HELP_EVENT_SCHEMA_VERSION, seq: seq++, ...e }) as HelpEvent;

function replay() {
  return buildHelpReplay({
    code: 'HLP-7K2Q-M4XA',
    events: [
      ev({ t: T, kind: 'screen', screen: 'editor', route: '/?session=:x' }),
      ev({ t: T + 50, kind: 'state', screen: 'editor', route: '/?session=:x', draft: { status: 'running', preview: 'ready', publish: 'idle' }, controls: [{ label: 'editor.publish', disabled: true }], turns: 1, inside: { title: 'Harvest Supper', turns: [{ who: 'person', text: 'Add Cornelius please' }] } }),
      ev({ t: T + 60, kind: 'dom', cause: 'screen', vw: 1000, vh: 600, scrollY: 0, nodes: [{ p: -1, tag: 'body', x: 0, y: 0, w: 1000, h: 600 }, { p: 0, tag: 'h1', x: 10, y: 10, w: 300, h: 30, text: 14, ti: 0 }, { p: 0, tag: 'button', x: 10, y: 50, w: 90, h: 30, label: 'editor.publish', role: 'button' }, { p: 0, tag: 'iframe', x: 400, y: 0, w: 600, h: 600, frame: 'preview' }], inside: { texts: ['Harvest Supper'] } }),
      ev({ t: T + 1000, kind: 'tap', role: 'button', label: 'editor.publish' }),
      ev({ t: T + 1010, kind: 'request', requestId: 'b-aa-1', method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502, ms: 30, clockOffsetMs: 2000 }),
    ],
    server: [{ ts: new Date(T + 3000).toISOString(), component: 'control-plane', level: 'error', code: 'PUBLISH_FAILED', requestId: 'b-aa-1', status: 502, msg: 'failed for Cornelius' }],
  });
}

describe('ReplayView', () => {
  it('starts at the failure, with the server’s line joined to it and the rebuilt screen', () => {
    render(<ReplayView replay={replay()} />);
    expect(screen.getByTestId('replay-current').textContent).toContain('It failed (502).');
    const server = screen.getByTestId('replay-server');
    expect(server.textContent).toContain('PUBLISH_FAILED');
    expect(server.querySelector('[data-joined="true"]')).not.toBeNull();
    expect(screen.getByTestId('replay-state').textContent).toContain('Harvest Supper');
    expect(screen.getByTestId('replay-state').textContent).toContain('Publish (greyed out)');
    expect(screen.getByTestId('replay-preview-note').textContent).toContain("can't be recorded");
    expect(screen.getByTestId('replay-layers').textContent).toContain('Rebuilt screens: 1');
  });

  it('masks the recording until Show words; the scrubber steps through', () => {
    render(<ReplayView replay={replay()} />);
    expect(screen.getByTestId('replay-frame').textContent).not.toContain('Harvest Supper');
    fireEvent.click(screen.getByTestId('replay-show-words'));
    expect(screen.getByTestId('replay-frame').textContent).toContain('Harvest Supper');
    fireEvent.change(screen.getByTestId('replay-scrubber'), { target: { value: '0' } });
    expect(screen.getByTestId('replay-current').textContent).toContain('Opened the editor.');
    fireEvent.click(screen.getByTestId('replay-next'));
    expect(screen.getByTestId('replay-current').textContent).toContain('Tapped Publish.');
    expect(screen.getByTestId('replay-ring')).toBeTruthy();
  });

  it('a masked replay has no words anywhere and no Show words', () => {
    const { container } = render(<ReplayView replay={maskReplay(replay())} />);
    expect(container.textContent).not.toMatch(/Harvest|Cornelius/);
    expect(screen.queryByTestId('replay-show-words')).toBeNull();
  });

  it('says why a layer is missing', () => {
    const r = buildHelpReplay({ code: 'HLP-7K2Q-M4XA', events: [ev({ t: T, kind: 'screen', screen: 'editor', route: '/' })], layers: { a: { state: 'shed', why: "Halley's server was out of room, so only the steps and the logs were kept." } } });
    render(<ReplayView replay={r} />);
    expect(screen.getAllByTestId('replay-note').map((n) => n.textContent)).toContain("Halley's server was out of room, so only the steps and the logs were kept.");
    expect(screen.getByTestId('replay-layers').textContent).toContain('Masked recording: not kept');
  });

  it('the storyboard puts a big arrow at the failure', () => {
    render(<Storyboard replay={replay()} words bigArrow />);
    const failing = screen.getAllByTestId('replay-panel').filter((p) => p.getAttribute('data-failure') === 'true');
    expect(failing).toHaveLength(1);
    expect(screen.getByTestId('replay-failure-arrow')).toBeTruthy();
    expect(screen.getByText(/It went wrong here/)).toBeTruthy();
  });
});

describe("the person's replay (fix round 1)", () => {
  it('fits a phone: one column, their words, no times or codes, and "This is where Halley stopped. Not you."', () => {
    render(<ReplayView replay={replay()} person />);
    const board = screen.getByTestId('replay-storyboard');
    expect(board.getAttribute('data-person')).toBe('true');
    expect(board.className).toContain('flex-col');
    expect(board.className).not.toContain('overflow-x-auto');
    expect(board.textContent).toContain('You pressed Publish.');
    expect(board.textContent).toContain('This is where Halley stopped. Not you.');
    expect(screen.getByTestId('replay-failure-arrow')).toBeTruthy();
    // Changed by design (fix round 5): said once, beside the arrow, not again above the storyboard
    expect(screen.queryByTestId('replay-current')).toBeNull();
    expect(board.textContent!.split('This is where Halley stopped. Not you.')).toHaveLength(2);
    // Decision 78: the failing box carries Halley's own words, never an internal name
    expect(screen.getAllByTestId('replay-panel-label').some((l) => l.textContent === "That didn't work")).toBe(true);
    const all = screen.getByTestId('replay').textContent ?? '';
    expect(all).not.toMatch(/\d\d:\d\d:\d\d|502|Clocks lined up|Step \d+ of/);
    expect(screen.queryByTestId('replay-server')).toBeNull();
  });

  it('the rebuilt screen uses Halley\'s real labels, laid out as the screen was', () => {
    render(<ReplayView replay={replay()} />);
    const sketch = screen.getByTestId('replay-sketch');
    expect(sketch.querySelector('[data-replay-control="editor.publish"]')!.textContent).toBe('Publish (greyed out)');
    expect(sketch.textContent).toContain('The preview of the site');
  });
});

describe("the person's own replay on their case (decision 36)", () => {
  it('is the storyboard with "where Halley stopped", even when opened at #replay; the full replay is one tap away', async () => {
    const data = replay();
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    window.location.hash = '#replay';
    render(<ReplaySection code="HLP-7K2Q-M4XA" person />);
    await waitFor(() => expect(screen.getByTestId('replay-failure-arrow')).toBeTruthy());
    expect(screen.queryByTestId('replay-scrubber')).toBeNull();
    const toggle = screen.getByTestId('help-replay-toggle');
    expect(toggle.textContent).toBe('See the full replay');
    fireEvent.click(toggle);
    expect(screen.getByTestId('replay-scrubber')).toBeTruthy();
    expect(screen.getByTestId('replay-sketch')).toBeTruthy();
    expect(toggle.textContent).toBe('Back to summary');
    // Owner's answer (fix round 3): the person's full replay is the person's version: the same scrubber
    // and rebuilt screen, without times, status codes, the server's lines or internal names
    expect(screen.getByTestId('replay').getAttribute('data-person')).toBe('true');
    const all = screen.getByTestId('replay').textContent ?? '';
    expect(all).not.toMatch(/\d\d:\d\d:\d\d|502|ms\b|Step \d+ of|\/\?session/);
    expect(screen.queryByTestId('replay-server')).toBeNull();
    expect(screen.queryByTestId('replay-layers')).toBeNull();
    window.location.hash = '';
  });

  it('a link to the replay still opens it for an admin whose role arrived after the case (the case page reads the role separately)', async () => {
    const data = replay();
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    window.location.hash = '#replay';
    // First render: the role is not known yet, so the page treats the viewer as the person
    const { rerender } = render(<ReplaySection code="HLP-7K2Q-M4XA" person />);
    await waitFor(() => expect(screen.getByTestId('replay-failure-arrow')).toBeTruthy());
    expect(screen.queryByTestId('replay-scrubber')).toBeNull();
    // The admin role arrives: the full replay opens, as the link asked
    rerender(<ReplaySection code="HLP-7K2Q-M4XA" person={false} />);
    await waitFor(() => expect(screen.getByTestId('replay')).toBeTruthy());
    expect(screen.getByTestId('replay-scrubber')).toBeTruthy();
    // Closing it is the viewer's choice from then on
    fireEvent.click(screen.getByTestId('help-replay-toggle'));
    expect(screen.queryByTestId('replay-scrubber')).toBeNull();
    window.location.hash = '';
  });

  it('stays on the summary for a helper who did not come by the #replay link, until they open it', async () => {
    const data = replay();
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    window.location.hash = '';
    render(<ReplaySection code="HLP-7K2Q-M4XA" person={false} />);
    await waitFor(() => expect(screen.getByTestId('replay-failure-arrow')).toBeTruthy());
    expect(screen.queryByTestId('replay-scrubber')).toBeNull();
    const toggle = screen.getByTestId('help-replay-toggle');
    expect(toggle.textContent).toBe('Watch it');
    fireEvent.click(toggle);
    expect(screen.getByTestId('replay-scrubber')).toBeTruthy();
  });

  it("the person's masked page never shows Help's internal names, and shows Halley's own fixed labels (fix round 3, decision 78)", () => {
    const r = buildHelpReplay({
      code: 'HLP-7K2Q-M4XA',
      events: [
        ev({ t: T, kind: 'screen', screen: 'dashboard', route: '/' }),
        ev({ t: T + 60, kind: 'dom', cause: 'screen', vw: 1000, vh: 600, scrollY: 0, nodes: [{ p: -1, tag: 'body', x: 0, y: 0, w: 1000, h: 600 }, { p: 0, tag: 'button', x: 10, y: 50, w: 300, h: 40, label: 'help-answer-what_now', role: 'button' }, { p: 0, tag: 'button', x: 10, y: 100, w: 300, h: 40, label: 'dashboard.new-edit', role: 'button' }], inside: { texts: [] } }),
        ev({ t: T + 1000, kind: 'tap', role: 'button', label: 'dashboard.new-edit' }),
      ],
      server: [],
    });
    render(<ReplayView replay={r} person />);
    expect(screen.getByTestId('replay-frame').textContent ?? '').not.toMatch(/answer what now/i);
    // Decision 78: Halley's own fixed labels show in the person's boxes
    expect(screen.getByTestId('replay-frame').textContent ?? '').toMatch(/new edit/i);
    cleanup();
    // The developer's view keeps them
    render(<ReplayView replay={r} />);
    expect(screen.getByTestId('replay-frame').textContent ?? '').toMatch(/new edit/i);
  });

  it("fix round 10: a step with only Halley's state is a small drawn box like its neighbours; the failure says what was pressed", () => {
    const r = buildHelpReplay({
      code: 'HLP-7K2Q-M4XA',
      events: [
        ev({ t: T, kind: 'screen', screen: 'dashboard', route: '/' }),
        ev({ t: T + 50, kind: 'state', screen: 'dashboard', route: '/', controls: [{ label: 'dashboard.new-edit' }] }),
        ev({ t: T + 500, kind: 'tap', role: 'textbox', label: 'dashboard.title' }),
        ev({ t: T + 1000, kind: 'tap', role: 'button', label: 'dashboard.new-edit' }),
        ev({ t: T + 1005, kind: 'dom', cause: 'tap', vw: 390, vh: 844, scrollY: 0, nodes: [{ p: -1, tag: 'body', x: 0, y: 0, w: 390, h: 844 }, { p: 0, tag: 'button', x: 10, y: 100, w: 200, h: 40, label: 'dashboard.new-edit', role: 'button' }] }),
        ev({ t: T + 1010, kind: 'request', requestId: 'b-nb-1', method: 'POST', route: '/api/sessions', outcome: 'http_error', status: 500, ms: 13 }),
      ],
      server: [],
    });
    render(<Storyboard replay={r} words={false} person bigArrow />);
    const board = screen.getByTestId('replay-storyboard');
    // No heading-only "The list of drafts" block
    expect(board.querySelector('[data-testid="replay-state"]')).toBeNull();
    const panels = screen.getAllByTestId('replay-panel');
    const failing = panels.find((x) => x.getAttribute('data-failure') === 'true')!;
    expect(failing.querySelector('[data-testid="replay-panel-screen"]')!.textContent).toBe('New edit');
  });

  it("Help in the person's rebuilt screen is one plain chip, never its internal names; a step with no picture is a small drawing, never a bare number", () => {
    const r = buildHelpReplay({
      code: 'HLP-7K2Q-M4XA',
      events: [
        ev({ t: T, kind: 'screen', screen: 'dashboard', route: '/' }),
        ev({ t: T + 50, kind: 'state', screen: 'dashboard', route: '/', panel: 'help-sheet', notices: ['help-status'], help: { card: 'short' }, controls: [{ label: 'help-answer-what_now' }, { label: 'help-known-toggle' }, { label: 'dashboard.new-edit' }] }),
        ev({ t: T + 1000, kind: 'tap', role: 'button', label: 'dashboard.new-edit' }),
        ev({ t: T + 1010, kind: 'request', requestId: 'b-ab-1', method: 'GET', route: '/api/auth/me', outcome: 'http_error', status: 502, ms: 13 }),
      ],
      server: [],
    });
    render(<ReplayView replay={r} person />);
    const shown = screen.getByTestId('replay').textContent ?? '';
    expect(shown).toContain('Help was open');
    expect(shown).not.toMatch(/answer what now|help known toggle|help sheet|help status|short/);
    const drawn = screen.queryAllByTestId('replay-panel-drawn');
    for (const d of drawn) expect(d.textContent).not.toMatch(/^\d+$/);
    // Decision 56: the developer's rebuilt screen too shows Halley underneath, Help as one chip
    cleanup();
    render(<ReplayView replay={r} />);
    const dev = screen.getByTestId('replay-state').textContent ?? '';
    expect(dev).toContain('Help was open');
    expect(dev).not.toMatch(/answer what now|help known toggle|help sheet|help status/);
    expect(screen.getByTestId('replay-sketch').querySelector('[data-replay-control="dashboard.new-edit"]')).not.toBeNull();
  });
});
