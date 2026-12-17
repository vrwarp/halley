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
  // Short enough for one line on a phone (fix round 7)
  draft_wont_open: 'your draft',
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

/** Where the report is, for the status line (fix round 3: never "Sent" before it went, or after Undo). */
export interface StatusState {
  /** It went to the developer. */
  told: boolean;
  /** Decision 28's undo is counting down: seconds left. */
  sendingIn?: number | null;
  /** Undo was pressed: nothing went. */
  withdrawn?: boolean;
  /** How the developer is named ("Sam", "the developer"). */
  developer?: string;
  /** A stuck note: it stays in Halley, it never goes to the developer. */
  kept?: boolean;
  /** Handed to a person with "Ask … now" (fix round 4, decision 75): "On Joy's Help board", not "Ready to send". */
  asked?: string | null;
  /** Decision 49's one question is showing: nothing has gone yet (fix round 5: not "Ready to send"). */
  asking?: boolean;
  /** An ending card ("That fixed it"): nothing is being tried any more (fix round 5). */
  ended?: boolean;
}

/**
 * "Looking at: publishing", "Trying: publishing", "Sending to Sam in 8 s", "Told Sam about publishing".
 * Empty when there is nothing to say yet (no "what you were doing").
 */
export function statusLine(phase: Phase, situation: string, goal: HelpGoalState | null, state: StatusState | boolean): string {
  const s: StatusState = typeof state === 'boolean' ? { told: state } : state;
  const dev = s.developer ?? 'the developer';
  const topic = statusTopic(situation, goal);
  const known = topic !== 'what you were doing';
  if (s.withdrawn) return 'Taken back: nothing was sent';
  // The countdown is said once, in the bar with Undo (fix round 4): the status line waits
  if (s.sendingIn) return '';
  if (s.asking) return 'One question first';
  // A stuck note: it stays in Halley is said once, on the card (fix round 8); the line names the topic
  if (s.told) return s.kept ? (known ? `${topic.charAt(0).toUpperCase()}${topic.slice(1)}` : '') : known ? `Told ${dev} about ${topic}` : `Told ${dev}`;
  if (phase === 'helping') return s.ended ? '' : known ? `Trying: ${topic}` : 'Trying something';
  // Under its ending card ("It's on Joy's Help board.") the line goes quiet: said once (fix round 6)
  if (s.asked) return s.ended ? '' : s.asked;
  if (phase === 'sending') return 'Ready to send';
  return known ? `Looking at: ${topic}` : '';
}
