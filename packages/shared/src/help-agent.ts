/**
 * Halley Help's agent: what the Help sheet asks it and what it answers. The agent always answers
 * with a card (one line, optional detail behind More, up to four answers). Its answers can only do
 * support things: ask the agent again, run the one repair, send the report, or close. It has no way
 * to edit the website: its tool list on the server holds only read-only lenses and `show_card`.
 *
 * When the AI is away, out of Help's own allowance, or answers with anything that isn't a valid
 * card, the sheet shows a plain "What happened?" form instead, so a report can always go.
 */
import { z } from 'zod';
import { HelpRepairIdSchema } from './help-api.js';

export const HELP_AGENT_API = '/api/help/agent';

/** Everything an answer on an agent card can do. Nothing here edits the website. */
export const HelpSupportActionSchema = z.discriminatedUnion('kind', [
  /** Ask the agent again, with the answer's label as the person's reply. */
  z.object({ kind: z.literal('next') }).strict(),
  z.object({ kind: z.literal('repair'), repair: HelpRepairIdSchema }).strict(),
  /** File the report. */
  z.object({ kind: z.literal('send') }).strict(),
  z.object({ kind: z.literal('close') }).strict(),
]);
export type HelpSupportAction = z.infer<typeof HelpSupportActionSchema>;

/** One card from the agent. */
export const HelpAgentCardSchema = z
  .object({
    line: z.string().trim().min(1).max(200),
    more: z.string().trim().max(600).optional(),
    answers: z
      .array(z.object({ label: z.string().trim().min(1).max(80), do: HelpSupportActionSchema }).strict())
      .min(1)
      .max(4),
  })
  .strict();
export type HelpAgentCard = z.infer<typeof HelpAgentCardSchema>;

/** One turn of the conversation so far: the card's line and what the person answered. */
export const HelpAgentTurnSchema = z
  .object({
    line: z.string().max(200),
    reply: z.string().max(1000),
  })
  .strict();
export type HelpAgentTurn = z.infer<typeof HelpAgentTurnSchema>;

/** What the sheet tells the agent: codes, Halley's own wording and the person's replies. */
export const HelpAgentContextSchema = z
  .object({
    source: z.string().max(40),
    route: z.string().max(200).nullable(),
    /** Where the person is right now, in plain words ("On the dashboard … No draft is open."). */
    where: z.string().max(300).nullable().default(null),
    sessionId: z.string().max(200).nullable(),
    /** The failure, as codes: `502 /api/sessions/:x/publish publish.start`. */
    failure: z.string().max(300).nullable(),
    /** Recent intents and screens, oldest first (`screen:editor`, `intent:publish.open`). */
    trail: z.array(z.string().max(80)).max(40),
    /** What the editing assistant wrote when it offered Help from the chat. */
    summary: z.string().max(300).nullable(),
    /** The conversation so far, oldest first. */
    turns: z.array(HelpAgentTurnSchema).max(20),
    /** Repairs already run in this Help, with how they went (`restart_workspace: fixed`). */
    tried: z.array(z.string().max(80)).max(10),
  })
  .strict();
export type HelpAgentContext = z.infer<typeof HelpAgentContextSchema>;

export const HelpAgentRequestSchema = z
  .object({
    code: z.string().regex(/^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/),
    context: HelpAgentContextSchema,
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

/** Developer words a card must never say (the voice guide): error, status numbers, exclamation marks. */
export const HELP_AGENT_FORBIDDEN = [/\berror\b/i, /\b[45]\d\d\b/, /!/];

/** False when a card says something the voice guide forbids (the sheet then shows the plain form). */
export function agentCardSpeaksWell(card: HelpAgentCard): boolean {
  const texts = [card.line, card.more ?? '', ...card.answers.map((a) => a.label)];
  return !texts.some((t) => HELP_AGENT_FORBIDDEN.some((re) => re.test(t)));
}
