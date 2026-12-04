import type { ProposalCommentDto } from '@halley/shared';
import { Loader2, MessageSquare, RefreshCw, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

interface Props {
  sessionId: string;
  /** Change this key whenever proposalCommentCount / lastComment / lastActiveAt changes. */
  refreshKey?: string | number;
  /** True when the viewer is a Contributor; false for Editors/Staff/Admins. */
  isContributorView?: boolean;
  /** When true (published/merged), hides the reply input. */
  readOnly?: boolean;
  /** Optional hide button handler in the thread card header. */
  onHide?: () => void;
  /** Optional fallback subtitle when no comments exist yet. */
  emptySubtitle?: string;
  /** Optional author name fallback when showing an empty header. */
  authorName?: string;
  /** Callback invoked with comment count whenever comments load or change. */
  onCountChange?: (count: number) => void;
  /** Callback invoked after the user posts a new comment so parent can refresh session metadata. */
  onCommentPosted?: () => void;
}

function initialsOf(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? '')
      .join('') || 'U'
  );
}

/** State-event pills only (plain replies stay lightweight without pill clutter). */
function eventBadge(
  comment: ProposalCommentDto,
  isFirstSubmitted: boolean,
): { label: string; className: string } | null {
  if (comment.kind === 'changes_requested') {
    return {
      label: 'Changes requested',
      className: 'border-amber-200 bg-amber-50 text-amber-800',
    };
  }
  if (comment.kind === 'submitted') {
    return {
      label: isFirstSubmitted ? 'Submitted note' : 'Resubmitted',
      className: 'border-sky-200 bg-sky-50 text-sky-800',
    };
  }
  return null;
}

/**
 * Lightweight back-and-forth review conversation thread between a Contributor and Reviewers.
 * Displays submission notes, requested-change feedback, and direct replies in chronological order.
 */
export function ProposalThread({
  sessionId,
  refreshKey,
  isContributorView = false,
  readOnly = false,
  onHide,
  emptySubtitle,
  authorName,
  onCountChange,
  onCommentPosted,
}: Props) {
  const [comments, setComments] = useState<ProposalCommentDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const prevSessionIdRef = useRef(sessionId);

  const loadComments = async (isInitialForSession: boolean) => {
    const seq = ++reqSeqRef.current;
    if (isInitialForSession) {
      setLoading(true);
      setComments([]);
    }
    setLoadError(false);
    try {
      const res = await api.listProposalComments(sessionId);
      if (seq !== reqSeqRef.current) return;
      // Deduplicate by id so a slightly stale GET never drops a just-posted comment
      setComments((prev) => {
        if (isInitialForSession) {
          onCountChange?.(res.comments.length);
          return res.comments;
        }
        const byId = new Map<string, ProposalCommentDto>();
        for (const c of res.comments) byId.set(c.id, c);
        for (const c of prev) {
          if (!byId.has(c.id)) byId.set(c.id, c);
        }
        const merged = [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        onCountChange?.(merged.length);
        return merged;
      });
    } catch {
      if (seq !== reqSeqRef.current) return;
      setLoadError(true);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    const sessionChanged = prevSessionIdRef.current !== sessionId;
    prevSessionIdRef.current = sessionId;
    void loadComments(sessionChanged || loading);
  }, [sessionId, refreshKey]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || sending || readOnly) return;
    setSending(true);
    setSendError(null);
    try {
      // Bump request sequence so any in-flight GET cannot clobber this reply
      reqSeqRef.current += 1;
      const { comment } = await api.addProposalComment(sessionId, trimmed);
      setComments((prev) => {
        if (prev.some((c) => c.id === comment.id)) return prev;
        const next = [...prev, comment];
        onCountChange?.(next.length);
        return next;
      });
      setDraft('');
      onCommentPosted?.();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Could not send reply. Please try again.');
    } finally {
      setSending(false);
    }
  };

  let seenSubmitted = false;
  const hasDraft = draft.trim().length > 0;

  return (
    <div className="rounded-xl border border-[#E7E5E4] bg-white overflow-hidden shadow-xs">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 bg-[#FAF9F7]/70 px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-stone-800">
          <MessageSquare className="h-3.5 w-3.5 text-stone-500" />
          <span>Review thread{comments.length > 0 ? ` (${comments.length})` : ''}</span>
        </div>
        <div className="flex items-center gap-3">
          {!readOnly && (
            <span className="text-[11px] text-stone-500">
              <span className="hidden sm:inline">Notes between you and editors — separate from Halley AI chat</span>
              <span className="sm:hidden">Separate from Halley AI chat</span>
            </span>
          )}
          {onHide && (
            <button
              type="button"
              onClick={onHide}
              className="text-[11px] font-medium text-stone-500 hover:text-stone-800"
            >
              Hide
            </button>
          )}
        </div>
      </div>

      {/* Messages */}
      <div className="divide-y divide-stone-100 px-4">
        {loading ? (
          <div className="flex items-center gap-2 py-4 text-xs text-stone-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-600" />
            Loading review thread…
          </div>
        ) : loadError ? (
          <div role="alert" className="flex items-center justify-between gap-3 py-3.5 text-xs text-amber-900">
            <span>Couldn&apos;t load the review thread.</span>
            <button
              type="button"
              onClick={() => void loadComments(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              <RefreshCw className="h-3 w-3" />
              Retry
            </button>
          </div>
        ) : comments.length === 0 ? (
          <p className="py-3.5 text-xs text-stone-500">
            {emptySubtitle ||
              (authorName
                ? `No notes yet. Leave a reply below to coordinate with ${authorName}.`
                : 'No notes yet. Leave a reply below to coordinate on this proposal.')}
          </p>
        ) : (
          comments.map((c) => {
            const isFirstSubmitted = c.kind === 'submitted' && !seenSubmitted;
            if (c.kind === 'submitted') seenSubmitted = true;
            const badge = eventBadge(c, isFirstSubmitted);
            const isFeedback = c.kind === 'changes_requested';
            return (
              <div key={c.id} className="flex items-start gap-3 py-3">
                <div
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                    c.authorRole === 'contributor'
                      ? 'bg-stone-200 text-stone-700'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {initialsOf(c.authorName)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-stone-900">{c.authorName}</span>
                    {badge ? (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    ) : c.authorRole === 'editor' ? (
                      <span className="text-[11px] text-stone-500">· Editor</span>
                    ) : null}
                    <span className="text-[11px] text-stone-500">
                      {badge ? '' : '· '}
                      {new Date(c.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p
                    className={`mt-1 whitespace-pre-wrap text-sm leading-relaxed ${
                      isFeedback
                        ? 'border-l-2 border-amber-400 pl-2.5 text-amber-950'
                        : 'text-stone-700'
                    }`}
                  >
                    {c.body}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Inline reply composer */}
      {!readOnly && (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="border-t border-stone-100 bg-[#FAF9F7]/50 px-4 py-2.5"
        >
          {sendError && (
            <p role="alert" className="mb-2 text-xs font-medium text-red-700">
              {sendError}
            </p>
          )}
          <div className="flex items-center gap-2">
            <label htmlFor={`proposal-reply-${sessionId}`} className="sr-only">
              Reply on proposal thread
            </label>
            <input
              id={`proposal-reply-${sessionId}`}
              type="text"
              maxLength={2000}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={sending}
              placeholder={
                isContributorView
                  ? 'Write a reply or ask a question…'
                  : 'Write a reply…'
              }
              className="min-h-[40px] flex-1 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm text-stone-900 outline-none placeholder:text-stone-400 focus:border-amber-600 disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={!hasDraft || sending}
              aria-label="Send reply"
              className={`inline-flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition sm:h-9 sm:w-auto sm:px-3.5 ${
                hasDraft && !sending
                  ? 'bg-stone-900 text-white hover:bg-stone-800'
                  : 'border border-[#E7E5E4] bg-stone-100 text-stone-400'
              }`}
            >
              {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">Reply</span>
            </button>
          </div>
          {draft.length > 1800 && (
            <p className="mt-1 text-right text-[11px] text-stone-500">{draft.length} / 2000</p>
          )}
        </form>
      )}
    </div>
  );
}
