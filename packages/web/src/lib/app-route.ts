/**
 * The app's screens as URLs (all on the app's base address, so the static server and Service
 * Worker need no routes):
 *   /                          dashboard (drafts tab)
 *   /?tab=history              dashboard, published-history tab
 *   /?view=admin               admin   (/?view=optimize: admin focused on the optimizer)
 *   /?session=ID[&page=/about] editor, with the preview page
 *
 * The base address is `/` for the normal bundle and `/next/` for the improved one (Vite's `base`,
 * set from HALLEY_WEB_BASE at build time). Only these app addresses follow it: `/api/…`, `/ws/…`,
 * `/p/…` and the Service Worker stay at the root of the origin for both bundles.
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

/** Base address of the improved bundle (the same value as `IMPROVED_WEB_BASE` in @halley/shared). */
export const IMPROVED_APP_BASE = '/next/';

/** A base address always starts and ends with `/`. */
export function normalizeAppBase(base: string | undefined): string {
  const trimmed = (base ?? '/').trim().replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}/` : '/';
}

/** The base address this bundle was built for. */
export const APP_BASE = normalizeAppBase(import.meta.env.BASE_URL);

export type AppSide = 'normal' | 'improved';

/** The side a bundle with this base address shows drafts of. */
export function sideOfAppBase(base: string = APP_BASE): AppSide {
  return normalizeAppBase(base) === IMPROVED_APP_BASE ? 'improved' : 'normal';
}

export function appBaseOfSide(side: AppSide): string {
  return side === 'improved' ? IMPROVED_APP_BASE : '/';
}

export interface AppUrls {
  dashboardUrl: (tab?: DashboardTab) => string;
  adminUrl: (focusOptimize?: boolean) => string;
  editorUrl: (sessionId: string, page?: string) => string;
}

/** The app's addresses under one base address (`/` or `/next/`). */
export function createAppUrls(rawBase: string): AppUrls {
  const base = normalizeAppBase(rawBase);
  return {
    dashboardUrl(tab = 'drafts') {
      if (tab === 'history') return `${base}?tab=history`;
      if (tab === 'chats') return `${base}?tab=chats`;
      return base;
    },
    adminUrl(focusOptimize = false) {
      return focusOptimize ? `${base}?view=optimize` : `${base}?view=admin`;
    },
    editorUrl(sessionId, page = '/') {
      const url = `${base}?session=${encodeURIComponent(sessionId)}`;
      return page && page !== '/' ? `${url}&page=${enc(page)}` : url;
    },
  };
}

const own = createAppUrls(APP_BASE);

export function dashboardUrl(tab: DashboardTab = 'drafts'): string {
  return own.dashboardUrl(tab);
}

export function adminUrl(focusOptimize = false): string {
  return own.adminUrl(focusOptimize);
}

export function editorUrl(sessionId: string, page = '/'): string {
  return own.editorUrl(sessionId, page);
}

/**
 * Where a draft that lives on the other side must be opened: the side belongs to the draft, and
 * each side has its own bundle, so going there is a full page load, not an in-app navigation.
 * Null when the draft belongs to the bundle that is running (`draftSide` absent means `normal`).
 */
export function otherSideEditorUrl(
  sessionId: string,
  draftSide: AppSide | undefined,
  base: string = APP_BASE,
): string | null {
  const side = draftSide ?? 'normal';
  if (side === sideOfAppBase(base)) return null;
  return createAppUrls(appBaseOfSide(side)).editorUrl(sessionId);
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
