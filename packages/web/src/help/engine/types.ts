/**
 * Halley Help's card engine: the data shapes. Cards are data (a line, an optional "More", two to
 * four answers); the engine (`engine.ts`) walks them. The scripted brain (`../brain/`) provides
 * the cards for each situation; a later slice plugs the AI agent in by providing cards the same way
 * (`CardSource`).
 */
import type {
  FrozenCase,
  HelpAllowance,
  HelpArea,
  HelpGoalId,
  HelpGoalState,
  HelpKnown,
  HelpMoment,
  HelpRepairId,
  HelpRepairRecord,
  HelpSituationId,
  HelpSource,
  HelpSubject,
} from '@halley/shared';
import type { LightsReport } from '../lights/lights.js';

/** The rhythm people learn: What were you hoping to do → … → Here's what I'll send. */
export type Rhythm = 'hoping' | 'happened' | 'checking' | 'found' | 'try' | 'send' | 'sent';

/** The progress line. */
export type Phase = 'gathering' | 'understanding' | 'helping' | 'sending';

export const RHYTHM_PHASE: Record<Rhythm, Phase> = {
  hoping: 'gathering',
  happened: 'gathering',
  checking: 'understanding',
  found: 'understanding',
  try: 'helping',
  send: 'sending',
  sent: 'sending',
};

export const PHASES: Phase[] = ['gathering', 'understanding', 'helping', 'sending'];
export const PHASE_LABELS: Record<Phase, string> = {
  gathering: 'Gathering',
  understanding: 'Understanding',
  helping: 'Helping',
  sending: 'Sending',
};

/** Small pictures for answers where pointing is easier than describing. */
export type HelpIcon =
  | 'pencil'
  | 'image'
  | 'send'
  | 'page'
  | 'chat'
  | 'mail'
  | 'lock'
  | 'clock'
  | 'question'
  | 'idea'
  | 'refresh'
  | 'home'
  | 'check'
  | 'wifi'
  | 'hand';

/** Things an answer can do on the screen (beyond moving to the next card). */
export type HelpActionId =
  /** Calls the retry the error card was opened with. */
  | 'retry'
  /** Reloads the page (keeps the person's place: the address stays). */
  | 'reload'
  /** Goes back to the list of drafts. */
  | 'go_dashboard'
  /** Opens My help. */
  | 'open_my_help'
  /** Copies the reference code. */
  | 'copy_code'
  /** Runs the lights again. */
  | 'check_again'
  /** "Ask Joy now": hands the case to the configured person. */
  | 'ask_person'
  /** The ghost hand: point at the next button and tick steps off together (the answer's `goalId`). */
  | 'point'
  /** "Open the editor with this ready": the request goes in the assistant box; the person presses Send. */
  | 'prepare_request'
  /** "Not now": the goal card becomes a badge on the Help button. */
  | 'not_now'
  /** "I'll do it myself": Help closes, the next step stays visible. */
  | 'myself'
  /** "Show me where": Help closes and outlines the control a greyed-out button's answer is about. */
  | 'show_control'
  /** Try it while I watch, now; or saved for later. */
  | 'watch_now'
  | 'watch_later'
  /** Rescued words: back into the box, or copied. */
  | 'rescue_put_back'
  | 'rescue_copy';

export interface AnswerDef {
  id: string;
  label: string;
  icon?: HelpIcon;
  /** Words that mean this answer when someone types or says it instead. */
  words?: string[];
  /** The card to go to next. */
  next?: string;
  /** Switch to this situation (and go to its first card). */
  situation?: HelpSituationId;
  /** Sends the case. */
  send?: boolean;
  /** Closes Help. */
  close?: boolean;
  /** Choosing it is itself something useful (a workaround, an answer). */
  useful?: boolean;
  act?: HelpActionId;
  goal?: { action?: string; words: string };
  moment?: HelpMoment;
  /** Attach this frozen case (by its code) to the case: "Was it one of these?" */
  useCase?: string;
  /** Confirms a goal from Halley's list: pins the goal card. */
  goalId?: HelpGoalId;
  /** How sure Help is of that goal when this answer is chosen (default: the person confirmed it). */
  goalConfidence?: 'confirmed' | 'guessed';
  /** A screen thumbnail for this answer (goal guesses, the picture grid). */
  thumb?: HelpArea;
  /** Runs a safe repair (restarts go through their confirm card first). */
  repair?: HelpRepairId;
  /** A workaround: given now, and the problem reported anyway. */
  workaround?: boolean;
  /** Ask the agent for the next card; `fallback` is the scripted card if it can't answer. */
  ask?: { fallback: string };
  /** For `prepare_request`: the words that go in the assistant box. */
  prepare?: string;
  /** A clarifying answer: question id and the hypotheses it keeps. */
  clarify?: { q: string; keeps: string[]; says: string };
  /** Before anything is wrong ("Show me how"): no case is filed unless something goes wrong. */
  quiet?: boolean;
  /** Shown small, in the card's bottom row ("Ask Joy now", "I'll do it myself"). */
  footer?: boolean;
}

export interface CardDef {
  id: string;
  rhythm: Rhythm;
  /** The one line. */
  line: (ctx: HelpCtx) => string;
  /** Detail behind More. */
  more?: (ctx: HelpCtx) => string | null;
  /** Shown first when true ("You didn't break anything."). */
  reassure?: (ctx: HelpCtx) => string | null;
  /** Two to four answers ("No, something else" and "I'm not sure" are added by the engine). */
  answers: (ctx: HelpCtx) => AnswerDef[];
  /** The card is a guess: "No, something else" is offered with equal weight. */
  guess?: boolean;
  /** Where "No, something else" goes (default: the picture grid of Halley's areas). */
  elseNext?: string;
  /** Where "I'm not sure" goes (default: the next card that helps; Help works around it). */
  notSureNext?: string | ((ctx: HelpCtx) => string);
  /** Typing or voice may fill this card's answer slot. */
  typing?: boolean;
  /** Reaching this card means something useful happened (an answer or a workaround). */
  useful?: boolean;
  /** How the sheet draws extra parts of the card. */
  special?: 'lights' | 'send' | 'sent' | 'recent' | 'areas' | 'disabled' | 'goals' | 'thumbs' | 'thinking' | 'repair' | 'rescue' | 'narrate';
  /**
   * An ending card ("That fixed it", "Joy has it", "Sent"): nothing under its own answers, no
   * "I'm not sure". A function decides from the context (a repair that fixed it ends the card).
   */
  noFooter?: boolean | ((ctx: HelpCtx) => boolean);
  /** Not a question (a confirm card, a result): no "I'm not sure". */
  noNotSure?: boolean;
  /** The first card: when something is still to send, its bottom row reads Send it / Walk me through it. */
  first?: boolean;
  /** Reaching this card tells the developer by itself (the short path: "I've told Sam"). */
  tells?: boolean;
  /**
   * A "doing" card (show me how, a goal step, a greyed-out control's answer): nothing went wrong, so
   * there is nothing to send and no send row.
   */
  doing?: boolean;
}

/** What the person tapped about a control (long-press, a disabled control). */
export interface DisabledAnswer {
  helpId: string;
  reason: string | null;
  /** The one-line answer, from Halley's help documents. */
  line: string;
  /** The help document it comes from, and its title. */
  doc: { topic: string; title: string } | null;
}

/** A frozen case shown on "I noticed 2 things went wrong in the last hour". */
export interface RecentProblem {
  code: string;
  at: number;
  situation: HelpSituationId;
  title: string;
}

/** Everything a card may read. Built by the sheet from the device's evidence and the lights. */
export interface HelpCtx {
  code: string;
  source: HelpSource;
  signedIn: boolean;
  /** "the developer" or the name an admin set. */
  developer: string;
  screen: string | null;
  route: string | null;
  sessionId: string | null;
  frozen: FrozenCase | null;
  recent: RecentProblem[];
  subject: HelpSubject | null;
  disabled: DisabledAnswer | null;
  /** The situation the evidence matched, and whether it is a known one (the short path). */
  matched: { situation: HelpSituationId; known: boolean; fix: string | null } | null;
  situation: HelpSituationId;
  lights: LightsReport | null;
  allowance: HelpAllowance | null;
  /** Whether the person's work is known to be saved (true), known not to be (false), or unknown. */
  workSaved: boolean | null;
  canRetry: boolean;
  /** Halley's own action in progress when it failed (`publish.start`). */
  action: string | null;
  /** "Ask … now": the configured person's name, or null when nobody is set up (decision 8). */
  contact: string | null;
  /** Goal guesses from the trail, best first (the guess and two alternatives). */
  goalGuesses: HelpGoalId[];
  /** The goal card, once a goal is confirmed (or resumed). */
  goal: HelpGoalState | null;
  /** The known-problems shelf for this case. */
  known: HelpKnown | null;
  /** Repairs on this case ("Already tried"), newest last. */
  repairs: HelpRepairRecord[];
  /** Words the person typed that Halley kept safe on this device. */
  rescue: { key: string; text: string } | null;
  /** Clarifying questions answered so far. */
  clarify: { asked: string[]; standing: string[]; says: string[] };
  /** Try it while I watch was saved for later on this case (or an earlier one). */
  watchLater: boolean;
  /** The case already went to the developer (Send it, or the short path's "I've told …"). */
  told?: boolean;
  /**
   * Decision 28's undo is still counting down: seconds until the report goes (fix round 3: nothing may
   * say "I've told …" or "Sent" until then).
   */
  sendingIn?: number | null;
  /** On a phone (a narrow screen): the first card after an error is the quick card (decision 38). */
  phone?: boolean;
  /** The first contact's hours ("Mon to Fri, 9 to 1"), for saying honestly when they'll see it (decision 35). */
  contactHours?: string | null;
}

/** Where cards come from. The scripted brain is one; the AI agent (a later slice) is another. */
export interface CardSource {
  card(id: string, ctx: HelpCtx): CardDef | null;
  /** The first card for this context. */
  start(ctx: HelpCtx): string;
  /** The first card of a situation. */
  situationStart(situation: HelpSituationId, ctx: HelpCtx): string;
}
