/**
 * The scripted brain's cards: the rhythm (What were you hoping to do → What happened → Let me
 * check → Here's what I found → Let's try this → Here's what I'll send), the short path for known
 * problems, the answer card for disabled controls, and one "found" and "try" card per situation.
 * Help runs on these when the AI is away; a later slice can put the AI agent's cards in front of
 * them through `CardSource`.
 */
import { HELP_SITUATIONS, isHelpSituationId, type HelpSituationId } from '@halley/shared';
import { momentFor } from '../engine/engine.js';
import type { AnswerDef, CardDef, CardSource, HelpCtx } from '../engine/types.js';
import { getRecorder } from '../instance.js';
import { failedFromCase } from '../lights/lights.js';
import { ALONGSIDE_CARDS, confirmCard, repairsFor, toldWords } from './alongside.js';
import { clarifyCard } from './clarify.js';
import { SITUATIONS } from './situations.js';

const sit = (id: HelpSituationId): AnswerDef['situation'] => id;
const to = (id: HelpSituationId) => `${id}.found`;

/** What the person was doing, from Halley's action name, in plain words. */
export function goalWords(action: string | null): string | null {
  if (!action) return null;
  if (action.startsWith('publish.')) return 'publish your changes';
  if (action.startsWith('image.')) return 'add a picture';
  if (action.startsWith('page.create')) return 'make a new page';
  if (action.startsWith('assistant.')) return 'ask the assistant';
  if (action.startsWith('draft.sync')) return 'bring in the latest website';
  if (action.startsWith('change.')) return 'undo a change';
  if (action.startsWith('draft.')) return 'open a draft';
  if (action.startsWith('preview.')) return 'restart the preview';
  if (action.startsWith('proposal.')) return 'send your proposal';
  return null;
}

function foundLine(ctx: HelpCtx): string {
  const s = SITUATIONS[ctx.situation];
  const fix = ctx.matched?.situation === ctx.situation && ctx.matched.fix ? s.fixes?.[ctx.matched.fix] : undefined;
  return fix ? fix.line(ctx) : s.found(ctx);
}

function foundMore(ctx: HelpCtx): string | null {
  const s = SITUATIONS[ctx.situation];
  const fix = ctx.matched?.situation === ctx.situation && ctx.matched.fix ? s.fixes?.[ctx.matched.fix] : undefined;
  return fix?.more ?? s.more?.(ctx) ?? null;
}

const CLARIFY = clarifyCard(() => getRecorder().snapshot().events);

const COMMON: Record<string, CardDef> = {
  hoping: {
    id: 'hoping',
    rhythm: 'hoping',
    typing: true,
    line: () => 'What were you hoping to do?',
    answers: (ctx) =>
      ctx.signedIn
        ? [
            { id: 'edit', label: 'Change words or a picture', icon: 'pencil', words: ['word', 'text', 'picture', 'photo', 'image', 'change'], goal: { words: 'Change words or a picture' }, goalId: 'change_words', next: 'happened.edit' },
            { id: 'publish', label: 'Publish my changes', icon: 'send', words: ['publish', 'live', 'website'], goal: { action: 'publish.start', words: 'Publish my changes' }, goalId: 'publish', next: 'happened.publish' },
            { id: 'page', label: 'Add or find a page', icon: 'page', words: ['page', 'menu'], goal: { words: 'Add or find a page' }, goalId: 'add_page', next: 'happened.page' },
            { id: 'assistant', label: 'Ask the assistant', icon: 'chat', words: ['assistant', 'ask', 'chat', 'answer'], goal: { words: 'Ask the assistant something' }, goalId: 'ask_assistant', next: 'happened.assistant' },
          ]
        : [
            { id: 'sign_in', label: 'Sign in', icon: 'lock', words: ['sign', 'log', 'password', 'google'], goal: { words: 'Sign in' }, situation: sit('cannot_sign_in') },
            { id: 'email', label: 'Get an answer to an email', icon: 'mail', words: ['email', 'mail', 'reply'], goal: { words: 'Get an answer to an email' }, situation: sit('email_not_arriving') },
            { id: 'reach', label: 'Reach Halley at all', icon: 'wifi', words: ['load', 'open', 'reach', 'blank'], goal: { words: 'Reach Halley' }, situation: sit('server_unreachable') },
          ],
    notSureNext: 'happened.any',
  },
  'happened.edit': {
    id: 'happened.edit',
    rhythm: 'happened',
    typing: true,
    line: () => 'What happened?',
    answers: () => [
      { id: 'words', label: "The words wouldn't change", icon: 'pencil', words: ['word', 'text', 'type', 'edit'], situation: sit('cant_edit_text') },
      { id: 'upload', label: "A picture didn't upload", icon: 'image', words: ['upload', 'picture', 'photo', 'image'], situation: sit('upload_failed') },
      { id: 'preview', label: "The preview didn't load", icon: 'refresh', words: ['preview', 'blank', 'load', 'white'], situation: sit('preview_not_loading') },
      { id: 'looks_wrong', label: 'Something looks wrong', icon: 'question', words: ['wrong', 'blurry', 'crop', 'look'], situation: sit('image_wrong') },
    ],
    notSureNext: to('general'),
  },
  'happened.publish': {
    id: 'happened.publish',
    rhythm: 'happened',
    typing: true,
    line: () => 'What happened?',
    answers: () => [
      { id: 'grey', label: 'Publish is greyed out', icon: 'lock', words: ['grey', 'gray', 'disabled', "can't click"], situation: sit('publish_disabled') },
      { id: 'stopped', label: 'It stopped part way', icon: 'clock', words: ['stopped', 'failed', 'stuck', 'error'], situation: sit('publish_failed') },
      { id: 'not_live', label: "It went through but I can't see it", icon: 'question', words: ['see', 'live', 'missing', 'website'], situation: sit('page_missing') },
    ],
    notSureNext: to('publish_failed'),
  },
  'happened.page': {
    id: 'happened.page',
    rhythm: 'happened',
    typing: true,
    line: () => 'What happened?',
    answers: () => [
      { id: 'cant_find', label: "I can't find a page", icon: 'page', words: ['find', 'missing', 'menu', 'where'], situation: sit('page_missing') },
      { id: 'new_page', label: "A new page didn't appear", icon: 'page', words: ['new', 'create', 'appear', 'make'], situation: sit('new_page_failed') },
      { id: 'wont_open', label: "My draft won't open", icon: 'home', words: ['open', 'draft', 'start', 'load'], situation: sit('draft_wont_open') },
    ],
    notSureNext: to('general'),
  },
  'happened.assistant': {
    id: 'happened.assistant',
    rhythm: 'happened',
    typing: true,
    line: () => 'What happened?',
    answers: () => [
      { id: 'no_answer', label: "It didn't answer", icon: 'chat', words: ['answer', 'reply', 'nothing', 'stuck', 'spinning'], situation: sit('assistant_not_answering') },
      { id: 'done_today', label: "It says it's done for today", icon: 'clock', words: ['today', 'limit', 'allowance', 'budget', 'done'], situation: sit('allowance_used') },
      { id: 'wrong_thing', label: 'It did the wrong thing', icon: 'refresh', words: ['wrong', 'undo', 'back', 'mistake'], situation: sit('undo_confusion') },
    ],
    notSureNext: to('assistant_not_answering'),
  },
  'happened.any': {
    id: 'happened.any',
    rhythm: 'happened',
    typing: true,
    line: () => 'Which is closest?',
    answers: (ctx) => [
      { id: 'slow', label: 'Halley is slow', icon: 'clock', words: ['slow', 'wait', 'long', 'ages'], situation: sit('slow') },
      { id: 'away', label: "Halley isn't answering", icon: 'wifi', words: ['answer', 'down', 'offline', 'blank', 'nothing'], situation: sit('server_unreachable') },
      ...(ctx.signedIn ? [{ id: 'signed_out', label: 'I was signed out', icon: 'lock' as const, words: ['signed', 'sign in', 'logged'], situation: sit('signed_out') }] : []),
      { id: 'idea', label: 'I have an idea', icon: 'idea', words: ['idea', 'wish', 'could', 'would be nice'], situation: sit('idea'), moment: 'idea' },
    ],
    notSureNext: to('general'),
  },
  areas: {
    id: 'areas',
    rhythm: 'hoping',
    special: 'areas',
    line: () => 'Which part of Halley is it about?',
    answers: () => [
      { id: 'drafts', label: 'My drafts', icon: 'home', next: 'happened.page' },
      { id: 'preview', label: 'The preview', icon: 'image', next: 'happened.edit' },
      { id: 'publishing', label: 'Publishing', icon: 'send', next: 'happened.publish' },
      { id: 'assistant', label: 'The assistant', icon: 'chat', next: 'happened.assistant' },
    ],
    notSureNext: 'happened.any',
  },
  guess_goal: {
    id: 'guess_goal',
    rhythm: 'hoping',
    guess: true,
    // "No, something else" goes to the pictures of Halley's goals (fix round 1)
    elseNext: 'goal_grid',
    line: (ctx) => `It looks like you were trying to ${goalWords(ctx.action) ?? 'do something in Halley'}. Right?`,
    reassure: (ctx) => (ctx.frozen ? "You didn't break anything." : null),
    answers: (ctx) => [{ id: 'yes', label: 'Yes', icon: 'check', goal: { ...(ctx.action ? { action: ctx.action } : {}), words: goalWords(ctx.action) ?? 'something in Halley' }, next: to(ctx.situation) }],
    notSureNext: to('general'),
  },
  recent: {
    id: 'recent',
    rhythm: 'hoping',
    guess: true,
    special: 'recent',
    elseNext: 'hoping',
    line: (ctx) => `I noticed ${ctx.recent.length === 1 ? 'something' : `${numberWord(ctx.recent.length)} things`} went wrong in the last hour. Was it ${ctx.recent.length === 1 ? 'this' : 'one of these'}?`,
    answers: (ctx) =>
      ctx.recent.slice(0, 3).map((r) => ({
        id: `recent.${r.code.toLowerCase()}`,
        label: `${r.title} (${timeAgo(r.at)})`,
        icon: 'clock' as const,
        situation: r.situation,
        useCase: r.code,
      })),
    notSureNext: 'hoping',
  },
  short: {
    id: 'short',
    rhythm: 'found',
    first: true,
    useful: true,
    tells: true,
    special: 'lights',
    reassure: () => "You didn't break anything.",
    // "That didn't work" only when Halley saw it fail; when the person told us (and nothing failed
    // that Halley could see), thank them instead of stating a failure (fix round 1)
    line: (ctx) =>
      `${ctx.frozen?.trigger.kind === 'manual' && !failedFromCase(ctx.frozen) ? `Thanks for telling me. ${toldWords(ctx)}.` : `That didn't work. ${toldWords(ctx)}.`}${asksWhatDidntWork(ctx) ? " What didn't work?" : ''}`,
    // Nothing on the quick card asks a question you could be unsure of (fix round 3)
    noNotSure: true,
    more: (ctx) => foundLine(ctx),
    // With Send it / Walk me through it underneath (a first card)
    // The full walk on request (decision 38)
    answers: (ctx) => {
      const after = triesWithHelp(ctx, ctx.situation).length > 0 ? 'short.try' : 'sent';
      // "Didn't work" beside the assistant: one question first, what didn't work (fix round 3)
      if (asksWhatDidntWork(ctx)) {
        return [
          { id: 'wrong_thing', label: 'It changed the wrong thing', icon: 'question' as const, next: after },
          { id: 'changed_nothing', label: 'It changed nothing', icon: 'question' as const, next: after },
          { id: 'said_couldnt', label: "It said it couldn't", icon: 'question' as const, next: after },
        ];
      }
      return [
        ...(after === 'short.try'
          ? [{ id: 'what_now', label: "Here's what you can do now", icon: 'hand' as const, next: 'short.try' }]
          : [{ id: 'what_now', label: 'What happens now?', icon: 'hand' as const, next: 'sent' }]),
        { id: 'walk', label: 'Walk me through it', icon: 'question' as const, next: to(ctx.situation) },
      ];
    },
    notSureNext: (ctx) => to(ctx.situation),
  },
  'short.try': {
    id: 'short.try',
    rhythm: 'try',
    useful: true,
    noNotSure: true,
    line: () => "Here's what you can do now.",
    more: (ctx) => foundLine(ctx),
    answers: (ctx) => triesWithHelp(ctx, ctx.situation),
    notSureNext: 'send',
  },
  // A greyed-out control's answer: nothing went wrong, so nothing to send and no extra controls
  disabled: {
    id: 'disabled',
    rhythm: 'found',
    first: true,
    useful: true,
    doing: true,
    noFooter: true,
    special: 'disabled',
    line: (ctx) => ctx.disabled?.line ?? "That button isn't available right now.",
    more: (ctx) => (ctx.disabled?.doc ? `From the help page “${ctx.disabled.doc.title}”.` : null),
    answers: (ctx) => [
      { id: 'thanks', label: "Thanks, that's it", icon: 'check', useful: true, close: true },
      // Help closes and outlines the box the answer talks about (it used to sit over it)
      ...(ctx.disabled ? [{ id: 'show_where', label: 'Show me where', icon: 'hand' as const, act: 'show_control' as const, useful: true, close: true }] : []),
      { id: 'still', label: 'It still seems wrong', icon: 'question', situation: ctx.disabled?.helpId === 'publish-confirm' ? sit('publish_disabled') : sit('control_not_working') },
    ],
    notSureNext: to('control_not_working'),
  },
  control: {
    id: 'control',
    rhythm: 'happened',
    typing: true,
    line: () => 'What happened when you tapped it?',
    answers: () => [
      { id: 'nothing', label: 'Nothing happened', icon: 'hand', words: ['nothing', 'dead', "doesn't"], situation: sit('control_not_working') },
      { id: 'message', label: "It showed a message I didn't understand", icon: 'question', words: ['message', 'said', 'error'], situation: sit('general') },
      { id: 'wrong', label: 'It did the wrong thing', icon: 'refresh', words: ['wrong', 'different'], situation: sit('control_not_working') },
    ],
    notSureNext: to('control_not_working'),
  },
  after_try: {
    id: 'after_try',
    rhythm: 'try',
    line: () => 'Did that work?',
    answers: () => [
      { id: 'worked', label: 'Yes, it worked', icon: 'check', useful: true, close: true },
      { id: 'still', label: 'No, still the same', icon: 'question', next: 'watch_offer' },
    ],
    notSureNext: 'send',
  },
  send: {
    id: 'send',
    rhythm: 'send',
    special: 'send',
    // Once it went (the short path), this is what was sent; "That's right" confirms it
    line: (ctx) => (ctx.told ? "Here's what I sent." : "Here's what I'll send."),
    answers: (ctx) => [
      // Once it went: "Anything to add?" (fix round 4), never "Is that right?" about something already sent
      { id: 'send_it', label: ctx.told ? "That's all" : 'Send it', icon: ctx.told ? 'check' : 'send', send: true },
      { id: 'change', label: ctx.told ? 'Add something' : 'Change something', icon: 'pencil', next: 'hoping' },
    ],
    notSureNext: 'sent_later',
  },
  // An idea, walked through: what it would let them do, how often, then "Here's what I'll send"
  'idea.what': {
    id: 'idea.what',
    rhythm: 'hoping',
    typing: true,
    line: () => 'What would it let you do?',
    more: () => 'Tap the closest, or tap Tell me more to say it in your own words.',
    answers: () => [
      { id: 'save_time', label: 'Save time each week', icon: 'check', words: ['time', 'quicker', 'faster'], next: 'idea.often' },
      { id: 'clearer', label: 'Make the site clearer for visitors', icon: 'idea', words: ['clear', 'visitors', 'easier to read'], next: 'idea.often' },
      { id: 'more_help', label: 'Let more people help', icon: 'hand', words: ['people', 'volunteers', 'others'], next: 'idea.often' },
    ],
    notSureNext: 'idea.often',
  },
  'idea.often': {
    id: 'idea.often',
    rhythm: 'hoping',
    line: () => 'How often would you use it?',
    answers: () => [
      { id: 'weekly', label: 'Every week', icon: 'check', next: 'send' },
      { id: 'monthly', label: 'Every month', icon: 'check', next: 'send' },
      { id: 'now_and_then', label: 'Now and then', icon: 'check', next: 'send' },
    ],
    notSureNext: 'send',
  },
  sent_later: {
    id: 'sent_later',
    rhythm: 'send',
    useful: true,
    noNotSure: true,
    line: (ctx) => `That's fine. I've kept it as code ${ctx.code}, without asking ${ctx.developer} to look.`,
    answers: () => [
      { id: 'send_after_all', label: 'Send it after all', icon: 'send', send: true },
      { id: 'done', label: 'Done', icon: 'check', close: true },
    ],
    notSureNext: 'sent_later',
  },
  // The receipt: the code once (on the ticket), and what happens next
  sent: {
    id: 'sent',
    rhythm: 'sent',
    special: 'sent',
    useful: true,
    noFooter: true,
    // Thanks matter
    reassure: () => "Thank you. That's really helpful.",
    // A stuck moment stays in Halley (decision 11): never "the developer has it" for those (fix round 1)
    line: (ctx) => (momentFor(ctx.situation, ctx) === 'stuck' ? 'Noted. This stays in Halley: it helps us see where things are hard to find.' : ctx.sendingIn ? `I'll tell ${ctx.developer}.` : `Sent. ${capital(ctx.developer)} has it.`),
    more: (ctx) => (ctx.signedIn ? "You'll see it move in My help. You don't need to do anything else." : `Keep your code: ${ctx.contact ?? capital(ctx.developer)} can look it up.`),
    answers: (ctx) => [
      { id: 'done', label: 'Done', icon: 'check', close: true },
      ...(ctx.signedIn ? [{ id: 'my_help', label: 'Open My help', icon: 'home' as const, act: 'open_my_help' as const, close: true }] : []),
    ],
  },
};

function capital(s: string): string {
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
}

function numberWord(n: number): string {
  return ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][n] ?? String(n);
}

function timeAgo(at: number): string {
  const min = Math.max(1, Math.round((Date.now() - at) / 60_000));
  return min < 60 ? `${min} min ago` : 'over an hour ago';
}

/**
 * Workaround first, then the gentle repairs not tried yet, then the situation's own tries (at most
 * four). Restarting the whole draft waits under "More things I can try" (fix round 1: the frightening
 * one is not beside "Reload the preview").
 */
function triesWithHelp(ctx: HelpCtx, sid: HelpSituationId): AnswerDef[] {
  const repairs = repairsFor(ctx, sid);
  const big = repairs.filter((r) => r.id === 'repair.restart_workspace');
  const gentle = repairs.filter((r) => !big.includes(r));
  // Decision 39: "Try it while I watch" is offered right away (with "Next time" beside it on its card)
  const watch = watchAnswer(ctx, sid);
  const list = [...gentle, ...SITUATIONS[sid].tries(ctx)];
  if (big.length === 0) return [...list.slice(0, watch ? 3 : 4), ...watch];
  return [...list.slice(0, watch ? 2 : 3), ...watch, { id: 'more_tries', label: 'More things I can try', icon: 'refresh', next: `${sid}.more` }];
}

/** "Try it while I watch", for a problem Halley saw fail (or the person named), signed in. */
function watchAnswer(ctx: HelpCtx, sid: HelpSituationId): AnswerDef[] {
  if (!ctx.signedIn || sid === 'idea' || sid === 'general' || HELP_SITUATIONS[sid].moment === 'stuck') return [];
  return [{ id: 'watch', label: 'Try it while I watch', icon: 'hand', next: 'watch_offer' }];
}

function situationCard(id: string): CardDef | null {
  const [sid, kind] = id.split('.') as [string, string | undefined];
  if (!isHelpSituationId(sid)) return null;
  const s = SITUATIONS[sid];
  if (kind === 'found') {
    if (sid === 'idea') {
      return {
        id,
        rhythm: 'found',
        useful: true,
        typing: true,
        line: (ctx) => s.found(ctx),
        more: () => "I'll ask what it would let you do and how often, then show you what I'll send.",
        answers: () => [
          { id: 'go_on', label: "Let's write it up", icon: 'idea', next: 'idea.what' },
          { id: 'send_idea', label: 'Just send it', icon: 'send', send: true },
        ],
        notSureNext: 'send',
      };
    }
    return {
      id,
      rhythm: 'found',
      useful: true,
      guess: true,
      elseNext: 'hoping',
      special: 'lights',
      line: (ctx) => foundLine({ ...ctx, situation: sid }),
      more: (ctx) => foundMore({ ...ctx, situation: sid }),
      reassure: (ctx) => s.reassure?.(ctx) ?? null,
      answers: (ctx) => (triesWithHelp(ctx, sid).length > 0 ? [{ id: 'try', label: "Let's try something", icon: 'hand', next: `${sid}.try` }] : [{ id: 'send_it', label: 'Send it', icon: 'send', send: true }]),
      notSureNext: `${sid}.try`,
    };
  }
  if (kind === 'more' && sid !== 'idea') {
    return {
      id,
      rhythm: 'try',
      useful: true,
      line: () => 'More things I can try.',
      more: () => "Restarting your draft takes a minute or two. Your words and changes are kept on the server.",
      answers: (ctx) => [...repairsFor(ctx, sid).filter((r) => r.id === 'repair.restart_workspace'), ...SITUATIONS[sid].tries(ctx)].slice(0, 4),
      notSureNext: 'send',
    };
  }
  if (kind === 'try' && sid !== 'idea') {
    return {
      id,
      rhythm: 'try',
      useful: true,
      line: () => "Let's try this.",
      more: (ctx) => foundLine({ ...ctx, situation: sid }),
      answers: (ctx) => triesWithHelp(ctx, sid),
      notSureNext: 'send',
    };
  }
  return null;
}

/**
 * "Didn't work" beside the assistant asks what didn't work while the report can still take the answer
 * (decision 28's countdown); once it has gone, no question is left hanging (fix round 4).
 */
function asksWhatDidntWork(ctx: HelpCtx): boolean {
  return ctx.situation === 'assistant_not_answering' && ctx.source === 'mini_button' && Boolean(ctx.sendingIn);
}

export const scriptedBrain: CardSource = {
  card(id) {
    if (id === 'clarify') return CLARIFY;
    return COMMON[id] ?? ALONGSIDE_CARDS[id] ?? confirmCard(id) ?? situationCard(id);
  },
  start(ctx) {
    if (ctx.disabled) return 'disabled';
    // Words the person typed, kept safe: offered back before anything else
    if (ctx.rescue && (ctx.source === 'button' || ctx.source === 'struggle' || ctx.source === 'menu')) return 'rescue';
    if (ctx.matched?.known && ctx.frozen) return 'short';
    // Decision 38: on a phone, the first card after an error is the quick card ("Sent" + what you can
    // do now); the full walk is one tap away
    if (ctx.phone && ctx.frozen && ctx.frozen.trigger.kind !== 'manual') return 'short';
    if (ctx.frozen && ctx.action && goalWords(ctx.action)) return 'guess_goal';
    if (ctx.subject?.helpId) return 'control';
    if (ctx.frozen) return to(ctx.situation);
    // A goal set going earlier (resumed from the badge, on any device)
    if (ctx.goal && !ctx.goal.achievedAt) return 'goal_how';
    if (ctx.watchLater && ctx.source === 'button') return 'watch_again';
    if (ctx.recent.length > 0 && ctx.source === 'button') return 'recent';
    if (ctx.situation !== 'general') return to(ctx.situation);
    // Goal first: a guess from the trail, with two alternatives
    if (ctx.goalGuesses.length > 0) return 'goal_guess';
    return 'hoping';
  },
  situationStart(situation) {
    return to(situation);
  },
};

/** Every card id the brain can show (for tests that walk them all). */
export function allCardIds(): string[] {
  return [
    ...Object.keys(COMMON),
    ...Object.keys(ALONGSIDE_CARDS),
    'clarify',
    'repair.confirm.restart_preview',
    'repair.confirm.restart_workspace',
    ...Object.keys(HELP_SITUATIONS).flatMap((s) => (s === 'idea' ? [`${s}.found`] : [`${s}.found`, `${s}.try`, `${s}.more`])),
  ];
}
