/**
 * The app's screens as URLs (all on `/`, so the static server and Service Worker need no routes):
 *   /                          dashboard (drafts tab)
 *   /?tab=history              dashboard, published-history tab
 *   /?view=admin               admin   (/?view=optimize: admin focused on the optimizer)
 *   /?session=ID[&page=/about] editor, with the preview page
 */
export type DashboardTab = 'drafts' | 'chats' | 'history';

export interface AppRoute {
  screen: 'dashboard' | 'admin' | 'editor';
  sessionId: string | null;
  /** Preview route in the editor (always starts with `/`). */
  page: string;
  tab: DashboardTab;
  focusOptimize: boolean;
}

export function parseAppRoute(href: string): AppRoute {
  const params = new URL(href, 'http://halley.invalid').searchParams;
  const sessionId = params.get('session') || null;
  const view = params.get('view');
  const rawPage = params.get('page') || '/';
  const page = rawPage.startsWith('/') ? rawPage : `/${rawPage}`;
  const rawTab = params.get('tab');
  const tab: DashboardTab = rawTab === 'history' ? 'history' : rawTab === 'chats' ? 'chats' : 'drafts';
  return {
    screen: sessionId ? 'editor' : view === 'admin' || view === 'optimize' ? 'admin' : 'dashboard',
    sessionId,
    page,
    tab,
    focusOptimize: view === 'optimize',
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
  const base = `/?session=${encodeURIComponent(sessionId)}`;
  return page && page !== '/' ? `${base}&page=${enc(page)}` : base;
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
