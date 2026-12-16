/**
 * "What Help noted" in sentences, not a list of button labels (fix round 3): "Asked to be walked
 * through it." "Wasn't sure (4 times), then picked: Start a new draft." "Tried from Help: reload the
 * preview." Repeats are counted, never listed four times.
 */
import type { HelpAnswer } from '@halley/shared';

const TRY_CARD = /(^|\.)try$|^known$|^after_try$|^short\.try$/;
const CONTROLS: Record<string, string> = {
  walk: 'Asked to be walked through it',
  what_now: "Looked at what they could do now",
  send: 'Sent it',
  send_it: 'Sent it',
  send_now: 'Sent it',
  ask_person: 'Asked for a person',
  ask_joy: 'Asked for a person',
  myself: 'Chose to carry on alone',
  next_time: 'Saved "Try it while I watch" for next time',
  skip: 'Skipped it',
  something_else: 'Said it was something else',
};

function lowerFirst(s: string): string {
  return s ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

function sentence(a: Pick<HelpAnswer, 'card' | 'answer' | 'label' | 'typed'>): string {
  if (a.typed) return `Typed: “${a.typed}”`;
  if (a.answer === 'not_sure') return "Wasn't sure";
  if (CONTROLS[a.answer]) return CONTROLS[a.answer]!;
  if (/^goal\./.test(a.answer) || a.card === 'goal_grid') return `Picked: ${a.label.replace(/\.$/, '')}`;
  if (a.card.startsWith('goal') && a.answer === 'yes') return 'Said the guess was right';
  if (TRY_CARD.test(a.card)) return `Tried from Help: ${lowerFirst(a.label.replace(/\.$/, ''))}`;
  if (/^repair\./.test(a.answer)) return `Asked Help to ${lowerFirst(a.label.replace(/\.$/, ''))}`;
  return `Chose “${a.label.replace(/\.$/, '')}”`;
}

export function notedSentences(answers: ReadonlyArray<Pick<HelpAnswer, 'card' | 'answer' | 'label' | 'typed'>>): string[] {
  const out: Array<{ text: string; n: number }> = [];
  for (const a of answers) {
    const text = sentence(a);
    const last = out.at(-1);
    if (last && last.text === text) last.n += 1;
    else out.push({ text, n: 1 });
  }
  return out.map((o) => `${o.text}${o.n > 1 ? ` (${o.n} times)` : ''}.`);
}
