/**
 * The help agent as a source of cards. It wraps the scripted brain: cards the agent wrote are
 * `ai.<n>`; every other card, and everything whenever the agent can't answer, comes from the
 * scripted brain. The guide gets less fluent, never disappears.
 *
 * An agent card's answers can only do support things (`HelpSupportAction`): ask the agent again,
 * hand over to a scripted card or situation, confirm a goal, run a repair, give a workaround, point
 * at a button, prepare a request in the assistant box (the person presses Send), ask a person,
 * watch, send or close. None of them edits the website.
 */
import {
  HELP_GOALS,
  HELP_RESTART_REPAIRS,
  agentCardSpeaksWell,
  type HelpAgentCard,
  type HelpAgentContext,
  type HelpEvent,
  type HelpSituationId,
  type HelpSupportAction,
} from '@halley/shared';
import { helpApi } from '../api.js';
import { scriptedBrain } from '../brain/cards.js';
import { fingerprintOf } from '../brain/match.js';
import { acceptAgentCard, type EngineState } from '../engine/engine.js';
import type { AnswerDef, CardDef, CardSource, HelpCtx } from '../engine/types.js';
import { goalWords } from '../goals/infer.js';

export type BrainMode = 'agent' | 'scripted';

/** Reasons that mean the AI itself is away (the rest: Help refused the card, or it was signed out). */
export const AI_AWAY_REASONS: readonly string[] = ['no_ai', 'allowance_used', 'ai_failed', 'ai_timeout'];

/** The scripted card that helps when the agent can't answer from `from`. */
export function scriptedFallback(ctx: HelpCtx, state: Pick<EngineState, 'situation' | 'usefulAtTap'>): string {
  if (state.situation !== 'general') return `${state.situation}.found`;
  return state.usefulAtTap === null ? 'general.found' : 'send';
}

function answerFor(a: HelpAgentCard['answers'][number], i: number, ctx: HelpCtx): AnswerDef {
  const id = `ai_${i}`;
  const base = { id, label: a.label, ...(a.icon ? { icon: a.icon } : {}) };
  const d: HelpSupportAction = a.do;
  const fallback = scriptedFallback(ctx, { situation: ctx.situation, usefulAtTap: null });
  switch (d.kind) {
    case 'next':
      return { ...base, ask: { fallback } };
    case 'card':
      return { ...base, next: d.card };
    case 'situation':
      return { ...base, situation: d.situation as HelpSituationId };
    case 'goal':
      return { ...base, goalId: d.goalId, goal: { words: d.words || goalWords(d.goalId) }, goalConfidence: 'confirmed', ask: { fallback: 'goal_how' } };
    case 'repair':
      return HELP_RESTART_REPAIRS.includes(d.repair)
        ? { ...base, next: `repair.confirm.${d.repair}` }
        : { ...base, repair: d.repair, next: 'repair.running', useful: true };
    case 'workaround':
      return { ...base, situation: d.situation as HelpSituationId, workaround: true, useful: true };
    case 'point':
      return { ...base, goalId: d.goalId, goal: { words: goalWords(d.goalId) }, act: 'point', useful: true, close: true };
    case 'prepare_request':
      return { ...base, act: 'prepare_request', prepare: d.text, useful: true, close: true };
    case 'ask_person':
      return { ...base, act: 'ask_person', next: 'asked', useful: true };
    case 'watch':
      return { ...base, next: 'watch_offer' };
    case 'send':
      return { ...base, send: true };
    case 'close':
      return { ...base, close: true, useful: true };
  }
}

/** Turns an agent card into a card for the engine. */
export function agentCardDef(id: string, card: HelpAgentCard): CardDef {
  return {
    id,
    rhythm: card.rhythm,
    guess: card.guess,
    useful: card.useful,
    elseNext: 'goal_grid',
    // Typing is a side door of the card frame, whichever brain wrote the card
    typing: card.rhythm === 'hoping' || card.rhythm === 'happened',
    line: () => card.line,
    ...(card.more ? { more: () => card.more! } : {}),
    ...(card.reassure ? { reassure: () => card.reassure! } : {}),
    answers: (ctx) => card.answers.map((a, i) => answerFor(a, i, ctx)),
    notSureNext: (ctx) => scriptedFallback(ctx, { situation: ctx.situation, usefulAtTap: null }),
  };
}

/** What the device tells the agent: codes, Halley's own wording and the person's answers. */
export function agentContext(ctx: HelpCtx, state: EngineState | null, events: readonly HelpEvent[]): HelpAgentContext {
  const trail = events
    .filter((e) => e.kind === 'intent' || e.kind === 'screen' || (e.kind === 'tap' && e.label))
    .slice(-30)
    .map((e) => (e.kind === 'intent' ? `intent:${e.action}` : e.kind === 'screen' ? `screen:${e.screen}` : e.kind === 'tap' ? `tap:${e.label}` : '').slice(0, 80));
  const fp = ctx.frozen ? fingerprintOf(ctx.frozen) : null;
  return {
    source: ctx.source,
    screen: ctx.screen,
    route: ctx.route,
    sessionId: ctx.sessionId,
    situation: state?.situation ?? ctx.situation,
    matchedKnown: Boolean(ctx.matched?.known),
    failure: fp ? `${fp.code} ${fp.route ?? ''} ${fp.step ?? ''}`.trim() : null,
    action: ctx.action,
    trail,
    goalGuesses: ctx.goalGuesses,
    lights: ctx.lights ? { at: ctx.lights.at, sentence: ctx.lights.sentence, lights: ctx.lights.lights } : null,
    taps: state?.taps ?? 0,
    answers: state?.answers.slice(-30) ?? [],
    tried: ctx.repairs.map((r) => r.repair),
  };
}

/** When the agent may write the first card: only when Help is genuinely unsure. */
export function agentStarts(ctx: HelpCtx): boolean {
  return ctx.signedIn && !ctx.disabled && !ctx.rescue && !(ctx.matched?.known && ctx.frozen) && !ctx.goal && ctx.situation === 'general' && !ctx.subject;
}

export class AgentBrain implements CardSource {
  private cards = new Map<string, CardDef>();
  private n = 0;
  private startId: string | null = null;
  /** `scripted` once the agent couldn't answer (the case is marked to finish its write-up after recovery). */
  mode: BrainMode = 'agent';
  /** Whether any card came from the agent. */
  used = false;
  /**
   * The AI itself is away (not set up, out of Help's allowance, failed or too slow): only then does
   * Help say "the assistant is resting". A card Help refused, or Halley's server not answering, is not that.
   */
  aiAway = false;

  constructor(
    private readonly fallback: CardSource = scriptedBrain,
    private readonly ask: typeof helpApi.agent = helpApi.agent,
  ) {}

  card(id: string, ctx: HelpCtx): CardDef | null {
    return id.startsWith('ai.') ? (this.cards.get(id) ?? null) : this.fallback.card(id, ctx);
  }

  start(ctx: HelpCtx): string {
    return this.startId ?? this.fallback.start(ctx);
  }

  situationStart(situation: HelpSituationId, ctx: HelpCtx): string {
    return this.fallback.situationStart(situation, ctx);
  }

  /**
   * Asks the agent for a card. Returns its id, or null (then the scripted brain carries on, and
   * stays in charge for the rest of this Help: one failure is enough to stop waiting on the AI).
   */
  async next(code: string, ctx: HelpCtx, state: EngineState | null, events: readonly HelpEvent[], from: string, timeoutMs?: number): Promise<string | null> {
    if (this.mode === 'scripted') return null;
    try {
      const r = await this.ask({ code, context: agentContext(ctx, state, events), from }, timeoutMs);
      if (!r.ok || !agentCardSpeaksWell(r.card) || (state && !acceptAgentCard(state, r.card))) {
        this.mode = 'scripted';
        if (!r.ok && AI_AWAY_REASONS.includes(r.reason)) this.aiAway = true;
        return null;
      }
      const id = `ai.${++this.n}`;
      this.cards.set(id, agentCardDef(id, r.card));
      this.used = true;
      if (!state) this.startId = id;
      return id;
    } catch (err) {
      console.warn('[halley] help: the agent did not answer; the scripted brain carries on', err);
      this.mode = 'scripted';
      return null;
    }
  }
}

/** Goals in the agent's words always come from Halley's own list. */
export function knownGoal(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(HELP_GOALS, id);
}
