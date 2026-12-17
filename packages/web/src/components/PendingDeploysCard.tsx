import type { EditorSessionDto } from '@halley/shared';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Eye,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { errorMessage } from '../lib/retry.js';
import { SessionLink } from './SessionLink.js';

interface Props {
  sessions: EditorSessionDto[];
  onOpenSession: (id: string) => void;
  onRefresh: () => Promise<void>;
}

/**
 * Dashboard card for edits that have merged to GitHub (`status === 'merged'`) but whose live
 * website deploy hasn't been confirmed yet. Optimized for a single pending edit (the common case)
 * while scaling cleanly to multiple. Hidden completely when nothing is awaiting verification.
 */
export function PendingDeploysCard({ sessions, onOpenSession, onRefresh }: Props) {
  const [retryingIds, setRetryingIds] = useState<Record<string, boolean>>({});
  const [retryErrors, setRetryErrors] = useState<Record<string, string>>({});
  const [expandedTech, setExpandedTech] = useState<Record<string, boolean>>({});

  const pending = sessions
    .filter((s) => s.status === 'merged')
    .sort((a, b) => {
      const ta = new Date(a.mergedAt || a.lastActiveAt).getTime();
      const tb = new Date(b.mergedAt || b.lastActiveAt).getTime();
      return tb - ta;
    });

  // Gently poll while a live update verification is pending so the card clears automatically
  // as soon as the server's background retry confirms the live site updated.
  const hasPending = pending.length > 0;
  useEffect(() => {
    if (!hasPending) return;
    const timer = window.setInterval(() => {
      void onRefresh();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [hasPending, onRefresh]);

  if (pending.length === 0) return null;

  const handleRetry = async (s: EditorSessionDto) => {
    if (retryingIds[s.id]) return;
    setRetryingIds((prev) => ({ ...prev, [s.id]: true }));
    setRetryErrors((prev) => {
      const next = { ...prev };
      delete next[s.id];
      return next;
    });
    try {
      await api.retryDeploy(s.id);
      await onRefresh();
    } catch (err) {
      setRetryErrors((prev) => ({ ...prev, [s.id]: errorMessage(err) }));
    } finally {
      setRetryingIds((prev) => ({ ...prev, [s.id]: false }));
    }
  };

  const toggleTech = (id: string) =>
    setExpandedTech((prev) => ({ ...prev, [id]: !prev[id] }));

  if (pending.length === 1) {
    const s = pending[0]!;
    const isChecking = s.publishState === 'deploying_pages' || Boolean(retryingIds[s.id]);
    const isFailed = s.publishState === 'failed_deploy';
    const canRetry = s.canPublish !== false;
    const err = retryErrors[s.id];
    const showTech = Boolean(expandedTech[s.id]);

    return (
      <section
        aria-label="Waiting for your website to update"
        className="mt-6 rounded-2xl border border-amber-200 bg-[#FFFDF7] p-4 shadow-xs sm:px-5 sm:py-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {isChecking ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-700" />
            ) : (
              <Clock className="h-4 w-4 shrink-0 text-amber-700" />
            )}
            <span className="text-sm font-semibold text-stone-900">
              Waiting for your website to update
            </span>
          </div>
          {isChecking && (
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
              Checking now…
            </span>
          )}
        </div>

        <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
          <SessionLink
            sessionId={s.id}
            onOpen={() => onOpenSession(s.id)}
            className="font-medium text-stone-900 hover:text-amber-800"
          >
            {s.title}
          </SessionLink>
          <span className="text-xs text-stone-500">
            {s.ownerName}
            {s.mergedAt
              ? ` · submitted ${new Date(s.mergedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
              : ''}
          </span>
        </div>

        <p className="mt-1 text-xs text-stone-600">
          Your changes are saved. Halley is confirming they appear on your live website.
        </p>
        {err && <p className="mt-1 text-xs text-red-600">{err}</p>}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-amber-200/60 pt-2.5">
          <button
            type="button"
            onClick={() => toggleTech(s.id)}
            className="inline-flex items-center gap-1 text-xs font-medium text-stone-500 hover:text-stone-800"
          >
            {showTech ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            Technical details
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <SessionLink
              sessionId={s.id}
              onOpen={() => onOpenSession(s.id)}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-stone-600 hover:bg-amber-100/50 hover:text-stone-900"
            >
              <Eye className="h-3.5 w-3.5" />
              View details
            </SessionLink>
            {canRetry && (
              <button
                type="button"
                disabled={isChecking}
                onClick={() => void handleRetry(s)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 shadow-2xs transition hover:bg-stone-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isChecking ? 'animate-spin' : ''}`} />
                {isChecking ? 'Checking…' : 'Check again'}
              </button>
            )}
          </div>
        </div>

        {showTech && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50/80 px-3 py-2 text-[11px] text-stone-600">
            <div className="flex flex-wrap items-center gap-2">
              {s.mergedSha && (
                <span>
                  Update ID{' '}
                  <code className="rounded border border-stone-200 bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-stone-700">
                    {s.mergedSha.slice(0, 7)}
                  </code>
                </span>
              )}
              {s.publishError && <span className="text-stone-500">· {s.publishError}</span>}
            </div>
            <div className="flex items-center gap-3">
              {isFailed && canRetry && (
                <button
                  type="button"
                  disabled={isChecking}
                  onClick={() => void handleRetry(s)}
                  className="font-semibold text-stone-800 underline underline-offset-2 hover:text-stone-950 disabled:opacity-50"
                >
                  Retry
                </button>
              )}
              {s.prUrl && (
                <a
                  href={s.prUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-stone-700 underline underline-offset-2 hover:text-stone-950"
                >
                  View on GitHub
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>
        )}
      </section>
    );
  }

  return (
    <section
      aria-label="Waiting for your website to update"
      className="mt-6 rounded-2xl border border-amber-200 bg-[#FFFDF7] shadow-xs"
    >
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-5">
        <Clock className="h-4 w-4 shrink-0 text-amber-700" />
        <span className="min-w-0 flex-1 text-sm text-stone-700">
          <span className="font-semibold text-stone-900">Waiting for your website to update</span>
          <span className="text-stone-500"> · Halley checks automatically in the background</span>
        </span>
        <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
          {pending.length} pending
        </span>
      </div>

      <ul className="divide-y divide-amber-200/50 border-t border-amber-200/60 px-4 sm:px-5">
        {pending.map((s) => {
          const isChecking = s.publishState === 'deploying_pages' || Boolean(retryingIds[s.id]);
          const isFailed = s.publishState === 'failed_deploy';
          const canRetry = s.canPublish !== false;
          const err = retryErrors[s.id];
          const showTech = Boolean(expandedTech[s.id]);

          return (
            <li key={s.id} className="py-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <SessionLink
                      sessionId={s.id}
                      onOpen={() => onOpenSession(s.id)}
                      className="truncate text-sm font-medium text-stone-900 hover:text-amber-800"
                    >
                      {s.title}
                    </SessionLink>
                    {isChecking && (
                      <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                        Checking now…
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-stone-500">
                    {s.ownerName}
                    {s.mergedAt
                      ? ` · submitted ${new Date(s.mergedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
                      : ''}
                  </p>
                  {err && <p className="mt-1 text-xs text-red-600">{err}</p>}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => toggleTech(s.id)}
                    className="inline-flex items-center gap-0.5 text-xs font-medium text-stone-500 hover:text-stone-800"
                  >
                    {showTech ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    Technical details
                  </button>
                  {canRetry && (
                    <button
                      type="button"
                      disabled={isChecking}
                      onClick={() => void handleRetry(s)}
                      className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-800 shadow-2xs transition hover:bg-stone-50 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${isChecking ? 'animate-spin' : ''}`} />
                      {isChecking ? 'Checking…' : 'Check again'}
                    </button>
                  )}
                </div>
              </div>

              {showTech && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50/80 px-3 py-1.5 text-[11px] text-stone-600">
                  <div className="flex flex-wrap items-center gap-2">
                    {s.mergedSha && (
                      <span>
                        Update ID{' '}
                        <code className="rounded border border-stone-200 bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-stone-700">
                          {s.mergedSha.slice(0, 7)}
                        </code>
                      </span>
                    )}
                    {s.publishError && <span className="text-stone-500">· {s.publishError}</span>}
                  </div>
                  <div className="flex items-center gap-3">
                    {isFailed && canRetry && (
                      <button
                        type="button"
                        disabled={isChecking}
                        onClick={() => void handleRetry(s)}
                        className="font-semibold text-stone-800 underline underline-offset-2 hover:text-stone-950 disabled:opacity-50"
                      >
                        Retry
                      </button>
                    )}
                    {s.prUrl && (
                      <a
                        href={s.prUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-stone-700 underline underline-offset-2 hover:text-stone-950"
                      >
                        View on GitHub
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
