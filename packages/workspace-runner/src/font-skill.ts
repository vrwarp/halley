export const FONT_SKILL_NAME = 'site-fonts';

/** A font request in words, a Google Fonts link, or an attached font file. Skips class names like `font-bold`. */
const FONT_TEXT = /(?<![\w-])(?:fonts?|typefaces?|lettering)(?![\w-])|fonts\.google(?:apis)?\.com|filename="[^"]+\.(?:woff2?|ttf|otf)"|字体|字體|字型/i;

/** True when any text in the conversation is about fonts (the skill then loads). */
export function hasFontContent(texts: Iterable<string>): boolean {
  for (const t of texts) if (FONT_TEXT.test(t)) return true;
  return false;
}

/** Loaded only when the conversation is about fonts, so other sessions pay nothing. */
export const FONT_SKILL_PROMPT = `# Skill: Site fonts (\`${FONT_SKILL_NAME}\`)

Install fonts only with \`add_font\`. Never hand-write \`@font-face\`, link to fonts.googleapis.com, or download font files with bash.

- The user sent a Google Fonts link, or named a font: call \`add_font\` with \`google\` set to what they sent. Do not ask for a link when you have the name.
- The user attached font files: call \`add_font\` with all files of that font in one call.
- The user described a look ("something fancier"): suggest two or three Google Fonts by name with a few words on each, and say they can browse [Google Fonts](https://fonts.google.com) and send you the link or name of one they like. Do not install one until they choose.
- The font is not on Google Fonts: offer the closest match there, or ask them to attach the font file.
- Check \`.halley.json\` and \`src/fonts/\` first: the font may already be installed.

Where it applies: installing changes nothing visible. If the user said where (all headings, the whole site, this text), apply it there. If not, install it, then ask whether to use it for all headings, the whole site, or only offer it in the Font menu. For all headings or the whole site, change the shared rule or token in the site's stylesheet, not each page.

Chinese: Simplified and Traditional are separate fonts, e.g. "Noto Serif SC" and "Noto Serif TC" (or "Noto Sans SC" / "Noto Sans TC"). Use the one matching the text, and ask if it is unclear. When Chinese text should go with a Latin font the site uses, pass that font as \`pairWith\`. Then follow the import and \`lang\` steps in the tool result on every page with that text.`;
