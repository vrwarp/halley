/**
 * The error card's words (Halley Help's voice), on their own so the help bundle can use them without
 * React.
 */

/** What the card can truthfully say is safe. */
export type ErrorCardSafety = 'saved' | 'server_kept' | 'unknown';

export const ERROR_CARD_WORDS = {
  title: "That didn't work.",
  notYou: "You didn't break anything.",
  safe: {
    saved: 'Your work is saved.',
    server_kept: 'Everything Halley had already saved is safe.',
    unknown: 'Anything Halley had already saved is safe.',
  } satisfies Record<ErrorCardSafety, string>,
  tryAgain: 'Try again',
  trying: 'Trying again…',
  getHelp: 'Get help',
  carryOn: 'Keep working',
  code: 'Your code',
  /** The fold over the technical words (an HTTP status): there for whoever wants it, not in the way. */
  more: 'Technical details',
  stillNot: 'It still didn’t work. Help can look into it with you.',
} as const;
