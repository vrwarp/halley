// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addToTray, expectedSendLine, flushTray, memoryTrayStore, rememberClockOffset, rememberIdentity, trayItems, trayStore, setTrayStore, waitingLine, type TraySendResult } from './tray.js';

const body = { code: 'HLP-7K2Q-M4XA', moment: 'stuck' as const, source: 'button' as const };

afterEach(() => {
  setTrayStore(null);
  localStorage.clear();
  vi.useRealTimers();
});

describe('the waiting tray', () => {
  it('keeps steps Halley could not take and sends them in order when it is back', async () => {
    const store = memoryTrayStore();
    await addToTray({ kind: 'file', code: body.code, at: 1, body }, store);
    await addToTray({ kind: 'enrich', code: body.code, at: 2, body: { words: 'more' } }, store);
    const calls: string[] = [];
    let away = true;
    const send = async (item: { kind: string }): Promise<TraySendResult> => {
      if (away) return 'wait';
      calls.push(item.kind);
      return 'sent';
    };
    expect(await flushTray({ store, send })).toBe(0);
    expect(await trayItems(store)).toHaveLength(2);
    away = false;
    expect(await flushTray({ store, send })).toBe(2);
    expect(calls).toEqual(['file', 'enrich']);
    expect(await trayItems(store)).toEqual([]);
  });

  it('a waiting case goes with the replay frames the phone still holds, once it is in (fix round 1)', async () => {
    const store = memoryTrayStore();
    await addToTray({ kind: 'file', code: body.code, at: 1, body }, store);
    await addToTray({ kind: 'enrich', code: body.code, at: 2, body: { words: 'more' } }, store);
    const order: string[] = [];
    const n = await flushTray({ store, send: async (i) => (order.push(i.kind), 'sent'), replay: async (code) => void order.push(`replay ${code}`) });
    expect(n).toBe(2);
    expect(order).toEqual(['file', `replay ${body.code}`, 'enrich']);
    // Not sent: no replay
    await addToTray({ kind: 'file', code: 'HLP-7K2Q-M4XB', at: 3, body: { ...body, code: 'HLP-7K2Q-M4XB' } }, store);
    const replays: string[] = [];
    await flushTray({ store, send: async () => 'wait', replay: async (code) => void replays.push(code) });
    expect(replays).toEqual([]);
  });

  it('drops a step Halley refused for good (it would never go)', async () => {
    const store = memoryTrayStore();
    await addToTray({ kind: 'enrich', code: body.code, at: 1, body: { words: 'x' } }, store);
    expect(await flushTray({ store, send: async () => 'refused' })).toBe(0);
    expect(await trayItems(store)).toEqual([]);
  });

  // Changed by design (decisions 62 and 63): no tray id for the server to take a step once, and no identity
  it('marks each step with when it happened and the clock offset, and nothing else', async () => {
    const store = memoryTrayStore();
    rememberClockOffset(1234);
    rememberIdentity({ email: 'ruth@example.org', name: 'Ruth', role: 'editor' });
    const filed = await addToTray({ kind: 'file', code: body.code, at: 1000, body: { ...body, queued: { at: 1000, sentAt: 1000, clockOffsetMs: 0, verdict: 'halley_not_answering' } } }, store);
    const more = await addToTray({ kind: 'enrich', code: body.code, at: 2000, body: { words: 'x' } }, store);
    expect(filed!.kind === 'file' && filed!.body.queued).toEqual({ at: 1000, sentAt: 1000, clockOffsetMs: 1234, verdict: 'halley_not_answering' });
    expect(more!.kind === 'enrich' && more!.body).toEqual({ words: 'x' });
  });

  it('an office-log step waiting for staff to sign in does not hold up the rest', async () => {
    const store = memoryTrayStore();
    await addToTray({ kind: 'file', code: 'HLP-7K2Q-M4XA', at: 1, body: { ...body, onBehalfOf: 'Ruth' } }, store);
    await addToTray({ kind: 'file', code: 'HLP-7K2Q-M4XC', at: 2, body: { ...body, code: 'HLP-7K2Q-M4XC' } }, store);
    const sent = await flushTray({ store, send: async (i) => (i.kind === 'file' && i.body.onBehalfOf ? 'signin' : 'sent') });
    expect(sent).toBe(1);
    const left = await trayItems(store);
    expect(left.map((i) => i.code)).toEqual(['HLP-7K2Q-M4XA']);
    expect(left[0]!.lastError).toBe('signin');
  });

  // Changed by design (decision 62): no move from an older tray
  it('lives in IndexedDB, shared with the help page, and leaves an older tray alone', async () => {
    localStorage.setItem('halley.help.tray', JSON.stringify([{ kind: 'file', code: body.code, at: 5, body }]));
    setTrayStore(null);
    const store = trayStore();
    expect(store.kind).toBe('indexeddb');
    await new Promise((r) => setTimeout(r, 20));
    expect(await trayItems(store)).toEqual([]);
  });

  // Changed by design (decision 62): no random wait; the page sends as soon as Halley answers
  it('sends at once when asked, with no random wait', async () => {
    const store = memoryTrayStore();
    await addToTray({ kind: 'file', code: body.code, at: 1, body }, store);
    const send = vi.fn(async (): Promise<TraySendResult> => 'sent');
    expect(await flushTray({ store, send })).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  // Changed by design (decision 62): the page sends it, so the line is the same on every device
  it('is honest about when it sends: while this page is open, or next time Halley opens', () => {
    expect(expectedSendLine()).toBe("I'll send this as soon as Halley is back while this page is open, or next time you open Halley.");
    expect(waitingLine(1)).toBe('1 message waiting to send');
    expect(waitingLine(2)).toBe('2 messages waiting to send');
  });
});

describe('saying once that a waiting report went (fix round 1)', () => {
  it('a report gone from the tray since the last look is returned once', async () => {
    const { sentSinceLastLook } = await import('./tray.js');
    localStorage.clear();
    const item = (code: string, kind: 'file' | 'enrich' = 'file') => ({ id: code + kind, order: 1, kind, code, at: 1_000, body: {} }) as never;
    expect(sentSinceLastLook([item('HLP-7K2Q-M4XA'), item('HLP-7K2Q-M4XA', 'enrich')])).toEqual([]);
    expect(sentSinceLastLook([])).toEqual([{ code: 'HLP-7K2Q-M4XA', at: 1_000 }]);
    expect(sentSinceLastLook([])).toEqual([]);
  });
});

describe('the replay goes with a waiting case (fix round 1 leftover)', () => {
  it('the frames kept with the case when it was left are sent with it, not whatever the phone holds later', async () => {
    const store = memoryTrayStore();
    const frames = [{ v: 1, t: 1, seq: 1, kind: 'dom', vw: 390, vh: 844, nodes: [] }] as unknown as NonNullable<Parameters<typeof addToTray>[0]['replay']>;
    await addToTray({ kind: 'file', code: 'HLP-7K2Q-M4XA', at: 1, body: { code: 'HLP-7K2Q-M4XA', moment: 'most_broken', source: 'help_page', situation: 'server_unreachable', evidence: {}, answers: [] }, replay: frames }, store);
    expect((await trayItems(store))[0]!.replay).toEqual(frames);
    const replay = vi.fn(async () => {});
    await flushTray({ store, send: async () => 'sent', replay });
    expect(replay).toHaveBeenCalledWith('HLP-7K2Q-M4XA', frames);
  });

  it('fix round 5: a report the office filed for someone else carries no replay from the office computer', async () => {
    const store = memoryTrayStore();
    await addToTray({ kind: 'file', code: 'HLP-7K2Q-M4XB', at: 1, body: { code: 'HLP-7K2Q-M4XB', moment: 'most_broken', source: 'office_log', situation: 'server_unreachable', evidence: {}, answers: [], onBehalfOf: 'Margaret' } }, store);
    const replay = vi.fn(async () => {});
    expect(await flushTray({ store, send: async () => 'sent', replay })).toBe(1);
    expect(replay).not.toHaveBeenCalled();
  });
});
