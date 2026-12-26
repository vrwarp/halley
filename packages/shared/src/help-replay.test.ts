import { describe, expect, it } from 'vitest';
import { HELP_EVENT_SCHEMA_VERSION, HelpEventSchema, isMediumEvent, parseHelpEvent, toExportableEvent, type HelpEvent } from './help-events.js';
import { HelpReplaySchema, PREVIEW_NOT_RECORDED_NOTE, buildHelpReplay, clockOffset, isHelpOwnEvent, maskReplay, ringFor, stepStripLine, storyboard } from './help-replay.js';

let seq = 0;
const ev = (e: Record<string, unknown>): HelpEvent => {
  const parsed = parseHelpEvent({ v: HELP_EVENT_SCHEMA_VERSION, seq: seq++, ...e });
  if (!parsed) throw new Error(`invalid event ${JSON.stringify(e)}`);
  return parsed;
};

const T = Date.parse('2026-12-15T10:00:00Z');

function caseEvents(): HelpEvent[] {
  return [
    ev({ t: T, kind: 'screen', screen: 'dashboard', route: '/' }),
    ev({ t: T + 100, kind: 'state', screen: 'dashboard', route: '/', controls: [{ label: 'dashboard.new-edit' }], inside: { title: 'Easter for Margaret Plantwell' } }),
    ev({
      t: T + 200,
      kind: 'dom',
      cause: 'screen',
      vw: 1280,
      vh: 800,
      scrollY: 0,
      nodes: [
        { p: -1, tag: 'body', x: 0, y: 0, w: 1280, h: 800 },
        { p: 0, tag: 'button', x: 10, y: 20, w: 80, h: 30, label: 'editor.publish', role: 'button', text: 7, ti: 0 },
        { p: 0, tag: 'iframe', x: 100, y: 100, w: 600, h: 400, frame: 'preview' },
      ],
      inside: { texts: ['Publish Margaret'] },
    }),
    ev({ t: T + 1000, kind: 'tap', role: 'button', label: 'editor.publish' }),
    ev({ t: T + 1010, kind: 'intent', action: 'publish.start', ref: 'b-abc123-4' }),
    ev({ t: T + 1020, kind: 'request', requestId: 'b-abc123-4', method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502, ms: 40, clockOffsetMs: 5000, serverTime: T + 6040 }),
    ev({ t: T + 1100, kind: 'request', requestId: 'b-abc123-5', method: 'GET', route: '/api/auth/me', outcome: 'ok', status: 200, ms: 10, clockOffsetMs: 5002 }),
    ev({ t: T + 1200, kind: 'state', screen: 'editor', route: '/?session=:x', draft: { status: 'running', preview: 'ready', publish: 'failed' }, help: { card: 'short' }, inside: { turns: [{ who: 'person', text: 'Please add Margaret Plantwell' }] } }),
  ];
}

describe('replay events in the one schema', () => {
  it('accepts state and dom events, with words only inside', () => {
    const [, state, dom] = caseEvents();
    expect(isMediumEvent(state!)).toBe(true);
    expect(isMediumEvent(dom!)).toBe(true);
    const exState = toExportableEvent(state!);
    const exDom = toExportableEvent(dom!);
    expect(exState).not.toBeNull();
    expect(exDom).not.toBeNull();
    expect(JSON.stringify([exState, exDom])).not.toContain('Margaret');
  });

  it('refuses free text outside `inside`', () => {
    expect(parseHelpEvent({ v: 1, t: T, seq: 1, kind: 'state', screen: 'editor', route: '/', panel: 'Margaret Plantwell' })).toBeNull();
    expect(parseHelpEvent({ v: 1, t: T, seq: 1, kind: 'dom', cause: 'tap', vw: 1, vh: 1, scrollY: 0, nodes: [{ p: -1, tag: 'div', x: 0, y: 0, w: 1, h: 1, label: 'Hello there' }] })).toBeNull();
    expect(parseHelpEvent({ v: 1, t: T, seq: 1, kind: 'state', screen: 'editor', route: '/', title: 'Easter' })).toBeNull();
  });
});

describe('buildHelpReplay', () => {
  it('puts device steps on Halley’s clock and joins server lines by request id', () => {
    const r = buildHelpReplay({
      code: 'HLP-7K2Q-M4XA',
      events: caseEvents(),
      server: [
        { ts: new Date(T + 6030).toISOString(), component: 'control-plane', level: 'error', code: 'PUBLISH_FAILED', requestId: 'b-abc123-4', status: 502, msg: 'publish failed for Margaret' },
        { ts: new Date(T + 9000).toISOString(), component: 'supervisor', level: 'info', code: 'RUNNER_EXITED', requestId: null },
      ],
    });
    expect(HelpReplaySchema.safeParse(r).success).toBe(true);
    expect(r.clock).toEqual({ offsetMs: 5001, source: 'requests', samples: 2 });
    const post = r.steps.find((s) => s.requestId === 'b-abc123-4')!;
    expect(post.at).toBe(T + 1020 + 5001);
    expect(post.failed).toBe(true);
    expect(r.failure).toBe(post.i);
    expect(post.server).toEqual([0]);
    expect(r.server[0]!.step).toBe(post.i);
    expect(r.server[1]!.step).toBeNull();
    // GET 200s are not steps
    expect(r.steps.some((s) => s.requestId === 'b-abc123-5')).toBe(false);
    // The tap sees the frame and state before it
    const tap = r.steps.find((s) => s.kind === 'tap')!;
    expect(tap.frame).toBe(0);
    expect(tap.state).toBe(0);
    expect(tap.line).toBe('Tapped Publish.');
    expect(tap.masked).toBe('tap button `editor.publish`');
    expect(r.layers.b).toEqual({ state: 'present', count: 2, why: null });
    expect(r.layers.a.count).toBe(1);
    expect(r.notes).toContain(PREVIEW_NOT_RECORDED_NOTE);
  });

  it('a failure shows its own screen, taken just after it, not the keyframe before (fix round 1)', () => {
    const frameAfter = ev({ t: T + 1500, kind: 'dom', cause: 'failure', vw: 1280, vh: 800, scrollY: 0, nodes: [{ p: -1, tag: 'body', x: 0, y: 0, w: 1280, h: 800 }] });
    const r = buildHelpReplay({ code: 'HLP-7K2Q-M4XA', events: [...caseEvents(), frameAfter] });
    const post = r.steps.find((s) => s.requestId === 'b-abc123-4')!;
    expect(post.state).toBe(1);
    expect(post.frame).toBe(1);
    // Without a frame just after, the one before is kept
    const plain = buildHelpReplay({ code: 'HLP-7K2Q-M4XA', events: caseEvents() }).steps.find((s) => s.requestId === 'b-abc123-4')!;
    expect(plain.frame).toBe(0);
  });

  it('has no offset without requests', () => {
    const noReq = caseEvents().filter((e) => e.kind !== 'request');
    expect(clockOffset(noReq)).toEqual({ offsetMs: 0, source: 'none', samples: 0 });
  });

  it('says why a medium layer is missing', () => {
    const core = caseEvents().filter((e) => !isMediumEvent(e));
    const r = buildHelpReplay({ code: 'HLP-7K2Q-M4XA', events: core, layers: { a: { state: 'shed', why: 'Halley was short of room.' }, b: { state: 'evicted', why: 'Removed after 90 days.' } } });
    expect(r.layers.a).toEqual({ state: 'shed', count: 0, why: 'Halley was short of room.' });
    expect(r.layers.b.state).toBe('evicted');
    expect(r.steps.length).toBeGreaterThan(0);
  });

  it('masks every word', () => {
    const r = buildHelpReplay({
      code: 'HLP-7K2Q-M4XA',
      events: caseEvents(),
      server: [{ ts: new Date(T + 6030).toISOString(), component: 'control-plane', level: 'error', requestId: 'b-abc123-4', msg: 'publish failed for Margaret' }],
    });
    expect(JSON.stringify(r)).toContain('Margaret');
    const m = maskReplay(r);
    expect(m.masked).toBe(true);
    expect(JSON.stringify(m)).not.toContain('Margaret');
    expect(JSON.stringify(buildHelpReplay({ code: 'HLP-7K2Q-M4XA', events: caseEvents(), masked: true }))).not.toContain('Margaret');
  });
});

describe('storyboard and the step strip', () => {
  it('rings the control tapped and marks the failure', () => {
    const r = buildHelpReplay({ code: 'HLP-7K2Q-M4XA', events: caseEvents() });
    const panels = storyboard(r);
    const tap = panels.find((p) => r.steps[p.step]!.kind === 'tap')!;
    expect(tap.ring).toEqual({ x: 10, y: 20, w: 80, h: 30 });
    expect(panels.filter((p) => p.failure)).toHaveLength(1);
    expect(ringFor(r.frames[0]!.ev, 'nope')).toBeNull();
  });

  it('keeps the failure when there are more steps than panels', () => {
    const many: HelpEvent[] = [];
    for (let i = 0; i < 30; i++) many.push(ev({ t: T + i * 10, kind: 'tap', role: 'button', label: `thing-${i}` }));
    many.push(ev({ t: T + 400, kind: 'request', requestId: 'b-x-1', method: 'POST', route: '/api/x', outcome: 'http_error', status: 500 }));
    for (let i = 0; i < 5; i++) many.push(ev({ t: T + 500 + i, kind: 'tap', role: 'button', label: `after-${i}` }));
    const r = buildHelpReplay({ code: 'HLP-7K2Q-M4XA', events: many });
    const panels = storyboard(r, 6);
    expect(panels).toHaveLength(6);
    expect(panels.some((p) => p.failure)).toBe(true);
  });

  it('writes the masked strip line from exportable fields only', () => {
    const req = toExportableEvent(ev({ t: T, kind: 'request', requestId: 'b-a-1', method: 'POST', route: '/api/x', outcome: 'http_error', status: 500, ms: 12.4 }))!;
    expect(stepStripLine(req)).toBe('POST `/api/x` → 500 (12 ms) [`b-a-1`]');
    expect(stepStripLine(req, (k, v) => (k === 'id' ? null : v))).toBe('POST `/api/x` → 500 (12 ms) [`?`]');
  });
});

describe('why the preview loaded', () => {
  const load = (cause: 'open' | 'navigate' | 'file_change' | 'unexplained', sinceMs?: number) =>
    ({ v: 1, t: 1, seq: 1, kind: 'preview_load', cause, ...(sinceMs === undefined ? {} : { sinceMs }) }) as const;
  it('is a step of its own, except when another page was opened', () => {
    expect(stepStripLine(load('open'))).toBe('preview opened');
    expect(stepStripLine(load('navigate', 900))).toBeNull();
    expect(stepStripLine(load('unexplained', 20_140))).toBe('preview reloaded: unexplained (20.1 s after the previous load)');
  });
  it('keeps the changed files inside', () => {
    const ev = { ...load('file_change', 5), inside: { detail: 'src/pages/index.astro' } };
    expect(HelpEventSchema.parse(ev)).toEqual(ev);
    expect(JSON.stringify(toExportableEvent(ev))).not.toContain('index.astro');
  });
});

describe("the person's replay, in their words (fix round 1)", () => {
  const t0 = Date.parse('2026-12-15T11:00:00Z');
  const events = () => [
    ev({ t: t0, kind: 'screen', screen: 'editor', route: '/?session=:x' }),
    ev({ t: t0 + 100, kind: 'tap', role: 'button', label: 'help-button' }),
    ev({ t: t0 + 200, kind: 'intent', action: 'help.open' }),
    ev({ t: t0 + 300, kind: 'tap', role: 'button', label: 'help-card' }),
    ev({ t: t0 + 400, kind: 'tap', role: 'button', label: 'help-close' }),
    ev({ t: t0 + 500, kind: 'request', requestId: 'b-pp-1', method: 'POST', route: '/api/help/agent', outcome: 'ok', status: 200 }),
    ev({ t: t0 + 600, kind: 'tap', role: 'button', label: 'dashboard.new-edit' }),
    ev({ t: t0 + 700, kind: 'tap', role: 'button', label: 'editor.publish' }),
    ev({ t: t0 + 800, kind: 'request', requestId: 'b-pp-2', method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502 }),
  ];

  it('captions from Halley\'s own labels, never test ids; Help\'s own steps fold away', () => {
    const r = buildHelpReplay({ code: 'HLP-7K2Q-M4XA', events: events() });
    const lines = r.steps.map((s) => s.line);
    expect(lines.join(' ')).not.toMatch(/help type instead|help card\.|help close/);
    expect(lines).toContain('In Help: Close Help.');
    expect(lines).toContain('Tapped New edit.');
    expect(r.steps.filter((s) => s.help).length).toBe(3);
    expect(storyboard(r).some((p) => /Help/.test(p.line))).toBe(false);
  });

  it('the person\'s storyboard: their steps, no codes or times, and "This is where Halley stopped. Not you."', () => {
    const r = buildHelpReplay({ code: 'HLP-7K2Q-M4XA', events: events() });
    const panels = storyboard(r, 8, { person: true });
    expect(panels.map((p) => p.line)).toEqual(['You opened the editor.', 'You pressed New edit.', 'You pressed Publish.', 'This is where Halley stopped. Not you.']);
    expect(panels.at(-1)!.failure).toBe(true);
    expect(panels.map((p) => p.line).join(' ')).not.toMatch(/\d{3}|\d\d:\d\d/);
  });

  it('fix round 6: a tap and the step it started are told once, never as done when it failed', () => {
    const r = buildHelpReplay({
      code: 'HLP-7K2Q-M4XA',
      events: [
        ev({ t: T, kind: 'screen', screen: 'dashboard', route: '/' }),
        ev({ t: T + 1000, kind: 'tap', role: 'button', label: 'dashboard.new-edit' }),
        ev({ t: T + 1010, kind: 'intent', action: 'draft.create', ref: 'b-new001-2' }),
        ev({ t: T + 1020, kind: 'request', requestId: 'b-new001-2', method: 'POST', route: '/api/sessions', outcome: 'http_error', status: 500, ms: 40 }),
      ],
    });
    const lines = storyboard(r, 8, { person: true }).map((p) => p.line);
    expect(lines).toEqual(['You opened the list of drafts.', 'You pressed New edit.', 'This is where Halley stopped. Not you.']);
  });

  it('fix round 8: one rule on broken days: where Halley stopped is the first failed step drawn, even after a Help check failed first', () => {
    const r = buildHelpReplay({
      code: 'HLP-7K2Q-M4XA',
      events: [
        ev({ t: T, kind: 'screen', screen: 'dashboard', route: '/' }),
        ev({ t: T + 1000, kind: 'request', requestId: 'b-out001-1', method: 'GET', route: '/api/help/ping', outcome: 'timeout', ms: 5000 }),
        ev({ t: T + 7000, kind: 'request', requestId: 'b-out001-2', method: 'GET', route: '/', outcome: 'timeout', ms: 5000 }),
      ],
    });
    const panels = storyboard(r, 8, { person: true });
    expect(panels.map((p) => p.line)).not.toContain("That didn't go through.");
    expect(panels.filter((p) => p.failure)).toHaveLength(1);
    expect(panels.find((p) => p.failure)!.line).toBe('This is where Halley stopped. Not you.');
  });
});

describe("Help's own steps (fix round 7)", () => {
  it("Help's own taps are folded into \"used Help\", never a test id in the step strip", () => {
    expect(isHelpOwnEvent({ kind: 'tap', label: 'help-answer-publish' })).toBe(true);
    expect(isHelpOwnEvent({ kind: 'tap', label: 'editor.publish' })).toBe(false);
  });
});
