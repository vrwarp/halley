import { HELP_EVENT_SCHEMA_VERSION, HelpSupportActionSchema, type HelpAgentCard, type HelpAgentResponse } from '@halley/shared';
import { describe, expect, it, vi } from 'vitest';
import { scriptedBrain } from '../brain/cards.js';
import { acceptAgentCard, agentMayAsk, answersOf, currentCard, startEngine, step, type EngineState } from '../engine/engine.js';
import type { HelpCtx } from '../engine/types.js';
import { AgentBrain, agentCardDef, agentContext, agentStarts } from './agent-brain.js';

function ctx(over: Partial<HelpCtx> = {}): HelpCtx {
  return {
    code: 'HLP-7K2Q-M4XA',
    source: 'button',
    signedIn: true,
    developer: 'the developer',
    screen: 'editor',
    route: '/?session=:x',
    sessionId: 's1',
    frozen: null,
    recent: [],
    subject: null,
    disabled: null,
    matched: null,
    situation: 'general',
    lights: null,
    allowance: null,
    workSaved: null,
    canRetry: false,
    action: null,
    contact: 'Joy',
    goalGuesses: [],
    goal: null,
    known: null,
    repairs: [],
    rescue: null,
    clarify: { asked: [], standing: [], says: [] },
    watchLater: false,
    ...over,
  };
}

const guessCard: HelpAgentCard = {
  rhythm: 'hoping',
  line: "It looks like you're posting Sunday's announcement. Right?",
  guess: true,
  useful: false,
  answers: [
    { label: 'Yes', do: { kind: 'goal', goalId: 'ask_assistant', words: "post Sunday's announcement" } },
    { label: 'Not quite', do: { kind: 'next' } },
  ],
};

/** An agent that only ever asks more questions (never useful): the engine must still help by tap 3. */
const chattyCard: HelpAgentCard = { rhythm: 'happened', line: 'What happened next?', guess: false, useful: false, answers: [{ label: 'Something', do: { kind: 'next' } }, { label: 'Something else', do: { kind: 'next' } }] };

function agentWith(answers: Array<HelpAgentResponse | Error>) {
  const ask = vi.fn(async () => {
    const next = answers.shift() ?? { ok: false as const, reason: 'ai_failed' as const };
    if (next instanceof Error) throw next;
    return next;
  });
  return { agent: new AgentBrain(scriptedBrain, ask), ask };
}

describe('the help agent as a card source', () => {
  it('writes the first card when Help is unsure, and its answers only do support things', async () => {
    const { agent, ask } = agentWith([{ ok: true, card: guessCard, tools: ['show_card'] }]);
    const c = ctx();
    expect(agentStarts(c)).toBe(true);
    const id = await agent.next(c.code, c, null, [], 'start');
    expect(id).toBe('ai.1');
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ code: c.code, from: 'start', context: expect.objectContaining({ situation: 'general' }) }), undefined);
    const r = startEngine(agent, c);
    expect(r.state.cardId).toBe('ai.1');
    const card = currentCard(agent, c, r.state);
    expect(card.line(c)).toBe(guessCard.line);
    // "No, something else", "I'm not sure", "Ask Joy now" and "I'll do it myself" are added as on every card
    expect(answersOf(card, c).map((a) => a.label)).toEqual(['Yes', 'Not quite', 'No, something else', "I'm not sure", 'Ask Joy now', "I'll do it myself"]);
    // Confirming the goal pins the goal card and asks the agent for the next card
    const yes = step(agent, c, r.state, { type: 'answer', answerId: 'ai_0', at: 1 });
    expect(yes.effects).toContainEqual({ type: 'goal', goalId: 'ask_assistant', words: "post Sunday's announcement", confidence: 'confirmed' });
    expect(yes.effects).toContainEqual({ type: 'ask_agent', from: 'ai.1', fallback: 'goal_how' });
    expect(yes.state.cardId).toBe('thinking');
  });

  it('falls back to the scripted brain when the AI fails, and stays scripted (less fluent, never gone)', async () => {
    for (const failure of [{ ok: false as const, reason: 'ai_failed' as const }, { ok: false as const, reason: 'allowance_used' as const }, new Error('network')]) {
      const { agent, ask } = agentWith([failure, { ok: true, card: guessCard, tools: [] }]);
      const c = ctx();
      expect(await agent.next(c.code, c, null, [], 'start')).toBeNull();
      expect(agent.mode).toBe('scripted');
      // "The assistant is resting" only when the AI itself is away, not when Halley didn't answer
      expect(agent.aiAway).toBe(!(failure instanceof Error));
      expect(startEngine(agent, c).state.cardId).toBe('hoping');
      // One failure is enough: it doesn't wait on the AI again in this Help
      expect(await agent.next(c.code, c, null, [], 'start')).toBeNull();
      expect(ask).toHaveBeenCalledTimes(1);
    }
  });

  it('a card that speaks badly (remembers aloud, says "error") is not shown', async () => {
    const { agent } = agentWith([{ ok: true, card: { ...guessCard, line: 'Last time this was the photos. Again?' }, tools: [] }]);
    expect(await agent.next('HLP-7K2Q-M4XA', ctx(), null, [], 'start')).toBeNull();
    expect(agent.mode).toBe('scripted');
    // A refused card is not the AI resting: no "Simple mode" banner for it
    expect(agent.aiAway).toBe(false);
  });

  it('the ≤ 3 taps rule still holds with the agent writing cards', async () => {
    const c = ctx();
    const { agent } = agentWith(Array.from({ length: 10 }, () => ({ ok: true as const, card: chattyCard, tools: [] })));
    await agent.next(c.code, c, null, [], 'start');
    let st: EngineState = startEngine(agent, c).state;
    // Tap, tap: each asks the agent, which answers with another question
    for (let i = 0; i < 2; i++) {
      const r = step(agent, c, st, { type: 'answer', answerId: 'ai_0', at: i });
      st = r.state;
      const ask = r.effects.find((e) => e.type === 'ask_agent');
      if (!ask || ask.type !== 'ask_agent') break;
      const id = await agent.next(c.code, c, st, [], ask.from);
      st = step(agent, c, st, { type: 'goto', id: id ?? ask.fallback }).state;
    }
    expect(st.taps).toBe(2);
    // The agent's third question was refused (not useful at the third tap): the scripted card that helps instead
    expect(st.cardId).toBe('general.found');
    expect(st.usefulAtTap).toBe(2);
    expect(agentMayAsk({ taps: 2, usefulAtTap: null })).toBe(false);
    expect(acceptAgentCard({ taps: 2, usefulAtTap: null }, { useful: false })).toBe(false);
    expect(acceptAgentCard({ taps: 2, usefulAtTap: null }, { useful: true })).toBe(true);
    expect(acceptAgentCard({ taps: 5, usefulAtTap: 1 }, { useful: false })).toBe(true);
  });

  it('an answer that asks the agent goes straight to the scripted fallback once two taps went by with nothing useful', () => {
    const c = ctx();
    const def = agentCardDef('ai.1', chattyCard);
    const src = { card: (id: string, x: HelpCtx) => (id === 'ai.1' ? def : scriptedBrain.card(id, x)), start: () => 'ai.1', situationStart: scriptedBrain.situationStart };
    const st = { ...startEngine(src, c).state, taps: 2 };
    const r = step(src, c, st, { type: 'answer', answerId: 'ai_0', at: 1 });
    expect(r.effects.some((e) => e.type === 'ask_agent')).toBe(false);
    expect(r.state.cardId).toBe('general.found');
    expect(r.state.usefulAtTap).toBe(3);
  });

  it('"Do it for me" is "Open the editor with this ready": it prepares, the person presses Send', () => {
    const card = agentCardDef('ai.1', { ...guessCard, answers: [{ label: 'Open the editor with this ready', do: { kind: 'prepare_request', text: "Add Sunday's notice to the home page" } }] });
    const c = ctx();
    const [a] = card.answers(c);
    expect(a).toMatchObject({ act: 'prepare_request', prepare: "Add Sunday's notice to the home page", close: true });
    // No support action edits, publishes or sends to the assistant
    for (const kind of ['edit_file', 'publish', 'submit_input', 'write']) {
      expect(HelpSupportActionSchema.safeParse({ kind }).success).toBe(false);
    }
  });

  it('tells the agent codes and Halley’s own wording only', () => {
    const t = Date.now();
    const events = [
      { v: HELP_EVENT_SCHEMA_VERSION, t, seq: 1, kind: 'screen', screen: 'editor', route: '/?session=:x' },
      { v: HELP_EVENT_SCHEMA_VERSION, t, seq: 2, kind: 'intent', action: 'publish.open' },
      { v: HELP_EVENT_SCHEMA_VERSION, t, seq: 3, kind: 'error', source: 'caught', name: 'TypeError', frames: [], inside: { message: 'secret text' } },
    ] as const;
    const context = agentContext(ctx(), null, events as never);
    expect(context.trail).toEqual(['screen:editor', 'intent:publish.open']);
    expect(JSON.stringify(context)).not.toContain('secret text');
  });

  it('does not start on the known short path, a disabled control, or signed out', () => {
    expect(agentStarts(ctx({ signedIn: false }))).toBe(false);
    expect(agentStarts(ctx({ disabled: { helpId: 'x', reason: null, line: 'y', doc: null } }))).toBe(false);
    expect(agentStarts(ctx({ situation: 'publish_failed' }))).toBe(false);
  });
});
