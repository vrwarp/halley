/**
 * Halley's own names for what a person sets out to do (the recorder's `intent` events). Requests
 * that carry out an action are named here by method and route template, so every way into an
 * action (a button, a menu, a retry) records the same intent, linked to its request id. Actions
 * with no request of their own (opening the publish dialog, sending to the assistant over the live
 * connection) call `recordIntent` where they happen.
 */

const BY_ROUTE: Record<string, string> = {
  'POST /api/sessions': 'draft.create',
  'PATCH /api/sessions/:x': 'draft.rename',
  'DELETE /api/sessions/:x': 'draft.delete',
  'POST /api/sessions/:x/duplicate': 'draft.duplicate',
  'POST /api/sessions/:x/wake': 'draft.wake',
  'POST /api/sessions/:x/restart': 'preview.restart',
  'POST /api/sessions/:x/promote': 'draft.promote',
  'POST /api/sessions/:x/takeover': 'draft.takeover',
  'POST /api/sessions/:x/publish': 'publish.start',
  'POST /api/sessions/:x/retry-deploy': 'publish.retry_deploy',
  'POST /api/sessions/revert': 'publish.revert',
  'POST /api/sessions/:x/proposal/submit': 'proposal.submit',
  'POST /api/sessions/:x/proposal/withdraw': 'proposal.withdraw',
  'POST /api/sessions/:x/proposal/request-changes': 'proposal.request_changes',
  'POST /api/sessions/:x/proposal/comments': 'proposal.comment',
  'POST /api/sessions/:x/pages': 'page.create',
  'DELETE /api/sessions/:x/pages': 'page.delete',
  'POST /api/sessions/:x/pages/:x/retry': 'page.create.retry',
  'POST /api/sessions/:x/uploads': 'image.upload',
  'POST /api/sessions/:x/google/inspect': 'google.attach',
  'POST /api/sessions/:x/undo': 'change.undo',
  'POST /api/sessions/:x/revert-file': 'change.revert_file',
  'POST /api/sessions/:x/sync': 'draft.sync',
  'POST /api/sessions/:x/verify': 'site.verify',
  'POST /api/sessions/:x/fix-with-pi': 'assistant.fix',
  'POST /api/help/cases': 'help.file',
  'POST /api/help/cases/:x/enrich': 'help.enrich',
};

/** The intent a request carries out, or null for reads and background calls. */
export function intentForRequest(method: string, route: string): string | null {
  return BY_ROUTE[`${method} ${route}`] ?? null;
}

/**
 * Intents recorded where they happen in the UI, not tied to one request: `publish.open`,
 * `proposal.open`, `page.create.open`, `help.open` (dialogs opening, `useIntentOnMount`) and the
 * assistant's `assistant.send`, `assistant.stop`, `assistant.continue`, `assistant.cancel_queued`,
 * `checks.fix_now`, `checks.hold` (live-connection messages, `live-trace.ts`).
 */
