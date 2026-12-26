/**
 * Halley Help's agent: an AI that answers the person in the Help sheet, one card at a time. It runs
 * here in the control plane (so it works while a draft's own workspace is down), on **Help's own
 * daily allowance** (`canSpendHelpAllowance` / `recordHelpSpend`), never the editing allowance.
 *
 * The boundary is in code: its tool list holds only **read-only lenses** (Halley's health checks,
 * the help documents, past fixes, what was typed to the assistant) and `show_card`. It has no tool
 * that edits, sends to the assistant or publishes. A model answer that calls any other tool is
 * refused, and so is an answer without a valid card: the sheet then shows its plain form.
 */
import {
  HELP_REPAIR_LABELS,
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
import type { ThinkingLevel } from '@halley/shared';
import { HelpModelError, openHelpConversation, type HelpModelConversation, type HelpModelTurn } from './model.js';
import { noteServiceOutcome } from './outcomes.js';
import type { HelpService } from './service.js';

export { parseModelAnswer } from './model.js';

/** Read-only lenses: what the agent may look at. */
export const HELP_AGENT_READ_TOOLS = ['check_lens', 'read_help_doc', 'past_fixes', 'read_assistant_chat'] as const;
/** What the agent may do: show a card. Its answers are the person's to tap. */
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
    description: "Read one of Halley's help documents (read-only) to answer from it or to explain that Halley behaved as documented.",
    input_schema: { type: 'object', properties: { topic: { type: 'string', enum: HELP_DOCS.map((d) => d.topic) } }, required: ['topic'] },
  },
  {
    name: 'past_fixes',
    description: 'Closed help cases in this situation and the note they were closed with (read-only).',
    input_schema: { type: 'object', properties: { situation: { type: 'string', enum: Object.keys(HELP_SITUATIONS) } }, required: ['situation'] },
  },
  {
    name: 'read_assistant_chat',
    description: "What the person recently typed to the draft's assistant (read-only; it stays inside the church).",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'show_card',
    description: 'Show the person the next card. This is the only way to answer. Call it exactly once, last.',
    input_schema: {
      type: 'object',
      properties: {
        line: { type: 'string', description: 'One short line, at most 200 characters.' },
        more: { type: 'string', description: 'Optional: one or two short sentences shown under the line, at most 200 characters.' },
        answers: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'The button text, at most 80 characters.' },
              do: {
                type: 'object',
                description: 'What the button does: {"kind":"next"} (ask you again, with the label as their reply) | {"kind":"repair","repair":"restart_workspace"} | {"kind":"send"} (file the report for the developer) | {"kind":"close"}',
              },
            },
            required: ['label', 'do'],
          },
        },
      },
      required: ['line', 'answers'],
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
    case 'past_fixes': {
      const situation = String(input.situation ?? 'general');
      const rows = d.help.store.listCasesBySituation(situation, 20).filter((r) => r.outcome === 'closed');
      return JSON.stringify(rows.slice(0, 5).map((r) => ({ closedAt: r.updated_at })));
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

function systemPrompt(developer: string): string {
  return [
    'You are Halley Help: a calm help desk inside Halley, the app a church uses to edit its website. You answer one person who is stuck or saw something go wrong in the app.',
    'You ALWAYS answer by calling the show_card tool exactly once. Never write prose. You cannot edit the website, send anything to the assistant, or publish: you have no tools for those actions.',
    'Voice: short sentences, one idea each. Start from what you already know; never open with "How can I help you today?" Never blame; when true, say "You didn\'t break anything." Reassure only when it is true. Always say what happens next and roughly when. Use plain words: say "your draft" (never "session" or "workspace"), and never use codes or developer words ("error", status numbers). No exclamation marks, no emoji, and no jokes. Ask one question per card with one to four answers. The person can always type a reply instead of tapping.',
    `Answers can: ask you again ({"kind":"next"}), run the one repair ({"kind":"repair","repair":"restart_workspace"}: "${HELP_REPAIR_LABELS.restart_workspace}", only when the person has a draft open and the lenses show the draft or preview is stuck; it runs at most once), send the report to ${developer} ({"kind":"send"}), or close Help ({"kind":"close"}).`,
    'Answer from the help documents when the person has a question about how Halley works; check the lenses before suggesting the repair. When something in Halley really failed, or you cannot help, offer to send the report: Help collects what happened.',
    'Where the person is: context.where says it in plain words (the trail also lists screens they passed through, Help\'s own included). For a "how do I" question, start from where they are. Read the help document for that screen first (the dashboard: dashboard-and-drafts; a draft: chat-and-editor, pages, editing-in-preview, or publishing), then give the first one or two steps, with each button\'s exact name as it appears on screen and where to find it (for example, top right or under the three dots). If the first step is on another screen, say how to get there.',
    'Help sits over the app. To do a step, the person closes Help, completes the step, and opens Help again from the account menu; the conversation is kept. When you give steps, say that, and offer an answer that closes Help (for example, {"label":"I\'ll try it","do":{"kind":"close"}}) and one that asks you again for the next step.',
  ].join('\n\n');
}

const MAX_ROUNDS = 4;
const MAX_TOKENS = 700;
/** How long one agent turn may take, all rounds together. Thinking takes time, so a higher level waits longer. */
export const HELP_AGENT_TIMEOUT_MS: Record<ThinkingLevel, number> = { off: 10_000, low: 15_000, medium: 20_000, high: 30_000 };

/**
 * One agent turn: the next card for the person, or why the sheet should show its plain form.
 * Never throws for the model's sake; refusals come back as `{ok: false, reason}`.
 */
export async function runHelpAgent(d: HelpAgentDeps, req: HelpAgentRequest, user: UserDto): Promise<HelpAgentResponse> {
  const { ctx, help } = d;
  // Whichever provider the install runs on (or the model an admin picked for Help)
  const ref = help.helpModel();
  if (!ref) return { ok: false, reason: 'no_ai' };
  if (!help.canSpendHelpAllowance(0)) return { ok: false, reason: 'allowance_used' };
  const thinkingLevel = help.thinkingLevel();
  const deadline = ctx.clock.now() + (d.timeoutMs ?? HELP_AGENT_TIMEOUT_MS[thinkingLevel]);
  const system = systemPrompt(help.developerName());
  const q: ToolQuery = { user, sessionId: req.context.sessionId, code: req.code };
  const user0 = `The person's situation, from Halley's own evidence, and the conversation so far (JSON):\n${JSON.stringify(req.context)}\n\nShow the next card.`;
  let convo: HelpModelConversation;
  try {
    convo = await openHelpConversation(ctx, ref, { system, user: user0, tools: HELP_AGENT_TOOLS, maxTokens: MAX_TOKENS, requireTool: true, thinkingLevel });
  } catch (err) {
    ignore(err, 'help agent: the model could not be prepared', { caseCode: req.code });
    return { ok: false, reason: 'ai_failed' };
  }
  const used: string[] = [];
  let reminded = false;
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
    if (calls.length === 0) {
      // With thinking on, the tool cannot be forced, so a model may answer in prose: ask once for the card
      if (reminded || thinkingLevel === 'off') return { ok: false, reason: 'not_a_card' };
      reminded = true;
      convo.addUserNote('Answer by calling the show_card tool.');
      continue;
    }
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

/** Keeps an agent card within the voice guide's shape (one line, and a short detail under it). */
function tidy(card: HelpAgentCard): HelpAgentCard {
  return { ...card, line: card.line.replace(/\s+/g, ' ').trim() };
}
