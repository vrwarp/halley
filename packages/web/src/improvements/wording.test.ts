import { REPORT_KINDS, REPORT_STATUSES } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { REPORT_KIND_WORDS, REPORT_STATUS_WORDS, WORDS_TO_AVOID, reportStatusTone, reportStatusWords } from './wording.js';

describe('plain words for every state', () => {
  it('has wording for every report status and kind', () => {
    for (const status of REPORT_STATUSES) {
      expect(REPORT_STATUS_WORDS[status], status).toBeTruthy();
      expect(reportStatusTone({ status }), status).toBeTruthy();
      expect(reportStatusWords({ status }), status).toMatch(/\S/);
    }
    expect(Object.keys(REPORT_STATUS_WORDS).sort()).toEqual([...REPORT_STATUSES].sort());
    for (const kind of REPORT_KINDS) expect(REPORT_KIND_WORDS[kind], kind).toBeTruthy();
  });

  it('uses the agreed words', () => {
    expect(REPORT_STATUS_WORDS.filed).toBe('Received');
    expect(REPORT_STATUS_WORDS.closed).toBe('Closed');
  });

  it('never uses the words people should not have to read', () => {
    for (const text of [...Object.values(REPORT_STATUS_WORDS), ...Object.values(REPORT_KIND_WORDS)]) {
      for (const word of [...WORDS_TO_AVOID, ' pr ']) {
        expect(` ${text.toLowerCase()} `, text).not.toContain(word);
      }
    }
  });
});
