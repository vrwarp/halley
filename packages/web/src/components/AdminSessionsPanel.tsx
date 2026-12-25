import type { EditorSessionDto } from '@halley/shared';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  GitPullRequest,
  MoreHorizontal,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { reportIgnored } from '../lib/retry.js';

const DEFAULT_PUBLISHED_LIMIT = 5;

export interface TitleToken {
  text: string;
  code: boolean;
}

/**
 * Splits inline markdown backtick spans (e.g. `ci.yml`, `verify:*`) into
 * structured tokens so technical titles render cleanly without literal backticks.
 */
export function parseTitleTokens(title: string): TitleToken[] {
  const tokens: TitleToken[] = [];
  const regex = /`([^`]+)`/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(title)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: title.slice(lastIndex, match.index), code: false });
    }
    tokens.push({ text: match[1], code: true });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < title.length) {
    tokens.push({ text: title.slice(lastIndex), code: false });
  }
  return tokens.length > 0 ? tokens : [{ text: title, code: false }];
}

export function formatRelativeTime(iso: string, nowMs = Date.now()): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 14) return `${diffDays}d ago`;
  return formatShortDate(iso, nowMs);
}

export function formatShortDate(iso: string, nowMs = Date.now()): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const nowYear = new Date(nowMs).getFullYear();
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() !== nowYear ? { year: 'numeric' } : {}),
  });
}

export function partitionAdminSessions(sessions: EditorSessionDto[]) {
  const active: EditorSessionDto[] = [];
  const published: EditorSessionDto[] = [];

  for (const s of sessions) {
    if (s.status === 'published' || s.status === 'merged') {
      published.push(s);
    } else {
      active.push(s);
    }
  }

  active.sort((a, b) => {
    const aRun = a.status === 'running' ? 0 : 1;
    const bRun = b.status === 'running' ? 0 : 1;
    if (aRun !== bRun) return aRun - bRun;
    return Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt);
  });

  published.sort(
    (a, b) =>
      Date.parse(b.mergedAt || b.lastActiveAt) - Date.parse(a.mergedAt || a.lastActiveAt),
  );

  return { active, published };
}

function FormattedTitle({ title }: { title: string }) {
  const tokens = useMemo(() => parseTitleTokens(title), [title]);
  return (
    <>
      {tokens.map((tok, i) =>
        tok.code ? (
          <code
            key={i}
            className="rounded bg-[#F5F4F0] px-1.5 py-0.5 font-mono text-[11.5px] font-medium text-stone-700"
          >
            {tok.text}
          </code>
        ) : (
          <span key={i}>{tok.text}</span>
        ),
      )}
    </>
  );
}

/**
 * What staff call a row: a Browse & Ask chat is a "chat", everything else a "draft" (never
 * "session" or "workspace", which are the code's names).
 */
function rowNoun(s: Pick<EditorSessionDto, 'kind'>): 'draft' | 'chat' {
  return s.kind === 'browse' ? 'chat' : 'draft';
}

interface AdminSessionsPanelProps {
  sessions: EditorSessionDto[];
  onOpenSession: (id: string) => void;
  onSleepSession: (id: string) => Promise<void>;
  onDeleteSession: (id: string) => Promise<void>;
}

export function AdminSessionsPanel({
  sessions,
  onOpenSession,
  onSleepSession,
  onDeleteSession,
}: AdminSessionsPanelProps) {
  const [showAllPublished, setShowAllPublished] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [openMenuUpward, setOpenMenuUpward] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sleepingId, setSleepingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EditorSessionDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  const { active, published } = useMemo(() => partitionAdminSessions(sessions), [sessions]);
  const visiblePublished = showAllPublished
    ? published
    : published.slice(0, DEFAULT_PUBLISHED_LIMIT);
  const hasMorePublished = published.length > DEFAULT_PUBLISHED_LIMIT;

  useEffect(() => {
    if (!openMenuId) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setOpenMenuId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuId(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenuId]);

  useEffect(() => {
    if (!deleteTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleting) setDeleteTarget(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [deleteTarget, deleting]);

  const handleToggleMenu = (sessionId: string, buttonEl: HTMLButtonElement) => {
    if (openMenuId === sessionId) {
      setOpenMenuId(null);
      return;
    }
    const rect = buttonEl.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    setOpenMenuUpward(spaceBelow < 260 && rect.top > 260);
    setOpenMenuId(sessionId);
  };

  const handleCopyBranch = async (session: EditorSessionDto) => {
    try {
      await navigator.clipboard.writeText(session.workingBranch);
      setCopiedId(session.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === session.id ? null : prev));
      }, 1600);
    } catch (err) {
      reportIgnored(err, 'admin-copy-branch');
    }
  };

  const handleSleep = async (id: string) => {
    setSleepingId(id);
    try {
      await onSleepSession(id);
    } finally {
      setSleepingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await onDeleteSession(deleteTarget.id);
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const renderRow = (s: EditorSessionDto, isActiveGroup: boolean) => {
    const isMenuOpen = openMenuId === s.id;
    const isRunning = s.status === 'running';
    const isSleeping = s.status === 'sleeping';

    return (
      <div
        key={s.id}
        className="flex items-center justify-between gap-3 py-3 text-sm"
      >
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => onOpenSession(s.id)}
            className="line-clamp-2 text-left text-[13.5px] font-semibold leading-[1.42] text-stone-900 transition hover:text-amber-700 sm:text-sm"
          >
            <FormattedTitle title={s.title} />
          </button>

          <div className="mt-1 flex items-center gap-1.5 overflow-hidden text-xs text-stone-500 tabular-nums">
            {isActiveGroup && (
              <>
                <span
                  className={`h-[7px] w-[7px] shrink-0 rounded-full ${
                    isRunning
                      ? 'bg-emerald-500'
                      : isSleeping
                        ? 'bg-amber-600'
                        : 'bg-stone-400'
                  }`}
                  aria-hidden="true"
                />
                <span
                  className={`shrink-0 font-semibold capitalize ${
                    isRunning
                      ? 'text-emerald-700'
                      : isSleeping
                        ? 'text-amber-700'
                        : 'text-stone-600'
                  }`}
                >
                  {s.status}
                </span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span className="truncate">{s.ownerName}</span>
            <span aria-hidden="true">·</span>
            <span className="shrink-0">
              {isActiveGroup
                ? formatRelativeTime(s.lastActiveAt)
                : formatShortDate(s.mergedAt || s.lastActiveAt)}
            </span>
            {!isActiveGroup && s.prNumber && (
              <>
                <span aria-hidden="true">·</span>
                <span className="shrink-0 font-mono text-[11.5px] font-medium text-stone-600">
                  #{s.prNumber}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Desktop borderless muted monospace branch column */}
        <span
          title={s.workingBranch}
          className="hidden w-[210px] shrink-0 truncate text-right font-mono text-[11.5px] text-stone-400 md:block"
        >
          {s.workingBranch}
        </span>

        {/* Right actions — fixed desktop slot prevents jagged branch column */}
        <div
          ref={isMenuOpen ? menuContainerRef : undefined}
          className="relative flex shrink-0 items-center justify-end gap-2 md:w-[112px]"
        >
          {isRunning && (
            <button
              type="button"
              disabled={sleepingId === s.id}
              onClick={() => void handleSleep(s.id)}
              className="inline-flex h-10 items-center rounded-[10px] bg-[#F5F4F0] px-3.5 text-[12.5px] font-semibold text-stone-900 transition hover:bg-[#EAE7E1] disabled:opacity-50"
            >
              {sleepingId === s.id ? 'Sleeping…' : 'Sleep'}
            </button>
          )}

          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            aria-label={`Actions for ${s.title}`}
            onClick={(e) => handleToggleMenu(s.id, e.currentTarget)}
            className={`flex h-10 w-10 items-center justify-center rounded-[10px] transition ${
              isMenuOpen
                ? 'bg-[#F5F4F0] text-stone-900'
                : 'text-stone-500 hover:bg-stone-100 hover:text-stone-900'
            }`}
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>

          {isMenuOpen && (
            <div
              role="menu"
              aria-label={`Actions for ${s.title}`}
              className={`absolute right-0 z-30 w-[248px] overflow-hidden rounded-2xl border border-[#E7E5E4] bg-white shadow-xl ${
                openMenuUpward ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
              }`}
            >
              <div className="border-b border-[#F0EEEB] bg-[#FAF9F7] px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                  Branch
                </p>
                <p
                  title={s.workingBranch}
                  className="mt-0.5 truncate font-mono text-[11px] text-stone-700"
                >
                  {s.workingBranch}
                </p>
              </div>

              <div className="p-1.5">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenuId(null);
                    onOpenSession(s.id);
                  }}
                  className="flex h-11 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[13px] font-medium text-stone-800 transition hover:bg-stone-100/80"
                >
                  <ExternalLink className="h-4 w-4 shrink-0 text-stone-500" />
                  <span>Open {rowNoun(s)}</span>
                </button>

                {s.prUrl && s.prNumber && (
                  <a
                    role="menuitem"
                    href={s.prUrl}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setOpenMenuId(null)}
                    className="flex h-11 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[13px] font-medium text-stone-800 transition hover:bg-stone-100/80"
                  >
                    <GitPullRequest className="h-4 w-4 shrink-0 text-stone-500" />
                    <span>View PR #{s.prNumber}</span>
                  </a>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleCopyBranch(s)}
                  className="flex h-11 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[13px] font-medium text-stone-800 transition hover:bg-stone-100/80"
                >
                  {copiedId === s.id ? (
                    <>
                      <Check className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span className="text-emerald-700">Branch copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4 shrink-0 text-stone-500" />
                      <span>Copy branch name</span>
                    </>
                  )}
                </button>
              </div>

              <div className="h-px bg-[#F0EEEB]" />

              <div className="p-1.5">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenuId(null);
                    setDeleteTarget(s);
                  }}
                  className="flex h-11 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[13px] font-medium text-red-700 transition hover:bg-red-50/70"
                >
                  <Trash2 className="h-4 w-4 shrink-0 text-red-600" />
                  <span>Delete {rowNoun(s)}…</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className="rounded-2xl border border-[#E7E5E4] bg-white">
      <div className="px-4 pt-4 pb-2 sm:px-6 sm:pt-6">
        <div className="mb-4 flex items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold text-stone-900">
            All drafts <span className="font-medium text-stone-500">({sessions.length})</span>
          </h2>
          <a
            href="/api/admin/ledger.csv"
            download
            className="-my-2 inline-flex min-h-10 shrink-0 items-center text-sm font-medium text-stone-600 underline underline-offset-2 hover:text-stone-900"
          >
            What went live (CSV)
          </a>
        </div>

        {sessions.length === 0 ? (
          <p className="pb-4 text-sm text-stone-500">No drafts yet.</p>
        ) : (
          <>
            {active.length > 0 ? (
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-stone-600">
                  <span>Active drafts</span>
                  <span className="tabular-nums">{active.length}</span>
                </div>
                <div className="divide-y divide-[#F0EEEB] border-t border-[#F0EEEB]">
                  {active.map((s) => renderRow(s, true))}
                </div>
              </div>
            ) : (
              <p className="mb-4 text-xs text-stone-500">No active drafts.</p>
            )}

            {published.length > 0 && (
              <div className={active.length > 0 ? 'mt-5' : ''}>
                <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-stone-600">
                  <span>Published history</span>
                  <span className="tabular-nums">{published.length}</span>
                </div>
                <div className="divide-y divide-[#F0EEEB] border-t border-[#F0EEEB]">
                  {visiblePublished.map((s) => renderRow(s, false))}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {hasMorePublished && (
        <button
          type="button"
          onClick={() => setShowAllPublished((prev) => !prev)}
          className="flex h-[46px] w-full items-center justify-center gap-1.5 rounded-b-2xl border-t border-[#F0EEEB] text-[13px] font-medium text-stone-600 transition hover:bg-stone-50/70 hover:text-stone-900"
        >
          <span>
            {showAllPublished
              ? 'Show fewer published edits'
              : `Show all ${published.length} published edits`}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform duration-150 ${
              showAllPublished ? 'rotate-180' : ''
            }`}
          />
        </button>
      )}

      {/* Guarded Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/35 p-4 backdrop-blur-[2px]"
          onClick={() => {
            if (!deleting) setDeleteTarget(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-delete-session-title"
            className="w-full max-w-sm rounded-2xl border border-[#E7E5E4] bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3
              id="admin-delete-session-title"
              className="text-[15px] font-semibold text-stone-900"
            >
              Delete {rowNoun(deleteTarget)}?
            </h3>
            <p className="mt-2 text-[13px] leading-relaxed text-stone-600">
              {rowNoun(deleteTarget) === 'chat' ? (
                <>
                  This removes <strong className="text-stone-900">{deleteTarget.title}</strong> and its
                  conversation for good. Your live site won&rsquo;t be affected.
                </>
              ) : (
                <>
                  This removes <strong className="text-stone-900">{deleteTarget.title}</strong> for good:
                  its conversation and any changes that were not published. Changes already published
                  stay on your live site.
                </>
              )}
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="inline-flex h-10 items-center rounded-[10px] px-3.5 text-[13px] font-medium text-stone-600 transition hover:bg-stone-100 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex h-10 items-center rounded-[10px] bg-red-600 px-4 text-[13px] font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
              >
                {deleting ? 'Deleting…' : `Delete ${rowNoun(deleteTarget)}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
