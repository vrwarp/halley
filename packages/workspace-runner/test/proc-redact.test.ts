import { describe, expect, it } from 'vitest';
import { processResultError, redactSecrets } from '../src/proc.js';

describe('command errors never show credentials', () => {
  it('hides the bearer token in a failed git fetch', () => {
    const secret = 'test-secret-0123456789abcdefghijklmnop';
    const err = processResultError(
      'git',
      ['-c', 'safe.directory=*', '-c', `http.extraHeader=Authorization: Bearer ${secret}`, 'fetch', 'origin'],
      { code: 128, signal: null, stdout: '', stderr: `fatal: Authorization: Bearer ${secret} rejected` },
    );
    expect(err.message).not.toContain(secret);
    expect(err.message).toContain('Authorization: Bearer [redacted]');
    expect(err.message).toContain('fetch origin');
  });

  it('hides passwords in URLs and leaves ordinary text alone', () => {
    expect(redactSecrets('fatal: unable to access https://bot:ghp_abc123@github.com/x.git'))
      .toBe('fatal: unable to access https://[redacted]@github.com/x.git');
    expect(redactSecrets("fatal: unable to access 'http://control-plane:3000/internal/git/repo.git/'"))
      .toBe("fatal: unable to access 'http://control-plane:3000/internal/git/repo.git/'");
  });
});
