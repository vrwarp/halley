/**
 * Clarifying questions: a short decision tree, at most three taps, each question chosen from the
 * evidence to split the hypotheses still standing ("Did it happen on another draft too?"). The case
 * records what the person thinks happened (summarised) beside what the evidence shows.
 *
 * Hypotheses the evidence already rules out are dropped before anything is asked; a question is
 * only asked when its answers would split what is left.
 */
import type { HelpEvent, HelpSituationId } from '@halley/shared';
import type { AnswerDef, CardDef, HelpCtx } from '../engine/types.js';

export interface Hypothesis {
  id: string;
  /** What the evidence would show if it were this (true: consistent; false: ruled out). */
  fits?: (ctx: HelpCtx, events: readonly HelpEvent[]) => boolean;
  /** Plain words, for "What the evidence shows" and "What you think happened". */
  says: string;
}

export interface Question {
  id: string;
  line: string;
  answers: Array<{ id: string; label: string; keeps: string[]; says: string }>;
}

interface Tree {
  hypotheses: Hypothesis[];
  questions: Question[];
}

const failedRequests = (events: readonly HelpEvent[]) => events.filter((e) => e.kind === 'request' && e.outcome !== 'ok' && e.outcome !== 'aborted');
const offline = (events: readonly HelpEvent[]) => events.some((e) => e.kind === 'network' && !e.online);

const NOTHING_ELSE = { id: 'unsure', label: "I don't know", keeps: [] as string[], says: "wasn't sure" };

/** The trees, per situation. `general` covers every situation without its own. */
const TREES: Partial<Record<HelpSituationId, Tree>> & { general: Tree } = {
  publish_failed: {
    hypotheses: [
      { id: 'this_draft', says: 'only this draft is affected' },
      { id: 'everyone', says: 'publishing is failing for everyone' },
      { id: 'someone_else', says: 'someone else published at the same moment', fits: (ctx) => !ctx.frozen || ctx.frozen.trigger.status === 409 || ctx.frozen.trigger.status === undefined },
      { id: 'connection', says: "the phone's connection dropped", fits: (_ctx, ev) => offline(ev) || failedRequests(ev).some((e) => e.kind === 'request' && e.outcome === 'network_error') },
    ],
    questions: [
      { id: 'other_draft', line: 'Did it happen on another draft too?', answers: [{ id: 'yes', label: 'Yes, another draft too', keeps: ['everyone', 'connection'], says: 'it happened on another draft too' }, { id: 'no', label: 'No, only this one', keeps: ['this_draft', 'someone_else'], says: 'only this draft' }, NOTHING_ELSE] },
      { id: 'others_publishing', line: 'Was anyone else publishing around then?', answers: [{ id: 'yes', label: 'Maybe, yes', keeps: ['someone_else'], says: 'someone else may have been publishing' }, { id: 'no', label: 'No, just me', keeps: ['this_draft', 'everyone', 'connection'], says: 'nobody else was publishing' }, NOTHING_ELSE] },
      { id: 'wifi', line: 'Were you on Wi-Fi or mobile data?', answers: [{ id: 'wifi', label: 'Wi-Fi', keeps: ['this_draft', 'everyone', 'someone_else'], says: 'on Wi-Fi' }, { id: 'mobile', label: 'Mobile data', keeps: ['connection'], says: 'on mobile data' }, NOTHING_ELSE] },
    ],
  },
  upload_failed: {
    hypotheses: [
      { id: 'too_big', says: 'the picture was too big', fits: (ctx) => !ctx.frozen || ctx.frozen.trigger.status === 413 || ctx.frozen.trigger.status === undefined },
      { id: 'format', says: 'the picture was in a format Halley can’t read' },
      { id: 'connection', says: "the phone's connection dropped" },
    ],
    questions: [
      { id: 'from_where', line: 'Where was the picture from?', answers: [{ id: 'camera', label: 'Taken on this phone', keeps: ['too_big', 'connection'], says: 'a photo taken on the phone' }, { id: 'sent', label: 'Sent to me, or downloaded', keeps: ['format', 'too_big', 'connection'], says: 'a picture sent or downloaded' }, NOTHING_ELSE] },
      { id: 'other_picture', line: 'Does a different picture upload?', answers: [{ id: 'yes', label: 'Yes, others work', keeps: ['too_big', 'format'], says: 'other pictures upload' }, { id: 'no', label: 'No, none do', keeps: ['connection'], says: 'no picture uploads' }, NOTHING_ELSE] },
    ],
  },
  preview_not_loading: {
    hypotheses: [
      { id: 'preview_stopped', says: "the draft's preview stopped", fits: (ctx) => ctx.lights?.byLens.preview?.state !== 'ok' },
      { id: 'page_broken', says: 'one page of the draft does not build', fits: (ctx) => ctx.lights?.byLens.preview?.state !== 'down' },
      { id: 'connection', says: "the phone's connection dropped", fits: (_ctx, ev) => offline(ev) || ev.some((e) => e.kind === 'live_connection' && e.state === 'drop') },
    ],
    questions: [
      { id: 'other_page', line: 'Do other pages of the draft show?', answers: [{ id: 'yes', label: 'Yes, other pages show', keeps: ['page_broken'], says: 'other pages show' }, { id: 'no', label: 'No, none show', keeps: ['preview_stopped', 'connection'], says: 'no page shows' }, NOTHING_ELSE] },
      { id: 'after_change', line: 'Did it stop right after a change?', answers: [{ id: 'yes', label: 'Yes, after a change', keeps: ['page_broken', 'preview_stopped'], says: 'it stopped after a change' }, { id: 'no', label: 'No, it just stopped', keeps: ['preview_stopped', 'connection'], says: 'it stopped by itself' }, NOTHING_ELSE] },
    ],
  },
  assistant_not_answering: {
    hypotheses: [
      { id: 'ai_away', says: "the assistant's service was busy" },
      { id: 'allowance', says: "the day's allowance was used", fits: (ctx) => ctx.allowance?.assistant.capped !== false },
      { id: 'connection', says: "the phone's connection dropped", fits: (_ctx, ev) => offline(ev) || ev.some((e) => e.kind === 'live_connection' && e.state === 'drop') },
    ],
    questions: [
      { id: 'said_anything', line: 'Did the assistant say anything at all?', answers: [{ id: 'nothing', label: 'Nothing at all', keeps: ['ai_away', 'connection'], says: 'the assistant said nothing' }, { id: 'stopped', label: 'It started, then stopped', keeps: ['ai_away'], says: 'it started and then stopped' }, { id: 'today', label: "It said it's done for today", keeps: ['allowance'], says: "it said it was done for today" }] },
    ],
  },
  general: {
    hypotheses: [
      { id: 'this_screen', says: 'it is this screen only' },
      { id: 'everywhere', says: 'Halley is slow or stuck everywhere' },
      { id: 'connection', says: "the phone's connection dropped", fits: (_ctx, ev) => offline(ev) || failedRequests(ev).length > 0 },
    ],
    questions: [
      { id: 'elsewhere', line: 'Does the rest of Halley work?', answers: [{ id: 'yes', label: 'Yes, only this part', keeps: ['this_screen'], says: 'only this part' }, { id: 'no', label: 'No, everything is stuck', keeps: ['everywhere', 'connection'], says: 'everything is stuck' }, NOTHING_ELSE] },
      { id: 'other_device', line: 'Does it work on another phone or computer?', answers: [{ id: 'yes', label: 'Yes, elsewhere it works', keeps: ['this_screen', 'connection'], says: 'it works on another device' }, { id: 'no', label: "No, it's the same", keeps: ['everywhere'], says: 'the same on another device' }, NOTHING_ELSE] },
    ],
  },
};

export const MAX_CLARIFY = 3;

function treeOf(situation: HelpSituationId): Tree {
  return TREES[situation] ?? TREES.general;
}

/** The hypotheses the evidence leaves standing, narrowed by the answers so far. */
export function standing(ctx: HelpCtx, events: readonly HelpEvent[]): string[] {
  const tree = treeOf(ctx.situation);
  const byEvidence = tree.hypotheses.filter((h) => !h.fits || h.fits(ctx, events)).map((h) => h.id);
  const narrowed = ctx.clarify.standing.length > 0 ? byEvidence.filter((h) => ctx.clarify.standing.includes(h)) : byEvidence;
  return narrowed.length > 0 ? narrowed : byEvidence;
}

/** The next question that splits what is standing, or null (enough, or three asked). */
export function nextQuestion(ctx: HelpCtx, events: readonly HelpEvent[]): Question | null {
  if (ctx.clarify.asked.length >= MAX_CLARIFY) return null;
  const left = standing(ctx, events);
  if (left.length <= 1) return null;
  let best: { q: Question; split: number } | null = null;
  for (const q of treeOf(ctx.situation).questions) {
    if (ctx.clarify.asked.includes(q.id)) continue;
    // How well the answers split what's left: the largest group an answer keeps, smaller is better
    const groups = q.answers.filter((a) => a.keeps.length > 0).map((a) => a.keeps.filter((k) => left.includes(k)).length);
    if (groups.length < 2 || groups.every((g) => g === left.length || g === 0)) continue;
    const split = Math.max(...groups);
    if (!best || split < best.split) best = { q, split };
  }
  return best?.q ?? null;
}

/** "What you think happened" and "What the evidence shows", for the case. */
export function clarifySummary(ctx: HelpCtx, events: readonly HelpEvent[]): { standing: string[]; personThinks: string; evidenceShows: string } {
  const tree = treeOf(ctx.situation);
  const left = standing(ctx, events);
  const says = (ids: string[]) => tree.hypotheses.filter((h) => ids.includes(h.id)).map((h) => h.says);
  const evidence = tree.hypotheses.filter((h) => !h.fits || h.fits(ctx, events)).map((h) => h.id);
  const failed = failedRequests(events).length;
  return {
    standing: left.slice(0, 10),
    personThinks: (ctx.clarify.says.length > 0 ? `You said: ${ctx.clarify.says.join('; ')}.` : 'Nothing asked.').slice(0, 500),
    evidenceShows: `${failed > 0 ? `${failed} request${failed === 1 ? '' : 's'} didn't work. ` : ''}Still possible: ${says(left.length > 0 ? left : evidence).join('; ') || 'not clear'}.`.slice(0, 500),
  };
}

/** The clarifying card (`clarify`): asks the next question, or goes on to send when there is none. */
export function clarifyCard(events: () => readonly HelpEvent[]): CardDef {
  return {
    id: 'clarify',
    rhythm: 'happened',
    line: (ctx) => nextQuestion(ctx, events())?.line ?? 'Thanks. That really helps.',
    answers: (ctx): AnswerDef[] => {
      const q = nextQuestion(ctx, events());
      if (!q) return [{ id: 'go_on', label: "Here's what I'll send", icon: 'send', next: 'send' }];
      return q.answers.map((a) => ({
        id: `${q.id}.${a.id}`,
        label: a.label,
        icon: 'question' as const,
        clarify: { q: q.id, keeps: a.keeps, says: a.says },
        // At most three taps: the next question, or on to sending
        next: ctx.clarify.asked.length + 1 >= MAX_CLARIFY ? 'send' : 'clarify',
      }));
    },
    notSureNext: 'send',
  };
}
