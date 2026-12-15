/**
 * Halley Help's agent: an AI that walks alongside the person, plugged into the device's card engine
 * as one more source of cards. It runs here in the control plane (so it works while a draft's own
 * workspace is down), on **Help's own daily allowance** (`canSpendHelpAllowance` /
 * `recordHelpSpend`), never the editing allowance.
 *
 * The boundary is in code (decision 13): its tool list holds only **read-only lenses** (the lights'
 * lenses, the help documents, the known-problems shelf, past fixes, what was typed to the assistant)
 * and **one support action**, `show_card`. It has no tool that edits, sends to the assistant or
 * publishes. A model answer that calls any other tool is refused and the device carries on with the
 * scripted brain. It always answers with a card (`show_card`), never prose: an answer without a
 * valid card is refused the same way.
 *
 * What Help remembers about the person (past goals, half-finished goals, past situations) is given to
 * the model to guess better, with the rule never to say it; cards that mention it are refused
 * (decision 14).
 */
import {
  HELP_GOALS,
  HELP_GOAL_IDS,
  HELP_SERVER_LENSES,
  HELP_SITUATIONS,
  HelpAgentCardSchema,
  agentCardSpeaksWell,
  type HelpAgentCard,
  type HelpAgentRequest,
  type HelpAgentResponse,
  type HelpServerLens,
  type UserDto,
} from '@halley/shared';
import { HELP_DOCS } from '@halley/shared/help-docs';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { ignore, logger } from '../log.js';
import { HelpModelError, openHelpConversation, type HelpModelConversation, type HelpModelTurn } from './model.js';
import { noteServiceOutcome } from './outcomes.js';
import type { HelpService } from './service.js';

export { parseModelAnswer } from './model.js';

/** Read-only lenses: what the agent may look at. */
export const HELP_AGENT_READ_TOOLS = ['check_lens', 'read_help_doc', 'known_problems', 'past_fixes', 'read_assistant_chat'] as const;
/** Support actions: what the agent may do. Showing a card is the only one; the card's answers are the person's to tap. */
export const HELP_AGENT_SUPPORT_TOOLS = ['show_card'] as const;
export type HelpAgentToolName = (typeof HELP_AGENT_READ_TOOLS)[number] | (typeof HELP_AGENT_SUPPORT_TOOLS)[number];

/** The model's whole tool list. Nothing here edits the website. */
export const HELP_AGENT_TOOLS: ReadonlyArray<{ name: HelpAgentToolName; description: string; input_schema: Record<string, unknown> }> = [
  {
    name: 'check_lens',
    description: "Read one of Halley's health checks (read-only): health, draft, preview, assistant, email, github, recent-errors.",
    input_schema: { type: 'object', properties: { lens: { type: 'string', enum: [...HELP_SERVER_LENSES] } }, required: ['lens'] },
  },
  {
    name: 'read_help_doc',
    description: "Read one of Halley's help documents (read-only), to answer from them or to say Halley behaved as documented.",
    input_schema: { type: 'object', properties: { topic: { type: 'string', enum: HELP_DOCS.map((d) => d.topic) } }, required: ['topic'] },
  },
  {
    name: 'known_problems',
    description: 'The known-problems shelf (read-only): how many open cases share this problem, and whether one like it was fixed before.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'past_fixes',
    description: 'Closed help cases in this situation and the note they were closed with (read-only).',
    input_schema: { type: 'object', properties: { situation: { type: 'string', enum: Object.keys(HELP_SITUATIONS) } }, required: ['situation'] },
  },
  {
    name: 'read_assistant_chat',
    description: "What the person typed to the draft's assistant lately (read-only; it stays inside the church).",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'show_card',
    description: 'Show the person the next card. This is the only way to answer. Call it exactly once, last.',
    input_schema: {
      type: 'object',
      properties: {
        rhythm: { type: 'string', enum: ['hoping', 'happened', 'checking', 'found', 'try', 'send'] },
        line: { type: 'string', description: 'One short line, at most 160 characters.' },
        more: { type: 'string', description: 'Optional detail behind More, at most 400 characters.' },
        reassure: { type: 'string', description: "Only when true, e.g. \"You didn't break anything.\"" },
        guess: { type: 'boolean' },
        useful: { type: 'boolean', description: 'True when this card itself answers or gives something to do.' },
        answers: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              icon: { type: 'string' },
              do: { type: 'object', description: 'One support action: {"kind":"next"} | {"kind":"card","card":"send|goal_grid|areas|hoping|clarify|after_try"} | {"kind":"situation","situation":id} | {"kind":"goal","goalId":id,"words":"…"} | {"kind":"repair","repair":"restart_preview|restart_workspace|retry_save|resend_email|clear_cache"} | {"kind":"workaround","situation":id} | {"kind":"point","goalId":id} | {"kind":"prepare_request","text":"…"} | {"kind":"ask_person"} | {"kind":"watch"} | {"kind":"send"} | {"kind":"close"}' },
            },
            required: ['label', 'do'],
          },
        },
      },
      required: ['rhythm', 'line', 'answers'],
    },
  },
];

const ALLOWED = new Set<string>([...HELP_AGENT_READ_TOOLS, ...HELP_AGENT_SUPPORT_TOOLS]);

export class HelpAgentRefusal extends Error {
  constructor(readonly reason: Exclude<HelpAgentResponse, { ok: true }>['reason']) {
    super(reason);
  }
}

/** True when a tool name is on the agent's list (read-only lenses and support actions only). */
export function isHelpAgentTool(name: string): name is HelpAgentToolName {
  return ALLOWED.has(name);
}

export interface HelpAgentDeps {
  ctx: ControlPlaneContext;
  help: HelpService;
  /** The whole turn's limit. */
  timeoutMs?: number;
}

interface ToolQuery {
  user: UserDto;
  sessionId: string | null;
  code: string;
  situation: string;
}

/** Runs one read-only tool. Anything not on the list is refused (it never runs). */
export async function runHelpAgentTool(d: HelpAgentDeps, name: string, input: Record<string, unknown>, q: ToolQuery): Promise<string> {
  if (!isHelpAgentTool(name) || name === 'show_card') throw new HelpAgentRefusal('refused_tool');
  switch (name) {
    case 'check_lens': {
      const lens = String(input.lens ?? '') as HelpServerLens;
      if (!(HELP_SERVER_LENSES as readonly string[]).includes(lens)) return JSON.stringify({ error: 'no such lens' });
      const r = await d.help.lens(lens, { user: q.user, sessionId: q.sessionId });
      return JSON.stringify({ lens: r.lens, state: r.state, code: r.code, ms: r.ms, facts: r.facts });
    }
    case 'read_help_doc': {
      const doc = HELP_DOCS.find((x) => x.topic === input.topic);
      return doc ? `${doc.title}\n\n${doc.body}`.slice(0, 12_000) : JSON.stringify({ error: 'no such topic', topics: HELP_DOCS.map((x) => x.topic) });
    }
    case 'known_problems': {
      const row = d.help.store.getCaseByCode(q.code);
      return JSON.stringify(d.help.known(row?.fingerprint ?? null, q.code, q.situation));
    }
    case 'past_fixes': {
      const situation = String(input.situation ?? q.situation);
      const rows = d.help.store.listCasesBySituation(situation, 20).filter((r) => r.stage === 'fixed' || r.stage === 'fixed_live' || r.stage === 'told');
      return JSON.stringify(rows.slice(0, 5).map((r) => ({ closedAt: r.updated_at, note: d.help.store.listMessages(r.id).at(-1)?.body.slice(0, 300) ?? null })));
    }
    case 'read_assistant_chat': {
      if (!q.sessionId) return JSON.stringify({ messages: [] });
      const s = d.ctx.db.getVisibleSession(q.sessionId, q.user);
      if (!s?.runner_url || s.status !== 'running') return JSON.stringify({ messages: [] });
      try {
        const res = await d.ctx.runnerFetch(`${s.runner_url}/internal/transcript`, { signal: d.ctx.clock.timeoutSignal(2_000) });
        const data = (await res.json()) as { entries?: Array<{ role: string; text?: string }> };
        return JSON.stringify({ messages: (data.entries ?? []).filter((e) => e.role === 'user' && e.text).slice(-8).map((e) => e.text!.slice(0, 500)) });
      } catch (err) {
        ignore(err, 'help agent: the assistant chat was not readable', { sessionId: s.id }, 'debug');
        return JSON.stringify({ messages: [] });
      }
    }
  }
}

function systemPrompt(developer: string, contact: string, memory: unknown): string {
  return [
    'You are Halley Help: a calm help desk inside Halley, the app a church uses to edit its website. You walk alongside one person who is stuck or saw something fail.',
    'You ALWAYS answer by calling the show_card tool exactly once. Never write prose. You cannot edit the website, send anything to the assistant, or publish: you have no tool for it. To help someone change the site, use {"kind":"prepare_request"} (it puts the words in the assistant box; the person presses Send) or {"kind":"point"} (it highlights the button to press).',
    'Voice: short sentences, one idea each; never blame; reassure only when true ("You didn\'t break anything."); always say what happens next; plain words, no codes or developer words ("error", status numbers); no exclamation marks, no emoji. One question per card, two to four answers. Do not add "I\'m not sure" or "No, something else": the app adds them.',
    `Goal first: work out what the person is trying to do (goal ids: ${HELP_GOAL_IDS.map((g) => `${g} = ${HELP_GOALS[g].title}`).join('; ')}). Offer your best guess as a card with "guess": true and confirm it with {"kind":"goal"}.`,
    'Something useful must happen within three taps: an answer, a workaround ({"kind":"workaround"}), or a safe repair ({"kind":"repair"}). Prefer a workaround first; the problem is reported anyway. Check the lenses before offering a restart: if the part that runs drafts is down, restarting won\'t help.',
    'Clarifying questions: ask at most three, each chosen to split what could have happened. If the problem is known (known_problems), say so plainly.',
    `People: ${developer} looks at problems; a person to ask now is ${contact} ({"kind":"ask_person"}).`,
    `Situations you can hand over to (their scripted cards continue): ${Object.entries(HELP_SITUATIONS).map(([id, s]) => `${id} = ${s.title}`).join('; ')}.`,
    `What Halley remembers about this person, to guess better. NEVER mention it, hint at it or say "last time", "you usually": ${JSON.stringify(memory)}`,
  ].join('\n\n');
}

const MAX_ROUNDS = 4;
const MAX_TOKENS = 700;

/**
 * One agent turn: the next card for the person, or why the device should use the scripted brain.
 * Never throws for the model's sake; refusals come back as `{ok: false, reason}`.
 */
export async function runHelpAgent(d: HelpAgentDeps, req: HelpAgentRequest, user: UserDto): Promise<HelpAgentResponse> {
  const { ctx, help } = d;
  // Whichever provider the install runs on (or the model an admin picked for Help)
  const ref = help.helpModel();
  if (!ref) return { ok: false, reason: 'no_ai' };
  if (!help.canSpendHelpAllowance(0)) return { ok: false, reason: 'allowance_used' };
  const deadline = ctx.clock.now() + (d.timeoutMs ?? 10_000);
  const me = help.me(user);
  const system = systemPrompt(help.developerName(), help.contactName() ?? 'the office', me.memory);
  const q: ToolQuery = { user, sessionId: req.context.sessionId, code: req.code, situation: req.context.situation };
  const user0 = `The person's situation, from Halley's own evidence (JSON):\n${JSON.stringify(req.context)}\n\nAsked from card: ${req.from}. Show the next card.`;
  let convo: HelpModelConversation;
  try {
    convo = await openHelpConversation(ctx, ref, { system, user: user0, tools: HELP_AGENT_TOOLS, maxTokens: MAX_TOKENS, requireTool: true });
  } catch (err) {
    ignore(err, 'help agent: the model could not be prepared', { caseCode: req.code });
    return { ok: false, reason: 'ai_failed' };
  }
  const used: string[] = [];
  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (!help.canSpendHelpAllowance(convo.estimateUsd(convo.size(), MAX_TOKENS))) return { ok: false, reason: 'allowance_used' };
    const left = deadline - ctx.clock.now();
    if (left <= 0) return { ok: false, reason: 'ai_timeout' };
    let answer: HelpModelTurn;
    try {
      answer = await convo.turn(ctx.clock.timeoutSignal(left));
    } catch (err) {
      const status = err instanceof HelpModelError ? err.status : 0;
      noteServiceOutcome('ai', status, ctx.clock.now());
      if (status > 0) logger.warn('help agent: the AI answered with a failure', { code: 'HELP_AGENT_AI_FAILED', caseCode: req.code, status, provider: ref.provider });
      else ignore(err, 'help agent: the AI did not answer', { caseCode: req.code, provider: ref.provider });
      return { ok: false, reason: err instanceof HelpModelError && err.kind === 'timeout' ? 'ai_timeout' : 'ai_failed' };
    }
    noteServiceOutcome('ai', 200, ctx.clock.now());
    help.recordHelpSpend(answer.costUsd);
    const calls = answer.calls;
    if (calls.length === 0) return { ok: false, reason: 'not_a_card' };
    // The boundary: any tool not on the list ends the turn; nothing it asked for runs
    const refused = calls.find((c) => !isHelpAgentTool(c.name));
    if (refused) {
      logger.warn('help agent: refused a tool that is not on its list', { code: 'HELP_AGENT_TOOL_REFUSED', caseCode: req.code, tool: refused.name.slice(0, 40) });
      return { ok: false, reason: 'refused_tool' };
    }
    const show = calls.find((c) => c.name === 'show_card');
    if (show) {
      const parsed = HelpAgentCardSchema.safeParse(show.input);
      if (!parsed.success || !agentCardSpeaksWell(parsed.data)) return { ok: false, reason: 'not_a_card' };
      return { ok: true, card: tidy(parsed.data), tools: [...used, 'show_card'] };
    }
    const results: Array<{ id: string; name: string; content: string }> = [];
    for (const c of calls) {
      used.push(c.name);
      let out: string;
      try {
        out = await runHelpAgentTool(d, c.name, c.input, q);
      } catch (err) {
        if (err instanceof HelpAgentRefusal) return { ok: false, reason: err.reason };
        ignore(err, 'help agent: a read-only lens failed', { tool: c.name });
        out = JSON.stringify({ error: 'that check did not answer' });
      }
      results.push({ id: c.id, name: c.name, content: out });
    }
    convo.addToolResults(results);
  }
  return { ok: false, reason: 'not_a_card' };
}

/** Keeps an agent card within the voice guide's shape (one line; More for detail). */
function tidy(card: HelpAgentCard): HelpAgentCard {
  return { ...card, line: card.line.replace(/\s+/g, ' ').trim() };
}
