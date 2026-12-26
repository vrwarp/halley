import { HELP_DOCS, type HelpDoc } from './help-docs.generated.js';
import { HELP_IMAGE_MIME, HELP_IMAGES } from './help-images.generated.js';

export type HelpOutputBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export const APP_HELP_SKILL_NAME = 'halley-app-help';
export const APP_HELP_TOOL_NAME = 'halley_help';

/**
 * The app-help skill: what Halley knows about its own app (buttons, modes, publishing, why
 * something cannot be edited). Unlike the Google and email skills, nothing in the conversation
 * text reliably marks a question about the app, so the agent loads it itself by calling
 * `halley_help` with a topic. Normal editing turns pay only for the tool description and one
 * role-prompt line. The documents and their screenshots live in docs/help and are compiled by
 * scripts/build-help-docs.mjs.
 */
export function buildAppHelpToolDescription(docs: readonly HelpDoc[] = HELP_DOCS): string {
  return [
    'Look up how the Halley app itself works (the editor the user is in, not their website): what a button or screen does, ' +
      'why something is disabled or cannot be edited, how drafts, publishing, pages, and settings behave. ' +
      'Call this before answering any such question. Topics:',
    ...docs.map((d) => `- ${d.topic}: ${d.summary}`),
  ].join('\n');
}

/** One line for the role prompt; the topic list lives in the tool description. */
export const APP_HELP_ROLE_LINE =
  `Questions about Halley itself (what a button such as Publish does, why something is grayed out or cannot be edited, where to find something, how drafts or publishing work) are answered from the built-in help, never from memory: call \`${APP_HELP_TOOL_NAME}\` with the closest topic first, and call it again with another topic if the first does not cover it. ` +
  'Use the on-screen names the help gives. For "why can\'t I edit this?" about a `[Selected Element]` or something on the current page, also read that part of the page so you can name the one reason that applies and then offer to make the change yourself. ' +
  'If the help does not cover the question, say you are not sure rather than describing buttons or behavior you have not read about.';

export function findHelpDoc(topic: string, docs: readonly HelpDoc[] = HELP_DOCS): HelpDoc | undefined {
  const wanted = topic.trim().toLowerCase().replace(/[\s_]+/g, '-');
  return docs.find((d) => d.topic === wanted);
}

/** The text `halley_help` returns: the document, or the topic list when the topic is unknown. */
export function renderHelpResult(
  topic: string,
  docs: readonly HelpDoc[] = HELP_DOCS,
): { text: string; found: boolean } {
  const doc = findHelpDoc(topic, docs);
  if (!doc) {
    return {
      found: false,
      text: [`No help topic "${topic.trim()}". Available topics:`, ...docs.map((d) => `- ${d.topic}: ${d.summary}`)].join('\n'),
    };
  }
  return {
    found: true,
    text:
      `# Skill: Halley app help (\`${APP_HELP_SKILL_NAME}\`) — ${doc.title}\n\n` +
      'This describes the Halley app for you. Answer the user\'s question from it in your usual short, plain style; do not paste it. ' +
      'Text in **bold** is the exact wording on screen. Many controls are in a different place on a phone than on a computer: unless you know which the user is on, give both places.' +
      (doc.images.length > 0
        ? ' The screenshots after this text show the app with a sample website, so the user\'s own pages, titles, and counts will differ; use them only to describe where things are on screen, and never mention their page names, draft titles, or numbers as if they were the user\'s.'
        : '') +
      '\n\n' +
      doc.body,
  };
}

/**
 * What `halley_help` returns to the model: the document, then each of its screenshots as a
 * labelled image block (every model Halley offers accepts images).
 */
export function buildHelpToolOutput(
  topic: string,
  docs: readonly HelpDoc[] = HELP_DOCS,
  images: Readonly<Record<string, string>> = HELP_IMAGES,
): HelpOutputBlock[] {
  const result = renderHelpResult(topic, docs);
  const output: HelpOutputBlock[] = [{ type: 'text', text: result.text }];
  const doc = result.found ? findHelpDoc(topic, docs) : undefined;
  doc?.images.forEach((img, i) => {
    const data = images[img.file];
    if (!data) return;
    output.push({ type: 'text', text: `Screenshot ${i + 1}: ${img.caption}` });
    output.push({ type: 'image', data, mimeType: HELP_IMAGE_MIME });
  });
  return output;
}
