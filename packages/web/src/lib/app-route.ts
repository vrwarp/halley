/**
 * The app's screens as URLs (all on the app's base address, so the static server and Service
 * Worker need no routes):
 *   /                          dashboard (drafts tab)
 *   /?tab=history              dashboard, published-history tab
 *   /?view=admin[&section=NAME] admin, one tab of it (/?view=optimize: the site readiness advisor)
 *   /?view=admin&section=email[&part=NAME] the email tab, one part of it (`EmailPart`)
 *   /?session=ID[&page=/about] editor, with the preview page
 *   /?view=help[&case=ID]      My help: the person's help cases (the list, or one case)
 *   /?view=help-admin          everyone's help cases, for editors and admins
 */
export type DashboardTab = 'drafts' | 'chats' | 'history';

export const ADMIN_SECTIONS = ['overview', 'people', 'budget', 'sessions', 'email', 'help', 'site'] as const;
export type AdminSection = (typeof ADMIN_SECTIONS)[number];

const EMAIL_PARTS = ['mail', 'settings', 'connection', 'setup', 'renew'] as const;
export type EmailPart = (typeof EMAIL_PARTS)[number];

export interface AppRoute {
  screen: 'dashboard' | 'admin' | 'editor' | 'help' | 'help-admin';
  sessionId: string | null;
  /** Preview route in the editor (always starts with `/`). */
  page: string;
  tab: DashboardTab;
  focusOptimize: boolean;
  /** `/?view=admin&section=NAME`: the open tab of admin (`/?view=optimize` is `site`). */
  adminSection: AdminSection;
  /** The part of admin's email tab; null opens the one that fits (the mail, or the setup). */
  emailPart: EmailPart | null;
  /** `/?view=help&case=ID`: the help case that is open. */
  caseId: string | null;
}

export function parseAppRoute(href: string): AppRoute {
  const params = new URL(href, 'http://halley.invalid').searchParams;
  const sessionId = params.get('session') || null;
  const view = params.get('view');
  const rawPage = params.get('page') || '/';
  const page = rawPage.startsWith('/') ? rawPage : `/${rawPage}`;
  const rawTab = params.get('tab');
  // `tab=email` is the address in review emails sent before admin had sections
  const rawSection = params.get('section') ?? params.get('tab') ?? '';
  const tab: DashboardTab = rawTab === 'history' ? 'history' : rawTab === 'chats' ? 'chats' : 'drafts';
  return {
    screen: sessionId
      ? 'editor'
      : view === 'admin' || view === 'optimize'
        ? 'admin'
        : view === 'help' || view === 'help-admin'
          ? view
          : 'dashboard',
    sessionId,
    page,
    tab,
    focusOptimize: view === 'optimize',
    adminSection:
      view === 'optimize'
        ? 'site'
        : view === 'admin' && (ADMIN_SECTIONS as readonly string[]).includes(rawSection)
          ? (rawSection as AdminSection)
          : 'overview',
    emailPart: EMAIL_PARTS.find((p) => p === params.get('part')) ?? null,
    caseId: view === 'help' ? params.get('case') || null : null,
  };
}

const enc = (v: string) => encodeURIComponent(v).replace(/%2F/gi, '/');

export function dashboardUrl(tab: DashboardTab = 'drafts'): string {
  if (tab === 'history') return '/?tab=history';
  if (tab === 'chats') return '/?tab=chats';
  return '/';
}

export function adminUrl(focusOptimize = false, section?: AdminSection, emailPart?: EmailPart | null): string {
  if (focusOptimize) return '/?view=optimize';
  if (section === 'email' && emailPart) return `/?view=admin&section=email&part=${emailPart}`;
  return section && section !== 'overview' ? `/?view=admin&section=${section}` : '/?view=admin';
}

export function editorUrl(sessionId: string, page = '/'): string {
  const url = `/?session=${encodeURIComponent(sessionId)}`;
  return page && page !== '/' ? `${url}&page=${enc(page)}` : url;
}

export function myHelpUrl(caseId?: string): string {
  return caseId ? `/?view=help&case=${encodeURIComponent(caseId)}` : '/?view=help';
}

export function helpAdminUrl(): string {
  return '/?view=help-admin';
}

/** Whether an app URL asks for the publish window (`&publish=1`, the button in Halley's "Ready" emails). */
export function wantsPublish(href: string): boolean {
  return new URL(href, 'http://halley.invalid').searchParams.get('publish') === '1';
}

/** Whether that link opens the publish window here: only for someone who can publish a draft that is not live yet. */
export function canOpenPublishFromLink(s: { status: string; canPublish?: boolean }): boolean {
  return s.canPublish === true && s.status !== 'published' && s.status !== 'merged';
}

/** `/about/` and `/about` are the same preview page. */
export function samePreviewPage(a: string, b: string): boolean {
  const norm = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p) || '/';
  return norm(a) === norm(b);
}

/** Path + query to come back to after signing in, without one-shot auth notice params. */
export function signInReturnTo(href: string): string {
  const u = new URL(href, 'http://halley.invalid');
  u.searchParams.delete('authError');
  u.searchParams.delete('email');
  // Keep `page=/about` readable (URLSearchParams would re-encode the slashes).
  return `${u.pathname}${u.search.replace(/%2F/gi, '/')}`;
}

/**
 * The route as a template for Halley Help's flight recorder: which screen and tab, never a
 * session id, page path or case id (`/?session=:x&page=:x`, `/?tab=history`).
 */
export function appRouteTemplate(route: AppRoute): string {
  switch (route.screen) {
    case 'editor':
      return route.page && route.page !== '/' ? '/?session=:x&page=:x' : '/?session=:x';
    case 'admin':
      return adminUrl(route.focusOptimize, route.adminSection, route.emailPart);
    case 'help':
      return route.caseId ? '/?view=help&case=:x' : '/?view=help';
    case 'help-admin':
      return '/?view=help-admin';
    default:
      return route.tab === 'drafts' ? '/' : `/?tab=${route.tab}`;
  }
}
