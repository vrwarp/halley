/**
 * The error card's words (Halley Help's voice), on their own so the help bundle can use them without
 * React.
 */

/**
 * What the card can truthfully say is safe. One wording today: no caller knows more than that what
 * the server had already saved is still there (so the card never claims "Your work is saved").
 */
export type ErrorCardSafety = 'server_kept';

export const ERROR_CARD_WORDS = {
  title: "That didn't work.",
  notYou: "You didn't break anything.",
  safe: {
    server_kept: 'Everything Halley had already saved is safe.',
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
