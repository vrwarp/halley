import { describe, expect, it } from 'vitest';
import {
  HELP_EVENT_KINDS,
  HELP_EVENT_SCHEMA_VERSION,
  normalizeStack,
  parseHelpEvent,
  routeTemplate,
  toExportableEvent,
  type HelpEvent,
} from './help-events.js';

const at = { v: HELP_EVENT_SCHEMA_VERSION, t: 1_765_000_000_000, seq: 1 };

const samples: HelpEvent[] = [
  { ...at, kind: 'screen', screen: 'editor', route: '/?session=:id' },
  { ...at, kind: 'intent', action: 'publish.start', ref: 'b-abc-12' },
  { ...at, kind: 'tap', role: 'button', label: 'publish-button' },
  {
    ...at,
    kind: 'request',
    requestId: 'b-abc-12',
    method: 'POST',
    route: '/api/sessions/:x/publish',
    outcome: 'http_error',
    status: 502,
    ms: 1200,
    echoedId: 'b-abc-12',
    serverTime: 1_765_000_000_500,
    clockOffsetMs: -40,
  },
  { ...at, kind: 'live_message', dir: 'out', type: 'prompt', msgId: 'm-abc-3' },
  { ...at, kind: 'live_connection', state: 'drop', code: 1006, attempt: 2 },
  { ...at, kind: 'preview_load', cause: 'file_change', sinceMs: 1200, inside: { detail: 'src/pages/index.astro' } },
  { ...at, kind: 'assistant_run', phase: 'start', runId: 'run_123' },
  {
    ...at,
    kind: 'error',
    source: 'boundary',
    name: 'TypeError',
    frames: [{ file: 'assets/index-C3x9.js', line: 1, col: 2345, fn: 'publishNow' }],
    inside: { message: "Cannot read 'title' of Ruth's page", stack: 'TypeError: …' },
  },
  { ...at, kind: 'freeze', ms: 2400 },
  { ...at, kind: 'console_error', name: 'Error', inside: { message: 'ruth@example.org failed' } },
  { ...at, kind: 'service_worker', event: 'update_found', version: 'abc123' },
  { ...at, kind: 'network', online: false, effectiveType: '3g', rttMs: 300 },
  {
    ...at,
    kind: 'device',
    os: 'ipados',
    browser: 'safari',
    browserMajor: 18,
    deviceClass: 'tablet',
    screenW: 1024,
    screenH: 1366,
    dpr: 2,
    standalone: true,
    deviceId: 'K7',
  },
  { ...at, kind: 'recorder', state: 'memory_only', reason: 'indexeddb_unavailable' },
  { ...at, kind: 'repeat', key: 'request:/api/sessions/:x/draft:503', count: 14, firstT: 1, lastT: 99 },
  // Replay medium layers (slice 6): B rebuilt from state, A a masked recording
  { ...at, kind: 'state', screen: 'editor', route: '/?session=:x', draft: { status: 'running', preview: 'ready', changes: 2 }, help: { card: 'short' }, controls: [{ label: 'editor.publish', disabled: true }], inside: { title: 'Easter', turns: [{ who: 'person', text: 'Add the photos' }] } },
  { ...at, kind: 'dom', cause: 'tap', vw: 390, vh: 844, scrollY: 0, nodes: [{ p: -1, tag: 'body', x: 0, y: 0, w: 390, h: 844 }, { p: 0, tag: 'p', x: 4, y: 4, w: 100, h: 20, text: 12, ti: 0 }], inside: { texts: ['Hello Easter'] } },
];

describe('help events', () => {
  it('has a sample for every kind, and every sample parses', () => {
    expect(new Set(samples.map((s) => s.kind))).toEqual(new Set(HELP_EVENT_KINDS));
    for (const s of samples) expect(parseHelpEvent(s), s.kind).not.toBeNull();
  });

  it('rejects free text in exportable fields', () => {
    expect(parseHelpEvent({ ...at, kind: 'tap', role: 'button', label: 'Open Ruth Smith’s page' })).toBeNull();
    expect(parseHelpEvent({ ...at, kind: 'intent', action: 'Publish my page now' })).toBeNull();
    expect(parseHelpEvent({ ...at, kind: 'error', source: 'caught', name: 'Ruth broke it', frames: [] })).toBeNull();
    expect(parseHelpEvent({ ...at, kind: 'screen', screen: 'editor', route: '/about us' })).toBeNull();
    expect(parseHelpEvent({ ...at, kind: 'screen', screen: 'editor', route: '/x', note: 'free text' })).toBeNull();
    expect(parseHelpEvent({ ...at, v: 2, kind: 'freeze', ms: 1 })).toBeNull();
  });

  it('drops inside-only text by construction when exporting', () => {
    for (const s of samples) {
      const out = toExportableEvent(s);
      expect(out, s.kind).not.toBeNull();
      expect(JSON.stringify(out)).not.toMatch(/Ruth|example\.org|inside/);
    }
  });

  it('turns paths into route templates without ids or page names', () => {
    expect(routeTemplate('/api/sessions/7f3c2a/publish')).toBe('/api/sessions/:x/publish');
    expect(routeTemplate('https://halley.local/api/sessions/abc/files/src/pages/ruth.astro?x=1')).toBe(
      '/api/sessions/:x/files/:x/pages/:x',
    );
    expect(routeTemplate('/p/abc123/staff/ruth-smith/')).toBe('/p/:x/*');
    expect(routeTemplate('/api/health')).toBe('/api/health');
    expect(routeTemplate('/api/help/cases/42/messages')).toBe('/api/help/cases/:x/messages');
  });

  it('normalises browser and server stacks to Halley frames only', () => {
    const chrome = [
      'TypeError: x is undefined',
      '    at publishNow (https://halley.church.org/assets/index-C3x9.js:1:2345)',
      '    at https://cdn.example.com/lib.js:3:4',
      '    at async onClick (https://halley.church.org/assets/index-C3x9.js:1:999)',
    ].join('\n');
    expect(normalizeStack(chrome)).toEqual([
      { file: 'assets/index-C3x9.js', line: 1, col: 2345, fn: 'publishNow' },
      { file: '<external>' },
      { file: 'assets/index-C3x9.js', line: 1, col: 999, fn: 'onClick' },
    ]);
    const safari = 'publishNow@https://h.local/assets/index-C3x9.js:1:20\n@https://h.local/src/App.tsx?t=1:4:5';
    expect(normalizeStack(safari)).toEqual([
      { file: 'assets/index-C3x9.js', line: 1, col: 20, fn: 'publishNow' },
      { file: 'src/App.tsx', line: 4, col: 5 },
    ]);
    const node = [
      'Error: boom',
      '    at PublishService.run (/home/ruth/halley/packages/control-plane/dist/routes/publish.js:10:5)',
      '    at /app/node_modules/hono/dist/hono.js:1:1',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
    ].join('\n');
    expect(normalizeStack(node)).toEqual([
      { file: 'control-plane/dist/routes/publish.js', line: 10, col: 5, fn: 'PublishService.run' },
      { file: '<external>' },
    ]);
    expect(JSON.stringify(normalizeStack(node))).not.toContain('ruth');
  });
});

describe('frozen cases', () => {
  it('parses a frozen case with its events', async () => {
    const { FrozenCaseSchema } = await import('./help-events.js');
    const ok = FrozenCaseSchema.safeParse({
      v: 1,
      code: 'HLP-7K2Q-M4XA',
      createdAt: 1,
      expiresAt: 2,
      deviceId: 'K7',
      trigger: { kind: 'http_5xx', requestId: 'b-abc-1', route: '/api/sessions/:x/publish', method: 'POST', status: 502, action: 'publish.start' },
      events: samples,
    });
    expect(ok.success, JSON.stringify(ok.error?.issues?.slice(0, 2))).toBe(true);
    expect(FrozenCaseSchema.safeParse({ v: 1, code: 'HLP-0000-1111', createdAt: 1, expiresAt: 2, deviceId: 'K7', trigger: { kind: 'manual' }, events: [] }).success).toBe(false);
  });
});
