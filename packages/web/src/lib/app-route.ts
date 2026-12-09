/**
 * The app's screens as URLs (all on the app's base address, so the static server and Service
 * Worker need no routes):
 *   /                          dashboard (drafts tab)
 *   /?tab=history              dashboard, published-history tab
 *   /?view=admin               admin   (/?view=optimize: admin focused on the optimizer)
 *   /?session=ID[&page=/about] editor, with the preview page
 *   /?view=reports[&report=ID] reports of problems and ideas (the list, or one report)
 *   /?view=changes             "What changed" on the improved version
 *   /?view=improvements[&section=NAME]  improvements for editors and admins
 *   /?improvementAnswer=TOKEN  answering a question from the emailed link (works signed-out)
 *
 * The base address is `/` for the normal bundle and `/next/` for the improved one (Vite's `base`,
 * set from HALLEY_WEB_BASE at build time). Only these app addresses follow it: `/api/…`, `/ws/…`,
 * `/p/…` and the Service Worker stay at the root of the origin for both bundles.
 */
export type DashboardTab = 'drafts' | 'chats' | 'history';

export const IMPROVEMENTS_SECTIONS = ['overview', 'reports', 'changes', 'review', 'spend', 'log', 'settings', 'version'] as const;
export type ImprovementsSection = (typeof IMPROVEMENTS_SECTIONS)[number];

export interface AppRoute {
  /** `reports`, `changes` and `improvements` only exist when self-improvement is on. */
  screen: 'dashboard' | 'admin' | 'editor' | 'reports' | 'changes' | 'improvements';
  sessionId: string | null;
  /** Preview route in the editor (always starts with `/`). */
  page: string;
  tab: DashboardTab;
  focusOptimize: boolean;
  /** `/?view=reports&report=ID`: the report that is open. */
  reportId: string | null;
  /** `/?view=improvements&section=NAME`. */
  section: ImprovementsSection | null;
  /** `/?improvementAnswer=TOKEN`: the token of an emailed question. */
  answerToken: string | null;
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
        : view === 'reports' || view === 'changes' || view === 'improvements'
          ? view
          : 'dashboard',
    sessionId,
    page,
    tab,
    focusOptimize: view === 'optimize',
    reportId: view === 'reports' ? params.get('report') || null : null,
    section: view === 'improvements' ? section : null,
    answerToken: params.get('improvementAnswer') || null,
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
  reportsUrl: (reportId?: string) => string;
  changesUrl: () => string;
  improvementsUrl: (section?: ImprovementsSection) => string;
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
    reportsUrl(reportId) {
      return reportId ? `${base}?view=reports&report=${encodeURIComponent(reportId)}` : `${base}?view=reports`;
    },
    changesUrl() {
      return `${base}?view=changes`;
    },
    improvementsUrl(section) {
      return section && section !== 'overview' ? `${base}?view=improvements&section=${section}` : `${base}?view=improvements`;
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

export function reportsUrl(reportId?: string): string {
  return own.reportsUrl(reportId);
}

export function changesUrl(): string {
  return own.changesUrl();
}

export function improvementsUrl(section?: ImprovementsSection): string {
  return own.improvementsUrl(section);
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
