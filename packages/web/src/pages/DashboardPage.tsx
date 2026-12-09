import type { EditorSessionDto, LiveHistoryEntryDto, SpendStatusDto, UserDto } from '@halley/shared';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  Globe,
  History,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { EmailDashboardCard } from '../components/EmailDashboardCard.js';
import { PendingDeploysCard } from '../components/PendingDeploysCard.js';
import { api } from '../api.js';
import { AccountMenu } from '../components/AccountMenu.js';
import { HalleyLogo } from '../components/HalleyLogo.js';
import { InstallAppBanner } from '../components/InstallAppBanner.js';
import { MakeCopyModal } from '../components/MakeCopyModal.js';
import { PromoteToEditModal } from '../components/PromoteToEditModal.js';
import { SessionLink } from '../components/SessionLink.js';
import { MoveDraftDialog, moveLabel, useCanMoveDraft } from '../improvements/DraftMove.js';
import { ImprovedLabel, ImprovedVersionNotice } from '../improvements/ImprovedLabel.js';
import { useImprovements } from '../improvements/ImprovementsContext.js';
import { useBackDismiss } from '../lib/app-history.js';
import type { DashboardTab } from '../lib/app-route.js';
import { reportIgnored } from '../lib/retry.js';
import type { SessionSearchMatch } from '../api.js';

/** Where a filter word matched, when it wasn't in the title. */
const MATCH_LABEL: Record<SessionSearchMatch['field'], string> = {
  title: 'Title',
  who: 'Asked by',
  date: 'Published',
  pages: 'Pages',
  summary: 'Summary',
  request: 'Request',
};

interface Props {
  user: UserDto;
  repo: string;
  sessions: EditorSessionDto[];
  spend: SpendStatusDto;
  /** Days an idle Browse & Ask chat is kept (server setting; 30 unless changed). */
  browseRetentionDays?: number;
  tab: DashboardTab;
  onTabChange: (tab: DashboardTab) => void;
  onOpenSession: (
    id: string,
    opts?: {
      openPublish?: boolean;
      openEmailReview?: boolean;
      copiedFrom?: { id: string; title: string };
    },
  ) => void;
  onOpenAdmin: () => void;
  onOpenOptimize?: () => void;
  onRefresh: () => Promise<void>;
  onLogout: () => Promise<void>;
}

/** Says which version a draft is on, when that is not the version the person's new drafts start on. */
function DraftSideBadge({ draft }: { draft: EditorSessionDto }) {
  const { status } = useImprovements();
  if (!status || status.level !== 'full') return null;
  const side = draft.side ?? 'normal';
  if (side === status.side) return null;
  return (
    <span
      data-testid="draft-side"
      className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${
        side === 'improved' ? 'bg-emerald-50 text-emerald-800' : 'bg-stone-100 text-stone-600'
      }`}
    >
      {side === 'improved' ? 'On the improved version' : 'On the normal version'}
    </span>
  );
}

/** "Move" in a draft's row of actions. Renders nothing unless the improved version exists. */
function MoveDraftButton({ draft, onPick }: { draft: EditorSessionDto; onPick: () => void }) {
  const canMove = useCanMoveDraft(draft);
  if (!canMove) return null;
  return (
    <>
      <span aria-hidden="true" className="h-3.5 w-px bg-stone-200" />
      <button
        type="button"
        onClick={onPick}
        title={moveLabel(draft)}
        aria-label={moveLabel(draft)}
        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-stone-600 transition hover:bg-stone-100 hover:text-stone-900"
      >
        <ArrowLeftRight className="h-3 w-3" />
        Move
      </button>
    </>
  );
}

function statusBadge(s: EditorSessionDto, isContributor = false) {
  if (s.status === 'published' || s.publishState === 'published') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 border border-emerald-200/70">
        <CheckCircle2 className="h-3 w-3" /> Published
      </span>
    );
  }
  if (s.status === 'merged') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800 border border-amber-200">
        {s.publishState === 'failed_deploy' ? 'Merged (deploy check needed)' : 'Merged (deploy pending)'}
      </span>
    );
  }
  if (
    s.publishState === 'failed_checks' ||
    s.publishState === 'failed_conflict' ||
    s.publishState === 'failed_ci' ||
    s.publishState === 'failed_deploy'
  ) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900 border border-amber-200">
        <AlertTriangle className="h-3 w-3" /> Needs attention
      </span>
    );
  }
  if (
    s.publishState === 'verifying' ||
    s.publishState === 'rebasing' ||
    s.publishState === 'pushing_pr' ||
    s.publishState === 'waiting_ci' ||
    s.publishState === 'deploying_pages'
  ) {
    return (
      <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700 border border-amber-200">
        Publishing…
      </span>
    );
  }
  if (s.proposalStatus === 'submitted') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-800">
        <Clock className="h-3 w-3" /> Pending review
      </span>
    );
  }
  if (s.proposalStatus === 'changes_requested') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
        <AlertTriangle className="h-3 w-3" /> Changes requested
      </span>
    );
  }
  if (s.status === 'starting') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800 border border-amber-200">
        <Loader2 className="h-3 w-3 animate-spin" /> Starting…
      </span>
    );
  }
  if (s.status === 'error') {
    return (
      <span className="inline-flex items-center rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-700 border border-red-200">
        Start failed
      </span>
    );
  }
  if (s.status === 'sleeping') {
    return (
      <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-600">
        Sleeping
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-700">
      {isContributor ? 'Draft' : 'Editing'}
    </span>
  );
}

export function DashboardPage({
  user,
  repo,
  sessions,
  spend,
  browseRetentionDays = 30,
  tab,
  onTabChange,
  onOpenSession,
  onOpenAdmin,
  onOpenOptimize,
  onRefresh,
  onLogout,
}: Props) {
  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false);
  const [startingBrowse, setStartingBrowse] = useState(false);
  const [promoteTarget, setPromoteTarget] = useState<EditorSessionDto | null>(null);
  const [promoting, setPromoting] = useState(false);
  const [promoteError, setPromoteError] = useState<string | null>(null);
  const [history, setHistory] = useState<LiveHistoryEntryDto[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [undoTarget, setUndoTarget] = useState<LiveHistoryEntryDto | null>(null);
  const [undoReason, setUndoReason] = useState('');
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EditorSessionDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [branchTarget, setBranchTarget] = useState<EditorSessionDto | null>(null);
  const [branchingOff, setBranchingOff] = useState(false);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [moveTarget, setMoveTarget] = useState<EditorSessionDto | null>(null);

  // Back closes the confirmation dialogs instead of leaving the app (unless an action is in flight).
  useBackDismiss(undoTarget && 'undo-publication', () => {
    if (!undoBusy) setUndoTarget(null);
  });
  useBackDismiss(deleteTarget && 'discard-draft', () => {
    if (!deleting) setDeleteTarget(null);
  });
  useBackDismiss(branchTarget && 'branch-off', () => {
    if (!branchingOff) setBranchTarget(null);
  });

  const isContributor = !user.isAdmin && !user.isStaffEditor && user.role === 'contributor';
  const isFinished = (s: EditorSessionDto) => s.status === 'published' || s.status === 'merged';
  const needsReviewerReply = (s: EditorSessionDto) =>
    s.proposalStatus === 'changes_requested' && s.proposalLastComment?.authorRole === 'contributor';
  const needsReviewerAttention = (s: EditorSessionDto) =>
    s.proposalStatus === 'submitted' || needsReviewerReply(s);
  const allSubmittedProposals = !isContributor
    ? sessions.filter((s) => s.kind !== 'browse' && !isFinished(s) && needsReviewerAttention(s))
    : [];
  const allMyDrafts = sessions.filter((s) => s.kind !== 'browse' && s.isOwner && !isFinished(s));
  const allTeamDrafts = !isContributor
    ? sessions.filter(
        (s) => s.kind !== 'browse' && !s.isOwner && !isFinished(s) && !needsReviewerAttention(s),
      )
    : [];
  const allMyBrowseChats = sessions.filter((s) => s.kind === 'browse' && s.isOwner && s.hasMessages !== false);

  // Filter: the server matches sessions by title, who asked, publish date, pages changed, Halley's
  // summary and the original request; history entries without a Halley session (GitHub commits)
  // match on their title and author here.
  const [filter, setFilter] = useState('');
  const [matches, setMatches] = useState<Map<string, SessionSearchMatch | null> | null>(null);
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  useEffect(() => {
    const q = filter.trim();
    if (!q) {
      setMatches(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .searchSessions(q)
        .then((r) => {
          if (!cancelled) setMatches(new Map(r.results.map((x) => [x.sessionId, x.match])));
        })
        .catch((err) => reportIgnored(err, 'session search failed; showing everything'));
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [filter]);
  const filterWords = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const submittedProposals = matches
    ? allSubmittedProposals.filter((s) => matches.has(s.id))
    : allSubmittedProposals;
  const myDrafts = matches ? allMyDrafts.filter((s) => matches.has(s.id)) : allMyDrafts;
  const teamDrafts = matches ? allTeamDrafts.filter((s) => matches.has(s.id)) : allTeamDrafts;
  const myBrowseChats = matches
    ? allMyBrowseChats.filter(
        (s) =>
          matches.has(s.id) ||
          filterWords.every((w) => `${s.title} ${s.lastSummary ?? ''}`.toLowerCase().includes(w)),
      )
    : allMyBrowseChats;
  const shownHistory = matches
    ? history.filter((e) =>
        e.sessionId ? matches.has(e.sessionId) : filterWords.every((w) => `${e.title} ${e.authorName}`.toLowerCase().includes(w)),
      )
    : history;
  const countOf = (shown: number, total: number) => (matches ? `${shown} of ${total}` : String(total));
  const matchNote = (id: string | null | undefined) => {
    const m = id && matches ? matches.get(id) : null;
    if (!m) return null;
    return (
      <p className="mt-1 truncate text-[11px] text-stone-500">
        <span className="font-medium text-stone-600">{MATCH_LABEL[m.field]}:</span> {m.snippet}
      </p>
    );
  };

  const loadHistory = async () => {
    setLoadingHistory(true);
    try {
      const res = await api.listHistory();
      setHistory(res.entries);
    } catch (err) {
      reportIgnored(err, 'publish history unavailable');
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    void loadHistory();
  }, [sessions.length]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || creating) return;
    setCreating(true);
    try {
      const { session } = await api.createSession(title.trim(), 'edit');
      setTitle('');
      onOpenSession(session.id);
    } finally {
      setCreating(false);
    }
  };

  const handleStartBrowse = async () => {
    if (startingBrowse) return;
    setStartingBrowse(true);
    try {
      const { session } = await api.createSession(undefined, 'browse');
      onOpenSession(session.id);
    } finally {
      setStartingBrowse(false);
    }
  };

  const handleConfirmPromote = async (newTitle: string) => {
    if (!promoteTarget || promoting) return;
    setPromoting(true);
    setPromoteError(null);
    try {
      const { session } = await api.promoteSession(promoteTarget.id, { title: newTitle });
      setPromoteTarget(null);
      await onRefresh();
      onOpenSession(session.id);
    } catch (err) {
      setPromoteError(err instanceof Error ? err.message : 'Could not start editing');
    } finally {
      setPromoting(false);
    }
  };

  const handleDuplicate = async (id: string) => {
    const { session } = await api.duplicateSession(id);
    onOpenSession(session.id);
  };

  const handleBranchOff = (s: EditorSessionDto) => {
    setBranchError(null);
    setBranchTarget(s);
  };

  const handleConfirmBranchOff = async (newTitle: string) => {
    if (!branchTarget || branchingOff) return;
    setBranchingOff(true);
    setBranchError(null);
    try {
      const origin = { id: branchTarget.id, title: branchTarget.title };
      const { session } = await api.duplicateSession(branchTarget.id, { title: newTitle });
      setBranchTarget(null);
      onOpenSession(session.id, { copiedFrom: origin });
    } catch (err) {
      setBranchError(err instanceof Error ? err.message : 'Could not make a copy of this draft');
    } finally {
      setBranchingOff(false);
    }
  };

  const handleDelete = (s: EditorSessionDto) => {
    setDeleteTarget(s);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await api.deleteSession(deleteTarget.id);
      setDeleteTarget(null);
      await onRefresh();
    } finally {
      setDeleting(false);
    }
  };

  const handleConfirmUndo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!undoTarget || !undoReason.trim() || undoBusy) return;
    setUndoBusy(true);
    setUndoError(null);
    try {
      const { session } = await api.revertPublication({
        sessionId: undoTarget.sessionId ?? undefined,
        sha: undoTarget.sha,
        reason: undoReason.trim(),
        title: undoTarget.title,
      });
      setUndoTarget(null);
      setUndoReason('');
      // Q17: Open the revert session in the Editor with Live vs Draft Publish modal already open
      onOpenSession(session.id, { openPublish: true });
    } catch (err) {
      setUndoError(err instanceof Error ? err.message : 'Could not start undo');
    } finally {
      setUndoBusy(false);
    }
  };

  return (
    <div className="min-h-dvh bg-[#FAF9F7] text-[#1C1917]">
      <header
        className="sticky top-0 z-20 border-b border-[#E7E5E4] bg-white/92 backdrop-blur"
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
      >
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-2 sm:px-6 sm:py-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <HalleyLogo className="h-[34px] w-[34px] shrink-0 rounded-[9px]" />
            <div className="min-w-0">
              <h1 className="text-sm font-semibold leading-tight tracking-tight text-stone-900">
                Halley
              </h1>
              <p className="truncate text-xs leading-snug text-stone-500">{repo}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            {isContributor && (
              <span className="hidden rounded-md bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700 sm:inline-flex">
                Contributor · Propose only
              </span>
            )}
            <div className="hidden items-center gap-3 md:flex">
              <span className="text-xs text-stone-500 tabular-nums">
                Daily AI budget{' '}
                <strong className="font-semibold text-stone-700">
                  ${spend.spentTodayUsd.toFixed(2)} / $
                  {(spend.dailyCapUsd + spend.extraGrantedUsd).toFixed(0)}
                </strong>
              </span>
              {user.isAdmin && (
                <>
                  <span className="h-4 w-px bg-[#E7E5E4]" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={onOpenAdmin}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-stone-700 transition hover:bg-stone-100/80 hover:text-stone-900"
                  >
                    <Settings className="h-3.5 w-3.5 text-stone-500" />
                    <span>Admin</span>
                  </button>
                </>
              )}
            </div>

            <AccountMenu
              user={user}
              spend={spend}
              onOpenAdmin={onOpenAdmin}
              onOpenOptimize={onOpenOptimize}
              onLogout={onLogout}
            />
          </div>
        </div>
      </header>
      <ImprovedLabel variant="bar" />
      <ImprovedVersionNotice />

      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-10">
        <section className="grid overflow-hidden rounded-2xl border border-[#E7E5E4] bg-white shadow-xs divide-y divide-[#E7E5E4] md:grid-cols-12 md:divide-x md:divide-y-0">
          <div className="flex flex-col justify-between gap-4 bg-[#FDFCFA] p-4 sm:p-6 md:col-span-5">
            <div>
              <div className="flex items-center gap-2">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-stone-100 text-stone-700">
                  <Eye className="h-3.5 w-3.5" />
                </span>
                <h2 className="text-base font-semibold text-stone-900">Browse &amp; Ask</h2>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-stone-600 sm:text-sm">
                Explore the live site and ask Halley questions — check service times, audit pages, or plan changes
                without starting a draft.
              </p>
            </div>
            <button
              type="button"
              disabled={startingBrowse}
              onClick={() => void handleStartBrowse()}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-stone-300 bg-white px-4 py-2.5 text-sm font-semibold text-stone-900 shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition hover:border-stone-400 hover:bg-stone-50 disabled:opacity-50"
            >
              {startingBrowse ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              <span>{startingBrowse ? 'Opening…' : 'Browse & Ask'}</span>
              {!startingBrowse && <ArrowRight className="h-4 w-4 text-stone-400" />}
            </button>
          </div>

          <div className="flex flex-col justify-between gap-4 p-4 sm:p-6 md:col-span-7">
            <div>
              <h2 className="text-base font-semibold text-stone-900">
                {isContributor ? 'Propose a website change' : 'Start a new website edit'}
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-stone-600 sm:text-sm">
                {isContributor
                  ? "Every proposal gets its own private live preview. Submit it for an editor to review and publish when you're ready."
                  : "Every edit gets its own private live preview. Publish whenever you're ready."}
              </p>
            </div>
            <form onSubmit={handleCreate} className="flex flex-col gap-2.5 sm:flex-row">
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={
                  isContributor
                    ? 'e.g. "Update Youth Summer Camp dates"'
                    : 'e.g. "Update Easter service times" or "Add Fall Retreat page"'
                }
                className="flex-1 rounded-xl border border-stone-300 bg-[#FAF9F7] px-4 py-2.5 text-sm text-stone-900 placeholder:text-stone-400 focus:border-amber-600 focus:bg-white focus:outline-none"
              />
              <button
                type="submit"
                disabled={!title.trim() || creating}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-stone-900 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-stone-800 disabled:opacity-40"
              >
                <Plus className="h-4 w-4" />
                {creating ? 'Starting…' : isContributor ? 'New proposal' : 'New edit'}
              </button>
            </form>
          </div>
        </section>
        <PendingDeploysCard
          sessions={sessions}
          onOpenSession={(id) => onOpenSession(id)}
          onRefresh={onRefresh}
        />
        <div className="mt-6">
          <EmailDashboardCard user={user} onOpenSession={(id, opts) => onOpenSession(id, opts)} />
        </div>

        <div className="mt-6 sm:mt-8">
          <label className="relative block">
            <span className="sr-only">{isContributor ? 'Filter proposals' : 'Filter edits'}</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={
                isContributor
                  ? 'Filter your proposals or published history'
                  : 'Filter by title, person, date, page or what was asked'
              }
              className="w-full rounded-xl border border-[#E7E5E4] bg-white py-2.5 pl-9 pr-3 text-sm text-stone-900 placeholder:text-stone-400 focus:border-stone-400 focus:outline-none"
            />
          </label>
        </div>

        {/* Split Dashboard into Active Drafts / Your Proposals, Private Browse & Ask Chats, and Published History */}
        <div className="mt-3 flex items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-stone-200 sm:gap-2">
          <button
            type="button"
            onClick={() => onTabChange('drafts')}
            className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold transition sm:px-4 sm:text-sm ${
              tab === 'drafts'
                ? 'border-stone-900 text-stone-900'
                : 'border-transparent text-stone-600 hover:text-stone-900'
            }`}
          >
            <span>
              {isContributor ? 'Your Proposals' : 'Active Drafts'} (
              {countOf(
                submittedProposals.length + myDrafts.length + teamDrafts.length,
                allSubmittedProposals.length + allMyDrafts.length + allTeamDrafts.length,
              )}
              )
            </span>
            {!isContributor && submittedProposals.length > 0 && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                {submittedProposals.length} to review
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => onTabChange('chats')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-semibold transition sm:px-4 sm:text-sm ${
              tab === 'chats'
                ? 'border-stone-900 text-stone-900'
                : 'border-transparent text-stone-500 hover:text-stone-800'
            }`}
          >
            <Eye className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            Browse &amp; Ask ({myBrowseChats.length})
          </button>
          <button
            type="button"
            onClick={() => {
              onTabChange('history');
              void loadHistory();
            }}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-semibold transition sm:px-4 sm:text-sm ${
              tab === 'history'
                ? 'border-stone-900 text-stone-900'
                : 'border-transparent text-stone-500 hover:text-stone-800'
            }`}
          >
            <History className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            Published History ({countOf(shownHistory.length, history.length)})
          </button>
        </div>

        {tab === 'chats' ? (
          <section className="mt-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                Your Private Chats ({myBrowseChats.length})
              </h2>
              <span className="text-xs text-stone-500">
                Only visible to you · Auto-expires after {browseRetentionDays} days of inactivity
              </span>
            </div>
            {myBrowseChats.length === 0 ? (
              <p className="mt-3 text-sm text-stone-500">
                No saved Browse &amp; Ask chats yet — click <strong>Browse &amp; Ask</strong> above to explore the
                site and ask questions without starting an edit.
              </p>
            ) : (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {myBrowseChats.map((s) => {
                  const expiringSoon = typeof s.expiringInDays === 'number';
                  const urgent = expiringSoon && (s.expiringInDays ?? 99) <= 3;
                  return (
                    <div
                      key={s.id}
                      className={`group flex flex-col justify-between gap-3 rounded-xl border bg-white p-4 transition hover:shadow-xs ${
                        urgent
                          ? 'border-red-200 hover:border-red-300'
                          : expiringSoon
                            ? 'border-amber-200 hover:border-amber-300'
                            : 'border-[#E7E5E4] hover:border-stone-300'
                      }`}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <SessionLink
                            sessionId={s.id}
                            onOpen={() => onOpenSession(s.id)}
                            className="block flex-1 text-left"
                          >
                            <h3 className="font-semibold text-stone-900 group-hover:text-amber-800">{s.title}</h3>
                          </SessionLink>
                          {expiringSoon ? (
                            <span
                              className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                                urgent
                                  ? 'border-red-200 bg-red-50 text-red-700'
                                  : 'border-amber-200 bg-amber-50 text-amber-800'
                              }`}
                            >
                              Expiring soon · {s.expiringInDays}d left
                            </span>
                          ) : (
                            <span className="shrink-0 text-xs text-stone-400">
                              {new Date(s.lastActiveAt).toLocaleDateString()}
                            </span>
                          )}
                        </div>
                        {s.lastSummary && (
                          <p className="mt-1 line-clamp-1 text-xs text-stone-600">{s.lastSummary}</p>
                        )}
                        <p className="mt-1 text-xs text-stone-400">
                          {expiringSoon
                            ? `Last active ${new Date(s.lastActiveAt).toLocaleDateString()} · Open to reset ${browseRetentionDays}-day timer`
                            : `Private chat · Last active ${new Date(s.lastActiveAt).toLocaleString()}`}
                        </p>
                      </div>
                      <div className="flex items-center justify-between border-t border-stone-100 pt-2.5 text-xs">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenSession(s.id)}
                            className="rounded-lg bg-stone-100 px-2.5 py-1 font-medium text-stone-800 transition hover:bg-stone-200"
                          >
                            Open
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setPromoteError(null);
                              setPromoteTarget(s);
                            }}
                            className="rounded-lg border border-stone-300 px-2.5 py-1 font-medium text-stone-800 transition hover:bg-stone-50"
                          >
                            Start editing
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDelete(s)}
                          title="Delete chat"
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-stone-400 transition hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : tab === 'drafts' ? (
          <>
            {!isContributor && submittedProposals.length > 0 && (
              <section className="mt-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-900">
                    Proposals to Review ({submittedProposals.length})
                  </h2>
                  <span className="text-xs text-stone-600">
                    Awaiting your review or reply
                  </span>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {submittedProposals.map((s) => {
                    const isReplyWaiting = needsReviewerReply(s);
                    const commentCount = s.proposalCommentCount ?? 0;
                    const quoteBody = isReplyWaiting
                      ? s.proposalLastComment?.body
                      : s.proposalNote;
                    return (
                      <div
                        key={s.id}
                        className="group flex flex-col justify-between rounded-xl border border-[#E7E5E4] bg-white p-4 transition hover:border-stone-300 hover:shadow-xs"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <SessionLink
                              sessionId={s.id}
                              onOpen={() => onOpenSession(s.id)}
                              className="block flex-1 text-left"
                            >
                              <h3 className="font-semibold text-stone-900 group-hover:text-amber-800">
                                {s.title}
                              </h3>
                            </SessionLink>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {isReplyWaiting && (
                                <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                                  New reply
                                </span>
                              )}
                              {statusBadge(s)}
                            </div>
                          </div>
                          {matchNote(s.id)}
                          <p className="mt-1 text-xs text-stone-600">
                            Proposed by <strong className="text-stone-800">{s.ownerName}</strong>
                            {' · '}
                            {s.changedFilesCount > 0
                              ? `${s.changedFilesCount} page change${s.changedFilesCount === 1 ? '' : 's'}`
                              : 'No changes yet'}
                            {commentCount > 0
                              ? ` · ${commentCount} message${commentCount === 1 ? '' : 's'}`
                              : ''}
                            {' · '}
                            {new Date(
                              (isReplyWaiting ? s.proposalLastComment?.createdAt : s.proposalSubmittedAt) ??
                                s.lastActiveAt,
                            ).toLocaleDateString()}
                          </p>
                          {quoteBody && (
                            <p className="mt-3 line-clamp-2 rounded-r-lg border-l-2 border-stone-300 bg-stone-50/80 px-3 py-2 text-xs text-stone-700">
                              {isReplyWaiting && s.proposalLastComment?.authorName && (
                                <strong className="text-stone-900">
                                  {s.proposalLastComment.authorName}:{' '}
                                </strong>
                              )}
                              &ldquo;{quoteBody}&rdquo;
                            </p>
                          )}
                        </div>
                        <div className="mt-4 flex items-center justify-between border-t border-stone-100 pt-3">
                          <SessionLink
                            sessionId={s.id}
                            onOpen={() => onOpenSession(s.id)}
                            className="text-xs font-semibold text-stone-900 hover:text-amber-800"
                          >
                            {isReplyWaiting ? 'Reply to question →' : 'Review proposal →'}
                          </SessionLink>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            <section className={submittedProposals.length > 0 ? 'mt-8' : 'mt-6'}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-600">
                  {isContributor ? `Your Active Proposals (${myDrafts.length})` : `Your Active Drafts (${myDrafts.length})`}
                </h2>
                {isContributor && (
                  <span className="text-xs text-stone-600">Drafts are private until submitted for review</span>
                )}
              </div>
              {myDrafts.length === 0 ? (
                isContributor && !matches ? (
                  <div className="mt-4 rounded-xl border border-dashed border-stone-300 bg-stone-50/60 px-6 py-8 text-center">
                    <p className="text-sm font-medium text-stone-800">No proposals yet</p>
                    <p className="mt-1 text-xs text-stone-600">
                      Describe a change above to start a private preview, or explore the site first with{' '}
                      <strong>Browse &amp; Ask</strong>.
                    </p>
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-stone-600">
                    {matches
                      ? isContributor
                        ? 'No proposals of yours match.'
                        : 'No drafts of yours match.'
                      : 'No active drafts — start a new edit above or continue from Published History.'}
                  </p>
                )
              ) : (
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {myDrafts.map((s) => (
                    <div
                      key={s.id}
                      className="group flex flex-col justify-between rounded-xl border border-[#E7E5E4] bg-white p-4 transition hover:border-stone-300 hover:shadow-xs"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-3">
                          <SessionLink
                            sessionId={s.id}
                            onOpen={() => onOpenSession(s.id)}
                            className="block text-left flex-1"
                          >
                            <div className="flex items-center gap-1.5">
                              <h3 className="font-semibold text-stone-900 group-hover:text-amber-800">
                                {s.title}
                              </h3>
                              {s.kind === 'continuation' && (
                                <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
                                  Continued
                                </span>
                              )}
                              {s.kind === 'revert' && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                                  Undo draft
                                </span>
                              )}
                            </div>
                            <DraftSideBadge draft={s} />
                            {matchNote(s.id)}
                            <p className="mt-1 text-xs text-stone-600">
                              {s.changedFilesCount > 0
                                ? `${s.changedFilesCount} page change${s.changedFilesCount === 1 ? '' : 's'}`
                                : 'No changes yet'}
                              {' · '}
                              {s.proposalStatus === 'submitted' && s.proposalSubmittedAt
                                ? `Submitted ${new Date(s.proposalSubmittedAt).toLocaleDateString()}`
                                : new Date(s.lastActiveAt).toLocaleDateString()}
                            </p>
                            {s.parentSessionId &&
                              s.kind !== 'continuation' &&
                              (() => {
                                const parent = sessions.find((p) => p.id === s.parentSessionId);
                                if (!parent) return null;
                                return (
                                  <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-stone-500">
                                    <Copy className="h-3 w-3 shrink-0 text-stone-400" />
                                    <span className="truncate">Copied from {parent.title}</span>
                                  </p>
                                );
                              })()}
                          </SessionLink>
                          {statusBadge(s, isContributor)}
                        </div>
                        {s.proposalStatus === 'changes_requested' &&
                          s.proposalLastComment &&
                          s.proposalLastComment.kind === 'comment' &&
                          s.proposalLastComment.authorRole === 'editor' ? (
                            <div className="mt-3 line-clamp-2 rounded-r-lg border-l-2 border-stone-300 bg-stone-50/80 px-3 py-2 text-xs leading-relaxed text-stone-700">
                              <span className="font-semibold text-stone-900">
                                {s.proposalLastComment.authorName} replied:
                              </span>{' '}
                              &ldquo;{s.proposalLastComment.body}&rdquo;
                            </div>
                          ) : s.proposalStatus === 'changes_requested' && s.proposalFeedback ? (
                            <div className="mt-3 line-clamp-2 border-l-2 border-amber-400 pl-3 text-xs leading-relaxed text-stone-700">
                              <span className="font-semibold text-stone-900">
                                {s.proposalReviewedByName || 'Reviewer'}:
                              </span>{' '}
                              &ldquo;{s.proposalFeedback}&rdquo;
                            </div>
                          ) : null}
                        {s.proposalStatus === 'submitted' && s.proposalNote && (
                          <p className="mt-3 border-l-2 border-stone-300 pl-3 text-xs text-stone-600 italic">
                            &ldquo;{s.proposalNote}&rdquo;
                          </p>
                        )}
                      </div>

                      <div className="mt-4 flex items-center justify-between border-t border-stone-100 pt-3">
                        <SessionLink
                          sessionId={s.id}
                          onOpen={() => onOpenSession(s.id)}
                          className={`text-xs font-semibold ${
                            s.proposalStatus === 'changes_requested'
                              ? 'text-amber-800 hover:text-amber-900'
                              : 'text-stone-900 hover:text-amber-800'
                          }`}
                        >
                          {s.proposalStatus === 'changes_requested'
                            ? 'Revise & resubmit →'
                            : s.proposalStatus === 'submitted'
                              ? 'View proposal →'
                              : 'Open draft →'}
                        </SessionLink>
                        <div className="flex items-center gap-2">
                          {s.canWithdrawProposal ? (
                            <button
                              type="button"
                              disabled={withdrawingId === s.id}
                              onClick={async () => {
                                setWithdrawingId(s.id);
                                try {
                                  await api.withdrawProposal(s.id);
                                  await onRefresh();
                                } finally {
                                  setWithdrawingId(null);
                                }
                              }}
                              className="text-xs font-medium text-stone-600 hover:text-stone-900 disabled:opacity-40"
                            >
                              {withdrawingId === s.id ? 'Withdrawing…' : 'Withdraw to edit'}
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => handleBranchOff(s)}
                                title="Make a copy of this draft"
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-stone-600 transition hover:bg-stone-100 hover:text-stone-900"
                              >
                                <Copy className="h-3 w-3" />
                                Make a copy
                              </button>
                              <MoveDraftButton draft={s} onPick={() => setMoveTarget(s)} />
                              <span aria-hidden="true" className="h-3.5 w-px bg-stone-200" />
                              <button
                                type="button"
                                onClick={() => handleDelete(s)}
                                title={isContributor ? 'Discard proposal' : 'Discard draft'}
                                aria-label={isContributor ? 'Discard proposal' : 'Discard draft'}
                                className="flex h-7 w-7 items-center justify-center rounded text-stone-400 hover:bg-stone-100 hover:text-red-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {teamDrafts.length > 0 && (
              <section className="mt-8">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-600">
                  Team Drafts (Read-only)
                </h2>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {teamDrafts.map((s) => (
                    <div
                      key={s.id}
                      className="flex flex-col justify-between rounded-xl border border-[#E7E5E4] bg-white/80 p-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h3 className="font-semibold text-stone-900">{s.title}</h3>
                          {matchNote(s.id)}
                          <p className="mt-1 text-xs text-stone-600">
                            {s.proposalStatus === 'changes_requested'
                              ? `Waiting on ${s.ownerName} to revise`
                              : `By ${s.ownerName}`}
                            {s.changedFilesCount > 0
                              ? ` · ${s.changedFilesCount} page change${s.changedFilesCount === 1 ? '' : 's'}`
                              : ''}
                            {' · '}
                            {new Date(s.lastActiveAt).toLocaleDateString()}
                          </p>
                        </div>
                        {statusBadge(s)}
                      </div>

                      <div className="mt-4 flex items-center justify-between border-t border-stone-100 pt-3">
                        <SessionLink
                          sessionId={s.id}
                          onOpen={() => onOpenSession(s.id)}
                          className="text-xs font-medium text-stone-600 hover:text-stone-900"
                        >
                          View read-only →
                        </SessionLink>
                        <button
                          type="button"
                          onClick={() => handleBranchOff(s)}
                          className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-800 shadow-2xs hover:bg-stone-50"
                        >
                          <Copy className="h-3 w-3" />
                          Copy to my drafts
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        ) : (
          <section className="mt-6">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-600">
                Published History
              </h2>
              <p className="mt-0.5 text-xs text-stone-500">
                Live updates made in Halley and outside Halley
              </p>
            </div>
            {loadingHistory && history.length === 0 ? (
              <p className="mt-3 text-sm text-stone-500">Loading published history…</p>
            ) : shownHistory.length === 0 ? (
              <p className="mt-3 text-sm text-stone-500">{matches ? 'No published updates match.' : 'No published updates yet.'}</p>
            ) : (
              <div className="mt-3 divide-y divide-stone-200 rounded-xl border border-[#E7E5E4] bg-white">
                {shownHistory.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {entry.source === 'github' ? (
                          <Globe className="h-4 w-4 shrink-0 text-stone-400" />
                        ) : (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                        )}
                        <span className="font-semibold text-sm text-stone-900">{entry.title}</span>
                        {entry.source === 'github' && (
                          <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-600">
                            Updated outside Halley
                          </span>
                        )}
                        {entry.sessionKind === 'continuation' && (
                          <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-600">
                            Continued
                          </span>
                        )}
                        {entry.sessionKind === 'revert' && (
                          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800 border border-amber-200">
                            Undo
                          </span>
                        )}
                        {entry.revertedBy && (
                          <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-700 border border-red-200">
                            Undone by {entry.revertedBy.authorName}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-stone-600">
                        {entry.authorName}
                        {entry.publishedByName && entry.publishedByName !== entry.authorName
                          ? ` · Published by ${entry.publishedByName}`
                          : ''}
                        {' · '}
                        {new Date(entry.timestamp).toLocaleString()}
                        {entry.revertReason ? ` · Reason: ${entry.revertReason}` : ''}
                      </p>
                      {matchNote(entry.sessionId)}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {entry.source === 'github' && (entry.prUrl || (repo && entry.sha)) && (
                        <a
                          href={entry.prUrl || `https://github.com/${repo}/commit/${entry.sha}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-1.5 py-1 text-xs font-medium text-stone-500 hover:text-stone-800 hover:underline hover:underline-offset-2"
                        >
                          View on GitHub ↗
                        </a>
                      )}
                      {entry.sessionId && (
                        <>
                          <SessionLink
                            sessionId={entry.sessionId}
                            onOpen={() => onOpenSession(entry.sessionId!)}
                            className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-stone-800"
                          >
                            <Eye className="h-3 w-3" />
                            View archive
                          </SessionLink>
                          <button
                            type="button"
                            onClick={() => void handleDuplicate(entry.sessionId!)}
                            className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
                          >
                            <Copy className="h-3 w-3" />
                            Edit again
                          </button>
                        </>
                      )}
                      {entry.canUndo ? (
                        <button
                          type="button"
                          onClick={() => {
                            setUndoTarget(entry);
                            setUndoReason('');
                            setUndoError(null);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-700 hover:border-red-300 hover:text-red-700"
                        >
                          <RotateCcw className="h-3 w-3" />
                          {entry.sessionKind === 'revert' ? 'Put it back' : 'Undo'}
                        </button>
                      ) : (
                        entry.undoDisabledReason && (
                          <span className="text-[11px] text-stone-400">
                            {entry.undoDisabledReason}
                          </span>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        <InstallAppBanner />
      </main>

      {/* Undo publication reason modal (Q1, Q5, Q17) */}
      {undoTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/35 p-4 backdrop-blur-[2px]">
          <form
            onSubmit={handleConfirmUndo}
            className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-xl space-y-4"
          >
            <div>
              <h3 className="text-base font-semibold text-stone-900">
                Undo &ldquo;{undoTarget.title}&rdquo;?
              </h3>
              <p className="mt-1 text-xs text-stone-500">
                This prepares an undo on top of the latest live site and opens the Live vs Draft
                review so you can inspect (or undo only specific files) before publishing.
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                Reason for undoing (required)
              </label>
              <input
                type="text"
                required
                value={undoReason}
                onChange={(e) => setUndoReason(e.target.value)}
                placeholder='e.g. "Wrong service time listed on Easter banner"'
                className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm focus:border-stone-900 focus:outline-none"
              />
            </div>
            {undoError && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{undoError}</p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setUndoTarget(null)}
                className="rounded-lg px-3.5 py-2 text-xs font-medium text-stone-600 hover:bg-stone-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!undoReason.trim() || undoBusy}
                className="min-h-[40px] rounded-lg bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-40"
              >
                {undoBusy ? 'Preparing undo…' : 'Review & undo'}
              </button>
            </div>
          </form>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/35 p-4 backdrop-blur-[2px]">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm rounded-2xl border border-stone-200 bg-white p-5 shadow-xl space-y-4 sm:p-6"
          >
            <div>
              <h3 className="text-base font-semibold text-stone-900">
                Discard &ldquo;{deleteTarget.title}&rdquo;?
              </h3>
              <p className="mt-1 text-xs text-stone-500">
                This permanently removes this unpublished draft and its workspace. Your live site is not affected.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[40px] rounded-lg px-3.5 py-2 text-xs font-medium text-stone-600 hover:bg-stone-100"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="min-h-[40px] rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-40"
              >
                {deleting ? 'Discarding…' : 'Discard draft'}
              </button>
            </div>
          </div>
        </div>
      )}

      {branchTarget && (
        <MakeCopyModal
          draftTitle={branchTarget.title}
          busy={branchingOff}
          error={branchError}
          onCancel={() => {
            if (!branchingOff) {
              setBranchTarget(null);
              setBranchError(null);
            }
          }}
          onConfirm={(newTitle) => void handleConfirmBranchOff(newTitle)}
        />
      )}

      {moveTarget && (
        <MoveDraftDialog
          draft={moveTarget}
          onClose={() => setMoveTarget(null)}
          onMovedHere={() => void onRefresh()}
        />
      )}

      <PromoteToEditModal
        open={Boolean(promoteTarget)}
        initialTitle={
          promoteTarget && promoteTarget.title !== 'Browse & Ask' ? promoteTarget.title : ''
        }
        busy={promoting}
        error={promoteError}
        onCancel={() => {
          if (!promoting) {
            setPromoteTarget(null);
            setPromoteError(null);
          }
        }}
        onConfirm={handleConfirmPromote}
      />
    </div>
  );
}
