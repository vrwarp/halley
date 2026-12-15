import { describe, expect, it } from 'vitest';
import { HelpApiError } from './api.js';
import { addToTray, flushTray, trayItems } from './tray.js';

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as Storage;
}

const body = { code: 'HLP-7K2Q-M4XA', moment: 'stuck' as const, source: 'button' as const };

describe('the waiting tray', () => {
  it('keeps steps Halley could not take and sends them in order when it is back', async () => {
    const s = memoryStorage();
    addToTray({ kind: 'file', code: body.code, at: 1, body }, s);
    addToTray({ kind: 'enrich', code: body.code, at: 2, body: { words: 'more' } }, s);
    const calls: string[] = [];
    let away = true;
    const api = {
      fileCase: async () => {
        if (away) throw new HelpApiError('away', 0);
        calls.push('file');
        return {} as never;
      },
      enrichCase: async () => {
        calls.push('enrich');
        return {} as never;
      },
    };
    expect(await flushTray(s, api)).toBe(0);
    expect(trayItems(s)).toHaveLength(2);
    away = false;
    expect(await flushTray(s, api)).toBe(2);
    expect(calls).toEqual(['file', 'enrich']);
    expect(trayItems(s)).toEqual([]);
  });

  it('drops a step Halley refused for good (it would never go)', async () => {
    const s = memoryStorage();
    addToTray({ kind: 'enrich', code: body.code, at: 1, body: { words: 'x' } }, s);
    const api = { fileCase: async () => ({}) as never, enrichCase: async () => Promise.reject(new HelpApiError('Not found', 404)) };
    expect(await flushTray(s, api)).toBe(1);
    expect(trayItems(s)).toEqual([]);
  });
});
