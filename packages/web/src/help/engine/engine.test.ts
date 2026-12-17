import { HELP_EVENT_SCHEMA_VERSION, HELP_SITUATION_IDS, type FrozenCase, type HelpSituationId } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { allCardIds, scriptedBrain } from '../brain/cards.js';
import { matchFrozenCase } from '../brain/match.js';
import { answersOf, asksSomething, ASK_PERSON_ID, currentCard, ELSE_ID, footerOf, isEnding, NOT_SURE_ID, startEngine, step, type EngineState } from './engine.js';
import type { HelpCtx } from './types.js';

function frozen(trigger: FrozenCase['trigger']): FrozenCase {
  return { v: HELP_EVENT_SCHEMA_VERSION, code: 'HLP-7K2Q-M4XA', createdAt: Date.now(), expiresAt: Date.now() + 1000, deviceId: '7K', trigger, events: [] };
}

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
    contact: null,
    goalGuesses: [],
    goal: null,
    repairs: [],
    rescue: null,
    clarify: { asked: [], standing: [], says: [] },
    watchLater: false,
    ...over,
  };
}

const fromError = (trigger: FrozenCase['trigger'], over: Partial<HelpCtx> = {}) => {
  const fc = frozen(trigger);
  const m = matchFrozenCase(fc);
  return ctx({ source: 'error_card', frozen: fc, matched: m, situation: m?.situation ?? 'general', action: trigger.action ?? null, canRetry: true, ...over });
};

/** The contexts Help opens in, covering every way in. */
const CONTEXTS: Record<string, HelpCtx> = {
  button: ctx(),
  signedOut: ctx({ signedIn: false, screen: 'sign-in', sessionId: null }),
  recent: ctx({ recent: [{ code: 'HLP-7K2Q-M4XB', at: Date.now() - 60_000, situation: 'upload_failed', title: "A picture didn't upload" }] }),
  publishError: fromError({ kind: 'http_5xx', status: 502, route: '/api/sessions/:x/publish', action: 'publish.start' }),
  crash: fromError({ kind: 'error_boundary', name: 'TypeError' }),
  unknownError: fromError({ kind: 'http_5xx', status: 500, route: '/api/whatever' }),
  disabled: ctx({ source: 'disabled', disabled: { helpId: 'publish-confirm', reason: 'no_changes', line: 'There are no changes to publish yet.', doc: { topic: 'publishing', title: 'Publishing' } } }),
  longPress: ctx({ source: 'long_press', subject: { helpId: 'chat.undo', role: 'button' }, situation: 'control_not_working' }),
  miniButton: ctx({ source: 'mini_button', frozen: frozen({ kind: 'manual', action: 'image.upload' }), matched: { situation: 'upload_failed', known: true, fix: null }, situation: 'upload_failed', action: 'image.upload' }),
};

function isUsefulAnswer(card: ReturnType<typeof currentCard>, answerId: string, c: HelpCtx): boolean {
  const a = answersOf(card, c).find((x) => x.id === answerId);
  return Boolean(a?.useful || a?.send);
}

describe('the card engine', () => {
  // Changed by design (fix round 1): "I'm not sure" only where Help asks something; ending and
  // confirm cards ("That fixed it", "Joy has it", "Restart it?") have their own answers only
  it('fix round 4: a statement card ("Let\'s try this.") has no "I\'m not sure"; a card that offers a person itself has no second "Ask … now"', () => {
    const c = CONTEXTS.button!;
    const tryCard = scriptedBrain.card('general.try', { ...c, situation: 'general' })!;
    expect(tryCard.line({ ...c, situation: 'general' })).not.toMatch(/\?$/);
    expect(answersOf(tryCard, { ...c, situation: 'general' }).some((a) => a.id === NOT_SURE_ID)).toBe(false);
    // The same way on, said as what it is
    expect(answersOf(tryCard, { ...c, situation: 'general' }).find((a) => a.id === 'skip_this')?.label).toBe('Skip this');
    const own = { id: 'c1', rhythm: 'found' as const, line: () => 'Is that it?', answers: () => [{ id: 'joy', label: 'Ask Joy', act: 'ask_person' as const, next: 'asked' }] };
    const shown = answersOf(own as never, { ...c, contact: 'Joy' });
    expect(shown.filter((a) => a.act === 'ask_person').map((a) => a.id)).toEqual(['joy']);
    expect(shown.some((a) => a.id === ASK_PERSON_ID)).toBe(false);
  });

  it('every question card has one line, 2–4 big answers, and "I\'m not sure" as a real answer', () => {
    for (const [name, base] of Object.entries(CONTEXTS)) {
      for (const id of allCardIds()) {
        const c = { ...base, situation: (id.split('.')[0] && HELP_SITUATION_IDS.includes(id.split('.')[0] as HelpSituationId) ? id.split('.')[0] : base.situation) as HelpSituationId };
        const card = scriptedBrain.card(id, c);
        expect(card, `${name}: ${id}`).not.toBeNull();
        const line = card!.line(c);
        expect(line.length, `${id} line`).toBeGreaterThan(0);
        expect(line).not.toMatch(/how can i help you today/i);
        expect(line).not.toMatch(/^something went wrong/i);
        if (card!.special === 'sent') continue;
        // Waiting cards (the agent thinking, a repair running) move on by themselves
        if (card!.special === 'thinking' || (card!.special === 'repair' && card!.answers(c).length === 0)) continue;
        const answers = answersOf(card!, c);
        if (isEnding(card!, c) || card!.noNotSure) {
          expect(answers.length, `${name}: ${id} answers`).toBeGreaterThanOrEqual(1);
          expect(answers.some((a) => a.id === NOT_SURE_ID), `${id} has no I'm not sure`).toBe(false);
          continue;
        }
        expect(answers.length, `${name}: ${id} answers`).toBeGreaterThanOrEqual(2);
        // The picture grid of Halley's main areas is pictures, not big answers: up to six
        expect(card!.answers(c).length, `${name}: ${id} own answers`).toBeLessThanOrEqual(card!.special === 'goals' ? 6 : 4);
        // Fix round 4: "I'm not sure" only where the card asks something; never under a statement
        expect(answers.some((a) => a.id === NOT_SURE_ID), `${id} I'm not sure`).toBe(asksSomething(card!, c));
        if (/\?\s*$/.test(line)) expect(answers.some((a) => a.id === NOT_SURE_ID), `${id} asks, so I'm not sure`).toBe(true);
        if (card!.guess) expect(answers.some((a) => a.id === ELSE_ID)).toBe(true);
      }
    }
  });

  it('never needs more than 3 taps before something useful happens, on any path', () => {
    for (const [name, c] of Object.entries(CONTEXTS)) {
      const start = startEngine(scriptedBrain, c).state;
      // Breadth-first over every answer (I'm not sure and No, something else included)
      const queue: EngineState[] = [start];
      let explored = 0;
      while (queue.length > 0) {
        const st = queue.shift()!;
        explored++;
        if (st.usefulAtTap !== null || st.closed || st.sent) {
          expect(st.usefulAtTap ?? st.taps, `${name}: useful within 3 taps (via ${st.history.join(' → ')})`).toBeLessThanOrEqual(3);
          continue;
        }
        expect(st.taps, `${name}: nothing useful after ${st.taps} taps at ${st.cardId} (${st.history.join(' → ')})`).toBeLessThan(3);
        const card = currentCard(scriptedBrain, c, st);
        const cc = { ...c, situation: st.situation };
        for (const a of answersOf(card, cc)) {
          const r = step(scriptedBrain, c, st, { type: 'answer', answerId: a.id, at: 1 });
          if (isUsefulAnswer(card, a.id, cc) && r.state.usefulAtTap === null) throw new Error(`${name}: a useful answer was not counted`);
          queue.push(r.state);
        }
      }
      expect(explored).toBeGreaterThanOrEqual(1);
    }
  });

  it('files at once when opened from an error, and enriches with each later answer', () => {
    const c = CONTEXTS.publishError!;
    const r = startEngine(scriptedBrain, c);
    expect(r.effects).toEqual([{ type: 'file', sentByPerson: false }]);
    // The short path: known problem, reassurance first, "I've told the developer"
    expect(r.state.cardId).toBe('short');
    const card = currentCard(scriptedBrain, c, r.state);
    expect(card.reassure?.(c)).toBe("You didn't break anything.");
    expect(card.line(c)).toBe("That didn't work. I've told the developer.");
    expect(card.first).toBe(true);
    const next = step(scriptedBrain, c, r.state, { type: 'answer', answerId: 'what_now', at: 5 });
    expect(next.state.cardId).toBe('short.try');
    expect(next.effects).toEqual([{ type: 'enrich', answers: [{ card: 'short', answer: 'what_now', label: "Here's what you can do now", at: 5 }] }]);
  });

  it('decision 38: on a phone the first card after an error is the quick card ("Sent" + what you can do now), the full walk on request', () => {
    const c = { ...CONTEXTS.unknownError!, phone: true };
    const r = startEngine(scriptedBrain, c);
    expect(r.state.cardId).toBe('short');
    const card = currentCard(scriptedBrain, c, r.state);
    expect(card.line(c)).toBe("That didn't work. I've told the developer.");
    expect(answersOf(card, c).map((a) => a.id)).toEqual(expect.arrayContaining(['what_now', 'walk']));
    const walk = step(scriptedBrain, c, r.state, { type: 'answer', answerId: 'walk', at: 3 });
    expect(walk.state.cardId).toBe(`${c.situation}.found`);
    // Not on a wide screen (the guess and the full rhythm stay first there)
    expect(startEngine(scriptedBrain, { ...CONTEXTS.unknownError!, phone: false }).state.cardId).not.toBe('short');
  });

  it('decision 74: a greyed-out button that Help answered keeps nothing; "It still seems wrong" files it', () => {
    const c = CONTEXTS.disabled!;
    const r = startEngine(scriptedBrain, c);
    expect(r.state.cardId).toBe('disabled');
    for (const id of ['thanks', 'show_where']) expect(step(scriptedBrain, c, r.state, { type: 'answer', answerId: id, at: 1 }).effects.filter((e) => e.type === 'file')).toEqual([]);
    expect(step(scriptedBrain, c, r.state, { type: 'answer', answerId: 'still', at: 1 }).effects.some((e) => e.type === 'file')).toBe(true);
  });

  it('when stuck, files after the first answer, not before', () => {
    const c = CONTEXTS.button!;
    const r = startEngine(scriptedBrain, c);
    expect(r.effects).toEqual([]);
    expect(r.state.cardId).toBe('hoping');
    const a = step(scriptedBrain, c, r.state, { type: 'answer', answerId: 'publish', at: 1 });
    // The answer names a goal from Halley's list: the goal card is pinned, then the case filed
    expect(a.effects).toEqual([
      { type: 'goal', goalId: 'publish', words: 'Publish my changes', confidence: 'confirmed' },
      { type: 'file', sentByPerson: false },
    ]);
    expect(a.state.goal).toEqual({ action: 'publish.start', words: 'Publish my changes', confirmed: true });
    expect(a.state.cardId).toBe('happened.publish');
    const b = step(scriptedBrain, c, a.state, { type: 'answer', answerId: 'grey', at: 2 });
    expect(b.state.situation).toBe('publish_disabled');
    expect(b.state.cardId).toBe('publish_disabled.found');
    expect(b.effects[0]).toMatchObject({ type: 'enrich', situation: 'publish_disabled', moment: 'stuck' });
  });

  // Changed by design (fix round 1): the receipt shows the code once (on the ticket) and says what happens next
  it('Send it (and the old skip action) end on the receipt', () => {
    for (const action of ['send_now', 'skip_send'] as const) {
      const c = CONTEXTS.button!;
      const st = startEngine(scriptedBrain, c).state;
      const r = step(scriptedBrain, c, st, { type: action, at: 1 });
      expect(r.state.cardId).toBe('sent');
      expect(r.state.sent).toBe(true);
      expect(r.state.usefulAtTap).toBe(1);
      expect(r.effects).toEqual([{ type: 'file', sentByPerson: true }]);
      // Changed by design (fix round 1): a stuck moment from the Help button stays in Halley, so the
      // card no longer says the developer has it
      expect(currentCard(scriptedBrain, c, r.state).line(c)).toBe('Noted. This stays in Halley: it helps us see where things are hard to find.');
      expect(currentCard(scriptedBrain, c, r.state).more?.(c)).toBe("You'll see it move in My help. You don't need to do anything else.");
    }
    // A real failure Help has no name for (a 5xx on a route no rule knows) is broken, and goes to the developer
    const unknown5xx = { ...CONTEXTS.button!, matched: { situation: 'general' as const, known: false, fix: null } };
    const u = startEngine(scriptedBrain, unknown5xx).state;
    expect(u.moment).toBe('broken');
    const us = step(scriptedBrain, unknown5xx, u, { type: 'send_now', at: 1 }).state;
    expect(currentCard(scriptedBrain, unknown5xx, us).line(unknown5xx)).toBe('Sent. The developer has it.');
    // Already filed: sending marks it sent by the person
    const c = CONTEXTS.crash!;
    const st = startEngine(scriptedBrain, c).state;
    const r = step(scriptedBrain, c, st, { type: 'send_now', at: 1 });
    expect(r.effects[0]).toMatchObject({ type: 'enrich', sentByPerson: true });
  });

  it('Tell me more opens the side door on a question card; Walk me through it goes on from a first card', () => {
    const c = CONTEXTS.button!;
    const st = startEngine(scriptedBrain, c).state;
    expect(step(scriptedBrain, c, st, { type: 'tell_more', at: 1 }).state.typing).toBe(true);
    const e = CONTEXTS.publishError!;
    const es = startEngine(scriptedBrain, e).state;
    expect(step(scriptedBrain, e, es, { type: 'tell_more', at: 1 }).state.cardId).toBe('publish_failed.found');
  });

  it('typing only fills one answer slot, reflected back as a card', () => {
    const c = CONTEXTS.button!;
    let st = startEngine(scriptedBrain, c).state;
    st = step(scriptedBrain, c, st, { type: 'answer', answerId: 'edit', at: 1 }).state;
    st = step(scriptedBrain, c, st, { type: 'type_open' }).state;
    st = step(scriptedBrain, c, st, { type: 'typed', text: 'the photo did not upload' }).state;
    expect(st.reflect?.answer?.label).toBe("A picture didn't upload");
    const yes = step(scriptedBrain, c, st, { type: 'reflect_yes', at: 2 });
    expect(yes.state.situation).toBe('upload_failed');
    expect(yes.effects[0]).toMatchObject({ type: 'enrich', answers: [{ answer: 'upload', typed: 'the photo did not upload' }] });
    // Words that match nothing are kept as they are, and Help works around them
    let other = step(scriptedBrain, c, startEngine(scriptedBrain, c).state, { type: 'typed', text: 'zzz qqq' }).state;
    expect(other.reflect).toEqual({ text: 'zzz qqq', answer: null });
    other = step(scriptedBrain, c, other, { type: 'reflect_yes', at: 3 }).state;
    expect(other.answers.at(-1)).toMatchObject({ answer: 'own_words', typed: 'zzz qqq' });
    expect(other.cardId).toBe('happened.any');
  });

  it('a disabled control explains itself before any question', () => {
    const c = CONTEXTS.disabled!;
    const r = startEngine(scriptedBrain, c);
    expect(r.state.cardId).toBe('disabled');
    expect(r.state.usefulAtTap).toBe(0);
    expect(currentCard(scriptedBrain, c, r.state).line(c)).toBe('There are no changes to publish yet.');
    expect(r.effects).toEqual([]);
  });

  it('"Was it one of these?" offers the problems the device noticed in the last hour', () => {
    const c = CONTEXTS.recent!;
    const r = startEngine(scriptedBrain, c);
    expect(r.state.cardId).toBe('recent');
    expect(currentCard(scriptedBrain, c, r.state).line(c)).toBe('I noticed something went wrong in the last hour. Was it this?');
    const pick = step(scriptedBrain, c, r.state, { type: 'answer', answerId: 'recent.hlp-7k2q-m4xb', at: 1 });
    expect(pick.effects[0]).toEqual({ type: 'use_case', code: 'HLP-7K2Q-M4XB' });
    expect(pick.state.cardId).toBe('upload_failed.found');
  });

  it('corrections to "What I know so far" are recorded as answers', () => {
    const c = CONTEXTS.crash!;
    const st = startEngine(scriptedBrain, c).state;
    const r = step(scriptedBrain, c, st, { type: 'correct', fact: 'device', label: 'Not right: On an iPad.', at: 9 });
    expect(r.effects).toEqual([{ type: 'enrich', answers: [{ card: 'known', answer: 'correct.device', label: 'Not right: On an iPad.', at: 9 }] }]);
  });
});

describe('the bottom of a card fits the moment (fix round 1)', () => {
  const at = (c: HelpCtx, id: string) => {
    const st = { ...startEngine(scriptedBrain, c).state, cardId: id };
    return { card: currentCard(scriptedBrain, c, st), st };
  };

  it('no Send on a first card when nothing went wrong ("What would you like to do?", a goal guess, show me how)', () => {
    for (const id of ['hoping', 'goal_guess', 'goal_grid', 'show_me', 'goal_how']) {
      const { card, st } = at(CONTEXTS.button!, id);
      expect(footerOf(card, CONTEXTS.button!, st).send, id).toBeNull();
      expect(footerOf(card, CONTEXTS.button!, st).quiet, id).toBe(true);
    }
  });

  it('a greyed-out control\'s answer shows its own answers and nothing else; Show me where closes Help and outlines the box', () => {
    const c = CONTEXTS.disabled!;
    const { card, st } = at(c, 'disabled');
    expect(footerOf(card, c, st)).toEqual({ send: null, sent: false, quiet: false });
    expect(answersOf(card, c).map((a) => a.id)).toEqual(['thanks', 'show_where', 'still']);
    const r = step(scriptedBrain, c, st, { type: 'answer', answerId: 'show_where', at: 1 });
    expect(r.state.closed).toBe(true);
    expect(r.effects).toContainEqual(expect.objectContaining({ type: 'act', act: 'show_control' }));
  });

  it('"I\'ve told the developer" never sits above a Send button; once sent, "Sent to … ✓"', () => {
    const c = CONTEXTS.publishError!;
    const { card, st } = at(c, 'short');
    expect(footerOf(card, c, st)).toEqual({ send: null, sent: true, quiet: true });
    // After the short path the rest of the cards say it went, too
    const t = at({ ...c, told: true }, 'short.try');
    expect(footerOf(t.card, { ...c, told: true }, t.st).send).toBeNull();
    expect(footerOf(t.card, { ...c, told: true }, t.st).sent).toBe(true);
  });

  it('a failure not yet sent: the first card offers Send it / Walk me through it, later cards one small Send it', () => {
    const c = CONTEXTS.unknownError!;
    const s = startEngine(scriptedBrain, c).state;
    const first = currentCard(scriptedBrain, c, s);
    expect(first.tells).toBeFalsy();
    expect(footerOf({ ...first, first: true }, c, s).send).toBe('pair');
    const t = at(c, 'general.try');
    expect(footerOf(t.card, c, t.st).send).toBe('one');
  });

  it('a card whose own answers send has no second send ("Here\'s what I\'ll send", "Send it after all")', () => {
    const c = CONTEXTS.crash!;
    for (const id of ['send', 'sent_later']) {
      const { card, st } = at(c, id);
      expect(footerOf(card, c, st).send, id).toBeNull();
    }
  });

  it('"That fixed it" and "Joy has it" end the card: one answer, nothing under it', () => {
    const fixed = { ...CONTEXTS.crash!, repairs: [{ repair: 'restart_preview' as const, at: '', where: 'server' as const, outcome: 'fixed' as const, before: null, after: null, note: null, reportQuietly: true }] };
    const r = at(fixed, 'repair.result');
    expect(answersOf(r.card, fixed).map((a) => a.id)).toEqual(['carry_on']);
    expect(footerOf(r.card, fixed, r.st)).toEqual({ send: null, sent: false, quiet: false });
    const asked = at({ ...CONTEXTS.crash!, contact: 'Joy' }, 'asked');
    expect(answersOf(asked.card, { ...CONTEXTS.crash!, contact: 'Joy' }).map((a) => a.id)).toEqual(['done', 'my_help']);
    expect(footerOf(asked.card, CONTEXTS.crash!, asked.st).quiet).toBe(false);
    const confirm = at(CONTEXTS.crash!, 'repair.confirm.restart_preview');
    expect(answersOf(confirm.card, CONTEXTS.crash!).map((a) => a.id)).toEqual(['restart', 'not_now']);
  });

  it('"Here\'s what I\'ll send" is reachable after the short path, and says what was sent', () => {
    const c = { ...CONTEXTS.publishError!, told: true };
    const { card } = at(c, 'send');
    expect(card.line(c)).toBe("Here's what I sent.");
    expect(card.answers(c)[0]!.label).toBe("That's all");
  });
});
