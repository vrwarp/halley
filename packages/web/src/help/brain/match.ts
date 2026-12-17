/**
 * Fingerprints-lite: what failed (an error code or HTTP status), where (the route template) and in
 * which step (Halley's action in progress), read from a frozen case, matched to a situation of the
 * scripted brain. A match is "known" when Help can say what happened without asking (the short
 * path), and may carry a known fix.
 */
import type { FrozenCase, HelpSituationId } from '@halley/shared';

export interface FingerprintLite {
  /** HTTP status as text (`502`), or the error name / trigger kind (`TypeError`, `network_error`). */
  code: string;
  route: string | null;
  step: string | null;
}

export interface SituationMatch {
  situation: HelpSituationId;
  known: boolean;
  fix: string | null;
}

export function fingerprintOf(fc: Pick<FrozenCase, 'trigger'>): FingerprintLite {
  const t = fc.trigger;
  return {
    code: t.status !== undefined ? String(t.status) : (t.name ?? t.kind),
    route: t.route ?? null,
    step: t.action ?? null,
  };
}

interface Rule {
  situation: HelpSituationId;
  when: (fp: FingerprintLite, kind: FrozenCase['trigger']['kind']) => boolean;
  fix?: (fp: FingerprintLite) => string | null;
  known?: boolean;
}

const has = (v: string | null, re: RegExp) => v !== null && re.test(v);

/** In order: the first rule that matches wins. */
const RULES: Rule[] = [
  { situation: 'signed_out', when: (fp) => fp.code === '401' },
  { situation: 'server_unreachable', when: (fp, kind) => kind === 'network_error' && typeof navigator !== 'undefined' && navigator.onLine === false },
  // The app's first call (who am I?) answered by something that isn't Halley: the server is away
  { situation: 'server_unreachable', when: (fp) => fp.route === '/api/auth/me' && ['502', '503', '504'].includes(fp.code) },
  { situation: 'allowance_used', when: (fp) => fp.code === '429' && (has(fp.step, /^assistant\./) || has(fp.route, /\/llm\//)) },
  {
    situation: 'publish_failed',
    when: (fp) => has(fp.step, /^publish\./) || has(fp.route, /\/publish$|\/retry-deploy$/),
    fix: (fp) => (fp.code === '409' ? 'someone_else' : null),
  },
  { situation: 'upload_failed', when: (fp) => has(fp.step, /^image\.upload/) || has(fp.route, /\/uploads$/), fix: (fp) => (fp.code === '413' ? 'too_big' : null) },
  { situation: 'new_page_failed', when: (fp) => has(fp.step, /^page\.create/) },
  { situation: 'save_failed', when: (fp) => has(fp.step, /^(draft\.sync|change\.|draft\.rename)/) || has(fp.route, /\/sync$|\/undo$/) },
  { situation: 'preview_not_loading', when: (fp) => has(fp.step, /^preview\./) || has(fp.route, /^\/p\/|\/restart$/) },
  { situation: 'assistant_not_answering', when: (fp) => has(fp.step, /^assistant\./) },
  { situation: 'site_checks_failed', when: (fp) => has(fp.step, /^(checks\.|site\.verify)/) },
  { situation: 'draft_wont_open', when: (fp) => has(fp.step, /^draft\.(wake|create|duplicate)/) || has(fp.route, /^\/api\/sessions\/:x(\/wake)?$/) },
  { situation: 'slow', when: (_fp, kind) => kind === 'request_hanging' },
  { situation: 'app_crashed', when: (_fp, kind) => kind === 'error_boundary' || kind === 'window_error' || kind === 'unhandled_rejection' },
  { situation: 'server_unreachable', when: (_fp, kind) => kind === 'network_error' },
];

/** The situation a frozen case shows, or null when none of the rules knows it. */
export function matchFrozenCase(fc: Pick<FrozenCase, 'trigger'> | null): SituationMatch | null {
  if (!fc) return null;
  const fp = fingerprintOf(fc);
  for (const r of RULES) {
    if (r.when(fp, fc.trigger.kind)) return { situation: r.situation, known: r.known ?? true, fix: r.fix?.(fp) ?? null };
  }
  if (fc.trigger.kind === 'manual') return null;
  return { situation: 'general', known: false, fix: null };
}
