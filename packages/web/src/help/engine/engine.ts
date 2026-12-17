/**
 * Halley Help's card engine: a pure state machine over cards from a `CardSource`. It knows the
 * rules that hold for every card, whatever brain wrote it:
 *
 *  - every question card has "I'm not sure" as a real answer, and a guess has "No, something else";
 *  - the bottom of a card fits the moment (`footerOf`): **Send it** only while something went wrong
 *    and nothing was sent yet (a first card says Send it / Walk me through it); once it went,
 *    "Sent to … ✓"; nothing at all under an ending card ("That fixed it", "It's on Joy's Help board.");
 *  - typing or voice only fills one answer slot, and is reflected back as a card ("So: … Right?");
 *  - the case is filed as soon as Help opens from an error (or with a frozen case), otherwise after
 *    the first answer; later answers enrich it;
 *  - it counts taps and when something useful first happened (the ≤ 3 taps rule is tested on it).
 *
 * The engine returns effects (file, enrich, act, close); the sheet carries them out.
 */
import { HELP_SITUATIONS, type HelpAnswer, type HelpGoal, type HelpGoalId, type HelpMoment, type HelpRepairId, type HelpSituationId } from '@halley/shared';
import type { AnswerDef, CardDef, CardSource, HelpActionId, HelpCtx } from './types.js';

export const NOT_SURE_ID = 'not_sure';
export const ELSE_ID = 'something_else';
export const NOT_SURE_LABEL = "I'm not sure";
export const ELSE_LABEL = 'No, something else';
export const ASK_PERSON_ID = 'ask_person';
/** On a card that says something rather than asks (fix round 4): the way on, instead of "I'm not sure". */
export const SKIP_ID = 'skip_this';
export const SKIP_LABEL = 'Skip this';
export const MYSELF_ID = 'myself';
export const MYSELF_LABEL = "I'll do it myself";

/** "Ask Joy now", with the configured name; "Ask a person" when nobody is set up (decision 8). */
export function askPersonLabel(contact: string | null): string {
  // With nobody set up, say where it goes (fix round 3)
  return contact ? `Ask ${contact} now` : 'Ask a person (on the Help board)';
}

export interface EngineState {
  cardId: string;
  history: string[];
  situation: HelpSituationId;
  moment: HelpMoment;
  goal: HelpGoal | null;
  answers: HelpAnswer[];
  taps: number;
  /** The tap count at which something useful first happened (an answer, a sent case). */
  usefulAtTap: number | null;
  filing: 'none' | 'filed';
  sent: boolean;
  closed: boolean;
  expanded: boolean;
  typing: boolean;
  /** "So: the photo didn't upload. Right?" */
  reflect: { text: string; answer: AnswerDef | null } | null;
  /** "Show me how": nothing is filed unless something goes wrong. */
  quiet: boolean;
}

export type EngineAction =
  | { type: 'answer'; answerId: string; at: number }
  | { type: 'send_now'; at: number }
  | { type: 'skip_send'; at: number }
  | { type: 'tell_more'; at: number }
  | { type: 'more' }
  | { type: 'back' }
  | { type: 'type_open' }
  | { type: 'type_close' }
  | { type: 'typed'; text: string }
  | { type: 'reflect_yes'; at: number }
  | { type: 'reflect_no' }
  | { type: 'correct'; fact: string; label: string; at: number }
  /** Moves on without a tap (the agent answered, a repair finished). */
  | { type: 'goto'; id: string };

export type EngineEffect =
  | { type: 'file'; sentByPerson: boolean }
  | {
      type: 'enrich';
      answers: HelpAnswer[];
      goal?: HelpGoal;
      situation?: HelpSituationId;
      moment?: HelpMoment;
      sentByPerson?: boolean;
    }
  | { type: 'act'; act: HelpActionId; goalId?: HelpGoalId; prepare?: string; label?: string }
  /** The person picked an earlier problem: its frozen case becomes this case's evidence. */
  | { type: 'use_case'; code: string }
  /** Ask the agent for the next card (the sheet answers with `goto`, or `goto` the fallback). */
  | { type: 'ask_agent'; from: string; fallback: string }
  /** Run a safe repair (a restart's confirm card was answered). */
  | { type: 'repair'; repair: HelpRepairId }
  /** A goal from Halley's list was confirmed (or guessed): pin the goal card. */
  | { type: 'goal'; goalId: HelpGoalId; words: string; confidence: 'confirmed' | 'guessed' }
  | { type: 'clarify'; q: string; keeps: string[]; says: string }
  | { type: 'close' };

export interface EngineResult {
  state: EngineState;
  effects: EngineEffect[];
}

/** Opened from a failure: the case is filed at once (concept §2, "file first, enrich after"). */
export function filesOnOpen(ctx: HelpCtx): boolean {
  return Boolean(ctx.frozen) || ctx.source === 'error_card' || ctx.source === 'mini_button';
}

function cardCtx(ctx: HelpCtx, state: Pick<EngineState, 'situation'>): HelpCtx {
  return { ...ctx, situation: state.situation };
}

/** Where "I'm not sure" (and "Tell me more" on a card with nothing to type) goes. */
export function notSureTarget(card: CardDef, ctx: HelpCtx): string {
  const n = card.notSureNext;
  return typeof n === 'function' ? n(ctx) : (n ?? 'send');
}

/** An ending card: nothing under its own answers ("That fixed it", "It's on Joy's Help board.", "Sent"). */
export function isEnding(card: CardDef, ctx: HelpCtx): boolean {
  return typeof card.noFooter === 'function' ? card.noFooter(ctx) : Boolean(card.noFooter);
}

/** The card asks the person something (its line ends with a question, or it offers a guess). */
export function asksSomething(card: CardDef, ctx: HelpCtx): boolean {
  if (card.guess) return true;
  try {
    return /\?\s*$/.test(card.line(ctx).trim());
  } catch (err) {
    console.warn('[halley] help: a card line could not be read', err);
    return true;
  }
}

/** The card's answers as shown, with "No, something else" and "I'm not sure" added. */
export function answersOf(card: CardDef, ctx: HelpCtx): AnswerDef[] {
  const own = card.answers(ctx);
  if (card.special === 'thinking') return [];
  const ending = isEnding(card, ctx);
  // One way to ask a person per card (fix round 4): a card that offers it itself gets no footer copy
  const asksPerson = own.some((a) => a.act === 'ask_person');
  const footer: AnswerDef[] = ending
    ? []
    : [
        // A person at every layer: a normal answer on any card
        ...(asksPerson ? [] : [{ id: ASK_PERSON_ID, label: askPersonLabel(ctx.contact), icon: 'hand' as const, act: 'ask_person' as const, next: 'asked', useful: true, footer: true }]),
        // Closes Help; the next step stays visible
        { id: MYSELF_ID, label: MYSELF_LABEL, act: 'myself', close: true, footer: true },
      ];
  if (ending || card.noNotSure || card.special === 'sent' || (card.special === 'repair' && own.length === 0)) return [...own, ...footer];
  const out = [...own];
  if (card.guess) out.push({ id: ELSE_ID, label: ELSE_LABEL, next: card.elseNext ?? 'areas', icon: 'question' });
  // "I'm not sure" answers a question: only on a card that asks one (fix round 4: not under "Let's try
  // this."). A statement card keeps the same way on, said as what it is: "Skip this"
  if (asksSomething(card, ctx)) out.push({ id: NOT_SURE_ID, label: NOT_SURE_LABEL, next: notSureTarget(card, ctx), icon: 'question' });
  else out.push({ id: SKIP_ID, label: SKIP_LABEL, next: notSureTarget(card, ctx), icon: 'next' });
  return [...out, ...footer];
}

/** What sits under a card's own answers. */
export interface CardFooter {
  /** `pair`: Send it + Walk me through it (a first card); `one`: a single small Send it; null: none. */
  send: 'pair' | 'one' | null;
  /** "Sent to … ✓" with "Tell … more" (the case already went). */
  sent: boolean;
  /** One quiet row: Ask a person · I'll do it myself · More. */
  quiet: boolean;
}

/** Something went wrong (so there is something to send): a failure, or a problem the person named. */
export function somethingWrong(ctx: HelpCtx, state: Pick<EngineState, 'situation' | 'moment' | 'quiet'>): boolean {
  if (state.quiet) return false;
  if (ctx.frozen || filesOnOpen(ctx)) return true;
  return state.situation !== 'general' && state.situation !== 'idea' && state.moment !== 'idea';
}

/**
 * The bottom of the card fits the moment: nothing under an ending card; no send row on a "doing"
 * card (show me how, a goal, a greyed-out control) or while nothing went wrong; once the case went,
 * "Sent to … ✓" instead of Send. One name for sending: Send it.
 */
export function footerOf(card: CardDef, ctx: HelpCtx, state: Pick<EngineState, 'situation' | 'moment' | 'quiet' | 'sent'>): CardFooter {
  const c = { ...ctx, situation: state.situation };
  if (card.special === 'thinking' || card.special === 'disabled' || isEnding(card, c)) return { send: null, sent: false, quiet: false };
  const told = Boolean(ctx.told || state.sent || card.tells);
  if (card.special === 'send' || card.special === 'sent') return { send: null, sent: false, quiet: true };
  if (told) return { send: null, sent: true, quiet: true };
  if (!somethingWrong(c, state) || (card.doing && !ctx.frozen)) return { send: null, sent: false, quiet: true };
  // The card's own answers already send (Send it, Just send it): one name, once
  if (card.answers(c).some((a) => a.send)) return { send: null, sent: false, quiet: true };
  return { send: card.first ? 'pair' : 'one', sent: false, quiet: true };
}

function mustCard(src: CardSource, id: string, ctx: HelpCtx): CardDef {
  const card = src.card(id, ctx);
  if (!card) throw new Error(`help: no card ${id}`);
  return card;
}

export function currentCard(src: CardSource, ctx: HelpCtx, state: EngineState): CardDef {
  return mustCard(src, state.cardId, cardCtx(ctx, state));
}

/**
 * The moment a situation is, for this case: a real failure Help has no name for ("general" matched
 * from a frozen request, a 5xx on a route no rule knows) is broken, not "stuck" (fix round 1: it
 * was kept in Halley as a hard-to-find note while the card said the developer had it).
 */
export function momentFor(situation: HelpSituationId, ctx: Pick<HelpCtx, 'matched'>): HelpMoment {
  if (situation === 'general' && ctx.matched?.situation === 'general') return 'broken';
  return HELP_SITUATIONS[situation].moment;
}

export function startEngine(src: CardSource, ctx: HelpCtx): EngineResult {
  const situation = ctx.matched?.situation ?? ctx.situation;
  const startId = src.start({ ...ctx, situation });
  const first = mustCard(src, startId, { ...ctx, situation });
  const state: EngineState = {
    cardId: startId,
    history: [],
    situation,
    moment: momentFor(situation, ctx),
    goal: ctx.action ? { action: ctx.action, confirmed: false } : null,
    answers: [],
    taps: 0,
    usefulAtTap: first.useful ? 0 : null,
    filing: 'none',
    sent: false,
    closed: false,
    expanded: false,
    typing: false,
    reflect: null,
    // Decision 74: a greyed-out button's answer keeps nothing (no case, nothing on the board) unless
    // the person says it still seems wrong
    quiet: startId === 'disabled',
  };
  const effects: EngineEffect[] = [];
  if (ctx.goal) state.goal = { words: ctx.goal.words, confirmed: ctx.goal.confidence === 'confirmed' };
  if (filesOnOpen(ctx)) {
    state.filing = 'filed';
    effects.push({ type: 'file', sentByPerson: false });
  }
  return { state, effects };
}

function useful(state: EngineState): EngineState {
  return state.usefulAtTap === null ? { ...state, usefulAtTap: state.taps } : state;
}

function goTo(src: CardSource, ctx: HelpCtx, state: EngineState, id: string): EngineState {
  const next = mustCard(src, id, cardCtx(ctx, state));
  const moved: EngineState = { ...state, cardId: id, history: [...state.history, state.cardId], expanded: false, typing: false, reflect: null };
  return next.useful ? useful(moved) : moved;
}

/** Records an answer, files or enriches, and returns the effects. */
function record(state: EngineState, answer: HelpAnswer, extra: Omit<Extract<EngineEffect, { type: 'enrich' }>, 'type' | 'answers'> = {}): EngineResult {
  const next: EngineState = { ...state, answers: [...state.answers, answer] };
  // "Show me how" files nothing unless something goes wrong (a problem named, or Send)
  if (next.quiet && next.filing === 'none') {
    if (!extra.situation && !extra.sentByPerson) return { state: next, effects: [] };
    next.quiet = false;
  }
  if (next.filing === 'none') {
    next.filing = 'filed';
    return { state: next, effects: [{ type: 'file', sentByPerson: Boolean(extra.sentByPerson) }] };
  }
  return { state: next, effects: [{ type: 'enrich', answers: [answer], ...extra }] };
}

function send(src: CardSource, ctx: HelpCtx, state: EngineState, at: number, how: 'send_now' | 'skip', target = 'sent', answer?: HelpAnswer): EngineResult {
  const a: HelpAnswer = answer ?? { card: state.cardId, answer: how, label: 'Send it', at };
  const base = { ...state, taps: state.taps + 1 };
  const r = record(base, a, { sentByPerson: true, situation: state.situation, moment: state.moment, ...(state.goal ? { goal: state.goal } : {}) });
  const sent = useful(goTo(src, ctx, { ...r.state, sent: true }, target));
  return { state: sent, effects: r.effects };
}

/**
 * The ≤ 3 taps rule holds whatever brain writes the cards: once two taps have gone by with nothing
 * useful yet, Help stops asking the agent and goes to the scripted card that helps.
 */
export function agentMayAsk(state: Pick<EngineState, 'taps' | 'usefulAtTap'>): boolean {
  return state.usefulAtTap !== null || state.taps < 2;
}

/** Whether an agent card may be shown now (false: show the scripted fallback instead). */
export function acceptAgentCard(state: Pick<EngineState, 'taps' | 'usefulAtTap'>, card: { useful?: boolean }): boolean {
  if (state.usefulAtTap !== null || state.taps < 2) return true;
  // At the third tap something useful must happen: this card must be it
  return Boolean(card.useful);
}

function applyAnswer(src: CardSource, ctx: HelpCtx, state: EngineState, a: AnswerDef, at: number, typed?: string): EngineResult {
  let next: EngineState = { ...state, taps: state.taps + 1 };
  if (a.quiet) next.quiet = true;
  if (a.goal) next.goal = { ...(a.goal.action ? { action: a.goal.action } : {}), words: a.goal.words, confirmed: (a.goalConfidence ?? 'confirmed') === 'confirmed' };
  if (a.situation) {
    next.situation = a.situation;
    next.moment = HELP_SITUATIONS[a.situation].moment;
  }
  if (a.moment) next.moment = a.moment;
  if (a.useful) next = useful(next);
  if (a.send) return send(src, ctx, state, at, 'send_now');
  const pre: EngineEffect[] = a.useCase ? [{ type: 'use_case', code: a.useCase }] : [];
  if (a.goalId && a.goal) pre.push({ type: 'goal', goalId: a.goalId, words: a.goal.words, confidence: a.goalConfidence ?? 'confirmed' });
  if (a.clarify) pre.push({ type: 'clarify', ...a.clarify });
  const answer: HelpAnswer = { card: state.cardId, answer: a.id, label: a.label, at, ...(typed ? { typed: typed.slice(0, 1000) } : {}) };
  const r = record(next, answer, {
    ...(a.goal ? { goal: next.goal! } : {}),
    ...(a.situation ? { situation: a.situation } : {}),
    ...(a.situation || a.moment ? { moment: next.moment } : {}),
  });
  next = r.state;
  const effects = [...pre, ...r.effects];
  if (a.act) effects.push({ type: 'act', act: a.act, ...(a.goalId ? { goalId: a.goalId } : {}), ...(a.prepare ? { prepare: a.prepare } : {}), label: a.label });
  if (a.repair) effects.push({ type: 'repair', repair: a.repair });
  if (a.close) {
    effects.push({ type: 'close' });
    return { state: { ...next, closed: true }, effects };
  }
  if (a.ask) {
    if (!agentMayAsk(next)) return { state: goTo(src, ctx, next, a.ask.fallback), effects };
    effects.push({ type: 'ask_agent', from: state.cardId, fallback: a.ask.fallback });
    return { state: goTo(src, ctx, next, 'thinking'), effects };
  }
  const target = a.next ?? (a.situation ? src.situationStart(a.situation, cardCtx(ctx, next)) : null);
  if (target) next = goTo(src, ctx, next, target);
  return { state: next, effects };
}

/** Scripted matching of typed words to one of the card's answers (the side door). */
export function matchTyped(card: CardDef, ctx: HelpCtx, text: string): AnswerDef | null {
  const t = text.toLowerCase();
  let best: { a: AnswerDef; score: number } | null = null;
  for (const a of answersOf(card, ctx)) {
    const words = [...(a.words ?? []), ...a.label.toLowerCase().split(/[^a-z']+/).filter((w) => w.length > 3)];
    const score = words.reduce((n, w) => (t.includes(w.toLowerCase()) ? n + w.length : n), 0);
    if (score > 0 && (!best || score > best.score)) best = { a, score };
  }
  return best?.a ?? null;
}

export function step(src: CardSource, ctx: HelpCtx, state: EngineState, action: EngineAction): EngineResult {
  const card = currentCard(src, ctx, state);
  const c = cardCtx(ctx, state);
  switch (action.type) {
    case 'answer': {
      const a = answersOf(card, c).find((x) => x.id === action.answerId);
      if (!a) return { state, effects: [] };
      return applyAnswer(src, ctx, state, a, action.at);
    }
    case 'send_now':
      return send(src, ctx, state, action.at, 'send_now');
    case 'skip_send':
      return send(src, ctx, state, action.at, 'skip');
    case 'tell_more': {
      // "Tell me more" / "Walk me through it": the person goes on with Help. On a question card
      // it opens the side door (their own words); elsewhere it goes to the next helpful card.
      if (card.typing && !card.first) return { state: { ...state, typing: true }, effects: [] };
      const target = notSureTarget(card, c);
      const answer: HelpAnswer = { card: state.cardId, answer: 'tell_more', label: card.first ? 'Walk me through it' : 'Tell me more', at: action.at };
      const r = record({ ...state, taps: state.taps + 1 }, answer);
      return { state: goTo(src, ctx, r.state, target), effects: r.effects };
    }
    case 'more':
      return { state: { ...state, expanded: !state.expanded }, effects: [] };
    case 'back': {
      const prev = state.history.at(-1);
      if (!prev) return { state, effects: [] };
      return { state: { ...state, cardId: prev, history: state.history.slice(0, -1), expanded: false, typing: false, reflect: null }, effects: [] };
    }
    case 'type_open':
      return { state: { ...state, typing: true }, effects: [] };
    case 'type_close':
      return { state: { ...state, typing: false, reflect: null }, effects: [] };
    case 'typed': {
      const text = action.text.trim().slice(0, 1000);
      if (!text) return { state, effects: [] };
      return { state: { ...state, typing: false, reflect: { text, answer: matchTyped(card, c, text) } }, effects: [] };
    }
    case 'reflect_yes': {
      const r = state.reflect;
      if (!r) return { state, effects: [] };
      const cleared = { ...state, reflect: null };
      if (r.answer) return applyAnswer(src, ctx, cleared, r.answer, action.at, r.text);
      // Their own words, not one of the answers: kept as the answer, and Help works around it
      const own: AnswerDef = { id: 'own_words', label: r.text.slice(0, 300), next: notSureTarget(card, c) };
      return applyAnswer(src, ctx, cleared, own, action.at, r.text);
    }
    case 'reflect_no':
      return { state: { ...state, reflect: null, typing: true }, effects: [] };
    case 'correct': {
      const answer: HelpAnswer = { card: 'known', answer: `correct.${action.fact}`.slice(0, 80).replace(/[^a-z0-9_.-]/g, '_'), label: action.label, at: action.at };
      return record(state, answer);
    }
    case 'goto': {
      if (!src.card(action.id, c)) return { state, effects: [] };
      return { state: goTo(src, ctx, state, action.id), effects: [] };
    }
  }
}
