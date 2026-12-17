/**
 * "What Help noted" in sentences, not a list of button labels (fix round 3): "Asked to be walked
 * through it." "Wasn't sure." "Picked: Start a new draft." "Tried from Help: reload the preview."
 * Repeats are counted ("Wasn't sure" just once), never listed four times; Joy's reason is the office's.
 */
import { repairLine, type HelpAnswer, type HelpRepairRecord } from '@halley/shared';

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
  skip_this: 'Skipped a step',
  something_else: 'Said it was something else',
};

function lowerFirst(s: string): string {
  return s ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

// "Send it" on a stuck case kept it in Halley for the office (fix round 6: it read "Sent it.")
const SENDS = new Set(['send', 'send_it', 'send_now']);

function sentence(a: Pick<HelpAnswer, 'card' | 'answer' | 'label' | 'typed'>, stuck: boolean): string {
  // Joy's reason when she sent it on (decision 45) is the office's, never the person's own typing (fix round 4)
  if (a.card === 'office.reason' && a.typed) return `The office added: “${a.typed}”`;
  if (a.typed) return `Typed: “${a.typed}”`;
  // The help page's own check, never a choice the person made (fix round 5)
  if (a.card === 'help_page.verdict') return `The help page said: “${a.label}”`;
  if (a.answer === 'not_sure') return "Wasn't sure";
  if (stuck && SENDS.has(a.answer)) return 'Chose to keep it in Halley';
  if (CONTROLS[a.answer]) return CONTROLS[a.answer]!;
  // A yes to Help's guess says what it agreed to (fix round 6: "Picked: Yes.")
  if (/goal/.test(a.card) && (a.answer === 'yes' || /^yes\b/i.test(a.label))) return 'Said the guess was right';
  if (/^goal\./.test(a.answer) || a.card === 'goal_grid') return `Picked: ${a.label.replace(/\.$/, '')}`;
  if (TRY_CARD.test(a.card)) return `Tried from Help: ${lowerFirst(a.label.replace(/\.$/, ''))}`;
  if (/^repair\./.test(a.answer)) return `Asked Help to ${lowerFirst(a.label.replace(/\.$/, ''))}`;
  return `Chose “${a.label.replace(/\.$/, '')}”`;
}

export function notedSentences(answers: ReadonlyArray<Pick<HelpAnswer, 'card' | 'answer' | 'label' | 'typed'>>, opts: { stuck?: boolean } = {}): string[] {
  const out: Array<{ text: string; n: number }> = [];
  for (const a of answers) {
    const text = sentence(a, Boolean(opts.stuck));
    const last = out.at(-1);
    if (last && last.text === text) last.n += 1;
    else out.push({ text, n: 1 });
  }
  // "Wasn't sure" is said once, without a count (fix round 4: the count read as a score)
  // A quote that ends its own sentence takes no second full stop (fix round 6: `”.`)
  return out.map((o) => {
    const text = `${o.text}${o.n > 1 && o.text !== "Wasn't sure" ? ` (${o.n} times)` : ''}`;
    return /[.!?]”$/.test(text) ? text : `${text}.`;
  });
}

/** "Already tried: …" in What Help noted; a repair that worked says decision 95's words (fix round 11). */
export function repairNoted(r: Pick<HelpRepairRecord, 'repair' | 'outcome' | 'before' | 'after' | 'reportQuietly'>, developer: string): string {
  return `Already tried: ${repairLine(r)}${r.reportQuietly ? ` (it worked; I'll let ${developer} know anyway)` : ''}`;
}

/** An office-log case's time as the office gave it, marked as its estimate, as the issue has it (fix round 11). */
export function officeTimeNoted(d: { source: string; queued: { happenedAt: string } | null }, when: (iso: string) => string): string | null {
  return d.source === 'office_log' && d.queued ? `The office gave the time as about ${when(d.queued.happenedAt)} (an estimate).` : null;
}
