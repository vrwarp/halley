import type { ReviewItem } from '@halley/shared';
import { ExternalLink } from 'lucide-react';
import { improvementsApi } from '../api.js';
import { LoadState } from '../Dialog.js';
import { useImprovements } from '../ImprovementsContext.js';
import { Card } from '../PageShell.js';
import { useLoad } from '../useLoad.js';
import { CHANGE_STATE_WORDS, formatDate } from '../wording.js';
import { TechnicalDetails, Verdicts, sizeWords } from './ReviewDetails.js';

function ReviewRow({ item, onOpenReport }: { item: ReviewItem; onOpenReport: (id: string) => void }) {
  return (
    <li className="px-4 py-4 sm:px-5" data-testid={`review-item-${item.reportNumber}`}>
      <div className="flex items-start gap-3">
        <span
          aria-label={`Merge order ${item.order}`}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-stone-900 text-xs font-bold text-white"
        >
          {item.order}
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-semibold text-stone-900">{item.summary || item.title}</p>
          <p className="mt-0.5 text-xs text-stone-600">
            <button type="button" onClick={() => onOpenReport(item.reportId)} className="underline underline-offset-2 hover:text-stone-900">
              Report {item.reportNumber}
            </button>
            {' · '}
            {CHANGE_STATE_WORDS[item.state]} · {sizeWords(item)} · opened {formatDate(item.openedAt)} (
            {item.ageDays === 0 ? 'today' : `${item.ageDays} ${item.ageDays === 1 ? 'day' : 'days'} ago`})
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Verdicts item={item} />
            {item.disabled && (
              <span className="rounded-full border border-stone-300 bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700">
                Turned off by {item.disabledBy?.name ?? 'someone'}
              </span>
            )}
            {item.blocked && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                Cannot go live; needs a merge
              </span>
            )}
            {item.changedTests.length > 0 && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                Changes {item.changedTests.length} existing {item.changedTests.length === 1 ? 'test' : 'tests'}
              </span>
            )}
            {item.overlapsWith.length > 0 && (
              <span className="rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] font-medium text-stone-700">
                Touches the same files as {item.overlapsWith.map((n) => `Report ${n}`).join(', ')}
              </span>
            )}
          </div>
          {item.prUrl ? (
            <a
              href={item.prUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-flex min-h-[32px] items-center gap-1 text-xs font-semibold text-stone-800 underline underline-offset-2"
            >
              Pull request{item.prNumber ? ` #${item.prNumber}` : ''}
              {item.prDraft ? ' (draft)' : ''} on GitHub
              <ExternalLink className="h-3 w-3" />
            </a>
          ) : (
            <p className="mt-2 text-xs text-stone-500">No pull request yet.</p>
          )}
          <TechnicalDetails item={item} />
        </div>
      </div>
    </li>
  );
}

/** The maintainer's page: outstanding pull requests in the order they are best merged. */
export function ReviewSection() {
  const { openReport } = useImprovements();
  const { data, loading, error, reload } = useLoad(() => improvementsApi.review());
  const groups = data?.groups ?? [];
  const needs = data?.needsMaintainer ?? [];
  const count = groups.reduce((n, g) => n + g.items.length, 0);

  return (
    <section>
      <p className="text-sm text-stone-600">
        For the person who maintains Halley: the pull requests that are waiting, in the order they are best merged.
        {data && (
          <>
            {' '}
            <a
              href={`https://github.com/${data.codeRepo}/pulls`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-stone-800 underline underline-offset-2"
            >
              {data.codeRepo} on GitHub <ExternalLink className="h-3 w-3" />
            </a>
          </>
        )}
      </p>
      <div className="mt-4">
        <LoadState
          loading={loading}
          error={error}
          onRetry={() => void reload()}
          empty={count === 0 && needs.length === 0}
          emptyText="Nothing is waiting for review."
        >
          {count > 0 && (
            <div className="space-y-3">
              <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-stone-600">Outstanding pull requests ({count})</h2>
              {groups.map((g, i) =>
                g.chained && g.items.length > 1 ? (
                  <div key={i} className="overflow-hidden rounded-2xl border-2 border-stone-300 bg-white" data-testid="review-chain">
                    <p className="border-b border-stone-200 bg-stone-100 px-4 py-2 text-xs font-semibold text-stone-800 sm:px-5">
                      A chain of {g.items.length}: merge these together, in this order
                    </p>
                    <ul className="divide-y divide-stone-100">
                      {g.items.map((item) => (
                        <ReviewRow key={item.changeId} item={item} onOpenReport={openReport} />
                      ))}
                    </ul>
                  </div>
                ) : (
                  <ul key={i} className="divide-y divide-stone-100 overflow-hidden rounded-2xl border border-[#E7E5E4] bg-white">
                    {g.items.map((item) => (
                      <ReviewRow key={item.changeId} item={item} onOpenReport={openReport} />
                    ))}
                  </ul>
                ),
              )}
            </div>
          )}
          {needs.length > 0 && (
            <Card className="mt-5">
              <h2 className="text-base font-semibold text-stone-900">Reports the developer could not fix itself</h2>
              <ul className="mt-3 divide-y divide-stone-100">
                {needs.map((n) => (
                  <li key={n.reportId} className="py-3">
                    <button
                      type="button"
                      onClick={() => openReport(n.reportId)}
                      className="text-left text-sm font-semibold text-stone-900 underline-offset-2 hover:underline"
                    >
                      Report {n.reportNumber}: {n.title}
                    </button>
                    <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-stone-600 [overflow-wrap:anywhere]">{n.message}</p>
                    <p className="mt-1 text-[11px] text-stone-400">Since {formatDate(n.since)}</p>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </LoadState>
      </div>
    </section>
  );
}
