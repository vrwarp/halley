/**
 * Halley Help: the situations the scripted brain knows, by id, with the plain title people see
 * ("Publishing didn't finish") and the kind of moment. The decision trees themselves live with the
 * cards on the device (`packages/web/src/help/brain/`); the server uses this list to describe a case
 * in one line. Add a situation here first, then its tree.
 */
import type { HelpMoment } from './help-api.js';

export interface HelpSituationInfo {
  /** Plain words, as on a case in My help: "Publishing didn't finish". */
  title: string;
  moment: HelpMoment;
}

export const HELP_SITUATIONS = {
  preview_not_loading: { title: "The preview didn't load", moment: 'broken' },
  publish_failed: { title: "Publishing didn't finish", moment: 'broken' },
  publish_disabled: { title: "I couldn't press Publish", moment: 'stuck' },
  upload_failed: { title: "A picture didn't upload", moment: 'broken' },
  assistant_not_answering: { title: "The assistant didn't answer", moment: 'broken' },
  allowance_used: { title: 'The assistant reached its daily limit', moment: 'stuck' },
  save_failed: { title: "A change didn't save", moment: 'broken' },
  signed_out: { title: 'Halley signed me out', moment: 'broken' },
  cannot_sign_in: { title: "I couldn't sign in", moment: 'stuck' },
  email_not_arriving: { title: "An email to Halley wasn't answered", moment: 'broken' },
  page_missing: { title: "A page I expected wasn't there", moment: 'stuck' },
  image_wrong: { title: "A picture didn't look right", moment: 'stuck' },
  slow: { title: 'Halley was slow', moment: 'broken' },
  draft_wont_open: { title: "A draft wouldn't open or start", moment: 'broken' },
  server_unreachable: { title: "Halley wasn't answering", moment: 'most_broken' },
  connection_dropped: { title: 'The connection kept dropping', moment: 'broken' },
  undo_confusion: { title: "Undo didn't do what I expected", moment: 'stuck' },
  cant_edit_text: { title: "I couldn't edit some text", moment: 'stuck' },
  new_page_failed: { title: "A new page didn't appear", moment: 'broken' },
  site_checks_failed: { title: "The site checks didn't pass", moment: 'broken' },
  app_crashed: { title: 'Halley froze or stopped working', moment: 'broken' },
  control_not_working: { title: "A button didn't work", moment: 'broken' },
  idea: { title: 'An idea for Halley', moment: 'idea' },
  general: { title: 'A problem with Halley', moment: 'broken' },
} as const satisfies Record<string, HelpSituationInfo>;

export type HelpSituationId = keyof typeof HELP_SITUATIONS;
export const HELP_SITUATION_IDS = Object.keys(HELP_SITUATIONS) as HelpSituationId[];

export function isHelpSituationId(id: string): id is HelpSituationId {
  return Object.prototype.hasOwnProperty.call(HELP_SITUATIONS, id);
}

/** The plain title of a situation id, or null when it is not one Help knows. */
export function helpSituationTitle(id: string | null | undefined): string | null {
  return id && isHelpSituationId(id) ? HELP_SITUATIONS[id].title : null;
}
