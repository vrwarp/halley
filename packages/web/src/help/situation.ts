/**
 * What a case is about, from the failure the recorder froze: what failed (an HTTP status, an error
 * name or the trigger kind), where (the route template) and in which step (Halley's action in
 * progress). It gives the case its title in My help and on the board.
 */
import { HELP_SITUATIONS, type FrozenCase, type HelpMoment, type HelpSituationId } from '@halley/shared';

const has = (v: string | undefined, re: RegExp) => v !== undefined && re.test(v);

/** In order: the first rule that matches wins. */
const RULES: Array<[HelpSituationId, (t: FrozenCase['trigger'], code: string) => boolean]> = [
  ['signed_out', (_t, code) => code === '401'],
  ['server_unreachable', (t) => t.kind === 'network_error' && typeof navigator !== 'undefined' && navigator.onLine === false],
  ['server_unreachable', (t, code) => t.route === '/api/auth/me' && ['502', '503', '504'].includes(code)],
  ['allowance_used', (t, code) => code === '429' && (has(t.action, /^assistant\./) || has(t.route, /\/llm\//))],
  ['publish_failed', (t) => has(t.action, /^publish\./) || has(t.route, /\/publish$|\/retry-deploy$/)],
  ['upload_failed', (t) => has(t.action, /^image\.upload/) || has(t.route, /\/uploads$/)],
  ['new_page_failed', (t) => has(t.action, /^page\.create/)],
  ['save_failed', (t) => has(t.action, /^(draft\.sync|change\.|draft\.rename)/) || has(t.route, /\/sync$|\/undo$/)],
  ['preview_not_loading', (t) => has(t.action, /^preview\./) || has(t.route, /^\/p\/|\/restart$/)],
  ['assistant_not_answering', (t) => has(t.action, /^assistant\./)],
  ['site_checks_failed', (t) => has(t.action, /^(checks\.|site\.verify)/)],
  ['draft_wont_open', (t) => has(t.action, /^draft\.(wake|create|duplicate)/) || has(t.route, /^\/api\/sessions\/:x(\/wake)?$/)],
  ['slow', (t) => t.kind === 'request_hanging'],
  ['app_crashed', (t) => t.kind === 'error_boundary' || t.kind === 'window_error' || t.kind === 'unhandled_rejection'],
  ['server_unreachable', (t) => t.kind === 'network_error'],
];

/** The situation a frozen failure shows (`general` when no rule knows it, or nothing failed). */
export function situationOf(frozen: Pick<FrozenCase, 'trigger'> | null): HelpSituationId {
  if (!frozen || frozen.trigger.kind === 'manual') return 'general';
  const t = frozen.trigger;
  const code = t.status !== undefined ? String(t.status) : (t.name ?? t.kind);
  return RULES.find(([, when]) => when(t, code))?.[0] ?? 'general';
}

/**
 * The kind of moment for a case: the situation's own. Someone who opens Help with nothing failed on
 * screen is reporting a problem too, so it is never assumed to be "stuck" (the server's logs may
 * still hold the failure).
 */
export function momentOf(situation: HelpSituationId): HelpMoment {
  return HELP_SITUATIONS[situation].moment;
}

/** The failure as codes for the agent: `502 /api/sessions/:x/publish publish.start`. */
export function failureCodes(frozen: Pick<FrozenCase, 'trigger'> | null): string | null {
  if (!frozen || frozen.trigger.kind === 'manual') return null;
  const t = frozen.trigger;
  return [t.status !== undefined ? String(t.status) : (t.name ?? t.kind), t.route, t.action].filter(Boolean).join(' ').slice(0, 300);
}
