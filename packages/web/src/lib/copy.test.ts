import { describe, expect, it } from 'vitest';
import { attachmentLabel, budgetUsedLine, chatStarters, newEmailsLabel, overlapNotice, plainChangeSummary } from './copy.js';

describe('shared sentences', () => {
  it('words the budget line the same on every layout', () => {
    expect(budgetUsedLine(79.6, 8, 10)).toBe('Daily AI budget 80% used ($8.00 / $10.00)');
  });

  it('counts emails and pages in plain words', () => {
    expect(newEmailsLabel(1)).toBe('1 new email');
    expect(newEmailsLabel(3)).toBe('3 new emails');
    expect(overlapNotice(1)).toBe('An update from the live site overlaps your edits on 1 page.');
    expect(overlapNotice(2)).toBe('An update from the live site overlaps your edits on 2 pages.');
  });

  it('names the page in the first starter', () => {
    expect(chatStarters('/events').whatsOnThisPage).toBe("What's on this page (/events)?");
  });
});

describe('plainChangeSummary', () => {
  it('turns a recorded direct edit into plain words', () => {
    expect(plainChangeSummary('Inline edit in src/pages/index.astro', 'non-technical')).toBe('Direct edit to the Homepage');
    expect(plainChangeSummary('halley-checkpoint: Inline edit in src/pages/events/index.astro', 'non-technical')).toBe('Direct edit to the Events page');
    expect(plainChangeSummary('Inline edit in src/components/Header.astro', 'non-technical')).toBe('Direct edit to the Header section');
    expect(plainChangeSummary('Inline edit in page', 'non-technical')).toBe('Direct edit on the page');
  });

  it('keeps summaries that are already plain, and everything for developers', () => {
    expect(plainChangeSummary('Added the Christmas Eve service times', 'non-technical')).toBe('Added the Christmas Eve service times');
    expect(plainChangeSummary('halley-checkpoint: Inline edit in src/pages/index.astro', 'developer')).toBe('halley-checkpoint: Inline edit in src/pages/index.astro');
  });
});

describe('attachmentLabel', () => {
  it('shows an attached earlier edit as it reads after sending', () => {
    expect(attachmentLabel('Earlier edit - Easter service times.md')).toBe('Earlier edit: Easter service times');
    expect(attachmentLabel('flyer.pdf')).toBe('flyer.pdf');
  });
});
