import { describe, expect, it } from 'vitest';
import { statusLine } from './status-line.js';

describe('the sheet\'s status line (decision 40)', () => {
  it('says where the problem is, not how many cards are left', () => {
    expect(statusLine('gathering', 'publish_failed', null, false)).toBe('Looking at: publishing');
    expect(statusLine('understanding', 'preview_not_loading', null, false)).toBe("Looking at: your draft's preview");
    expect(statusLine('helping', 'save_failed', null, false)).toBe('Trying: saving your changes');
    expect(statusLine('sending', 'upload_failed', null, false)).toBe('Ready to send: adding a picture');
    expect(statusLine('sending', 'upload_failed', null, true)).toBe('Sent: adding a picture');
    expect(statusLine('gathering', 'general', { goalId: 'publish', words: 'publish', confidence: 'confirmed', step: 0, steps: 2, since: 0, achievedAt: null, paused: false, sessionId: null }, false)).toMatch(/^Looking at: publish/);
    expect(statusLine('gathering', 'general', null, false)).toBe('Looking at: what you were doing');
  });
});
