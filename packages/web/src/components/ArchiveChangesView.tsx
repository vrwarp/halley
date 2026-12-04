import type { EditorSessionDto, PublishSnapshotDto } from '@halley/shared';
import { ArrowLeft, Camera, Copy, Eye, Loader2, MessageSquare, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { reportIgnored } from '../lib/retry.js';
import { ProposalThread } from './ProposalThread.js';
import { ARCHIVE_REVIEW_LABELS, VisualReview } from './VisualReview.js';

interface Props {
  session: EditorSessionDto;
  isMobile: boolean;
  onBack: () => void;
  onBrowse: () => void;
  onContinueEditing: () => void;
  onUndo?: () => void;
}

type SnapshotState =
  | { kind: 'loading' }
  | { kind: 'ready'; snapshot: PublishSnapshotDto }
  | { kind: 'capturing' }
  | { kind: 'none' }
  | { kind: 'error' };

/**
 * First screen of a published archive: the before/after screenshots recorded when it was
 * published, with "Browse this version" to open the full (read-only) site preview.
 */
export function ArchiveChangesView({ session, isMobile, onBack, onBrowse, onContinueEditing, onUndo }: Props) {
  const [state, setState] = useState<SnapshotState>({ kind: 'loading' });
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>(isMobile ? 'mobile' : 'desktop');
  const [continuing, setContinuing] = useState(false);
  const [showArchiveThread, setShowArchiveThread] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      try {
        const res = await api.getPublishSnapshot(session.id);
        if (cancelled) return;
        if (res.snapshot) {
          // Show the capture time in the viewer's own locale/time zone
          const captured = new Date(res.snapshot.capturedAt).toLocaleString();
          const pages = res.snapshot.pages;
          const stamp = (list: typeof pages.desktop = []) => list.map((p) => ({ ...p, liveTimestamp: captured }));
          setState({
            kind: 'ready',
            snapshot: { ...res.snapshot, pages: { desktop: stamp(pages.desktop), mobile: stamp(pages.mobile) } },
          });
        } else if (res.capturing) {
          // Just published: the recording is still being written
          setState({ kind: 'capturing' });
          timer = setTimeout(() => void load(), 4_000);
        } else {
          setState({ kind: 'none' });
        }
      } catch (err) {
        reportIgnored(err, 'loading publish snapshot failed');
        if (!cancelled) setState({ kind: 'error' });
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [session.id]);

  const publishedAt = session.mergedAt ?? session.archivedAt;
  const meta = [
    session.ownerName,
    publishedAt ? new Date(publishedAt).toLocaleString() : null,
    session.mergedSha ? session.mergedSha.slice(0, 7) : null,
  ].filter(Boolean);

  const browseButton = (
    <button
      type="button"
      onClick={onBrowse}
      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-2 text-sm font-semibold text-white hover:bg-stone-800"
    >
      <Eye className="h-4 w-4" />
      Browse this version
    </button>
  );

  return (
    <div className="fixed inset-0 z-[45] flex flex-col bg-[#FAF9F7]">
      <header className="shrink-0 border-b border-[#E7E5E4] bg-white px-3 py-2.5 sm:px-4">
        <div className="flex items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900"
            title="Back to edits"
            aria-label="Back to edits"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-sm font-semibold text-stone-900">{session.title}</h1>
              <span className="shrink-0 rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-600">
                {session.status === 'merged' ? 'Merged (deploy pending)' : 'Published'}
              </span>
            </div>
            <p className="truncate text-xs text-stone-500">{meta.join(' · ')}</p>
          </div>
          {!isMobile && (
            <div className="flex shrink-0 items-center gap-2">
              {onUndo && (
                <button
                  type="button"
                  onClick={onUndo}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-700 hover:border-red-300 hover:text-red-700"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Undo publication
                </button>
              )}
              <button
                type="button"
                disabled={continuing}
                onClick={() => {
                  setContinuing(true);
                  onContinueEditing();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-50 disabled:opacity-60"
              >
                <Copy className="h-3.5 w-3.5" />
                Continue editing
              </button>
              {browseButton}
            </div>
          )}
        </div>
        {isMobile && (
          <div className="mt-2.5 flex items-center gap-2">
            <div className="flex-1 [&>button]:w-full">{browseButton}</div>
            <button
              type="button"
              disabled={continuing}
              onClick={() => {
                setContinuing(true);
                onContinueEditing();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-2 text-sm font-semibold text-stone-800 disabled:opacity-60"
            >
              <Copy className="h-4 w-4" />
              Continue
            </button>
            {onUndo && (
              <button
                type="button"
                onClick={onUndo}
                aria-label="Undo publication"
                title="Undo publication"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-700"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
      </header>

      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl px-4 py-5 space-y-4">
          {(session.proposalCommentCount ?? 0) > 0 && (
            showArchiveThread ? (
              <ProposalThread
                sessionId={session.id}
                readOnly
                onHide={() => setShowArchiveThread(false)}
                authorName={session.ownerName}
              />
            ) : (
              <button
                type="button"
                onClick={() => setShowArchiveThread(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-[#E7E5E4] bg-white px-3.5 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50"
              >
                <MessageSquare className="h-3.5 w-3.5 text-stone-500" />
                Review thread ({session.proposalCommentCount})
              </button>
            )
          )}
          {state.kind === 'loading' && (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-stone-500">
              <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
              Loading what changed…
            </div>
          )}

          {state.kind === 'capturing' && (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-stone-500">
              <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
              Recording before/after screenshots of this publication…
            </div>
          )}

          {(state.kind === 'none' || state.kind === 'error') && (
            <div className="mx-auto max-w-md rounded-2xl border border-stone-200 bg-white p-6 text-center">
              <Camera className="mx-auto h-6 w-6 text-stone-400" />
              <h2 className="mt-3 text-sm font-semibold text-stone-900">
                {state.kind === 'error'
                  ? "Couldn't load the before/after screenshots"
                  : 'No before/after screenshots for this edit'}
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-stone-500">
                {state.kind === 'error'
                  ? 'You can still browse the site exactly as it was published.'
                  : 'Screenshots are recorded for edits published from now on. You can still browse the site exactly as it was published.'}
              </p>
              <div className="mt-4 flex justify-center">{browseButton}</div>
            </div>
          )}

          {state.kind === 'ready' && (
            <>
              <p className="mb-3 text-xs text-stone-500">
                What this edit changed on the live site: <span className="font-medium text-stone-700">Before</span> is
                the site just before publishing, <span className="font-medium text-stone-700">After</span> is this
                edit.
              </p>
              <VisualReview
                cards={[]}
                hideChangeCards
                pages={state.snapshot.pages[viewport] ?? []}
                targetRoutes={state.snapshot.routes}
                isUndoMode={false}
                excludedPaths={{}}
                screenshotsEnabled
                screenshotViewport={viewport}
                onSelectScreenshotViewport={setViewport}
                labels={ARCHIVE_REVIEW_LABELS}
              />
            </>
          )}
        </div>
      </main>
    </div>
  );
}
