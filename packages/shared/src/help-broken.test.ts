import { describe, expect, it } from 'vitest';
import { deviceStorageLine } from './help-api.js';
import { clockTime, encodeHelpDigest, outageMessage, parseHelpDigest, phoneOf, practiceLine, verdictIsOutage, verdictLine, HELP_VERDICTS } from './help-broken.js';

describe('Halley Help on broken days (shared)', () => {
  it('the digest says the code, when, what, the verdict, where and which device, and nothing personal', () => {
    const d = { code: 'HLP-7K2Q-M4XA', at: Date.UTC(2026, 11, 15, 9, 14, 33), situation: 'server_unreachable', verdict: 'halley_not_answering' as const, route: '/p/:x/*', device: 'phone' as const };
    const line = encodeHelpDigest(d);
    expect(line).toBe('HLPD1 HLP-7K2Q-M4XA 20261215T0914Z server_unreachable halley_not_answering /p/:x/* phone');
    expect(parseHelpDigest(`Halley help report\n\n${line}\n-- sent from my phone`)).toEqual({ ...d, at: Date.UTC(2026, 11, 15, 9, 14) });
    // Anything that isn't Halley's own shape is dropped, never carried
    expect(encodeHelpDigest({ ...d, situation: 'Ruth Ashcombe', route: '/pages/ruth ashcombe' })).toBe('HLPD1 HLP-7K2Q-M4XA 20261215T0914Z general halley_not_answering - phone');
    expect(parseHelpDigest('HLPD1 not-a-code')).toBeNull();
  });

  it('every verdict has plain words that never blame', () => {
    for (const v of HELP_VERDICTS) {
      const line = verdictLine(v);
      expect(line.length).toBeGreaterThan(10);
      expect(line).not.toMatch(/error|failed|invalid|\byou did\b|!/i);
    }
    expect(verdictLine('halley_not_answering')).toBe("Your internet is fine. Halley's server isn't answering. That isn't your fault.");
    expect(verdictIsOutage('halley_unreachable')).toBe(true);
    expect(verdictIsOutage('phone_offline')).toBe(false);
  });

  it('one outage message, with plain clock times', () => {
    expect(outageMessage('2026-12-15T09:10:00Z', '2026-12-15T09:40:00Z', 'UTC')).toBe("Halley was down from 9:10 to 9:40. It's fixed. Your report helped.");
    expect(clockTime('2026-12-15T13:05:00Z', 'UTC')).toBe('13:05');
    expect(practiceLine({ state: 'server_502', label: "Halley's server answers with an error page (502)", since: '', until: '2026-12-15T10:42:00Z', by: 'Mark' }, 'UTC')).toBe("Practice: Halley's server answers with an error page (502). It turns itself off at 10:42.");
  });

  it('finds a phone number for Text and Call (from the number, or from how to reach them)', () => {
    expect(phoneOf({ phone: '01234 567890' })).toBe('01234567890');
    expect(phoneOf({ phone: '', how: 'Church office, +44 1234 567890, mornings' })).toBe('+441234567890');
    expect(phoneOf({ phone: '', how: 'Ask at the welcome desk' })).toBeNull();
  });

  it('says honestly what the device kept', () => {
    const base = { state: 'on' as const, storage: 'indexeddb' as const, storageReason: null, offReason: null, persisted: true, evicted: false, events: 1, approxBytes: 1, dropped: 0, overhead: 0, frozenCases: 0 };
    expect(deviceStorageLine(base)).toBeNull();
    expect(deviceStorageLine({ ...base, evicted: true })).toBe('Device storage was cleared; the trail is partial.');
    expect(deviceStorageLine({ ...base, state: 'memory_only', storage: 'memory', storageReason: 'quota_exceeded' })).toMatch(/storage was full/);
    expect(deviceStorageLine({ ...base, state: 'memory_only', storage: 'memory', storageReason: 'indexeddb_unavailable' })).toMatch(/private window/);
  });
});
