/**
 * Decision 40: the sheet's progress meter is a status line ("Looking at: publishing"), saying where
 * the problem is, not how many cards are left.
 */
import { HELP_GOALS, isHelpGoalId, type HelpGoalState } from '@halley/shared';
import type { Phase } from '../engine/types.js';

const TOPIC: Record<string, string> = {
  preview_not_loading: "your draft's preview",
  publish_failed: 'publishing',
  publish_disabled: 'publishing',
  upload_failed: 'adding a picture',
  assistant_not_answering: 'the assistant',
  allowance_used: 'the assistant',
  save_failed: 'saving your changes',
  signed_out: 'signing in',
  cannot_sign_in: 'signing in',
  email_not_arriving: "Halley's email",
  page_missing: 'a page',
  image_wrong: 'a picture',
  slow: 'why Halley is slow',
  draft_wont_open: 'opening your draft',
  server_unreachable: "Halley's server",
  connection_dropped: 'the connection',
  undo_confusion: 'undo',
  cant_edit_text: 'changing words',
  new_page_failed: 'adding a page',
  site_checks_failed: 'the site checks',
  app_crashed: 'the screen that stopped',
  control_not_working: 'a button',
  idea: 'your idea',
};

/** What Help is looking at, in a few plain words. */
export function statusTopic(situation: string, goal: HelpGoalState | null): string {
  if (TOPIC[situation]) return TOPIC[situation]!;
  if (goal && isHelpGoalId(goal.goalId)) {
    const t = HELP_GOALS[goal.goalId].title;
    return t.charAt(0).toLowerCase() + t.slice(1);
  }
  return 'what you were doing';
}

/** "Looking at: publishing", "Trying: publishing", "Sent: publishing". */
export function statusLine(phase: Phase, situation: string, goal: HelpGoalState | null, told: boolean): string {
  const topic = statusTopic(situation, goal);
  if (told) return `Sent: ${topic}`;
  if (phase === 'helping') return `Trying: ${topic}`;
  if (phase === 'sending') return `Ready to send: ${topic}`;
  return `Looking at: ${topic}`;
}
