/**
 * Halley Help: the goals people come to Halley for, each tied to the help document that explains
 * it (so goals and documents don't drift: a test checks every topic exists and every target is a
 * real control). Help guesses a goal from the recorder's trail, pins the confirmed one as a goal
 * card ("Goal: publish your changes · Step 2 of 3"), points at the next button (the ghost hand),
 * ticks steps off as the recorder sees them happen, and gives Joy the same steps as lines to say
 * ("Ask them to tap Publish at the top right.").
 *
 * Steps are matched on Halley's own codes only (intents, tapped `data-help-id`s, screens, request
 * route templates), never on what anyone typed.
 */
import { z } from 'zod';
import type { HelpEvent } from './help-events.js';

/** The main areas of Halley, as on the picture grid ("Something else"). */
export const HELP_AREAS = ['drafts', 'editor', 'preview', 'pages', 'publishing', 'assistant'] as const;
export type HelpArea = (typeof HELP_AREAS)[number];

export const HELP_AREA_LABELS: Record<HelpArea, string> = {
  drafts: 'My drafts',
  editor: 'The editor',
  preview: 'The preview',
  pages: 'Pages',
  publishing: 'Publishing',
  assistant: 'The assistant',
};

/** When a step counts as done: any one of these seen in the recorder's trail after the step began. */
export interface HelpStepDone {
  intent?: string[];
  /** A tap on a control with one of these `data-help-id`s (or test ids). */
  tap?: string[];
  screen?: string[];
  /** A request with this method and a route template starting with this prefix: `POST /p/`. */
  request?: string[];
}

export interface HelpGoalStep {
  id: string;
  /** What the person does, as Help says it: "Tap Publish at the top right." */
  line: string;
  /** What Joy says on the phone (helping someone mode): "Ask them to tap Publish at the top right." */
  say: string;
  /** The control the ghost hand points at (`data-help-id`), when there is one. */
  target?: string;
  /**
   * Where to point when the target isn't on screen (a phone's closed chat: the button that opens it).
   * The first one on screen wins.
   */
  fallback?: string[];
  /** The screen the step happens on (`dashboard`, `editor`). */
  screen?: 'dashboard' | 'editor';
  done: HelpStepDone;
}

export interface HelpGoalDef {
  id: HelpGoalId;
  /** As on a goal card: "Goal: Publish your changes". */
  title: string;
  /** The help document (`docs/help/<topic>.md`) that explains this goal. */
  topic: string;
  area: HelpArea;
  /** The ending card: "Done: your changes are published." */
  doneLine: string;
  steps: HelpGoalStep[];
}

export const HELP_GOAL_IDS = ['start_draft', 'change_words', 'ask_assistant', 'add_page', 'publish', 'undo_change'] as const;
export type HelpGoalId = (typeof HELP_GOAL_IDS)[number];
export const HelpGoalIdSchema = z.enum(HELP_GOAL_IDS);

export function isHelpGoalId(id: string | null | undefined): id is HelpGoalId {
  return typeof id === 'string' && (HELP_GOAL_IDS as readonly string[]).includes(id);
}

export const HELP_GOALS: Record<HelpGoalId, HelpGoalDef> = {
  start_draft: {
    id: 'start_draft',
    title: 'Start a new draft',
    topic: 'dashboard-and-drafts',
    area: 'drafts',
    doneLine: 'your new draft is open',
    steps: [
      {
        id: 'title',
        line: 'Type what you want to change in the box at the top.',
        say: 'Ask them to type what they want to change in the box at the top of the dashboard.',
        target: 'dashboard.title',
        screen: 'dashboard',
        done: { tap: ['dashboard.title', 'dashboard.new-edit'], intent: ['draft.create'] },
      },
      {
        id: 'new_edit',
        line: 'Tap New edit.',
        say: 'Ask them to tap New edit, next to the box.',
        target: 'dashboard.new-edit',
        screen: 'dashboard',
        done: { intent: ['draft.create'], screen: ['editor'] },
      },
    ],
  },
  change_words: {
    id: 'change_words',
    title: 'Change some words',
    topic: 'editing-in-preview',
    area: 'preview',
    doneLine: 'your words are changed in the draft',
    steps: [
      {
        id: 'edit_mode',
        line: 'Switch the preview to Edit.',
        say: 'Ask them to tap Edit above the preview.',
        target: 'preview.edit-mode',
        screen: 'editor',
        done: { tap: ['preview.edit-mode'] },
      },
      {
        id: 'type',
        line: 'Tap the words in the preview and type. Halley saves as you go.',
        say: 'Ask them to tap the words in the preview and type the new ones.',
        // The preview itself is outlined (its words are inside a frame Help can't reach; fix round 4)
        target: 'preview.frame',
        screen: 'editor',
        done: { request: ['POST /p/', 'PATCH /p/', 'PUT /p/'] },
      },
    ],
  },
  ask_assistant: {
    id: 'ask_assistant',
    title: 'Ask the assistant for a change',
    topic: 'chat-and-editor',
    area: 'assistant',
    doneLine: 'the assistant has your request',
    steps: [
      {
        id: 'type',
        line: 'Type what you would like in the box.',
        say: 'Ask them to type what they would like in the box under the chat.',
        target: 'composer-input',
        fallback: ['chat.open'],
        screen: 'editor',
        done: { tap: ['composer-input', 'composer-send'], intent: ['assistant.send'] },
      },
      {
        id: 'send',
        line: 'Tap Send.',
        say: 'Ask them to tap Send, at the bottom right of the box.',
        target: 'composer-send',
        fallback: ['chat.open'],
        screen: 'editor',
        done: { intent: ['assistant.send'] },
      },
    ],
  },
  add_page: {
    id: 'add_page',
    title: 'Add a new page',
    topic: 'pages',
    area: 'pages',
    doneLine: 'your new page is in the draft',
    steps: [
      {
        id: 'open',
        line: 'Open the page list above the preview and choose New page….',
        say: 'Ask them to open the page list above the preview and choose New page.',
        target: 'page.switcher',
        screen: 'editor',
        done: { intent: ['page.create.open'], tap: ['page.new'] },
      },
      {
        id: 'create',
        line: 'Fill in the page and tap Create page.',
        say: 'Ask them to fill in the page and tap Create page.',
        target: 'page.create',
        screen: 'editor',
        done: { intent: ['page.create'] },
      },
    ],
  },
  publish: {
    id: 'publish',
    title: 'Publish your changes',
    topic: 'publishing',
    area: 'publishing',
    doneLine: 'your changes are on their way to the website',
    steps: [
      {
        id: 'open',
        line: 'Tap Publish at the top right.',
        say: 'Ask them to tap Publish at the top right of the draft.',
        target: 'editor.publish',
        screen: 'editor',
        done: { intent: ['publish.open', 'publish.start'] },
      },
      {
        id: 'confirm',
        line: 'Check the list, then tap Publish to Live Site.',
        say: 'Ask them to check the list and tap Publish to Live Site.',
        target: 'publish-confirm',
        screen: 'editor',
        done: { intent: ['publish.start'] },
      },
    ],
  },
  undo_change: {
    id: 'undo_change',
    title: 'Undo a change',
    topic: 'chat-and-editor',
    area: 'editor',
    doneLine: 'the change is taken back',
    steps: [
      {
        id: 'undo',
        line: 'Tap Undo under the last change.',
        say: 'Ask them to tap Undo under the last change in the chat.',
        target: 'chat.undo',
        fallback: ['chat.open'],
        screen: 'editor',
        done: { intent: ['change.undo'] },
      },
    ],
  },
};

// ---------------------------------------------------------------------------------------------
// Progress, from the recorder's events
// ---------------------------------------------------------------------------------------------

/** True when `e` shows the step happened. */
export function stepSeen(step: HelpGoalStep, e: HelpEvent): boolean {
  const d = step.done;
  switch (e.kind) {
    case 'intent':
      return Boolean(d.intent?.includes(e.action));
    case 'tap':
      return Boolean(e.label && d.tap?.includes(e.label));
    case 'screen':
      return Boolean(d.screen?.includes(e.screen));
    case 'request':
      return Boolean(e.outcome === 'ok' && d.request?.some((r) => `${e.method} ${e.route}`.startsWith(r)));
    case 'live_message':
      return Boolean(e.dir === 'out' && e.type === 'submit_input' && d.intent?.includes('assistant.send'));
    default:
      return false;
  }
}

export interface HelpGoalProgress {
  /** One entry per step. */
  done: boolean[];
  /** The step to do next (0-based; equals the number of steps when all are done). */
  next: number;
  achieved: boolean;
}

/**
 * Which steps are done, from events seen since the goal was set (`sinceMs`). Steps are ticked in
 * order: a later step's event also ticks the earlier ones (the person found another way there).
 */
export function goalProgress(goalId: HelpGoalId, events: readonly HelpEvent[], sinceMs = 0, already = 0): HelpGoalProgress {
  const steps = HELP_GOALS[goalId].steps;
  let next = Math.min(already, steps.length);
  for (const e of events) {
    if (e.t < sinceMs) continue;
    for (let i = steps.length - 1; i >= next; i--) {
      if (stepSeen(steps[i]!, e)) {
        next = i + 1;
        break;
      }
    }
  }
  return { done: steps.map((_, i) => i < next), next, achieved: next >= steps.length };
}

// ---------------------------------------------------------------------------------------------
// The goal card, kept on the case (so it resumes on any device, on another day)
// ---------------------------------------------------------------------------------------------

export const HelpGoalConfidenceSchema = z.enum(['confirmed', 'guessed']);
export type HelpGoalConfidence = z.infer<typeof HelpGoalConfidenceSchema>;

export const HelpGoalStateSchema = z
  .object({
    goalId: HelpGoalIdSchema,
    /** The goal in plain words, as on the card ("post Sunday's announcement"). Inside only. */
    words: z.string().trim().min(1).max(200),
    confidence: HelpGoalConfidenceSchema,
    /** Steps done so far. */
    step: z.number().int().min(0).max(20),
    steps: z.number().int().min(1).max(20),
    /** When the steps were set going (device ms): events before it don't count. */
    since: z.number().int().min(0),
    achievedAt: z.string().nullable().default(null),
    /** "Not now": kept as a badge on the Help button, resumable on any device. */
    paused: z.boolean().default(false),
    /** The draft the goal is about. */
    sessionId: z.string().max(200).nullable().default(null),
  })
  .strict();
export type HelpGoalState = z.infer<typeof HelpGoalStateSchema>;
export type HelpGoalStateInput = z.input<typeof HelpGoalStateSchema>;

/** "Goal: post Sunday's announcement · Step 2 of 4". */
export function goalCardLine(g: Pick<HelpGoalState, 'words' | 'step' | 'steps' | 'achievedAt'>): string {
  const words = g.words.charAt(0).toUpperCase() + g.words.slice(1);
  if (g.achievedAt) return `Goal: ${words} · Done`;
  return `Goal: ${words} · Step ${Math.min(g.step + 1, g.steps)} of ${g.steps}`;
}
