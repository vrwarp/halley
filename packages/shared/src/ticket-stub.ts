/**
 * Decision 41: Halley Help's signature look is a ticket stub carrying the reference code. The app
 * draws it (the receipt, My help); the printed office card and the GitHub issue get it as text.
 */

/** The code spaced for reading aloud and for screen readers: "H L P, 7 K 2 Q, M 4 X A". */
export function spokenCode(code: string): string {
  return code
    .split('-')
    .map((part) => part.split('').join(' '))
    .join(', ');
}

/**
 * A small text stub for the issue (in a code block, so it keeps its shape):
 *
 * ```
 * ╭─────────────╮┄┄╭─────────────────╮
 * │ Halley Help │  │ HLP-7K2Q-M4XA   │
 * ╰─────────────╯┄┄╰─────────────────╯
 * ```
 */
export function ticketStubText(code: string, label = 'Halley Help'): string {
  const left = ` ${label} `;
  const right = ` ${code} `;
  const bar = (n: number) => '─'.repeat(n);
  return [`╭${bar(left.length)}╮┄┄╭${bar(right.length)}╮`, `│${left}│  │${right}│`, `╰${bar(left.length)}╯┄┄╰${bar(right.length)}╯`].join('\n');
}
