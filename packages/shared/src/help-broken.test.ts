import { describe, expect, it } from 'vitest';
import { deviceStorageLine } from './help-api.js';
import { clockTime, outageMessage, practiceLine, verdictIsOutage, verdictLine, HELP_VERDICTS } from './help-broken.js';

describe('Halley Help on broken days (shared)', () => {
  // Decision 70 (cut): the HLPD1 digest and its tests went; help-scope-cuts.test.ts keeps it gone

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
    expect(outageMessage('2026-12-15T09:10:00Z', '2026-12-15T09:40:00Z', 'UTC')).toBe('Halley was down from 9:10 to 9:40. Halley is working again. Thank you for telling us.');
    expect(clockTime('2026-12-15T13:05:00Z', 'UTC')).toBe('13:05');
    expect(practiceLine({ state: 'server_502', label: "Halley's server answers with an error page (502)", since: '', until: '2026-12-15T10:42:00Z', by: 'Mark' }, 'UTC')).toBe("Practice: Halley's server answers with an error page (502). The practice ends at 10:42.");
    expect(practiceLine({ state: 'real_stop', label: 'Halley really stops', since: '', until: '2026-12-15T08:45:00Z', by: 'Mark' }, 'UTC')).toBe('Practice: Halley stops in a few seconds and is back by about 8:45.');
    // Fix round 5: once the announced moment has passed, it has stopped
    const stop = { state: 'real_stop' as const, label: 'Halley really stops', since: '2026-12-15T08:40:00Z', until: '2026-12-15T08:45:00Z', by: 'Mark' };
    expect(practiceLine(stop, 'UTC', Date.parse('2026-12-15T08:40:05Z'))).toBe('Practice: Halley stops in a few seconds and is back by about 8:45.');
    expect(practiceLine(stop, 'UTC', Date.parse('2026-12-15T08:41:00Z'))).toBe('Practice: Halley is stopped on purpose and is back by about 8:45.');
    // "again" only when the page saw Halley away
    expect(verdictLine('halley_answering')).toBe('Halley is answering.');
    expect(verdictLine('halley_answering', { again: true })).toBe('Halley is answering again.');
  });

  // Decision 51 (descoped): contacts are email only; the phone-number finder was removed with its test

  it('says honestly what the device kept', () => {
    const base = { state: 'on' as const, storage: 'indexeddb' as const, storageReason: null, offReason: null, persisted: true, evicted: false, events: 1, approxBytes: 1, dropped: 0, overhead: 0, frozenCases: 0 };
    expect(deviceStorageLine(base)).toBeNull();
    expect(deviceStorageLine({ ...base, evicted: true })).toBe('Device storage was cleared; the trail is partial.');
    expect(deviceStorageLine({ ...base, state: 'memory_only', storage: 'memory', storageReason: 'quota_exceeded' })).toMatch(/storage was full/);
    expect(deviceStorageLine({ ...base, state: 'memory_only', storage: 'memory', storageReason: 'indexeddb_unavailable' })).toMatch(/private window/);
  });
});
