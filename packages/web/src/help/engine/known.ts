/**
 * "What I know so far": what Halley already saw, in plain words, which the person can correct.
 */
import type { HelpEvent } from '@halley/shared';
import { HELP_SITUATIONS } from '@halley/shared';
import { goalWords } from '../brain/cards.js';
import type { HelpCtx } from './types.js';

export interface KnownFact {
  id: string;
  text: string;
}

const SCREEN_WORDS: Record<string, string> = {
  editor: 'You were in a draft.',
  dashboard: 'You were on your list of drafts.',
  admin: 'You were on the Admin screen.',
  help: 'You were in My help.',
  'sign-in': 'You were signing in.',
};

const OS_WORDS: Record<string, string> = { ios: 'an iPhone', ipados: 'an iPad', android: 'an Android phone', macos: 'a Mac', windows: 'a Windows computer', linux: 'a Linux computer', chromeos: 'a Chromebook' };
const BROWSER_WORDS: Record<string, string> = { safari: 'Safari', chrome: 'Chrome', firefox: 'Firefox', edge: 'Edge', samsung: 'Samsung Internet' };

function clock(t: number): string {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function knownSoFar(ctx: HelpCtx, events: HelpEvent[], goal: { words?: string; confirmed: boolean } | null): KnownFact[] {
  const facts: KnownFact[] = [];
  const g = goal?.words ?? goalWords(ctx.action);
  if (g) facts.push({ id: 'goal', text: goal?.confirmed ? `You wanted to: ${g}.` : `It looks like you were trying to ${g}.` });
  if (ctx.screen && SCREEN_WORDS[ctx.screen]) facts.push({ id: 'screen', text: SCREEN_WORDS[ctx.screen]! });
  const device = [...events].reverse().find((e) => e.kind === 'device');
  if (device && device.kind === 'device') {
    const os = OS_WORDS[device.os];
    const browser = BROWSER_WORDS[device.browser];
    if (os) facts.push({ id: 'device', text: `On ${os}${browser ? `, in ${browser}` : ''}.` });
  }
  if (ctx.frozen) {
    const title = ctx.matched ? HELP_SITUATIONS[ctx.matched.situation].title : "Something didn't work";
    facts.push({ id: 'failure', text: `${title} at ${clock(ctx.frozen.createdAt)}.` });
  }
  const failed = events.filter((e) => e.kind === 'request' && e.outcome !== 'ok' && e.outcome !== 'aborted').length;
  if (failed > 0) facts.push({ id: 'requests', text: `${failed} ${failed === 1 ? 'request' : 'requests'} to Halley didn't work in the last few minutes.` });
  const taps = events.filter((e) => e.kind === 'tap').length;
  if (taps >= 8) facts.push({ id: 'taps', text: `You tapped ${taps} times in the last few minutes.` });
  if (ctx.subject?.helpId) facts.push({ id: 'subject', text: 'You pointed at one button; I noted which.' });
  if (ctx.lights) facts.push({ id: 'lights', text: ctx.lights.sentence });
  return facts;
}
