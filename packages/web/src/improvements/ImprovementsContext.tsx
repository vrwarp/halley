import { ImprovementsStatusSchema, type EditorSessionDto, type ImprovementReportDetail, type ImprovementsStatus, type ReportKind, type UserDto } from '@halley/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getAppHistory } from '../lib/app-history.js';
import { improvementsUrl, parseAppRoute, reportsUrl, type ImprovementsSection } from '../lib/app-route.js';
import { reportIgnored } from '../lib/retry.js';
import { ImprovementsApiError, UNREADABLE, improvementsApi } from './api.js';
import { ReportDialog } from './ReportDialog.js';

/** What a report starts with when it is opened from somewhere specific. */
export interface ReportPrefill {
  kind?: ReportKind;
  title?: string;
  body?: string;
  /** The draft the report is about. */
  sessionId?: string;
  sessionTitle?: string;
}

export interface ImprovementsValue {
  /** Null while unknown and when the feature is off on this Halley: nothing new is shown. */
  status: ImprovementsStatus | null;
  /** False until the first answer about the status has arrived. */
  ready: boolean;
  refreshStatus: () => Promise<void>;
  openReportDialog: (prefill?: ReportPrefill) => void;
  openMyReports: () => void;
  openReport: (reportId: string) => void;
  openImprovementsAdmin: (section?: ImprovementsSection) => void;
}

const noop = () => {};

/** Without a provider (and at level `off`) every part of the feature renders nothing. */
const OFF: ImprovementsValue = {
  status: null,
  ready: true,
  refreshStatus: async () => {},
  openReportDialog: noop,
  openMyReports: noop,
  openReport: noop,
  openImprovementsAdmin: noop,
};

const Ctx = createContext<ImprovementsValue>(OFF);

export function useImprovements(): ImprovementsValue {
  return useContext(Ctx);
}

const STATUS_MEMORY_KEY = 'halley:improvements-status:';

/** Remembers the last status this browser could read (null: the feature is off, forget it). */
function rememberStatus(userId: string, status: ImprovementsStatus | null): void {
  try {
    if (status) window.localStorage.setItem(STATUS_MEMORY_KEY + userId, JSON.stringify(status));
    else window.localStorage.removeItem(STATUS_MEMORY_KEY + userId);
  } catch (err) {
    reportIgnored(err, 'the improvements status could not be remembered in this browser');
  }
}

/** The last status this browser could read, for when the live one cannot be. */
function recallStatus(userId: string): ImprovementsStatus | null {
  try {
    const raw = window.localStorage.getItem(STATUS_MEMORY_KEY + userId);
    const parsed = raw ? ImprovementsStatusSchema.safeParse(JSON.parse(raw)) : null;
    return parsed?.success ? parsed.data : null;
  } catch (err) {
    reportIgnored(err, 'the remembered improvements status could not be read');
    return null;
  }
}

/** Editors and admins (everyone who is not a contributor) are told when the status cannot be read. */
function isEditorOrAdmin(user: UserDto): boolean {
  return user.isAdmin || user.isStaffEditor === true || user.role !== 'contributor';
}

/** How often the status is asked for while the tab is visible. */
export const STATUS_POLL_MS = 45_000;

interface ProviderProps {
  user: UserDto;
  /** The person's drafts, for "which draft is this about?". */
  drafts?: EditorSessionDto[];
  children: ReactNode;
}

/**
 * Asks the control plane what is on (`GET /api/improvements/status`; a 404 means off), keeps it
 * fresh every 45 s and when the window gets focus (never while the tab is hidden), and owns the
 * report dialog, which can appear on any screen.
 */
export function ImprovementsProvider({ user, drafts = [], children }: ProviderProps) {
  const [status, setStatus] = useState<ImprovementsStatus | null>(null);
  const [ready, setReady] = useState(false);
  const [reportPrefill, setReportPrefill] = useState<ReportPrefill | null>(null);
  const [statusUnreadable, setStatusUnreadable] = useState(false);
  const [unreadableDismissed, setUnreadableDismissed] = useState(false);
  const genRef = useRef(0);

  const refreshStatus = useCallback(async () => {
    const gen = ++genRef.current;
    try {
      const next = await improvementsApi.status();
      if (gen !== genRef.current) return;
      setStatus(next);
      setStatusUnreadable(false);
      rememberStatus(user.id, next);
    } catch (err) {
      // Keep what we had: a blip must not make the feature flicker away
      reportIgnored(err, 'improvements status refresh failed; the next poll retries');
      if (gen !== genRef.current) return;
      if (err instanceof ImprovementsApiError && err.unreadable) {
        // An answer these screens cannot read (the server is newer or older than this page).
        // Nothing has been shown yet: carry on with what this browser last knew, so reports do
        // not vanish. Editors and admins are told.
        setStatus((prev) => prev ?? recallStatus(user.id));
        setStatusUnreadable(true);
      }
    } finally {
      if (gen === genRef.current) setReady(true);
    }
  }, [user.id]);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer) return;
      timer = setInterval(() => void refreshStatus(), STATUS_POLL_MS);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stop();
      } else {
        void refreshStatus();
        start();
      }
    };
    const onFocus = () => {
      if (document.visibilityState !== 'hidden') void refreshStatus();
    };
    void refreshStatus();
    if (document.visibilityState !== 'hidden') start();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      genRef.current++;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshStatus, user.id]);

  const value = useMemo<ImprovementsValue>(() => {
    if (!status) return { ...OFF, ready, refreshStatus };
    // Each screen remembers where it was opened from, so its back arrow returns there
    const nav = (url: string) => getAppHistory().navigate(url, { fromRoot: true });
    return {
      status,
      ready,
      refreshStatus,
      openReportDialog: (prefill) => setReportPrefill(prefill ?? {}),
      openMyReports: () => nav(reportsUrl()),
      openReport: (reportId) => nav(reportsUrl(reportId)),
      openImprovementsAdmin: (section) => {
        // Changing tabs inside the area replaces the address instead of piling up Back steps
        if (parseAppRoute(window.location.href).screen === 'improvements') getAppHistory().navigate(improvementsUrl(section), { replace: true });
        else nav(improvementsUrl(section));
      },
    };
  }, [status, ready, refreshStatus]);

  const onFiled = (_report: ImprovementReportDetail) => {
    void refreshStatus();
  };

  return (
    <Ctx.Provider value={value}>
      {children}
      {statusUnreadable && !unreadableDismissed && isEditorOrAdmin(user) && (
        <aside
          role="status"
          data-testid="improvements-status-error"
          className="fixed bottom-3 left-3 z-[60] max-w-xs rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-950 shadow-lg"
        >
          <p className="font-semibold">Reports and improvements could not be loaded</p>
          <p className="mt-1">{UNREADABLE}</p>
          {status && <p className="mt-1">Until then this screen shows what it last knew, which may be out of date.</p>}
          <div className="mt-2 flex gap-3">
            <button type="button" className="font-semibold underline underline-offset-2" onClick={() => window.location.reload()}>
              Reload
            </button>
            <button type="button" className="underline underline-offset-2" onClick={() => setUnreadableDismissed(true)}>
              Hide
            </button>
          </div>
        </aside>
      )}
      {status && reportPrefill && (
        <ReportDialog
          role={status.role}
          prefill={reportPrefill}
          drafts={drafts}
          onClose={() => setReportPrefill(null)}
          onFiled={onFiled}
          onFollow={(reportId) => {
            setReportPrefill(null);
            value.openReport(reportId);
          }}
        />
      )}
    </Ctx.Provider>
  );
}

/** Shares a value directly (tests and the screens that are shown without signing in). */
export function ImprovementsTestProvider({ value, children }: { value: Partial<ImprovementsValue>; children: ReactNode }) {
  return <Ctx.Provider value={{ ...OFF, ...value }}>{children}</Ctx.Provider>;
}
