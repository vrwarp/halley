import { describe, expect, it } from 'vitest';
import { formatQueuedPreview } from './QueuedMessagesShelf.js';

describe('formatQueuedPreview', () => {
  it('strips internal preview and selected-element context prefixes', () => {
    const raw =
      '[Current Preview] route=/events viewport=mobile mode=edit\n\n[Selected Element 1] file=src/pages/events.astro loc=12:4 route=/events tag=<h1> text="Events"\n\nAlso update the footer phone number';
    expect(formatQueuedPreview(raw)).toBe('Also update the footer phone number');
  });

  it('formats page-request queued prompts concisely', () => {
    const raw =
      '[Halley Page Request] {"pageRequestId":"pr-1"}\n[Current Preview] route=/retreat viewport=desktop mode=browse\n\nBuild a Fall Retreat page with dates and signup';
    expect(formatQueuedPreview(raw)).toBe('New page: Build a Fall Retreat page with dates and signup');
  });
});
