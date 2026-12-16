import { describe, expect, it } from 'vitest';
import { statusLine } from './status-line.js';

describe('the sheet\'s status line (decision 40)', () => {
  it('says where the problem is, not how many cards are left', () => {
    expect(statusLine('gathering', 'publish_failed', null, false)).toBe('Looking at: publishing');
    expect(statusLine('understanding', 'preview_not_loading', null, false)).toBe("Looking at: your draft's preview");
    expect(statusLine('helping', 'save_failed', null, false)).toBe('Trying: saving your changes');
    // Fix round 5: an ending card ("That fixed it") is not still trying; the one question says nothing went yet
    expect(statusLine('helping', 'preview_not_loading', null, { told: false, ended: true })).toBe('');
    expect(statusLine('sending', 'general', null, { told: false, asking: true })).toBe('One question first');
    // Changed by design (fix round 3): short enough for a phone, and "Sent" read as "your publishing was sent"
    expect(statusLine('sending', 'upload_failed', null, false)).toBe('Ready to send');
    expect(statusLine('sending', 'upload_failed', null, true)).toBe('Told the developer about adding a picture');
    expect(statusLine('sending', 'publish_failed', null, { told: true, developer: 'Sam' })).toBe('Told Sam about publishing');
    expect(statusLine('gathering', 'general', { goalId: 'publish', words: 'publish', confidence: 'confirmed', step: 0, steps: 2, since: 0, achievedAt: null, paused: false, sessionId: null }, false)).toMatch(/^Looking at: publish/);
    // Changed by design (fix round 3): nothing to say yet, so nothing is said
    expect(statusLine('gathering', 'general', null, false)).toBe('');
  });

  it('never says it went during the undo, or after Undo (fix round 3)', () => {
    // Fix round 4: the countdown is said once, in the bar with Undo; the status line waits
    expect(statusLine('gathering', 'publish_failed', null, { told: true, sendingIn: 8, developer: 'Sam' })).toBe('');
    expect(statusLine('sending', 'general', null, { told: false, asked: "On Joy's Help board" })).toBe("On Joy's Help board");
    // Fix round 6: under the ending card that says it, quiet
    expect(statusLine('sending', 'general', null, { told: false, asked: "On Joy's Help board", ended: true })).toBe('');
    expect(statusLine('gathering', 'assistant_not_answering', null, { told: true, withdrawn: true, developer: 'Sam' })).toBe('Taken back: nothing was sent');
    expect(statusLine('gathering', 'assistant_not_answering', null, { told: false, withdrawn: true })).not.toMatch(/Sent|Told/);
    // Changed by design (fix round 8): it stays in Halley is said once, on the card; the line names the topic
    expect(statusLine('sending', 'cant_edit_text', null, { told: true, kept: true, developer: 'Sam' })).toBe('Changing words');
  });
});
