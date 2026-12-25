/**
 * Sentences that the computer layout and the phone layout both show, and plain-word versions of
 * developer wording. They live in one place so the two layouts cannot drift apart again.
 */
import { formatStepTarget } from '../components/TranscriptBlocks.js';

export type Persona = 'non-technical' | 'developer';

const s = (n: number): string => (n === 1 ? '' : 's');

/** The amber line above the message box from 75% of the daily allowance. */
export function budgetUsedLine(spentPct: number, spentUsd: number, totalUsd: number): string {
  return `Daily AI budget ${Math.round(spentPct)}% used ($${spentUsd.toFixed(2)} / $${totalUsd.toFixed(2)})`;
}

/** Shown in place of the message box once the daily allowance is used up. */
export const BUDGET_REACHED_TITLE = 'Daily AI budget reached';
export const BUDGET_REACHED_BODY = 'Ask an admin to grant extra allowance to keep sending requests.';

/** The bold lead-in of the box that reports a request Halley could not finish. */
export const RUN_FAILED_LABEL = "Couldn't complete request:";

/** Emails that arrived for this draft and are not in the chat yet. */
export function newEmailsLabel(count: number): string {
  return `${count} new email${s(count)}`;
}

/** The live site changed pages this draft also changed. */
export function overlapNotice(pages: number): string {
  return `An update from the live site overlaps your edits on ${pages} page${s(pages)}.`;
}
export const OVERLAP_ACTION = 'Combine now';

/** The live site has moved on, with nothing overlapping. */
export function newerUpdatesNotice(count: number): string {
  return `The live site has ${count} newer update${s(count)}.`;
}

/** The suggestions in an empty chat. The label is also the message that is sent. */
export function chatStarters(route: string): { whatsOnThisPage: string; addEvent: string; checkBothSizes: string } {
  return {
    whatsOnThisPage: `What's on this page (${route})?`,
    addEvent: 'Add a new upcoming event',
    checkBothSizes: 'Check this page on desktop and mobile',
  };
}

/**
 * A restore point or live update, in the reader's wording. Halley records direct edits as
 * "Inline edit in src/pages/index.astro"; with Everyday wording that reads "Direct edit to the
 * Homepage". Developer wording, and summaries Halley wrote in plain words already, are kept.
 */
export function plainChangeSummary(summary: string, persona: Persona): string {
  if (persona === 'developer') return summary;
  const text = summary.replace(/^halley-checkpoint:\s*/i, '');
  const inline = /^Inline edit in (.+)$/.exec(text);
  if (!inline) return text;
  const where = formatStepTarget(undefined, inline[1], 'non-technical');
  return where && where !== 'page' ? `Direct edit to the ${where}` : 'Direct edit on the page';
}

/**
 * The name shown on an attachment chip before sending. An attached earlier edit is a file named
 * "Earlier edit - Title.md"; the chip reads "Earlier edit: Title", as the tag does after sending.
 */
export function attachmentLabel(filename: string): string {
  const earlier = /^Earlier edit - (.+)\.md$/.exec(filename);
  return earlier ? `Earlier edit: ${earlier[1]}` : filename;
}

/** The first entry of the Add menu beside the message box, and the small print under it. */
export const ADD_FILE_LABEL = 'Photo or file';
export const ADD_FILE_HINT = 'A photo, PDF, Word document or font';
