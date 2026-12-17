/**
 * Try it while I watch: Help narrates the steps from the live events ("You tapped Publish… it's
 * waiting on the preview check… that's the stuck step"). From Halley's own codes only.
 */
import type { HelpEvent } from '@halley/shared';

/** Halley's controls in plain words. */
const CONTROL_WORDS: Record<string, string> = {
  'editor.publish': 'Publish',
  'publish-confirm': 'Publish to Live Site',
  'composer-send': 'Send',
  'composer-input': 'the message box',
  'chat.undo': 'Undo',
  'chat.add': 'Add',
  'chat.get-latest': 'Get latest',
  'dashboard.new-edit': 'New edit',
  'dashboard.title': 'the box at the top',
  'page.new': 'New page',
  'page.create': 'Create page',
  'preview.edit-mode': 'Edit',
};

/** What an intent is waiting on, in plain words. */
const WAITING: Array<[RegExp, string]> = [
  [/^publish\./, 'publishing'],
  [/^image\.upload/, 'the picture upload'],
  [/^page\.create/, 'making the page'],
  [/^assistant\./, 'the assistant'],
  [/^draft\.(sync|create|wake|duplicate)/, 'your draft'],
  [/^preview\./, 'the preview'],
  [/^change\./, 'the undo'],
];

function waitingOn(action: string): string | null {
  return WAITING.find(([re]) => re.test(action))?.[1] ?? null;
}

/** Narration lines for events seen since the watch began, oldest first (at most `max`). */
export function narrate(events: readonly HelpEvent[], max = 6): string[] {
  const lines: string[] = [];
  for (const e of events) {
    if (e.kind === 'tap' && e.label && CONTROL_WORDS[e.label]) lines.push(`You tapped ${CONTROL_WORDS[e.label]}…`);
    else if (e.kind === 'intent') {
      const w = waitingOn(e.action);
      if (w) lines.push(`It's working on ${w}…`);
    } else if (e.kind === 'request' && e.outcome !== 'ok' && e.outcome !== 'aborted') {
      lines.push(e.outcome === 'hanging' || e.outcome === 'timeout' ? "It's waiting and not getting an answer. That's the stuck step." : "Halley didn't finish that. That's the stuck step.");
    } else if (e.kind === 'assistant_run' && e.phase === 'end' && e.outcome === 'error') lines.push("The assistant stopped part way. That's the stuck step.");
    else if (e.kind === 'live_connection' && e.state === 'drop') lines.push('The live connection dropped…');
    else if (e.kind === 'error' && e.source !== 'caught') lines.push("Halley stopped on this screen. That's the stuck step.");
    else if (e.kind === 'request' && e.outcome === 'ok' && e.method !== 'GET' && !e.route.startsWith('/api/help')) lines.push('That went through.');
  }
  // The same line twice in a row says nothing new
  const out = lines.filter((l, i) => l !== lines[i - 1]);
  return out.slice(-max);
}

/** What the strip saw last (decision 94): the try went through, it failed again, or nothing yet. */
export function watchVerdict(lines: readonly string[]): 'went_through' | 'failed' | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i] === 'That went through.') return 'went_through';
    if (lines[i]!.endsWith("That's the stuck step.")) return 'failed';
  }
  return null;
}
