import { HELP_EVENT_SCHEMA_VERSION, type HelpEvent, type HelpLensResult, type HelpServerLens } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { HelpApiError } from '../api.js';
import { deviceLines, failedFromCase, failedNoun, failedFromSituation, lightsSentence, recorderLine, runLights, type LightsDeps } from './lights.js';

const ok = (lens: HelpServerLens, over: Partial<HelpLensResult> = {}): HelpLensResult => ({ lens, state: 'ok', code: 'fine', ms: 3, checkedAt: '', facts: {}, ...over });

function deps(lenses: Partial<Record<HelpServerLens, HelpLensResult | Error>>, over: Partial<LightsDeps> = {}): LightsDeps {
  let t = 1_000;
  return {
    sessionId: 's1',
    events: () => [],
    recorderStatus: () => null,
    online: () => true,
    now: () => (t += 10),
    storageEstimate: async () => null,
    memory: () => null,
    lens: async (name) => {
      const r = lenses[name] ?? ok(name);
      if (r instanceof Error) throw r;
      return r;
    },
    ...over,
  };
}

const ev = (t: number, rest: Record<string, unknown>) => ({ v: HELP_EVENT_SCHEMA_VERSION, t, seq: t, ...rest }) as HelpEvent;

describe('the lights', () => {
  it('says it in one sentence, with the chain and real timings behind it', async () => {
    const r = await runLights(deps({ preview: ok('preview', { state: 'down', code: 'preview_stopped' }) }));
    expect(r.sentence).toBe("Your phone and the server are fine; your draft's preview stopped.");
    expect(r.lights.map((l) => l.lens)).toEqual(['phone', 'server', 'draft', 'preview', 'assistant', 'email', 'github']);
    expect(r.lights.find((l) => l.lens === 'preview')).toMatchObject({ state: 'down', code: 'preview_stopped' });
    expect(r.lights.find((l) => l.lens === 'server')!.ms).toBeGreaterThan(0);
  });

  it('keeps "no answer in 2 seconds" apart from "down"', async () => {
    const r = await runLights(deps({ assistant: new DOMException('slow', 'TimeoutError'), github: new HelpApiError('x', 502) }));
    expect(r.byLens.assistant).toMatchObject({ state: 'no_answer', code: 'no_answer_in_time' });
    expect(r.byLens.github).toMatchObject({ state: 'down', code: 'http_502' });
    expect(r.sentence).toContain("the assistant didn't answer in time");
  });

  it('says plainly when the assistant has done its work for the day, and when others had trouble', async () => {
    const r = await runLights(
      deps({
        assistant: ok('assistant', { state: 'degraded', code: 'allowance_used' }),
        'recent-errors': ok('recent-errors', { state: 'degraded', code: 'others_had_trouble', facts: { otherPeople: 2, 'situation.preview_not_loading': 2 } }),
      }, { situation: () => 'preview_not_loading' }),
    );
    expect(r.sentence).toBe("Your phone and the server are fine; today's AI assistant limit has been reached. Two others had preview trouble in the last hour.");
    // Fix round 4: others count only when they had the same kind of trouble as this case
    const other = await runLights(
      deps({
        assistant: ok('assistant', { state: 'degraded', code: 'allowance_used' }),
        'recent-errors': ok('recent-errors', { state: 'degraded', code: 'others_had_trouble', facts: { otherPeople: 2, 'situation.preview_not_loading': 2 } }),
      }, { situation: () => 'publish_failed' }),
    );
    expect(other.sentence).toBe("Your phone and the server are fine; today's AI assistant limit has been reached.");
  });

  it('when the server is away, the device lenses speak', async () => {
    const events = [
      ev(Date.parse('2026-12-15T09:12:00'), { kind: 'request', requestId: 'b-1', method: 'GET', route: '/api/sessions', outcome: 'ok', status: 200 }),
      ev(Date.now() - 60_000, { kind: 'request', requestId: 'b-2', method: 'GET', route: '/api/sessions', outcome: 'http_error', status: 502 }),
      ev(Date.now() - 30_000, { kind: 'live_connection', state: 'drop' }),
    ];
    const r = await runLights(deps({ health: new HelpApiError('gone', 0) }, { events: () => events, recorderStatus: () => ({ state: 'memory_only', storage: 'memory', storageReason: 'indexeddb_unavailable', offReason: null, persisted: null, evicted: false, events: 3, approxBytes: 10, dropped: 0, overhead: 0, frozenCases: 0 }) }));
    expect(r.byLens.server).toMatchObject({ state: 'down', code: 'unreachable' });
    expect(r.byLens.draft).toMatchObject({ state: 'unknown', code: 'server_away' });
    expect(r.sentence).toBe("Your phone is fine; Halley's server isn't answering. That isn't your fault. I last heard from it at 09:12.");
    const lines = deviceLines(r.device);
    expect(lines).toContain('Halley last answered at 09:12.');
    expect(lines.some((l) => /1 request failed in the last 10 minutes \(502\)/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith('The live connection dropped at'))).toBe(true);
    expect(lines).toContain("I can't keep notes on this device, so I only know about the last few minutes.");
  });

  it('a phone that is offline is the first thing it says', async () => {
    const r = await runLights(deps({}, { online: () => false }));
    expect(r.byLens.phone).toMatchObject({ state: 'down' });
    expect(r.sentence).toMatch(/^Your phone isn't online right now/);
  });

  it('with no draft open, the draft lights are not applicable and nothing is asked', async () => {
    const asked: string[] = [];
    const d = deps({});
    const r = await runLights({ ...d, sessionId: null, lens: async (n, s) => (asked.push(n), d.lens!(n, s)) });
    expect(asked).not.toContain('draft');
    expect(r.byLens.draft).toMatchObject({ state: 'not_applicable' });
    expect(r.sentence).toBe('Your phone and the server are fine, and so is everything else checked.');
  });

  it('lightsSentence never blames and stays one sentence-ish', () => {
    const s = lightsSentence({
      byLens: { phone: { lens: 'phone', state: 'ok', code: 'online', ms: null }, server: { lens: 'server', state: 'no_answer', code: 'no_answer_in_time', ms: 2000 } },
      device: { online: true, lastHeardAt: null, recentFailures: { count: 0, statuses: [] }, connectionDroppedAt: null, storage: null, memoryPressure: null, recorder: null, cantKeepNotes: false, evicted: false },
      others: null,
      lastHeard: null,
    });
    expect(s).toBe("Your phone is fine; Halley's server didn't answer in time. That isn't your fault.");
  });
});

describe('the lights never state a cause they did not measure (fix round 1)', () => {
  it('fix round 4: opened by a failure with no failed request (a crash), never "everything is fine"', async () => {
    const r = await runLights(deps({}, { fromFailure: () => true }));
    expect(r.sentence).toBe("Your phone and Halley's server answer now, so I couldn't see why yet.");
    expect(r.sentence).not.toMatch(/fine/);
  });

  const failed = { action: 'publish.start', route: '/api/sessions/:x/publish', status: 502, at: 5_000 };

  it('a request that just failed is named first; all green beside it says "I couldn\'t see why yet"', async () => {
    const r = await runLights(deps({}, { failed: () => failed }));
    expect(r.failed).toEqual(failed);
    // Fix round 4: a 5xx may come from in front of Halley, so not "on Halley's side"
    expect(r.sentence).toBe("Publishing didn't go through. Your phone is fine, and everything I can check answers now, so I couldn't see why yet.");
    expect(r.sentence).not.toMatch(/everything else I can check/);
  });

  it('with another light down, the failure comes first and the light second', async () => {
    const r = await runLights(deps({ preview: ok('preview', { state: 'down' }) }, { failed: () => ({ ...failed, status: 0 }) }));
    expect(r.sentence).toBe("Publishing didn't get an answer from Halley's server. Your phone and the server are fine; your draft's preview stopped.");
  });

  it('the failure comes from the frozen case: its trigger, or the failed request before "That didn\'t work"', () => {
    const base = { v: HELP_EVENT_SCHEMA_VERSION, code: 'HLP-7K2Q-M4XA', createdAt: 10_000, expiresAt: 0, deviceId: '7K' } as const;
    expect(failedFromCase({ ...base, trigger: { kind: 'http_5xx', status: 502, route: '/api/x', action: 'publish.start' }, events: [] })).toEqual({ action: 'publish.start', route: '/api/x', status: 502, at: 10_000 });
    const events = [ev(9_000, { kind: 'request', requestId: 'b-a-1', method: 'POST', route: '/api/sessions/:x/publish', outcome: 'http_error', status: 502 })];
    expect(failedFromCase({ ...base, trigger: { kind: 'manual', action: 'publish.start' }, events })).toEqual({ action: 'publish.start', route: '/api/sessions/:x/publish', status: 502, at: 9_000 });
    expect(failedFromCase({ ...base, trigger: { kind: 'manual', action: 'assistant.send' }, events: [] })).toBeNull();
  });

  it('fix round 3 (theme L): with Help\'s notes off, a failed publish is still named, never "everything is fine"', async () => {
    const unseen = failedFromSituation('publish_failed', true, 7_000);
    expect(unseen).toEqual({ action: 'publish.start', route: null, status: 0, at: 7_000, unseen: true });
    // Only when the notes are off (with them on, the frozen case says what failed)
    expect(failedFromSituation('publish_failed', false, 7_000)).toBeNull();
    const r = await runLights(deps({}, { failed: () => unseen }));
    expect(r.sentence).toBe("Publishing didn't go through. I can't see why: Help's notes are switched off on this device. Your phone and Halley's server answer now.");
    expect(r.sentence).not.toMatch(/fine, and so is everything/);
  });

  // Changed by design (decision 65): no admin switch; "off" is only the recorder protecting the device
  it('the recorder turning itself off is not the person\'s fault', () => {
    const rec = (over: object) => ({ state: 'off', storage: 'indexeddb', storageReason: null, offReason: 'own_errors', persisted: null, evicted: false, events: 0, approxBytes: 0, dropped: 0, overhead: 0, frozenCases: 0, ...over }) as never;
    expect(recorderLine({ cantKeepNotes: true, recorder: rec({}) })).toBe('I stopped keeping notes to keep this device quick, so I only know about the last few minutes.');
    expect(recorderLine({ cantKeepNotes: true, recorder: rec({ state: 'memory_only', storage: 'memory', offReason: null }) })).toBe("I can't keep notes on this device, so I only know about the last few minutes.");
  });

  it('fix round 6: on a computer the sentence never says "Your phone"', () => {
    const device = { online: true, lastHeardAt: null, recentFailures: { count: 0, statuses: [] }, connectionDroppedAt: null, storage: null, memoryPressure: null, recorder: null, cantKeepNotes: false, evicted: false, kind: 'desktop' as const };
    const s = lightsSentence({ byLens: { server: { lens: 'server', state: 'ok' } as never }, device, others: null, lastHeard: null, fromFailure: true });
    expect(s).toBe("This computer and Halley's server answer now, so I couldn't see why yet.");
    expect(deviceLines(device)[0]).toBe('This computer is online.');
  });

  it('fix round 7: New edit failing reads "Starting your draft", as its headline "A draft wouldn\'t open or start" says', () => {
    expect(failedNoun({ action: 'draft.create', route: '/api/sessions' })).toBe('Starting your draft');
    expect(failedNoun({ action: 'draft.wake', route: '/api/sessions/:x/wake' })).toBe('Opening your draft');
  });
});
