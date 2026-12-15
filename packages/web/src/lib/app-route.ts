/**
 * The app's screens as URLs (all on the app's base address, so the static server and Service
 * Worker need no routes):
 *   /                          dashboard (drafts tab)
 *   /?tab=history              dashboard, published-history tab
 *   /?view=admin               admin   (/?view=optimize: admin focused on the optimizer)
 *   /?session=ID[&page=/about] editor, with the preview page
 *   /?view=reports[&report=ID] reports of problems and ideas (the list, or one report)
 *   /?view=improvements[&section=NAME]  reports and the activity log for editors and admins
 */
export type DashboardTab = 'drafts' | 'chats' | 'history';

export const IMPROVEMENTS_SECTIONS = ['reports', 'log'] as const;
export type ImprovementsSection = (typeof IMPROVEMENTS_SECTIONS)[number];

export interface AppRoute {
  /** `reports` and `improvements` only exist when reporting is on. */
  screen: 'dashboard' | 'admin' | 'editor' | 'reports' | 'improvements';
  sessionId: string | null;
  /** Preview route in the editor (always starts with `/`). */
  page: string;
  tab: DashboardTab;
  focusOptimize: boolean;
  /** `/?view=reports&report=ID`: the report that is open. */
  reportId: string | null;
  /** `/?view=improvements&section=NAME`. */
  section: ImprovementsSection | null;
}

export function parseAppRoute(href: string): AppRoute {
  const params = new URL(href, 'http://halley.invalid').searchParams;
  const sessionId = params.get('session') || null;
  const view = params.get('view');
  const rawPage = params.get('page') || '/';
  const page = rawPage.startsWith('/') ? rawPage : `/${rawPage}`;
  const rawTab = params.get('tab');
  const tab: DashboardTab = rawTab === 'history' ? 'history' : rawTab === 'chats' ? 'chats' : 'drafts';
  const rawSection = params.get('section');
  const section = (IMPROVEMENTS_SECTIONS as readonly string[]).includes(rawSection ?? '') ? (rawSection as ImprovementsSection) : null;
  return {
    screen: sessionId
      ? 'editor'
      : view === 'admin' || view === 'optimize'
        ? 'admin'
        : view === 'reports' || view === 'improvements'
          ? view
          : 'dashboard',
    sessionId,
    page,
    tab,
    focusOptimize: view === 'optimize',
    reportId: view === 'reports' ? params.get('report') || null : null,
    section: view === 'improvements' ? section : null,
  };
}

const enc = (v: string) => encodeURIComponent(v).replace(/%2F/gi, '/');

export function dashboardUrl(tab: DashboardTab = 'drafts'): string {
  if (tab === 'history') return '/?tab=history';
  if (tab === 'chats') return '/?tab=chats';
  return '/';
}

export function adminUrl(focusOptimize = false): string {
  return focusOptimize ? '/?view=optimize' : '/?view=admin';
}

export function editorUrl(sessionId: string, page = '/'): string {
  const url = `/?session=${encodeURIComponent(sessionId)}`;
  return page && page !== '/' ? `${url}&page=${enc(page)}` : url;
}

export function reportsUrl(reportId?: string): string {
  return reportId ? `/?view=reports&report=${encodeURIComponent(reportId)}` : '/?view=reports';
}

export function improvementsUrl(section?: ImprovementsSection): string {
  return section && section !== 'reports' ? `/?view=improvements&section=${section}` : '/?view=improvements';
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
 * session id, page path or report id (`/?session=:x&page=:x`, `/?tab=history`).
 */
export function appRouteTemplate(route: AppRoute): string {
  switch (route.screen) {
    case 'editor':
      return route.page && route.page !== '/' ? '/?session=:x&page=:x' : '/?session=:x';
    case 'admin':
      return route.focusOptimize ? '/?view=optimize' : '/?view=admin';
    case 'reports':
      return route.reportId ? '/?view=reports&report=:x' : '/?view=reports';
    case 'improvements':
      return route.section ? `/?view=improvements&section=${route.section}` : '/?view=improvements';
    default:
      return route.tab === 'drafts' ? '/' : `/?tab=${route.tab}`;
  }
}
