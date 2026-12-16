/**
 * The scripted brain's cards for walking alongside: goal first (a guess with two alternatives as
 * screen thumbnails, the picture grid of Halley's areas), the known-problems shelf, workarounds,
 * safe repairs (a confirm card for restarts, then the result with its proof), try it while I watch,
 * a person to ask, rescued words, "Show me how", and the ending card.
 *
 * The AI agent writes cards of its own in front of these (`../agent/agent-brain.ts`); when it can't,
 * these run alone.
 */
import {
  askedPersonLine,
  HELP_GOALS,
  HELP_GOAL_IDS,
  HELP_REPAIR_LABELS,
  HELP_RESTART_REPAIRS,
  repairLine,
  type HelpGoalId,
  type HelpRepairId,
  type HelpSituationId,
} from '@halley/shared';
import type { AnswerDef, CardDef, HelpCtx } from '../engine/types.js';
import { goalWords } from '../goals/infer.js';
import { SITUATIONS } from './situations.js';

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

/**
 * "I've told Sam", or, while decision 28's undo still counts down, "I'll tell Sam in 8 s": nothing says
 * it went until it has (fix round 3).
 */
export function toldWords(ctx: Pick<HelpCtx, 'developer' | 'sendingIn'>): string {
  return ctx.sendingIn ? `I'll tell ${ctx.developer} in ${ctx.sendingIn} s` : `I've told ${ctx.developer}`;
}

/** Where a goal's trouble usually lies, for "Something is in the way". */
const GOAL_HAPPENED: Record<HelpGoalId, string> = {
  start_draft: 'happened.page',
  change_words: 'happened.edit',
  ask_assistant: 'happened.assistant',
  add_page: 'happened.page',
  publish: 'happened.publish',
  undo_change: 'happened.assistant',
};

/** The answer that confirms a goal (with its screen thumbnail). */
export function goalAnswer(goalId: HelpGoalId, label: string, next: string, confidence: 'confirmed' | 'guessed' = 'confirmed'): AnswerDef {
  return { id: `goal.${goalId}`, label, thumb: HELP_GOALS[goalId].area, goalId, goal: { words: goalWords(goalId) }, goalConfidence: confidence, next };
}

/** After a goal is confirmed: back to the problem, or "Here's how". */
function afterGoal(ctx: HelpCtx): string {
  if (ctx.frozen || (ctx.situation !== 'general' && ctx.situation !== 'idea')) return `${ctx.situation}.found`;
  return 'goal_how';
}

/** A repair offered as an answer: restarts go to their confirm card first. */
export function repairAnswer(repair: HelpRepairId): AnswerDef {
  const restart = HELP_RESTART_REPAIRS.includes(repair);
  return restart
    ? { id: `repair.${repair}`, label: repair === 'restart_workspace' ? `${HELP_REPAIR_LABELS[repair]} (keeps your words)` : HELP_REPAIR_LABELS[repair], icon: 'refresh', next: `repair.confirm.${repair}` }
    : { id: `repair.${repair}`, label: HELP_REPAIR_LABELS[repair], icon: 'refresh', repair, next: 'repair.running', useful: true };
}

/** The repairs of a situation not yet tried on this case (each runs at most once per case). */
export function repairsFor(ctx: HelpCtx, situation: HelpSituationId): AnswerDef[] {
  const tried = new Set(ctx.repairs.map((r) => r.repair));
  return (SITUATIONS[situation].repairs ?? []).filter((r) => !tried.has(r) && (r !== 'retry_save' || ctx.canRetry) && (r !== 'restart_workspace' || previewRestartDidNotHelp(ctx))).map(repairAnswer);
}

/**
 * Decision 37: "Restart my draft" (the whole workspace) is offered only after "Restart my draft's
 * preview" was tried on this problem and didn't help.
 */
export function previewRestartDidNotHelp(ctx: Pick<HelpCtx, 'repairs'>): boolean {
  return ctx.repairs.some((r) => r.repair === 'restart_preview' && r.outcome !== 'fixed' && r.outcome !== 'running');
}

export function workaroundAnswer(ctx: HelpCtx, situation: HelpSituationId): AnswerDef[] {
  const w = SITUATIONS[situation].workaround;
  return w ? [{ id: `workaround.${w.id}`, label: w.label, icon: 'hand', workaround: true, useful: true }] : [];
}

const lastRepair = (ctx: HelpCtx) => ctx.repairs.at(-1) ?? null;

const CONFIRM_LINES: Record<string, { line: string; reassure: string; more: string }> = {
  restart_preview: {
    line: "Restart your draft's preview?",
    reassure: "This won't lose your words.",
    more: 'It takes up to a minute. Your draft and every change are kept on the server while the preview starts again.',
  },
  restart_workspace: {
    line: 'Restart your draft?',
    reassure: "This won't lose your words.",
    more: 'It takes a minute or two. Your changes are kept on the server; the assistant stops what it was doing.',
  },
};

export const ALONGSIDE_CARDS: Record<string, CardDef> = {
  // ---- goal first ----
  goal_guess: {
    id: 'goal_guess',
    doing: true,
    rhythm: 'hoping',
    guess: true,
    special: 'thumbs',
    elseNext: 'goal_grid',
    line: (ctx) => `It looks like you're trying to ${goalWords(ctx.goalGuesses[0] ?? 'ask_assistant')}. Right?`,
    answers: (ctx) => {
      const [best, ...alts] = ctx.goalGuesses.length > 0 ? ctx.goalGuesses : (['ask_assistant', 'publish', 'change_words'] as HelpGoalId[]);
      const next = afterGoal(ctx);
      return [goalAnswer(best!, 'Yes', next), ...alts.slice(0, 2).map((g) => goalAnswer(g, HELP_GOALS[g].title, next))];
    },
    notSureNext: 'hoping',
  },
  goal_grid: {
    id: 'goal_grid',
    doing: true,
    rhythm: 'hoping',
    special: 'goals',
    line: () => 'Which of these is closest?',
    answers: (ctx) => HELP_GOAL_IDS.map((g) => goalAnswer(g, HELP_GOALS[g].title, afterGoal(ctx))),
    notSureNext: 'happened.any',
  },
  goal_how: {
    id: 'goal_how',
    doing: true,
    rhythm: 'try',
    useful: true,
    line: (ctx) => (ctx.goal ? `Here's how: ${HELP_GOALS[ctx.goal.goalId].steps[Math.min(ctx.goal.step, HELP_GOALS[ctx.goal.goalId].steps.length - 1)]!.line}` : "Here's how."),
    more: (ctx) => (ctx.goal ? HELP_GOALS[ctx.goal.goalId].steps.map((s, i) => `${i + 1}. ${s.line}`).join(' ') : null),
    answers: (ctx) => [
      { id: 'show_me', label: 'Show me where', icon: 'hand', act: 'point', useful: true, close: true },
      { id: 'in_the_way', label: 'Something is in the way', icon: 'question', next: ctx.goal ? GOAL_HAPPENED[ctx.goal.goalId] : 'happened.any' },
    ],
    notSureNext: 'happened.any',
  },
  // "Show me how": before anything is wrong. No case unless something goes wrong.
  show_me: {
    id: 'show_me',
    doing: true,
    rhythm: 'hoping',
    special: 'goals',
    line: () => 'What would you like me to show you?',
    answers: () => HELP_GOAL_IDS.map((g) => ({ ...goalAnswer(g, HELP_GOALS[g].title, 'goal_how'), quiet: true, act: 'point' as const, close: true })),
    notSureNext: 'hoping',
  },
  goal_done: {
    id: 'goal_done',
    rhythm: 'sent',
    useful: true,
    noFooter: true,
    line: (ctx) => (ctx.goal ? `Done: ${HELP_GOALS[ctx.goal.goalId].doneLine}. Thanks for sticking with it.` : 'Done. Thanks for sticking with it.'),
    answers: () => [{ id: 'done', label: 'Done', icon: 'check', close: true }],
  },

  // ---- the known-problems shelf ----
  known: {
    id: 'known',
    rhythm: 'found',
    first: true,
    useful: true,
    tells: true,
    special: 'lights',
    reassure: () => "You didn't break anything.",
    line: (ctx) => {
      const p = ctx.known?.position ?? ctx.known?.count ?? 0;
      const w = SITUATIONS[ctx.situation].workaround;
      return `This is a known problem.${w ? " Here's the workaround." : ''} I've added you${p >= 2 ? `; you're the ${ordinal(p)}` : ''}.`;
    },
    more: (ctx) => {
      const fixed = ctx.known?.fixed[0];
      return [SITUATIONS[ctx.situation].workaround?.line, fixed ? `One like it was fixed on ${new Date(fixed.closedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}.` : null].filter(Boolean).join(' ') || null;
    },
    answers: (ctx) => [...workaroundAnswer(ctx, ctx.situation), ...repairsFor(ctx, ctx.situation).slice(0, 1), { id: 'what_now', label: 'What happens now?', icon: 'hand' as const, next: 'sent' }].slice(0, 3),
    notSureNext: (ctx) => `${ctx.situation}.try`,
  },
  workaround_sent: {
    id: 'workaround_sent',
    rhythm: 'sent',
    useful: true,
    noFooter: true,
    special: 'sent',
    line: (ctx) => `Good. ${SITUATIONS[ctx.situation].workaround?.line ?? ''} ${toldWords(ctx)} anyway.`.replace(/\s+/g, ' '),
    answers: () => [{ id: 'done', label: 'Done', icon: 'check', close: true }],
  },

  // ---- safe repairs ----
  'repair.running': {
    id: 'repair.running',
    rhythm: 'try',
    noFooter: true,
    special: 'repair',
    line: (ctx) => {
      const r = lastRepair(ctx);
      return r ? `${HELP_REPAIR_LABELS[r.repair]}…` : 'One moment…';
    },
    more: () => 'I check before and after, so we know whether it helped.',
    answers: () => [],
  },
  'repair.result': {
    id: 'repair.result',
    rhythm: 'try',
    useful: true,
    special: 'repair',
    // "That fixed it" ends the card: one Carry on, nothing else
    noFooter: (ctx) => lastRepair(ctx)?.outcome === 'fixed',
    noNotSure: true,
    line: (ctx) => {
      const r = lastRepair(ctx);
      if (!r) return "That didn't go through.";
      switch (r.outcome) {
        case 'fixed':
          return r.repair === 'retry_save' || r.repair === 'retry_github' ? `It worked the second time. ${toldWords(ctx)} anyway.` : `That fixed it. ${toldWords(ctx)} anyway.`;
        case 'skipped_upstream':
          return r.repair === 'restart_preview' || r.repair === 'restart_workspace'
            ? "The part that runs previews is down; restarting won't help."
            : "The cause is further up; that won't help.";
        case 'already_tried':
          return "I've already tried that on this problem.";
        case 'not_available':
          return "I can't do that from here.";
        default:
          return "That didn't fix it. I'll send what I saw.";
      }
    },
    more: (ctx) => {
      const r = lastRepair(ctx);
      return r ? repairLine(r) : null;
    },
    answers: (ctx) => {
      const r = lastRepair(ctx);
      if (r?.outcome === 'fixed') return [{ id: 'carry_on', label: 'Carry on', icon: 'check', useful: true, close: true }];
      // The preview restart didn't help: now the bigger restart may be offered (decision 37)
      const bigger = r?.repair === 'restart_preview' && (SITUATIONS[ctx.situation]?.repairs ?? []).includes('restart_workspace') ? repairsFor(ctx, ctx.situation).filter((a) => a.id === 'repair.restart_workspace') : [];
      return [
        ...bigger,
        { id: 'clarify', label: 'Answer a few quick questions', icon: 'question', next: 'clarify' },
        { id: 'send', label: "Here's what I'll send", icon: 'send', next: 'send' },
      ];
    },
    notSureNext: 'send',
  },

  // ---- try it while I watch ----
  watch_offer: {
    id: 'watch_offer',
    rhythm: 'try',
    line: () => 'Would you try it once more while I watch?',
    reassure: () => null,
    more: () => "Only if you're happy to. This can't make anything worse. I take closer notes for two minutes and tell you what I see.",
    // Decision 39: now or next time, as equal choices; a real Skip stays (it is always optional)
    answers: () => [
      { id: 'watch_now', label: "Yes, I'll try it now", icon: 'hand', act: 'watch_now', close: true, useful: true },
      { id: 'watch_later', label: 'Next time', icon: 'clock', act: 'watch_later', next: 'clarify' },
      { id: 'skip_watch', label: 'Skip', icon: 'send', next: 'clarify' },
    ],
    notSureNext: 'clarify',
  },
  watch_again: {
    id: 'watch_again',
    rhythm: 'try',
    line: () => 'You saved "Try it while I watch" for later. Try it now?',
    more: () => "Only if you're happy to. This can't make anything worse.",
    answers: () => [
      { id: 'watch_now', label: "Yes, I'll try it now", icon: 'hand', act: 'watch_now', close: true, useful: true },
      { id: 'not_today', label: 'Not today', icon: 'clock', next: 'hoping' },
    ],
    notSureNext: 'hoping',
  },

  // ---- a person at every layer ----
  asked: {
    id: 'asked',
    rhythm: 'sent',
    useful: true,
    noFooter: true,
    // Honest about who sees it and when; with nobody set up it waits on the Help board (decision 8)
    // Decision 35: outside their hours it still goes to them, and says when they'll see it
    line: (ctx) => (ctx.contact ? askedPersonLine(ctx.contact, ctx.contactHours, new Date()) : `It's on Halley's Help board. Nobody is set up to answer straight away; ${ctx.developer} or an admin will see it there.`),
    more: (ctx) => `Your code is ${ctx.code}. ${ctx.contact ?? 'Whoever picks it up'} can see what you saw here.`,
    answers: (ctx) => [
      { id: 'done', label: 'Done', icon: 'check', close: true },
      ...(ctx.signedIn ? [{ id: 'my_help', label: 'Open My help', icon: 'home' as const, act: 'open_my_help' as const, close: true }] : []),
    ],
  },

  // ---- rescue ----
  rescue: {
    id: 'rescue',
    rhythm: 'found',
    doing: true,
    first: true,
    useful: true,
    special: 'rescue',
    line: () => 'I kept what you typed safe on this device.',
    more: (ctx) => (ctx.rescue ? `“${ctx.rescue.text.slice(0, 300)}${ctx.rescue.text.length > 300 ? '…' : ''}”` : null),
    answers: () => [
      { id: 'put_back', label: 'Put it back in the box', icon: 'pencil', act: 'rescue_put_back', useful: true, close: true },
      { id: 'copy', label: 'Copy it', icon: 'check', act: 'rescue_copy', useful: true },
      { id: 'not_that', label: "That's not it", icon: 'question', next: 'hoping' },
    ],
    notSureNext: 'hoping',
  },

  // ---- waiting for the agent ----
  thinking: {
    id: 'thinking',
    rhythm: 'checking',
    special: 'thinking',
    noFooter: true,
    line: () => 'One moment…',
    answers: () => [],
  },
};

/** The confirm card for a restart (one per restart repair). */
export function confirmCard(id: string): CardDef | null {
  const m = /^repair\.confirm\.(restart_preview|restart_workspace)$/.exec(id);
  if (!m) return null;
  const repair = m[1] as 'restart_preview' | 'restart_workspace';
  const t = CONFIRM_LINES[repair]!;
  return {
    id,
    rhythm: 'try',
    // Restart it / Not now, and nothing else
    noFooter: true,
    line: () => t.line,
    reassure: () => t.reassure,
    more: () => t.more,
    answers: (ctx) => [
      { id: 'restart', label: 'Restart it', icon: 'refresh', repair, next: 'repair.running', useful: true },
      { id: 'not_now', label: 'Not now', icon: 'clock', next: `${ctx.situation}.try` },
    ],
    notSureNext: (ctx) => `${ctx.situation}.try`,
  };
}
