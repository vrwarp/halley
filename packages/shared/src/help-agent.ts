/**
 * Halley Help's agent: what the device asks it and what it answers. The agent **always answers
 * with a card, never prose**; its answers can only do support things (the `HelpSupportAction`s
 * below). It has no way to edit the website (decision 13): its tool list on the server holds only
 * read-only lenses and support actions, and a card that names anything else fails this schema.
 *
 * When the AI is away, out of Help's own allowance, or answers with anything that isn't a valid
 * card, the device carries on with the scripted brain: the guide gets less fluent, never
 * disappears, and the case is marked so the write-up is completed after recovery.
 */
import { z } from 'zod';
import { HelpRepairIdSchema, HelpCardIdSchema, HelpLightsSchema, HelpAnswerSchema } from './help-api.js';
import { HelpGoalIdSchema } from './help-goals.js';
import { HELP_SITUATION_IDS, type HelpSituationId } from './help-situations.js';

export const HELP_AGENT_API = '/api/help/agent';

const SituationIdSchema = z.enum(HELP_SITUATION_IDS as [HelpSituationId, ...HelpSituationId[]]);

/** Scripted cards an agent answer may lead to (the rest of the rhythm stays scripted). */
export const HELP_AGENT_SCRIPTED_TARGETS = ['send', 'goal_grid', 'areas', 'hoping', 'clarify', 'after_try'] as const;

/** Everything an answer on an agent card can do. Nothing here edits the website. */
export const HelpSupportActionSchema = z.discriminatedUnion('kind', [
  /** Ask the agent for the next card. */
  z.object({ kind: z.literal('next') }).strict(),
  z.object({ kind: z.literal('card'), card: z.enum(HELP_AGENT_SCRIPTED_TARGETS) }).strict(),
  /** Go on with a known situation's scripted cards. */
  z.object({ kind: z.literal('situation'), situation: SituationIdSchema }).strict(),
  /** Confirm a goal (pins the goal card). */
  z.object({ kind: z.literal('goal'), goalId: HelpGoalIdSchema, words: z.string().trim().min(1).max(120) }).strict(),
  z.object({ kind: z.literal('repair'), repair: HelpRepairIdSchema }).strict(),
  /** A workaround from the situation's scripted list ("post now, add the photo later"). */
  z.object({ kind: z.literal('workaround'), situation: SituationIdSchema }).strict(),
  /** Point at the next button with the ghost hand and tick steps off together. */
  z.object({ kind: z.literal('point'), goalId: HelpGoalIdSchema }).strict(),
  /**
   * "Open the editor with this ready": Help puts the request in the draft's assistant box; the
   * person reads it and presses Send themselves.
   */
  z.object({ kind: z.literal('prepare_request'), text: z.string().trim().min(1).max(500) }).strict(),
  z.object({ kind: z.literal('ask_person') }).strict(),
  z.object({ kind: z.literal('watch') }).strict(),
  z.object({ kind: z.literal('send') }).strict(),
  z.object({ kind: z.literal('close') }).strict(),
]);
export type HelpSupportAction = z.infer<typeof HelpSupportActionSchema>;

export const HELP_AGENT_ICONS = ['pencil', 'image', 'send', 'page', 'chat', 'mail', 'lock', 'clock', 'question', 'idea', 'refresh', 'home', 'check', 'wifi', 'hand'] as const;

/** One card from the agent. Short by construction (the voice guide: one line, More for detail). */
export const HelpAgentCardSchema = z
  .object({
    rhythm: z.enum(['hoping', 'happened', 'checking', 'found', 'try', 'send']),
    line: z.string().trim().min(1).max(160),
    more: z.string().trim().max(400).optional(),
    /** Only when true ("You didn't break anything."). */
    reassure: z.string().trim().max(120).optional(),
    /** A guess: "No, something else" is offered with equal weight. */
    guess: z.boolean().default(false),
    /** Reaching this card is itself useful (an answer or a workaround). */
    useful: z.boolean().default(false),
    answers: z
      .array(
        z
          .object({
            label: z.string().trim().min(1).max(80),
            icon: z.enum(HELP_AGENT_ICONS).optional(),
            do: HelpSupportActionSchema,
          })
          .strict(),
      )
      .min(1)
      .max(4),
  })
  .strict();
export type HelpAgentCard = z.infer<typeof HelpAgentCardSchema>;

/** What the device tells the agent. Codes, Halley's own wording and the person's answers. */
export const HelpAgentContextSchema = z
  .object({
    source: z.string().max(40),
    screen: z.string().max(40).nullable(),
    route: z.string().max(200).nullable(),
    sessionId: z.string().max(200).nullable(),
    situation: SituationIdSchema,
    matchedKnown: z.boolean(),
    /** The failure, as codes: `502 /api/sessions/:x/publish publish.start`. */
    failure: z.string().max(300).nullable(),
    action: z.string().max(64).nullable(),
    /** Recent intents and screens, oldest first (`screen:editor`, `intent:publish.open`). */
    trail: z.array(z.string().max(80)).max(40),
    /** Goal guesses from the trail, best first. */
    goalGuesses: z.array(HelpGoalIdSchema).max(6),
    lights: HelpLightsSchema.nullable(),
    taps: z.number().int().min(0),
    answers: z.array(HelpAnswerSchema).max(40),
    /** Repairs already tried on this case. */
    tried: z.array(HelpRepairIdSchema).max(10),
  })
  .strict();
export type HelpAgentContext = z.infer<typeof HelpAgentContextSchema>;

export const HelpAgentRequestSchema = z
  .object({
    code: z.string().regex(/^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/),
    context: HelpAgentContextSchema,
    /** The card id that asked (`ai.2`), or `start`. */
    from: HelpCardIdSchema,
  })
  .strict();
export type HelpAgentRequest = z.infer<typeof HelpAgentRequestSchema>;

export const HELP_AGENT_FALLBACK_REASONS = ['signed_out', 'no_ai', 'allowance_used', 'ai_failed', 'ai_timeout', 'not_a_card', 'refused_tool'] as const;
export type HelpAgentFallbackReason = (typeof HELP_AGENT_FALLBACK_REASONS)[number];

export const HelpAgentResponseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), card: HelpAgentCardSchema, tools: z.array(z.string()).max(20) }),
  z.object({ ok: z.literal(false), reason: z.enum(HELP_AGENT_FALLBACK_REASONS) }),
]);
export type HelpAgentResponse = z.infer<typeof HelpAgentResponseSchema>;

/**
 * Words a card must never say: things that reveal what Help remembers about the person
 * (decision 14: memories are used quietly), and developer words the voice guide forbids.
 */
export const HELP_AGENT_FORBIDDEN = [/\blast time\b/i, /\byou usually\b/i, /\byou often\b/i, /\bon (mon|tues|wednes|thurs|fri|satur|sun)days\b/i, /\bremember\b/i, /\bhistory\b/i, /\bprevious(ly)? case/i, /\berror\b/i, /\bserver error\b/i, /\b[45]\d\d\b/, /!/];

/** Card text the device may show from an agent card (false: use the scripted brain instead). */
export function agentCardSpeaksWell(card: HelpAgentCard): boolean {
  const texts = [card.line, card.more ?? '', card.reassure ?? '', ...card.answers.map((a) => a.label)];
  return !texts.some((t) => HELP_AGENT_FORBIDDEN.some((re) => re.test(t)));
}

/** Card ids the agent's cards get on the device. */
export const AgentCardIdSchema = HelpCardIdSchema;
