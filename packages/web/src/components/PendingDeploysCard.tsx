import type { EditorSessionDto } from '@halley/shared';
import { Clock, ExternalLink, Eye, Loader2, RefreshCw } from 'lucide-react';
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
 * while scaling cleanly to multiple. Hidden completely when nothing is awaiting deploy verification.
 */
export function PendingDeploysCard({ sessions, onOpenSession, onRefresh }: Props) {
  const [retryingIds, setRetryingIds] = useState<Record<string, boolean>>({});
  const [retryErrors, setRetryErrors] = useState<Record<string, string>>({});

  const pending = sessions
    .filter((s) => s.status === 'merged')
    .sort((a, b) => {
      const ta = new Date(a.mergedAt || a.lastActiveAt).getTime();
      const tb = new Date(b.mergedAt || b.lastActiveAt).getTime();
      return tb - ta;
    });

  // Gently poll while a deploy verification is pending so the card clears automatically
  // as soon as the server's background retry confirms the live deploy.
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

  if (pending.length === 1) {
    const s = pending[0]!;
    const isChecking = s.publishState === 'deploying_pages' || Boolean(retryingIds[s.id]);
    const canRetry = s.canPublish !== false;
    const err = retryErrors[s.id];

    return (
      <section
        aria-label="Pending live site deploy"
        className="mt-6 rounded-2xl border border-amber-200 bg-white p-4 shadow-xs sm:px-5 sm:py-4"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {isChecking ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-700" />
              ) : (
                <Clock className="h-4 w-4 shrink-0 text-amber-700" />
              )}
              <span className="text-sm font-semibold text-stone-900">
                {s.publishState === 'failed_deploy'
                  ? 'Live site deploy verification pending'
                  : 'Waiting for live site deploy'}
              </span>
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                {isChecking ? 'Checking now…' : 'Auto-retrying'}
              </span>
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
                {s.mergedSha ? ` · ${s.mergedSha.slice(0, 7)}` : ''}
                {s.mergedAt ? ` · merged ${new Date(s.mergedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}
              </span>
            </div>

            <p className="mt-1 text-xs text-stone-600">
              {s.publishError ||
                'Merged to GitHub — Halley is automatically re-checking the live website deploy in the background.'}
            </p>
            {err && <p className="mt-1 text-xs text-red-600">{err}</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {canRetry && (
              <button
                type="button"
                disabled={isChecking}
                onClick={() => void handleRetry(s)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isChecking ? 'animate-spin' : ''}`} />
                {isChecking ? 'Checking…' : s.deployRerunAvailable ? 'Retry deploy' : 'Retry deploy check'}
              </button>
            )}
            <SessionLink
              sessionId={s.id}
              onOpen={() => onOpenSession(s.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              <Eye className="h-3.5 w-3.5" />
              View archive
            </SessionLink>
            {s.prUrl && (
              <a
                href={s.prUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-600 hover:bg-stone-50"
              >
                GitHub
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Pending live site deploys"
      className="mt-6 rounded-2xl border border-amber-200 bg-white shadow-xs"
    >
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-5">
        <Clock className="h-4 w-4 shrink-0 text-amber-700" />
        <span className="min-w-0 flex-1 text-sm text-stone-700">
          <span className="font-semibold text-stone-900">Waiting for live site deploy</span>
          <span className="text-stone-500"> · Halley re-checks automatically in the background</span>
        </span>
        <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
          {pending.length} pending
        </span>
      </div>

      <ul className="divide-y divide-stone-100 border-t border-stone-100 px-4 sm:px-5">
        {pending.map((s) => {
          const isChecking = s.publishState === 'deploying_pages' || Boolean(retryingIds[s.id]);
          const canRetry = s.canPublish !== false;
          const err = retryErrors[s.id];

          return (
            <li
              key={s.id}
              className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <SessionLink
                    sessionId={s.id}
                    onOpen={() => onOpenSession(s.id)}
                    className="truncate text-sm font-medium text-stone-900 hover:text-amber-800"
                  >
                    {s.title}
                  </SessionLink>
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800 border border-amber-200">
                    {isChecking ? 'Checking now…' : 'Auto-retrying'}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-stone-500">
                  {s.ownerName}
                  {s.mergedSha ? ` · ${s.mergedSha.slice(0, 7)}` : ''}
                  {s.mergedAt ? ` · merged ${new Date(s.mergedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}
                </p>
                {err && <p className="mt-1 text-xs text-red-600">{err}</p>}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {canRetry && (
                  <button
                    type="button"
                    disabled={isChecking}
                    onClick={() => void handleRetry(s)}
                    className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${isChecking ? 'animate-spin' : ''}`} />
                    {isChecking ? 'Checking…' : s.deployRerunAvailable ? 'Retry deploy' : 'Retry deploy check'}
                  </button>
                )}
                <SessionLink
                  sessionId={s.id}
                  onOpen={() => onOpenSession(s.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
                >
                  <Eye className="h-3 w-3" />
                  View archive
                </SessionLink>
                {s.prUrl && (
                  <a
                    href={s.prUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2 py-1 text-xs font-medium text-stone-600 hover:bg-stone-50"
                  >
                    GitHub
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
