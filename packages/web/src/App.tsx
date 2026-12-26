import type { EditorSessionDto, SpendStatusDto } from '@halley/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { api, type AuthMeResponse } from './api.js';
import { LoadErrorScreen } from './components/ErrorBoundary.js';
import { PwaUpdateToast } from './components/PwaUpdateToast.js';
import { getAppHistory, useAppHref } from './lib/app-history.js';
import { useHelp, useHelpPlace } from './help/HelpProvider.js';
import { HelpAdminPage, HelpCasePage, MyHelpPage } from './help/pages/HelpPages.js';
import { adminUrl, appRouteTemplate, dashboardUrl, editorUrl, helpAdminUrl, myHelpUrl, parseAppRoute } from './lib/app-route.js';
import { getRecorder } from './help/instance.js';
import { recordScreen } from './help/instrument.js';
import { backoffDelayMs, errorMessage, reportIgnored } from './lib/retry.js';
import { AdminPage } from './pages/AdminPage.js';
import { DashboardPage } from './pages/DashboardPage.js';
import { EditorPage } from './pages/EditorPage.js';
import { SignInPage } from './pages/SignInPage.js';

export function App() {
  const [auth, setAuth] = useState<AuthMeResponse | null>(null);
  const [sessions, setSessions] = useState<EditorSessionDto[]>([]);
  const [spend, setSpend] = useState<SpendStatusDto>({
    spentTodayUsd: 0,
    dailyCapUsd: 10,
    extraGrantedUsd: 0,
    capped: false,
  });
  // Screens live in the URL so Back/Forward, reload and the Android back gesture work (see app-history).
  const href = useAppHref();
  const route = parseAppRoute(href);
  const activeSessionId = route.sessionId;
  const [openPublishOnLoad, setOpenPublishOnLoad] = useState(false);
  const [openEmailReviewOnLoad, setOpenEmailReviewOnLoad] = useState(false);
  const [copiedFromOnLoad, setCopiedFromOnLoad] = useState<{ id: string; title: string } | null>(
    null,
  );

  const isDashboardHref = (h: string) => parseAppRoute(h).screen === 'dashboard';
  const goToDashboard = () => getAppHistory().up(dashboardUrl(), isDashboardHref);

  const openSession = (
    id: string,
    opts?: {
      openPublish?: boolean;
      openEmailReview?: boolean;
      copiedFrom?: { id: string; title: string };
    },
  ) => {
    setOpenPublishOnLoad(Boolean(opts?.openPublish));
    setOpenEmailReviewOnLoad(Boolean(opts?.openEmailReview));
    setCopiedFromOnLoad(opts?.copiedFrom ?? null);
    getAppHistory().navigate(editorUrl(id), { fromRoot: route.screen === 'dashboard' });
    void api
      .listSessions()
      .then((list) => {
        setSessions(list.sessions);
        setSpend(list.spend);
      })
      .catch((err) => reportIgnored(err, 'background session list refresh failed; next refresh retries'));
  };

  // One-shot sign-in notices: read once, then drop them from the URL (and from history).
  const [authNotice] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return { authError: params.get('authError'), deniedEmail: params.get('email') };
  });
  const { authError, deniedEmail } = authNotice;
  useEffect(() => {
    const u = new URL(window.location.href);
    if (!u.searchParams.has('authError') && !u.searchParams.has('email')) return;
    u.searchParams.delete('authError');
    u.searchParams.delete('email');
    getAppHistory().navigate(`${u.pathname}${u.search}${u.hash}`, { replace: true });
  }, []);

  const [loadError, setLoadError] = useState<{ message: string; retryInMs: number | null } | null>(
    null,
  );
  // A failed sign-out is not a load failure: it has its own bar, whose button signs out again
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const refreshGenRef = useRef(0);
  const retryAttemptRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Never rejects: failures surface as `loadError` (full-screen before the first successful
   * load, a banner afterwards) and schedule an automatic retry with exponential backoff.
   * A generation counter drops responses from superseded calls.
   */
  const refresh = async (opts?: { manual?: boolean }): Promise<void> => {
    const gen = ++refreshGenRef.current;
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (opts?.manual) retryAttemptRef.current = 0;
    try {
      const me = await api.me();
      if (gen !== refreshGenRef.current) return;
      setAuth(me);
      if (me.authenticated) {
        if (me.spend) setSpend(me.spend);
        const list = await api.listSessions();
        if (gen !== refreshGenRef.current) return;
        setSessions(list.sessions);
        setSpend(list.spend);
      }
      retryAttemptRef.current = 0;
      setLoadError(null);
    } catch (err) {
      if (gen !== refreshGenRef.current) return;
      const delay = backoffDelayMs(retryAttemptRef.current++);
      console.warn(`[halley] refresh failed, retrying in ${delay}ms`, err);
      setLoadError({ message: errorMessage(err, 'Could not reach Halley'), retryInMs: delay });
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        void refresh();
      }, delay);
    }
  };

  const signOut = async (): Promise<void> => {
    setSigningOut(true);
    try {
      await api.logout();
    } catch (err) {
      console.warn('[halley] sign out failed', err);
      setSignOutError(`Sign out failed: ${errorMessage(err)}`);
      return;
    } finally {
      setSigningOut(false);
    }
    setSignOutError(null);
    getAppHistory().navigate(dashboardUrl(), { replace: true });
    await refresh();
  };

  // Halley Help's flight recorder: which screen, as a template (no ids, no page names)
  const screenTemplate = appRouteTemplate(route);
  useEffect(() => {
    recordScreen(route.screen, screenTemplate);
  }, [route.screen, screenTemplate]);

  // Halley Help: where the person is, and how Help moves them (My help, the drafts, a draft)
  const signedIn = Boolean(auth?.authenticated && auth.user);
  useHelpPlace({
    screen: auth && !signedIn ? 'sign-in' : route.screen,
    route: screenTemplate,
    sessionId: activeSessionId,
    signedIn,
  });
  // Signed out some other way (the sign-in screen is showing): nothing left to try again
  useEffect(() => {
    if (!signedIn) setSignOutError(null);
  }, [signedIn]);
  const help = useHelp();
  useEffect(() => {
    help.setNavigator({ openMyHelp: () => getAppHistory().navigate(myHelpUrl(), { fromRoot: true }) });
    return () => help.setNavigator(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [help.setNavigator]);

  const prevScreenRef = useRef(route.screen);
  useEffect(() => {
    const prev = prevScreenRef.current;
    prevScreenRef.current = route.screen;
    if (prev !== 'dashboard' && route.screen === 'dashboard') void refresh();
  }, [route.screen]);

  useEffect(() => {
    void refresh();
    return () => {
      refreshGenRef.current++;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  // The red bars at the top sit in one column (see `errorBars`), so two at once never overlap
  const barClass =
    'pointer-events-auto flex w-fit max-w-full items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 shadow';

  const loadErrorBanner =
    loadError && auth ? (
      <div role="alert" className={barClass}>
        {/* Plain words; the technical message stays in the tooltip (fix round 1: no "HTTP 502" up front) */}
        <span className="min-w-0 break-words" title={loadError.message} data-testid="load-error-bar-line">
          Something didn't load. Halley will try again by itself.
        </span>
        <button
          type="button"
          onClick={() => void refresh({ manual: true })}
          className="shrink-0 rounded-md bg-red-700 px-2 py-0.5 font-semibold text-white hover:bg-red-800"
        >
          Try again
        </button>
        <button
          type="button"
          data-help-id="load-error-bar.get-help"
          onClick={() => {
            const frozen = getRecorder().latestFrozenCase(5 * 60_000);
            help.open({ source: 'error_card', code: frozen?.code ?? null, frozen });
          }}
          className="shrink-0 rounded-md border border-red-300 bg-white px-2 py-0.5 font-semibold text-red-800 hover:bg-red-100"
        >
          Get help
        </button>
        <button
          type="button"
          aria-label="Close"
          onClick={() => setLoadError(null)}
          className="shrink-0 px-1 text-red-700 hover:text-red-950"
        >
          ×
        </button>
      </div>
    ) : null;

  const signOutErrorBanner =
    signOutError && signedIn ? (
      <div role="alert" className={barClass}>
        {/* Plain words; the technical message stays in the tooltip, as on the bar above */}
        <span className="min-w-0 break-words" title={signOutError} data-testid="sign-out-error-bar-line">
          Signing out didn't work.
        </span>
        <button
          type="button"
          disabled={signingOut}
          onClick={() => void signOut()}
          className="shrink-0 rounded-md bg-red-700 px-2 py-0.5 font-semibold text-white hover:bg-red-800 disabled:opacity-50"
        >
          Try again
        </button>
        <button
          type="button"
          aria-label="Close"
          onClick={() => setSignOutError(null)}
          className="shrink-0 px-1 text-red-700 hover:text-red-950"
        >
          ×
        </button>
      </div>
    ) : null;

  const errorBars =
    loadErrorBanner || signOutErrorBanner ? (
      <div className="pointer-events-none fixed inset-x-4 top-2 z-[100] flex flex-col items-center gap-2">
        {loadErrorBanner}
        {signOutErrorBanner}
      </div>
    ) : null;

  let view: ReactNode;

  if (!auth && loadError) {
    view = (
      <LoadErrorScreen
        message="Halley didn't load."
        details={loadError.message}
        retryInMs={loadError.retryInMs}
        onRetry={() => void refresh({ manual: true })}
      />
    );
  } else if (!auth) {
    view = (
      <div className="flex h-dvh items-center justify-center bg-[#FAF9F7] text-sm text-stone-500">
        Loading Halley…
      </div>
    );
  } else if (!auth.authenticated || !auth.user) {
    view = (
      <SignInPage
        repo={auth.repo}
        googleEnabled={Boolean(auth.googleEnabled)}
        devLoginEnabled={Boolean(auth.devLoginEnabled)}
        authError={authError}
        deniedEmail={deniedEmail}
        onLoggedIn={() => void refresh()}
      />
    );
  } else if (route.screen === 'admin' && auth.user.isAdmin) {
    view = (
      <AdminPage
        section={route.adminSection}
        // Changing tabs replaces the address instead of piling up Back steps
        onSection={(section) => getAppHistory().navigate(adminUrl(section), { replace: true })}
        emailPart={route.emailPart}
        onEmailPart={(part) => getAppHistory().navigate(adminUrl('email', part), { replace: true })}
        user={auth.user}
        onOpenHelpCase={(id) => getAppHistory().navigate(myHelpUrl(id), { fromRoot: true })}
        onBack={goToDashboard}
        onOpenSession={(id, opts) => openSession(id, opts)}
      />
    );
  } else if (activeSessionId) {
    view = (
      <EditorPage
        key={activeSessionId}
        sessionId={activeSessionId}
        user={auth.user}
        initialSpend={spend}
        archiveRetentionDays={auth.retention?.archiveDays}
        initialOpenPublish={openPublishOnLoad}
        initialOpenEmailReview={openEmailReviewOnLoad}
        initialCopiedFrom={copiedFromOnLoad}
        urlPage={route.page}
        onUrlPageChange={(page, replace) =>
          getAppHistory().navigate(editorUrl(activeSessionId, page), { replace })
        }
        onBack={() => {
          setOpenPublishOnLoad(false);
          setCopiedFromOnLoad(null);
          goToDashboard();
        }}
        onOpenSession={(id, opts) => openSession(id, opts)}
      />
    );
  } else {
    const dashboard = (
      <DashboardPage
        user={auth.user}
        repo={auth.repo}
        sessions={sessions}
        spend={spend}
        browseRetentionDays={auth.retention?.browseDays}
        tab={route.tab}
        onTabChange={(tab) => getAppHistory().navigate(dashboardUrl(tab))}
        onOpenSession={(id, opts) => openSession(id, opts)}
        onOpenAdmin={() => getAppHistory().navigate(adminUrl(), { fromRoot: true })}
        onRefresh={refresh}
        onLogout={signOut}
      />
    );
    const upToDashboard = (isTarget: (h: string) => boolean = () => true) => getAppHistory().up(dashboardUrl(), isTarget);
    const openCase = (id: string) => getAppHistory().navigate(myHelpUrl(id), { fromRoot: true });
    view =
      route.screen === 'help' ? (
        route.caseId ? (
          <HelpCasePage
            key={route.caseId}
            caseId={route.caseId}
            onBack={() => getAppHistory().up(myHelpUrl(), (h) => ['help', 'help-admin', 'admin'].includes(parseAppRoute(h).screen))}
            onOpenSession={(id) => openSession(id)}
          />
        ) : (
          <MyHelpPage
            onBack={() => upToDashboard()}
            onOpenCase={openCase}
            onOpenBoard={
              auth.user.isAdmin || auth.user.isStaffEditor || auth.user.role !== 'contributor'
                ? () => getAppHistory().navigate(helpAdminUrl(), { fromRoot: true })
                : undefined
            }
          />
        )
      ) : route.screen === 'help-admin' && (auth.user.isAdmin || auth.user.isStaffEditor || auth.user.role !== 'contributor') ? (
        <HelpAdminPage onBack={() => upToDashboard()} onOpenCase={openCase} />
      ) : (
        dashboard
      );
  }

  return (
    <>
      {errorBars}
      {view}
      <PwaUpdateToast />
    </>
  );
}
