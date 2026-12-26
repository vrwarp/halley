import type { PageRequestMetadata, PageVisibility } from '@halley/shared';
import { entryVisibility, VISIBILITY_LABEL } from '../lib/pageVisibility.js';
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Clock,
  EyeOff,
  FilePlus,
  Loader2,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';

interface Props {
  pageRequest: PageRequestMetadata;
  liveVisibility?: PageVisibility;
  persona: 'non-technical' | 'developer';
  canEdit: boolean;
  spendCapped: boolean;
  onNavigateRoute: (route: string) => void;
  onRetry: (pageRequestId: string) => Promise<void>;
  onDelete: (route: string) => Promise<void>;
}

export function pageStatusText(status: PageRequestMetadata['status']): string {
  switch (status) {
    case 'created':
      return 'Starter page created…';
    case 'queued':
      return 'Up next — Halley will write this as soon as it finishes the current step';
    case 'writing':
      return 'Writing page content…';
    case 'photo':
      return 'Optimizing & adding hero photo…';
    case 'menu':
      return 'Updating navigation menu…';
    case 'done':
      return 'Page ready';
    case 'capped':
      return 'Daily AI budget reached. The page is created; Halley can write its content once there is budget again.';
    case 'failed':
      return "Halley couldn't finish writing this page";
  }
}

export function NewPageCard({
  pageRequest,
  liveVisibility,
  persona,
  canEdit,
  spendCapped,
  onNavigateRoute,
  onRetry,
  onDelete,
}: Props) {
  const [showInstructions, setShowInstructions] = useState(false);
  const [busyAction, setBusyAction] = useState<'retry' | 'delete' | null>(null);
  /** "Delete page" was pressed: the buttons give way to the question, so a slip does not delete a page. */
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // The question belongs to the state it was asked in: if the page moves on (a retry started
  // elsewhere), it must not be waiting there when the page fails again.
  useEffect(() => setConfirmingDelete(false), [pageRequest.status]);
  const canRecover = canEdit && (pageRequest.status === 'failed' || pageRequest.status === 'capped');

  const visibility = liveVisibility ?? entryVisibility(pageRequest);
  const isUnlisted = visibility !== 'public';
  const isWorking =
    pageRequest.status === 'created' ||
    pageRequest.status === 'writing' ||
    pageRequest.status === 'photo' ||
    pageRequest.status === 'menu';

  const metaParts: string[] = [];
  if (isUnlisted) metaParts.push(VISIBILITY_LABEL[visibility]);
  if (pageRequest.nav.mode === 'group') metaParts.push(`Menu: ${pageRequest.nav.group}`);
  if (pageRequest.styleLikeRoute && pageRequest.styleLikeRoute !== '__blank__') {
    metaParts.push(`Styled like ${pageRequest.styleLikeRoute}`);
  }

  return (
    <div
      data-page-status={pageRequest.status}
      className="rounded-xl border border-stone-200 bg-[#FAF9F7] p-3 text-xs text-stone-700 shadow-xs space-y-2"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <FilePlus className="h-3.5 w-3.5 shrink-0 text-amber-700" />
          <span className="font-semibold text-stone-900 truncate">{pageRequest.title}</span>
        </div>
        <button
          type="button"
          onClick={() => onNavigateRoute(pageRequest.route)}
          title={`Open ${pageRequest.route} in preview`}
          className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[11px] font-medium text-amber-800 hover:bg-amber-100"
        >
          <span>{pageRequest.route}</span>
          <ArrowUpRight className="h-3 w-3" />
        </button>
      </div>

      {metaParts.length > 0 && (
        <p className="flex items-center gap-1.5 text-[11px] text-stone-500">
          {isUnlisted && <EyeOff className="h-3 w-3 shrink-0" />}
          <span>{metaParts.join(' · ')}</span>
        </p>
      )}

      {pageRequest.attachment && (
        <div className="flex items-center gap-2 border-t border-stone-200/70 pt-2">
          {pageRequest.attachment.thumbnailDataUrl && (
            <img
              src={pageRequest.attachment.thumbnailDataUrl}
              alt=""
              className="h-7 w-7 rounded object-cover shrink-0"
            />
          )}
          <span className="truncate text-[11px] text-stone-600">{pageRequest.attachment.filename}</span>
        </div>
      )}

      {pageRequest.purpose && (
        <p className="text-[12px] leading-relaxed text-stone-600 whitespace-pre-wrap">
          {pageRequest.purpose}
        </p>
      )}

      {/* Status bar — shown only while in-flight, queued, or on error/cap */}
      {pageRequest.status !== 'done' && (
        <div
          className={`flex items-center gap-1.5 border-t border-stone-200/70 pt-2 text-[11px] font-medium ${
            pageRequest.status === 'failed'
              ? 'text-red-800'
              : pageRequest.status === 'capped'
                ? 'text-amber-900'
                : 'text-stone-700'
          }`}
        >
          {isWorking && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-amber-700" />}
          {pageRequest.status === 'queued' && <Clock className="h-3 w-3 shrink-0 text-stone-500" />}
          {(pageRequest.status === 'failed' || pageRequest.status === 'capped') && (
            <AlertTriangle className="h-3 w-3 shrink-0" />
          )}
          <span className="min-w-0">
            {pageRequest.status === 'failed' && pageRequest.error
              ? pageRequest.error
              : pageStatusText(pageRequest.status)}
          </span>
        </div>
      )}

      {/* Recovery actions on failed or capped */}
      {canRecover && confirmingDelete && (
        <div role="group" aria-label="Delete this page?" className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="mr-0.5 text-[11px] font-semibold text-stone-900">Delete this page?</span>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={async () => {
              setBusyAction('delete');
              try {
                await onDelete(pageRequest.route);
              } finally {
                setBusyAction(null);
                setConfirmingDelete(false);
              }
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-red-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-800 disabled:opacity-40"
          >
            {busyAction === 'delete' ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Trash2 className="h-3 w-3" />
            )}
            Delete page
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => setConfirmingDelete(false)}
            className="inline-flex items-center rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-40"
          >
            Keep
          </button>
        </div>
      )}
      {canRecover && !confirmingDelete && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            type="button"
            disabled={busyAction !== null || (pageRequest.status === 'capped' && spendCapped)}
            data-help-id="page.retry-content"
            onClick={async () => {
              setBusyAction('retry');
              try {
                await onRetry(pageRequest.pageRequestId);
              } finally {
                setBusyAction(null);
              }
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-stone-800 disabled:opacity-40"
          >
            {busyAction === 'retry' ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RotateCcw className="h-3 w-3" />
            )}
            Try writing content again
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => setConfirmingDelete(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50 disabled:opacity-40"
          >
            <Trash2 className="h-3 w-3" />
            Delete page
          </button>
        </div>
      )}

      {/* Developer persona expandable raw instructions */}
      {persona === 'developer' && pageRequest.instructions && (
        <div className="pt-0.5">
          <button
            type="button"
            onClick={() => setShowInstructions((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-500 hover:text-stone-800"
          >
            {showInstructions ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            Instructions sent to Halley
          </button>
          {showInstructions && (
            <pre className="mt-1.5 max-h-48 overflow-auto rounded-lg border border-stone-200 bg-white p-2 font-mono text-[10px] leading-relaxed text-stone-600 whitespace-pre-wrap">
              {pageRequest.instructions}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
