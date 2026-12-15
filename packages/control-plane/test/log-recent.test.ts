import { describe, expect, it, vi } from 'vitest';
import { logger, recentLogLines, redactSecrets } from '../src/log.js';

describe('recent log lines for the admin download', () => {
  it('blanks tokens, keys and secret fields, and leaves the rest alone', () => {
    const line = JSON.stringify({
      msg: 'GitHub said no',
      header: 'Authorization: Bearer abcdefghij0123456789',
      note: 'token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 and sk-ant-api03-abcdefghijkl and github_pat_11ABCDEFG0123456789_abc',
      developerToken: 'plain-secret-value',
      apiKey: 'another "quoted" one',
      password: 'hunter2',
      inputTokens: 1500,
      report: 'The save button does nothing',
    });
    const out = redactSecrets(line);
    for (const secret of ['abcdefghij0123456789', 'ghp_ABCDEFGHIJ', 'sk-ant-api03', 'github_pat_11', 'plain-secret-value', 'another', 'hunter2']) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('Bearer [redacted]');
    expect(out).toContain('"developerToken":"[redacted]"');
    // Not secrets: counts and ordinary text stay as they are
    expect(out).toContain('"inputTokens":1500');
    expect(out).toContain('The save button does nothing');
    expect(() => JSON.parse(out)).not.toThrow();
  });

  it('keeps the newest lines, blanked, oldest first', () => {
    const quiet = [vi.spyOn(console, 'log').mockImplementation(() => {}), vi.spyOn(console, 'error').mockImplementation(() => {})];
    logger.info('recent-log test: first', { secretToken: 'should-not-be-kept-1234' });
    for (let i = 0; i < 1600; i++) logger.info('recent-log test: filler', { i });
    logger.warn('recent-log test: last');
    for (const spy of quiet) spy.mockRestore();
    const lines = recentLogLines();
    expect(lines.length).toBe(1500);
    expect(lines.at(-1)).toContain('recent-log test: last');
    // The first line was pushed out by the newer ones
    expect(lines.some((l) => l.includes('recent-log test: first'))).toBe(false);
    expect(lines.join('\n')).not.toContain('should-not-be-kept-1234');
  });
});
