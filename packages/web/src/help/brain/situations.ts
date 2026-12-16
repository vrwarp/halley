/**
 * The scripted brain: hand-written answers for the commonest situations in Halley, so Help works
 * without the AI. Each situation says what Help found (one line, More for detail), when it may
 * reassure, what to try, and its known fixes (rules on the evidence: "the picture is too big").
 *
 * Situations come from the app itself: the preview, publishing, uploads, the assistant and its
 * daily allowance, saving, signing in and out, email requests, pages, pictures, slowness, drafts
 * that won't open, Halley's server being away, the live connection, undo, words that can't be
 * changed, new pages and the site checks. Wording follows docs/help-flow/VOICE.md.
 */
import { HELP_SITUATIONS, type HelpRepairId, type HelpSituationId } from '@halley/shared';
import type { AnswerDef, HelpCtx } from '../engine/types.js';
import { allowanceLine } from './account.js';

export interface KnownFix {
  id: string;
  /** Replaces the situation's "found" line. */
  line: (ctx: HelpCtx) => string;
  more?: string;
}

export interface Situation {
  id: HelpSituationId;
  /** "Here's what I found", in one line. */
  found: (ctx: HelpCtx) => string;
  more?: (ctx: HelpCtx) => string | null;
  /** Shown first, only when true. */
  reassure?: (ctx: HelpCtx) => string | null;
  /** "Let's try this": two or three things to do now. */
  tries: (ctx: HelpCtx) => AnswerDef[];
  fixes?: Record<string, KnownFix>;
  /** Workaround first, report anyway: what the person can do now while the developer looks. */
  workaround?: { id: string; label: string; line: string };
  /** Safe repairs that fit this situation (each at most once per case). */
  repairs?: HelpRepairId[];
}

const notYou = () => "You didn't break anything.";
const retryOrReload = (ctx: HelpCtx, label = 'Try again'): AnswerDef =>
  ctx.canRetry ? { id: 'retry', label, icon: 'refresh', act: 'retry', useful: true, next: 'after_try' } : { id: 'reload', label: 'Reload the page', icon: 'refresh', act: 'reload', useful: true, next: 'after_try' };
const waitAMinute: AnswerDef = { id: 'wait', label: "I'll wait a minute", icon: 'clock', useful: true, next: 'after_try' };
const toDrafts: AnswerDef = { id: 'dashboard', label: 'Go back to my drafts', icon: 'home', act: 'go_dashboard', useful: true, close: true };

export const SITUATIONS: Record<HelpSituationId, Situation> = {
  preview_not_loading: {
    id: 'preview_not_loading',
    workaround: { id: 'keep_going', label: "I'll keep going without the preview", line: 'Your changes still save while the preview is away.' },
    repairs: ['restart_preview', 'restart_workspace'],
    // Only what the preview light measured: "stopped" when it says so, otherwise what the person saw
    found: (ctx) => {
      const p = ctx.lights?.byLens.preview?.state;
      if (p === 'degraded') return "Your draft's preview is still starting.";
      if (p === 'down' || p === 'no_answer') return "Your draft's preview stopped. That happens sometimes; it isn't you.";
      if (!ctx.lights) return "The preview didn't show for you. Let me check it.";
      return "The preview didn't show for you, but it answers when I check. A restart often helps.";
    },
    more: () => 'The preview is the live picture of your draft. It can stop on its own and start again. Your words and changes are kept on the server while it does.',
    reassure: notYou,
    tries: (ctx) => [{ id: 'reload_preview', label: 'Reload the preview', icon: 'refresh', act: 'reload', useful: true, next: 'after_try' }, waitAMinute, ...(ctx.screen === 'editor' ? [toDrafts] : [])],
  },
  publish_failed: {
    id: 'publish_failed',
    workaround: { id: 'later', label: "I'll publish later; keep my changes", line: 'Your changes stay in your draft. Open Publish again later.' },
    found: () => "Publishing didn't finish. Your changes are still in your draft.",
    more: () => 'Nothing went live by halves. When publishing stops part way, the live website stays as it was and your draft keeps every change.',
    reassure: notYou,
    tries: (ctx) => [retryOrReload(ctx, 'Try publishing again'), waitAMinute],
    fixes: {
      someone_else: { id: 'someone_else', line: () => 'Someone else published at the same moment. Open Publish again and it will pick up their change.' },
    },
  },
  publish_disabled: {
    id: 'publish_disabled',
    found: (ctx) => ctx.disabled?.line ?? 'Publish waits until there is something to publish and the preview has finished checking.',
    more: () => 'Publish is greyed out while there are no changes yet, while the preview is still checking, and while something else is being published.',
    tries: () => [waitAMinute, { id: 'make_change', label: "I'll make a change first", icon: 'pencil', useful: true, close: true }],
  },
  upload_failed: {
    id: 'upload_failed',
    workaround: { id: 'post_now', label: 'Post it now, add the photo later', line: 'Publish the words now and add the photo later.' },
    found: () => "The picture didn't upload. Your draft is as it was.",
    reassure: notYou,
    tries: (ctx) => [retryOrReload(ctx, 'Try the upload again'), { id: 'smaller', label: "I'll try a smaller picture", icon: 'image', useful: true, close: true }],
    fixes: {
      too_big: { id: 'too_big', line: () => 'That picture is too big for Halley. A smaller copy will upload.', more: 'Phones can share a smaller copy: choose "Medium" or "Large" instead of "Actual size" when you pick the photo.' },
    },
  },
  assistant_not_answering: {
    id: 'assistant_not_answering',
    workaround: { id: 'edit_myself', label: "I'll change the words myself", line: 'Switch the preview to Edit and change the words yourself.' },
    found: (ctx) =>
      ctx.lights?.byLens.assistant?.state === 'down' ? "The assistant isn't answering right now. It isn't you." : "The assistant didn't answer that time.",
    more: () => 'The assistant runs on a service outside the church. When that service is busy it can stop part way. What you typed is kept in the chat.',
    reassure: notYou,
    tries: (ctx) => [{ id: 'resend', label: 'Send my message again', icon: 'chat', useful: true, close: true }, waitAMinute, ...(ctx.canRetry ? [retryOrReload(ctx)] : [])],
  },
  allowance_used: {
    id: 'allowance_used',
    found: (ctx) => allowanceLine(ctx.allowance) ?? 'The assistant has done its work for today. It comes back tomorrow.',
    more: () => 'Each person has a daily amount of assistant work. An admin can give more for today. You can still edit words and pictures yourself in the preview.',
    tries: () => [{ id: 'edit_myself', label: "I'll edit it myself in the preview", icon: 'pencil', useful: true, close: true }, { id: 'ask_admin', label: 'I’ll ask an admin for more', icon: 'hand', useful: true, close: true }],
  },
  save_failed: {
    id: 'save_failed',
    repairs: ['retry_save'],
    found: (ctx) => (ctx.workSaved === false ? "Your last change didn't save yet. It is still on this screen." : "A change didn't save. Halley usually tries again by itself."),
    more: () => 'Halley saves each change as you make it. If the server was away for a moment, it tries again. Keep this page open until it has.',
    reassure: notYou,
    tries: (ctx) => [retryOrReload(ctx, 'Try saving again'), waitAMinute],
  },
  signed_out: {
    id: 'signed_out',
    found: () => 'Halley signed you out. Sign in again and you will be back where you were.',
    more: () => 'Sign-ins last a while and then end. Your drafts are kept on the server; nothing is lost.',
    reassure: () => 'Your drafts are safe.',
    tries: () => [{ id: 'sign_in', label: 'Sign in again', icon: 'lock', act: 'reload', useful: true, close: true }],
  },
  cannot_sign_in: {
    id: 'cannot_sign_in',
    found: () => 'Only addresses your church has added can sign in to Halley.',
    more: () => 'If you have just been added, sign in with the same Google account as the address that was added. An admin can add your address.',
    tries: () => [{ id: 'other_account', label: "I'll try my other Google account", icon: 'lock', useful: true, close: true }, { id: 'ask_admin', label: "I'll ask an admin to add me", icon: 'hand', useful: true, next: 'send' }],
  },
  email_not_arriving: {
    id: 'email_not_arriving',
    repairs: ['resend_email'],
    found: (ctx) => (ctx.lights?.byLens.email?.state === 'down' ? "Halley hasn't been checking its email for a while." : "Halley's email looks fine. Your email may be waiting for an editor."),
    more: () => 'Emails from addresses Halley does not know wait for an editor to look at them. Emails only copied to Halley (Cc) are kept, not worked on.',
    tries: () => [{ id: 'send_to', label: "I'll send it to Halley directly, not as a copy", icon: 'mail', useful: true, close: true }, waitAMinute],
  },
  page_missing: {
    id: 'page_missing',
    found: () => 'New pages show in your draft first. They appear on the website when the draft is published.',
    more: () => 'Unlisted pages are not in the menu; they open from their address. The page switcher at the top of the preview lists every page.',
    tries: () => [{ id: 'switcher', label: "I'll look in the page switcher", icon: 'page', useful: true, close: true }, { id: 'publish', label: 'I need to publish first', icon: 'send', useful: true, close: true }],
  },
  image_wrong: {
    id: 'image_wrong',
    found: () => 'Pictures can look different in the preview while they are being prepared.',
    more: () => 'Halley makes smaller copies of pictures for phones. Until that is done the preview may show the picture cropped or blurred.',
    tries: () => [{ id: 'reload_preview', label: 'Reload the preview', icon: 'refresh', act: 'reload', useful: true, next: 'after_try' }, { id: 'replace', label: "I'll replace the picture", icon: 'image', useful: true, close: true }],
  },
  slow: {
    id: 'slow',
    found: (ctx) => (ctx.lights?.slowest ? `The slowest part right now is ${ctx.lights.slowest}.` : 'Halley is slower than usual right now.'),
    more: () => 'The first change after a draft wakes up takes longest. A weak connection makes everything slower too.',
    reassure: notYou,
    tries: () => [waitAMinute, { id: 'reload', label: 'Reload the page', icon: 'refresh', act: 'reload', useful: true, next: 'after_try' }],
  },
  draft_wont_open: {
    id: 'draft_wont_open',
    // Decision 37: the preview restart first; the whole draft only if that didn't help
    repairs: ['restart_preview', 'restart_workspace'],
    found: (ctx) => (ctx.lights?.byLens.draft?.state === 'degraded' ? 'Your draft is still starting. It usually takes under a minute.' : "Your draft didn't start this time."),
    more: () => 'Each draft has its own small workspace on the server. It sleeps when nobody uses it and wakes when you open it.',
    reassure: () => 'Your draft and its changes are safe.',
    tries: (ctx) => [retryOrReload(ctx, 'Try opening it again'), toDrafts],
  },
  server_unreachable: {
    id: 'server_unreachable',
    found: (ctx) =>
      ctx.lights?.byLens.phone?.state === 'down' ? "Your phone isn't online right now." : "Your phone is fine; Halley's server isn't answering. That isn't your fault.",
    more: (ctx) => (ctx.lights?.lastHeard ? `I last heard from Halley at ${ctx.lights.lastHeard}. I'll send this when it's back.` : "I'll keep this on your device and send it when Halley is back."),
    reassure: notYou,
    tries: () => [{ id: 'check_again', label: 'Check again', icon: 'wifi', act: 'check_again', useful: true }, waitAMinute],
  },
  connection_dropped: {
    id: 'connection_dropped',
    found: () => 'The live connection to your draft dropped. Halley joins it again by itself.',
    reassure: notYou,
    tries: () => [waitAMinute, { id: 'reload', label: 'Reload the page', icon: 'refresh', act: 'reload', useful: true, next: 'after_try' }],
  },
  undo_confusion: {
    id: 'undo_confusion',
    found: () => 'Undo takes back your last change in this draft, one at a time.',
    more: () => "Undo works on the draft, not on the live website. To take back something that's already live, publish the change that puts it back.",
    tries: () => [{ id: 'undo_again', label: "I'll undo once more", icon: 'refresh', useful: true, close: true }, { id: 'ask', label: "I'll ask the assistant to put it back", icon: 'chat', useful: true, close: true }],
  },
  cant_edit_text: {
    id: 'cant_edit_text',
    found: (ctx) => ctx.disabled?.line ?? 'Some words come from somewhere else, like a list or another page, so they change there.',
    more: () => 'Switch the preview to Edit, then tap the words. If Halley says they come from somewhere else, ask the assistant to change them.',
    tries: () => [{ id: 'ask_assistant', label: "I'll ask the assistant to change it", icon: 'chat', useful: true, close: true }, { id: 'edit_mode', label: "I'll switch to Edit and try again", icon: 'pencil', useful: true, close: true }],
  },
  new_page_failed: {
    id: 'new_page_failed',
    found: () => "The new page didn't finish. Nothing else in your draft changed.",
    reassure: notYou,
    tries: (ctx) => [retryOrReload(ctx, 'Try making the page again'), waitAMinute],
  },
  site_checks_failed: {
    id: 'site_checks_failed',
    found: () => 'The site checks found something to fix. Halley can fix it, or you can hold it.',
    more: () => 'The checks look for broken links and pages that would not build. Your live website is not affected.',
    tries: () => [{ id: 'fix_now', label: "I'll let Halley fix it", icon: 'check', useful: true, close: true }, waitAMinute],
  },
  app_crashed: {
    id: 'app_crashed',
    repairs: ['clear_cache'],
    // When Halley never opened (the help bundle), say that: not "stopped on this screen" (fix round 1)
    found: (ctx) => (ctx.screen ? 'Halley stopped on this screen. It is Halley, not you.' : "Halley didn't open on this phone. It is Halley, not you."),
    more: () => 'Reloading starts this screen again. Halley keeps your drafts on the server, so they are where you left them.',
    reassure: notYou,
    tries: (ctx) => [retryOrReload(ctx), toDrafts],
  },
  control_not_working: {
    id: 'control_not_working',
    found: (ctx) => ctx.disabled?.line ?? "That button didn't do what it should. I've noted which one.",
    reassure: notYou,
    tries: (ctx) => [{ id: 'reload', label: 'Reload the page', icon: 'refresh', act: 'reload', useful: true, next: 'after_try' }, ...(ctx.screen === 'editor' ? [toDrafts] : [])],
  },
  idea: {
    id: 'idea',
    found: (ctx) => `Thanks. Ideas go to ${ctx.developer} as they are.`,
    tries: () => [],
  },
  general: {
    id: 'general',
    found: () => "I couldn't tell what happened from here. I'll send what I saw.",
    tries: () => [{ id: 'reload', label: 'Reload the page', icon: 'refresh', act: 'reload', useful: true, next: 'after_try' }],
  },
};

export function situationTitle(id: HelpSituationId): string {
  return HELP_SITUATIONS[id].title;
}
