import { HELP_EVENT_SCHEMA_VERSION, type FrozenCase, type HelpRepairRecord } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { answersOf, currentCard, startEngine, step } from '../engine/engine.js';
import type { HelpCtx } from '../engine/types.js';
import { scriptedBrain } from './cards.js';
import { clarifySummary, MAX_CLARIFY, nextQuestion } from './clarify.js';
import { matchFrozenCase } from './match.js';

function ctx(over: Partial<HelpCtx> = {}): HelpCtx {
  return {
    code: 'HLP-7K2Q-M4XA',
    source: 'button',
    signedIn: true,
    developer: 'Sam',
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

const frozen = (trigger: FrozenCase['trigger']): FrozenCase => ({ v: HELP_EVENT_SCHEMA_VERSION, code: 'HLP-7K2Q-M4XA', createdAt: Date.now(), expiresAt: Date.now() + 1000, deviceId: '7K', trigger, events: [] });
const fromError = (trigger: FrozenCase['trigger'], over: Partial<HelpCtx> = {}) => {
  const fc = frozen(trigger);
  const m = matchFrozenCase(fc);
  return ctx({ source: 'error_card', frozen: fc, matched: m, situation: m?.situation ?? 'general', action: trigger.action ?? null, ...over });
};
const rec = (over: Partial<HelpRepairRecord>): HelpRepairRecord => ({ repair: 'restart_preview', at: '', where: 'server', outcome: 'fixed', before: null, after: null, note: null, reportQuietly: true, ...over });

describe('goal first', () => {
  it('a guess with two alternatives as screen thumbnails; Something else opens the picture grid', () => {
    const c = ctx({ goalGuesses: ['publish', 'ask_assistant', 'change_words'] });
    const st = startEngine(scriptedBrain, c).state;
    expect(st.cardId).toBe('goal_guess');
    const card = currentCard(scriptedBrain, c, st);
    expect(card.line(c)).toBe("It looks like you're trying to publish your changes. Right?");
    const answers = answersOf(card, c);
    expect(answers.slice(0, 3).map((a) => [a.label, a.thumb])).toEqual([
      ['Yes', 'publishing'],
      ['Ask the assistant for a change', 'assistant'],
      ['Change some words', 'preview'],
    ]);
    const grid = step(scriptedBrain, c, st, { type: 'answer', answerId: 'something_else', at: 1 }).state;
    expect(grid.cardId).toBe('goal_grid');
    expect(answersOf(currentCard(scriptedBrain, c, grid), c).filter((a) => a.thumb)).toHaveLength(6);
    // Confirming pins the goal card; with nothing broken, "Here's how" (useful)
    const yes = step(scriptedBrain, c, st, { type: 'answer', answerId: 'goal.publish', at: 1 });
    expect(yes.effects[0]).toEqual({ type: 'goal', goalId: 'publish', words: 'publish your changes', confidence: 'confirmed' });
    expect(yes.state.cardId).toBe('goal_how');
    expect(yes.state.usefulAtTap).toBe(1);
  });

  it('a goal resumed from the badge opens on "Here’s how", at its step', () => {
    const c = ctx({ goal: { goalId: 'publish', words: "post Sunday's announcement", confidence: 'confirmed', step: 1, steps: 2, since: 0, achievedAt: null, paused: true, sessionId: 's1' } });
    const st = startEngine(scriptedBrain, c).state;
    expect(st.cardId).toBe('goal_how');
    expect(currentCard(scriptedBrain, c, st).line(c)).toBe("Here's how: Check the list, then tap Publish to Live Site.");
    expect(st.goal).toEqual({ words: "post Sunday's announcement", confirmed: true });
  });

  it('Show me how files nothing unless something goes wrong', () => {
    const c = ctx();
    const st = step(scriptedBrain, c, startEngine(scriptedBrain, c).state, { type: 'goto', id: 'show_me' }).state;
    const pick = step(scriptedBrain, c, st, { type: 'answer', answerId: 'goal.add_page', at: 1 });
    expect(pick.effects.some((e) => e.type === 'file')).toBe(false);
    expect(pick.effects).toContainEqual(expect.objectContaining({ type: 'act', act: 'point', goalId: 'add_page' }));
    expect(pick.state.quiet).toBe(true);
  });
});

describe('a person (and no known-problems shelf, decision 57)', () => {
  // Decision 57 (descoped): the known-problems shelf and workarounds are gone; a recognised failure takes the short path
  it('a failure Help recognises takes the quick path; there is no "known problem" card and no workaround to pick', () => {
    const c = fromError({ kind: 'http_5xx', status: 413, route: '/api/sessions/:x/uploads', action: 'image.upload' });
    const st = startEngine(scriptedBrain, c).state;
    expect(st.cardId).not.toBe('known');
    expect(scriptedBrain.card('known', c)).toBeNull();
    expect(scriptedBrain.card('workaround_sent', c)).toBeNull();
  });

  // Changed by design (fix round 1): with nobody set up, Help says honestly who will see it and where
  it('"Ask … now" is a normal answer on every question card: the configured name, else "Ask a person"', () => {
    for (const [contact, label, line] of [
      ['Joy', 'Ask Joy now', "It's on Joy's Help board."],
      // Changed by design (fix round 3): it says where it goes
      [null, 'Ask a person (on the Help board)', "It's on Halley's Help board. Nobody is set up to answer straight away; Sam or an admin will see it there."],
    ] as const) {
      const c = ctx({ contact });
      const st = startEngine(scriptedBrain, c).state;
      const a = answersOf(currentCard(scriptedBrain, c, st), c).find((x) => x.id === 'ask_person')!;
      expect(a.label).toBe(label);
      const r = step(scriptedBrain, c, st, { type: 'answer', answerId: 'ask_person', at: 1 });
      expect(r.effects).toContainEqual(expect.objectContaining({ type: 'act', act: 'ask_person' }));
      expect(r.effects[0]).toEqual({ type: 'file', sentByPerson: false });
      expect(currentCard(scriptedBrain, c, r.state).line(c)).toBe(line);
      // "I'll do it myself" closes Help and keeps the next step
      const m = step(scriptedBrain, c, st, { type: 'answer', answerId: 'myself', at: 1 });
      expect(m.state.closed).toBe(true);
      expect(m.effects).toContainEqual(expect.objectContaining({ type: 'act', act: 'myself' }));
    }
  });
});

describe('safe repairs', () => {
  const preview = () => fromError({ kind: 'network_error', route: '/p/:x/*' });

  it('restarts need one confirm card with reassurance; the confirm runs the repair', () => {
    const c = preview();
    let st = startEngine(scriptedBrain, c).state;
    st = step(scriptedBrain, c, st, { type: 'answer', answerId: 'what_now', at: 1 }).state;
    const offer = answersOf(currentCard(scriptedBrain, c, st), c).map((a) => a.id);
    expect(offer).toContain('repair.restart_preview');
    const confirm = step(scriptedBrain, c, st, { type: 'answer', answerId: 'repair.restart_preview', at: 2 });
    expect(confirm.effects.some((e) => e.type === 'repair')).toBe(false);
    const card = currentCard(scriptedBrain, c, confirm.state);
    expect(card.line(c)).toBe("Restart your draft's preview?");
    expect(card.reassure?.(c)).toBe("This won't lose your words.");
    const go = step(scriptedBrain, c, confirm.state, { type: 'answer', answerId: 'restart', at: 3 });
    expect(go.effects).toContainEqual({ type: 'repair', repair: 'restart_preview' });
    expect(go.state.cardId).toBe('repair.running');
  });

  it('other repairs are one tap', () => {
    const c = fromError({ kind: 'http_5xx', status: 500, route: '/api/sessions/:x/sync', action: 'draft.sync' }, { canRetry: true });
    let st = startEngine(scriptedBrain, c).state;
    st = step(scriptedBrain, c, st, { type: 'answer', answerId: 'what_now', at: 1 }).state;
    const r = step(scriptedBrain, c, st, { type: 'answer', answerId: 'repair.retry_save', at: 2 });
    expect(r.effects).toContainEqual({ type: 'repair', repair: 'retry_save' });
  });

  it('each repair runs at most once per case: one already tried is not offered again', () => {
    const c = preview();
    const tried = { ...c, repairs: [rec({ repair: 'restart_preview', outcome: 'not_fixed' })] };
    let st = startEngine(scriptedBrain, tried).state;
    st = step(scriptedBrain, tried, st, { type: 'answer', answerId: 'what_now', at: 1 }).state;
    const ids = answersOf(currentCard(scriptedBrain, tried, st), tried).map((a) => a.id);
    expect(ids).not.toContain('repair.restart_preview');
    // Changed by design (fix round 1): restarting the whole draft waits under "More things I can try"
    expect(ids).not.toContain('repair.restart_workspace');
    expect(ids).toContain('more_tries');
    st = step(scriptedBrain, tried, st, { type: 'answer', answerId: 'more_tries', at: 2 }).state;
    const more = answersOf(currentCard(scriptedBrain, tried, st), tried);
    expect(more.find((a) => a.id === 'repair.restart_workspace')?.label).toBe('Restart my draft (keeps your words)');
  });

  it('the result proves itself; upstream causes are skipped; a repair that worked is still told', () => {
    const card = scriptedBrain.card('repair.result', ctx())!;
    const fixed = ctx({ repairs: [rec({ before: { state: 'degraded', code: 'preview_not_ready', ms: 3 }, after: { state: 'ok', code: 'preview_ready', ms: 1200 } })] });
    expect(card.line(fixed)).toBe("That fixed it. I'll let Sam know anyway.");
    expect(card.more?.(fixed)).toBe("Restart my draft's preview: fixed it, ready in 1.2 s (it was not ready).");
    const second = ctx({ repairs: [rec({ repair: 'retry_save' })] });
    expect(card.line(second)).toBe("It worked the second time. I'll let Sam know anyway.");
    const upstream = ctx({ repairs: [rec({ outcome: 'skipped_upstream', reportQuietly: false })] });
    expect(card.line(upstream)).toBe("The part that runs previews is down; restarting won't help.");
    expect(card.answers(upstream).map((a) => a.next)).toEqual(['clarify', 'send']);
    // Fix round 11 (Ken): the part already answered before the restart, so it wasn't "That fixed it."
    const working = ctx({ repairs: [rec({ outcome: 'not_fixed', reportQuietly: false, before: { state: 'ok', code: 'preview_ready', ms: 0 }, after: { state: 'ok', code: 'preview_ready', ms: 969 } })] });
    expect(card.line(working)).toBe("That part was already working. I'll send what I saw.");
    expect(card.more?.(working)).toBe("Restart my draft's preview: it was already working, so that changed nothing Halley can see.");
  });
});

describe('clarifying questions', () => {
  it('ask at most three, each chosen to split what the evidence leaves standing', () => {
    let c = fromError({ kind: 'http_5xx', status: 502, route: '/api/sessions/:x/publish', action: 'publish.start' });
    const asked: string[] = [];
    for (let i = 0; i < 5; i++) {
      const q = nextQuestion(c, []);
      if (!q) break;
      asked.push(q.id);
      const a = q.answers[0]!;
      c = { ...c, clarify: { asked: [...c.clarify.asked, q.id], standing: a.keeps, says: [...c.clarify.says, a.says] } };
    }
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThanOrEqual(MAX_CLARIFY);
    // A 502 can't be someone else publishing at the same moment (that is a 409): ruled out by evidence
    const s = clarifySummary(c, []);
    expect(s.personThinks).toMatch(/^You said: /);
    expect(s.evidenceShows).not.toMatch(/someone else published/);
  });

  it('the clarify card never needs more than three taps, then goes to sending', () => {
    const c = ctx({ situation: 'general' });
    const card = scriptedBrain.card('clarify', c)!;
    const third = { ...c, clarify: { asked: ['a', 'b'], standing: ['this_screen', 'everywhere'], says: [] } };
    expect(card.answers(third).every((a) => a.next === 'send')).toBe(true);
  });
});

describe('rescue and try it while I watch', () => {
  it('offers rescued words first, before anything else', () => {
    const c = ctx({ rescue: { key: 'composer-input', text: "Please add Sunday's notice to the home page" } });
    const st = startEngine(scriptedBrain, c).state;
    expect(st.cardId).toBe('rescue');
    expect(st.usefulAtTap).toBe(0);
    expect(answersOf(currentCard(scriptedBrain, c, st), c).map((a) => a.act).filter(Boolean)).toEqual(['rescue_put_back', 'rescue_copy', 'ask_person', 'myself']);
  });

  it('is always optional, with a real Skip, never blocks sending, and can be saved for later', () => {
    const c = ctx();
    const card = scriptedBrain.card('watch_offer', c)!;
    expect(card.more?.(c)).toMatch(/^Only if you're happy to\. This can't make anything worse\./);
    expect(card.answers(c).map((a) => [a.id, a.act ?? null, a.next ?? null])).toEqual([
      ['watch_now', 'watch_now', null],
      ['watch_later', 'watch_later', 'clarify'],
      ['skip_watch', null, 'clarify'],
    ]);
    // Changed by design (decision 39): "Save it for later" is "Next time", an equal choice beside "now"
    expect(card.answers(c).map((a) => a.label)).toEqual(["Yes, I'll try it now", 'Next time', 'Skip']);
    // Offered again at the next visit
    expect(startEngine(scriptedBrain, ctx({ watchLater: true })).state.cardId).toBe('watch_again');
  });

  it('decision 39: "Try it while I watch" is offered right away among the things to try', () => {
    const c = ctx({ frozen: null, situation: 'publish_failed', signedIn: true });
    const tries = scriptedBrain.card('publish_failed.try', c)!.answers(c);
    expect(tries.some((a) => a.id === 'watch' && a.next === 'watch_offer')).toBe(true);
    expect(tries.length).toBeLessThanOrEqual(4);
  });

  it('decision 37: "Restart my draft" only after "Restart my draft\'s preview" was tried and didn\'t help', () => {
    const c = ctx({ situation: 'preview_not_loading' });
    const ids = (cc: typeof c) => [...scriptedBrain.card('preview_not_loading.try', cc)!.answers(cc), ...scriptedBrain.card('preview_not_loading.more', cc)!.answers(cc)].map((a) => a.id);
    expect(ids(c)).toContain('repair.restart_preview');
    expect(ids(c)).not.toContain('repair.restart_workspace');
    expect(ids(c)).not.toContain('more_tries');
    const tried = { ...c, repairs: [{ repair: 'restart_preview' as const, at: '', where: 'server' as const, outcome: 'not_fixed' as const, before: null, after: null, note: null, reportQuietly: false }] };
    expect(ids(tried)).toContain('repair.restart_workspace');
    // Straight from the preview restart's result card
    expect(scriptedBrain.card('repair.result', tried)!.answers(tried).map((a) => a.id)).toContain('repair.restart_workspace');
    const fixed = { ...c, repairs: [{ ...tried.repairs[0]!, outcome: 'fixed' as const }] };
    expect(ids(fixed)).not.toContain('repair.restart_workspace');
  });
});
