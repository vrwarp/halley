import { describe, expect, it } from 'vitest';
import {
  REFERENCE_CODE_ALPHABET,
  isReferenceDeviceId,
  makeReferenceCode,
  newReferenceDeviceId,
  normalizeReferenceCode,
  parseReferenceCode,
} from './reference-code.js';

const seq = (values: number[]) => {
  let i = 0;
  return () => values[i++ % values.length]!;
};

describe('reference codes', () => {
  it('uses an alphabet without look-alike characters', () => {
    expect(REFERENCE_CODE_ALPHABET).toHaveLength(24);
    for (const c of '01OILBSZGQUV') expect(REFERENCE_CODE_ALPHABET).not.toContain(c);
  });

  it('makes a short code that encodes the day and the device', () => {
    const at = Date.UTC(2026, 11, 15, 10, 4);
    const code = makeReferenceCode({ atMs: at, deviceId: 'K7', random: () => 0.5 });
    expect(code).toMatch(/^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/);
    expect(parseReferenceCode(code)).toEqual({ day: '2026-12-15', deviceId: 'K7', random: expect.any(String) });
  });

  it('works for the first and a far day', () => {
    expect(parseReferenceCode(makeReferenceCode({ atMs: Date.UTC(2025, 0, 1), deviceId: '22' }))?.day).toBe('2025-01-01');
    expect(parseReferenceCode(makeReferenceCode({ atMs: Date.UTC(2060, 5, 30), deviceId: 'YY' }))?.day).toBe('2060-06-30');
  });

  it('never repeats a code the device already made', () => {
    const taken = new Set<string>();
    const at = Date.UTC(2026, 11, 15);
    for (let i = 0; i < 300; i++) {
      const code = makeReferenceCode({ atMs: at, deviceId: 'AC', taken, random: seq([0.1, 0.1, 0.1, 0.2, 0.3, Math.random()]) });
      expect(taken.has(code)).toBe(false);
      taken.add(code);
    }
  });

  it('reads codes as people give them and rejects a wrong character', () => {
    const code = makeReferenceCode({ atMs: Date.UTC(2026, 11, 15), deviceId: 'K7', random: () => 0.31 });
    const body = code.slice(4).replace('-', '');
    expect(normalizeReferenceCode(code.toLowerCase())).toBe(code);
    expect(normalizeReferenceCode(` hlp ${body.slice(0, 4)} ${body.slice(4)} `)).toBe(code);
    expect(normalizeReferenceCode(body)).toBe(code);
    // Every single-character change is caught by the check character
    for (let i = 0; i < 8; i++) {
      for (const c of REFERENCE_CODE_ALPHABET) {
        if (c === body[i]) continue;
        const wrong = body.slice(0, i) + c + body.slice(i + 1);
        expect(normalizeReferenceCode(wrong)).toBeNull();
      }
    }
    expect(normalizeReferenceCode('HLP-1234-5678')).toBeNull();
    expect(normalizeReferenceCode('HLP-7K2Q')).toBeNull();
  });

  it('maps spoken look-alikes back', () => {
    const code = makeReferenceCode({ atMs: Date.UTC(2026, 11, 15), deviceId: '82', random: () => 0 });
    const spoken = code.replace(/8/g, 'B').replace(/2/g, 'Z');
    expect(normalizeReferenceCode(spoken)).toBe(code);
  });

  it('device ids', () => {
    const id = newReferenceDeviceId();
    expect(isReferenceDeviceId(id)).toBe(true);
    expect(isReferenceDeviceId('O1')).toBe(false);
    expect(() => makeReferenceCode({ atMs: 0, deviceId: 'zz' })).toThrow();
  });
});
