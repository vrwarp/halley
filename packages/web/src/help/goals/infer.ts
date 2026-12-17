/**
 * Goal first: Help guesses what the person is trying to do from the recorder's trail (Halley's own
 * intents, taps on its controls, screens), the draft and what they typed to the draft's assistant
 * (decision 17), and offers the guess with two alternatives. What Help remembers about the person
 * (goals they often come for, goals left half-finished) only nudges the guess; it is never said
 * (decision 14).
 */
import { HELP_GOALS, HELP_GOAL_IDS, type HelpEvent, type HelpGoalId, type HelpMe } from '@halley/shared';

export interface GoalGuess {
  /** Best first; always three goals (the guess and two alternatives). */
  ranked: HelpGoalId[];
  /** True when the trail points at the first one clearly enough to offer it as a guess. */
  confident: boolean;
  scores: Record<HelpGoalId, number>;
}

/** Halley's own signals for each goal (codes only), with their weight. */
const SIGNALS: Record<HelpGoalId, { intent?: string[]; tap?: string[]; screen?: string[]; words?: RegExp }> = {
  start_draft: { intent: ['draft.create'], tap: ['dashboard.title', 'dashboard.new-edit'], screen: ['dashboard'], words: /\b(new draft|start (a )?draft|new edit)\b/i },
  change_words: { tap: ['preview.edit-mode'], words: /\b(change|fix|correct|reword|typo|spelling|text|wording|words?)\b/i },
  ask_assistant: { intent: ['assistant.send', 'assistant.continue'], tap: ['composer-input', 'composer-send', 'chat.add'], words: /\b(post|announce|announcement|add|update|put)\b/i },
  add_page: { intent: ['page.create.open', 'page.create', 'page.create.retry'], tap: ['page.new', 'page.create'], words: /\b(new page|add (a )?page|create (a )?page)\b/i },
  publish: { intent: ['publish.open', 'publish.start', 'proposal.open', 'proposal.submit'], tap: ['editor.publish', 'publish-confirm', 'didnt-work.publish'], words: /\b(publish|go live|live site)\b/i },
  undo_change: { intent: ['change.undo', 'change.revert_file'], tap: ['chat.undo'], words: /\b(undo|put (it )?back|revert|take back)\b/i },
};

export function inferGoals(input: {
  events: readonly HelpEvent[];
  /** What the person typed to the draft's assistant, newest last. */
  chat?: readonly string[];
  screen?: string | null;
  memory?: HelpMe['memory'] | null;
  now?: number;
}): GoalGuess {
  const now = input.now ?? Date.now();
  const scores = Object.fromEntries(HELP_GOAL_IDS.map((g) => [g, 0])) as Record<HelpGoalId, number>;
  for (const e of input.events) {
    // Newer signals count more (the last 2 minutes most)
    const age = Math.max(0, now - e.t);
    const w = age < 120_000 ? 3 : age < 600_000 ? 2 : 1;
    for (const g of HELP_GOAL_IDS) {
      const s = SIGNALS[g];
      if (e.kind === 'intent' && s.intent?.includes(e.action)) scores[g] += 2 * w;
      else if (e.kind === 'tap' && e.label && s.tap?.includes(e.label)) scores[g] += w;
    }
  }
  const lastChat = input.chat?.at(-1) ?? '';
  for (const g of HELP_GOAL_IDS) {
    const re = SIGNALS[g].words;
    if (re && lastChat && re.test(lastChat)) scores[g] += 2;
  }
  // The screen they are on makes its goals likelier
  if (input.screen === 'dashboard') scores.start_draft += 1.5;
  if (input.screen === 'editor') {
    scores.ask_assistant += 1;
    scores.publish += 0.5;
  }
  // Quiet memory: what they often come for, and what they left half-finished
  for (const m of input.memory?.goals ?? []) scores[m.goalId] += Math.min(1, m.count * 0.25);
  for (const g of input.memory?.halfFinished ?? []) scores[g] += 0.75;
  const ranked = [...HELP_GOAL_IDS].sort((a, b) => scores[b] - scores[a] || HELP_GOAL_IDS.indexOf(a) - HELP_GOAL_IDS.indexOf(b));
  const [first, second] = [scores[ranked[0]!], scores[ranked[1]!]];
  // A guess needs a real signal from what they did (not only the screen or memory)
  const confident = first >= 3 && first >= second + 1;
  return { ranked: ranked.slice(0, 3), confident, scores };
}

/** The goal in plain words for a card ("publish your changes"). */
export function goalWords(goalId: HelpGoalId): string {
  const t = HELP_GOALS[goalId].title;
  return t.charAt(0).toLowerCase() + t.slice(1).replace(/\byour\b/, 'your');
}
