import { defineTool } from '@earendil-works/pi-durable';
import { obj, str } from '@earendil-works/pi-schema';

export const USER_FRUSTRATED_SKILL_NAME = 'halley-user-frustrated';
export const USER_FRUSTRATED_TOOL_NAME = 'user_frustrated';

/**
 * The user-frustrated skill: when the person is upset because the Halley app itself let them down,
 * the agent calls `user_frustrated` once, and the chat shows an Open Help card under its reply, so
 * the person can tell the developer (Help collects what happened). The description is tuned
 * against model runs; change it only with a new round of those.
 */
export const USER_FRUSTRATED_TOOL_DESCRIPTION =
  "Decide with these questions, in order:\n" +
  "Q1. Is the person upset about the Halley app (the editor, preview, publishing, uploads, signing in), rather than about their website's content? If no, do not call. Someone who is calmly confused or lost needs an explanation: answer with halley_help instead.\n" +
  "Q2. Did something in Halley fail or not behave as expected (an error, nothing happening, not loading, not saving, lost changes, logged out), do they say it is broken or not working, even vaguely or sarcastically, or have they already tried what the help says? If no, use halley_help instead.\n" +
  "Q3. Have you already offered Help in this conversation? If yes, do not call again.\n" +
  "Otherwise call this tool with a one-line summary of what went wrong (or \"not sure yet\" if they did not say).";

export const USER_FRUSTRATED_PARAM_DESCRIPTION = 'One line: what went wrong for the person in the Halley app.';

/** What the tool returns to the model. */
export const USER_FRUSTRATED_RESULT = 'The Open Help card is now shown under your reply. Reply to the person briefly and kindly, with one concrete next step.';

/** The summary the card passes to Help: one line, kept short. */
export function helpOfferSummary(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  return (text || 'not sure yet').slice(0, 300);
}

/**
 * The `user_frustrated` tool. It does nothing on its own: the chat reads the call from the
 * transcript (its argument becomes the card's summary), so the card survives a reload.
 */
export function createUserFrustratedTool() {
  return defineTool({
    name: USER_FRUSTRATED_TOOL_NAME,
    description: USER_FRUSTRATED_TOOL_DESCRIPTION,
    parameters: obj({
      what_went_wrong: str({ description: USER_FRUSTRATED_PARAM_DESCRIPTION }),
    }),
    execute: async () => ({ output: [{ type: 'text', text: USER_FRUSTRATED_RESULT }] }),
  });
}
