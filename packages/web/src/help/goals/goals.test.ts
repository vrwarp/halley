import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HELP_EVENT_SCHEMA_VERSION, HELP_GOALS, HELP_GOAL_IDS, goalCardLine, goalProgress, type HelpEvent } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { inferGoals } from './infer.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.resolve(here, '../../../../../docs/help');
const now = Date.now();
const ev = (seq: number, rest: Record<string, unknown>, t = now - 1000): HelpEvent => ({ v: HELP_EVENT_SCHEMA_VERSION, t, seq, ...rest }) as HelpEvent;

describe('goals come from the help documents', () => {
  it('every goal names a help document that exists, and every button it points at is on a control', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.tsx') && !p.includes('.test.')) files.push(fs.readFileSync(p, 'utf8'));
      }
    };
    walk(path.resolve(here, '../..'));
    const src = files.join('\n');
    for (const id of HELP_GOAL_IDS) {
      const g = HELP_GOALS[id];
      expect(fs.existsSync(path.join(docsDir, `${g.topic}.md`)), `${id}: docs/help/${g.topic}.md`).toBe(true);
      for (const s of g.steps) {
        if (s.target) expect(src.includes(`data-help-id="${s.target}"`), `${id}/${s.id}: data-help-id="${s.target}"`).toBe(true);
        expect(s.say).toMatch(/^Ask them to /);
      }
    }
    // Fix round 4: "Change some words" step 2 outlines something (the preview), never nothing
    expect(HELP_GOALS.change_words.steps.every((s) => Boolean(s.target))).toBe(true);
  });
});

describe('goal first: guessing from the trail', () => {
  it('guesses from what the person did, with two alternatives', () => {
    const g = inferGoals({ events: [ev(1, { kind: 'screen', screen: 'editor', route: '/?session=:x' }), ev(2, { kind: 'intent', action: 'publish.open' }), ev(3, { kind: 'tap', role: 'button', label: 'publish-confirm' })], screen: 'editor', now });
    expect(g.confident).toBe(true);
    expect(g.ranked[0]).toBe('publish');
    expect(g.ranked).toHaveLength(3);
  });

  it('reads what was typed to the draft’s assistant', () => {
    const g = inferGoals({ events: [ev(1, { kind: 'tap', role: 'textbox', label: 'composer-input' })], chat: ["Please post Sunday's announcement"], screen: 'editor', now });
    expect(g.ranked[0]).toBe('ask_assistant');
    expect(g.confident).toBe(true);
  });

  it('memory only nudges: it never makes a guess on its own', () => {
    const memory = { goals: [{ goalId: 'undo_change' as const, count: 9 }], halfFinished: ['undo_change' as const], situations: [] };
    expect(inferGoals({ events: [], memory, now }).confident).toBe(false);
    // With a real signal it tips a close call
    const close = inferGoals({ events: [ev(1, { kind: 'tap', role: 'button', label: 'chat.undo' }), ev(2, { kind: 'tap', role: 'button', label: 'composer-send' })], memory, now });
    expect(close.ranked[0]).toBe('undo_change');
  });

  it('a fresh dashboard with nothing done guesses nothing (Help asks instead)', () => {
    expect(inferGoals({ events: [ev(1, { kind: 'screen', screen: 'dashboard', route: '/' })], screen: 'dashboard', now }).confident).toBe(false);
  });
});

describe('the goal card', () => {
  it('ticks steps off from the recorder, in order, from when it was set', () => {
    const since = now - 5000;
    expect(goalProgress('publish', [ev(1, { kind: 'intent', action: 'publish.open' }, now - 10_000)], since)).toMatchObject({ next: 0, achieved: false });
    const p = goalProgress('publish', [ev(2, { kind: 'intent', action: 'publish.open' })], since);
    expect(p).toEqual({ done: [true, false], next: 1, achieved: false });
    // A later step ticks the earlier ones too
    expect(goalProgress('publish', [ev(3, { kind: 'intent', action: 'publish.start' })], since)).toMatchObject({ next: 2, achieved: true });
    expect(goalCardLine({ words: "post Sunday's announcement", step: 1, steps: 4, achievedAt: null })).toBe("Goal: Post Sunday's announcement · Step 2 of 4");
    expect(goalCardLine({ words: 'publish your changes', step: 2, steps: 2, achievedAt: 'x' })).toBe('Goal: Publish your changes · Done');
  });
});
