import type { ProposalCommentDto } from '@halley/shared';
import { Loader2, MessageSquare, RefreshCw, Send, X } from 'lucide-react';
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
  /** Optional close/hide handler in the thread header. */
  onHide?: () => void;
  /** Optional fallback subtitle when no comments exist yet. */
  emptySubtitle?: string;
  /** Optional author name fallback when showing an empty header. */
  authorName?: string;
  /** Callback invoked with comment count whenever comments load or change. */
  onCountChange?: (count: number) => void;
  /** Callback invoked after the user posts a new comment so parent can refresh session metadata. */
  onCommentPosted?: () => void;
  /**
   * 'card' = standalone bordered card (used in ProposalReviewView & ArchiveChangesView).
   * 'panel' = full-height flex column (used in EditorPage right-side docked panel, slide-over, and mobile sheet).
   */
  variant?: 'card' | 'panel';
  /** Optional pinned status strip rendered directly below the header in 'panel' variant. */
  statusBanner?: React.ReactNode;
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

/** State-event pills only — cohesive warm stone + amber palette (no off-palette sky blue). */
function eventBadge(
  comment: ProposalCommentDto,
  isFirstSubmitted: boolean,
): { label: string; className: string } | null {
  if (comment.kind === 'changes_requested') {
    return {
      label: 'Changes requested',
      className: 'border-amber-200 bg-amber-100/80 text-amber-900',
    };
  }
  if (comment.kind === 'submitted') {
    return {
      label: isFirstSubmitted ? 'Submitted note' : 'Resubmitted',
      className: 'border-stone-200 bg-stone-100 text-stone-700',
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
  variant = 'card',
  statusBanner,
}: Props) {
  const [comments, setComments] = useState<ProposalCommentDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const prevSessionIdRef = useRef(sessionId);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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

  // Auto-grow textarea up to 4 lines (~96px)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  }, [draft]);

  const submitReply = async () => {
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitReply();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
      e.preventDefault();
      void submitReply();
    }
  };

  let seenSubmitted = false;
  const hasDraft = draft.trim().length > 0;
  const isPanel = variant === 'panel';

  return (
    <div
      className={
        isPanel
          ? 'flex h-full min-h-0 flex-col bg-[#FCFBF9]'
          : 'overflow-hidden rounded-xl border border-[#E7E5E4] bg-[#FCFBF9] shadow-xs'
      }
    >
      {/* Header — 44px in panel mode to align seamlessly with the preview toolbar hairline */}
      <div
        className={`flex shrink-0 items-center justify-between gap-2 border-b border-[#E7E5E4] bg-[#FAF9F7] ${
          isPanel ? 'h-11 pl-4 pr-2' : 'flex-wrap px-4 py-2.5'
        }`}
      >
        <div className="flex items-center gap-2 text-xs font-semibold text-stone-900">
          {!isPanel && <MessageSquare className="h-3.5 w-3.5 text-stone-500" />}
          <span>
            Review notes
            {comments.length > 0 && (
              <span className="ml-1 font-medium text-[#6B6560]">· {comments.length}</span>
            )}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {!isPanel && !readOnly && (
            <span className="text-[11px] text-[#6B6560]">
              <span className="hidden sm:inline">Notes with editors · not sent to Halley AI</span>
              <span className="sm:hidden">Not sent to Halley AI</span>
            </span>
          )}
          {onHide &&
            (isPanel ? (
              <button
                type="button"
                onClick={onHide}
                aria-label="Close review notes"
                className="flex h-11 w-11 items-center justify-center rounded-lg text-stone-600 transition hover:bg-stone-200/70 hover:text-stone-900 md:h-8 md:w-8"
              >
                <X className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onHide}
                className="text-[11px] font-medium text-[#6B6560] hover:text-stone-900"
              >
                Hide
              </button>
            ))}
        </div>
      </div>

      {/* Optional pinned status banner (e.g. Changes requested by Hannah Lin · 7:41 AM) */}
      {isPanel && statusBanner}

      {/* Messages */}
      <div
        className={`divide-y divide-stone-100 ${
          isPanel ? 'flex-1 min-h-0 overflow-y-auto' : ''
        }`}
      >
        {loading ? (
          <div className="flex items-center gap-2 px-4 py-4 text-xs text-[#6B6560]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-600" />
            Loading review notes…
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 px-4 py-3.5 text-xs text-amber-900"
          >
            <span>Couldn&apos;t load review notes.</span>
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
          <p className="px-4 py-4 text-xs text-[#6B6560]">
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
              <div
                key={c.id}
                className={`flex items-start gap-2.5 px-4 py-3.5 ${
                  isFeedback ? 'bg-amber-50/70' : ''
                }`}
              >
                <div
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                    c.authorRole === 'contributor'
                      ? 'bg-stone-200 text-stone-700'
                      : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {initialsOf(c.authorName)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-stone-900">{c.authorName}</span>
                    {badge ? (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    ) : c.authorRole === 'editor' ? (
                      <span className="text-[11px] text-[#6B6560]">· Editor</span>
                    ) : null}
                    <span className="text-[11px] text-[#6B6560]">
                      {badge ? '' : '· '}
                      {new Date(c.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p
                    className={`mt-1 whitespace-pre-wrap text-[13px] leading-relaxed ${
                      isFeedback
                        ? 'border-l-2 border-amber-500 pl-2.5 text-stone-900'
                        : 'text-stone-800'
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

      {/* Multi-line auto-growing reply composer */}
      {!readOnly && (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="shrink-0 border-t border-[#E7E5E4] bg-[#FAF9F7] px-3.5 py-3"
        >
          {sendError && (
            <p role="alert" className="mb-2 text-xs font-medium text-red-700">
              {sendError}
            </p>
          )}
          <p className="mb-1.5 text-[11px] text-[#6B6560]">
            Notes with editors · not sent to Halley AI
          </p>
          <div className="flex items-end gap-2 rounded-xl border border-stone-300 bg-white p-1.5 pl-3 focus-within:border-amber-600">
            <label htmlFor={`proposal-reply-${sessionId}`} className="sr-only">
              Reply on review notes
            </label>
            <textarea
              ref={textareaRef}
              id={`proposal-reply-${sessionId}`}
              rows={1}
              maxLength={2000}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={sending}
              placeholder={
                isContributorView
                  ? 'Write a reply or ask a question…'
                  : 'Write a reply…'
              }
              className="max-h-24 min-h-[34px] flex-1 resize-none bg-transparent py-1.5 text-[13px] leading-snug text-stone-900 outline-none placeholder:text-[#6B6560] disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={!hasDraft || sending}
              aria-label="Send reply"
              className={`inline-flex h-11 w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition sm:h-8 sm:w-auto sm:px-3 ${
                hasDraft && !sending
                  ? 'bg-stone-900 text-white hover:bg-stone-800'
                  : 'border border-[#E7E5E4] bg-stone-100 text-stone-500'
              }`}
            >
              {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">Reply</span>
            </button>
          </div>
          {draft.length > 1800 && (
            <p className="mt-1 text-right text-[11px] text-[#6B6560]">{draft.length} / 2000</p>
          )}
        </form>
      )}
    </div>
  );
}
