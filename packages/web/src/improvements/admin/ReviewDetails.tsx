import type { ReviewItem } from '@halley/shared';

function verdict(value: boolean | null, yes: string, no: string, unknown: string): { text: string; tone: string } {
  if (value === null) return { text: unknown, tone: 'border-stone-200 bg-stone-50 text-stone-600' };
  return value
    ? { text: yes, tone: 'border-emerald-200/70 bg-emerald-50 text-emerald-800' }
    : { text: no, tone: 'border-amber-200 bg-amber-50 text-amber-900' };
}

export function Verdicts({ item }: { item: Pick<ReviewItem, 'checksPassed' | 'reviewerOk'> }) {
  const checks = verdict(item.checksPassed, 'Checks passed', 'Checks did not pass', 'Checks not known yet');
  const reviewer = verdict(item.reviewerOk, 'Reviewer has no concerns', 'Reviewer has concerns', 'Reviewer has not answered yet');
  return (
    <>
      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${checks.tone}`}>{checks.text}</span>
      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${reviewer.tone}`}>{reviewer.text}</span>
    </>
  );
}

export function sizeWords(item: Pick<ReviewItem, 'files' | 'additions' | 'deletions'>): string {
  return `${item.files} ${item.files === 1 ? 'file' : 'files'}, +${item.additions} −${item.deletions}`;
}

/** The technical side of a change, collapsed until someone asks for it. */
export function TechnicalDetails({ item }: { item: ReviewItem }) {
  return (
    <details className="mt-3 rounded-xl border border-stone-200 bg-[#FAF9F7] text-xs text-stone-700" data-testid="technical-details">
      <summary className="cursor-pointer select-none px-3 py-2 font-semibold text-stone-800">Technical details</summary>
      <div className="space-y-3 border-t border-stone-200 px-3 py-3">
        <div className="flex flex-wrap gap-1.5">
          <Verdicts item={item} />
        </div>
        <p>
          Size: {sizeWords(item)}
          {item.prNumber ? ` · pull request #${item.prNumber}${item.prDraft ? ' (draft)' : ''}` : ' · no pull request yet'}
        </p>
        {item.reviewerConcerns.length > 0 && (
          <div>
            <p className="font-semibold text-stone-800">The reviewer&rsquo;s concerns</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {item.reviewerConcerns.map((c, i) => (
                <li key={i} className="[overflow-wrap:anywhere]">
                  {c}
                </li>
              ))}
            </ul>
          </div>
        )}
        {item.changedTests.length > 0 && (
          <div>
            <p className="font-semibold text-amber-900">Existing tests it modifies or deletes</p>
            <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
              {item.changedTests.map((p) => (
                <li key={p} className="break-all">
                  {p}
                </li>
              ))}
            </ul>
          </div>
        )}
        {item.paths.length > 0 && (
          <div>
            <p className="font-semibold text-stone-800">Files</p>
            <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto font-mono text-[11px]">
              {item.paths.map((p) => (
                <li key={p} className="break-all">
                  {p}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}
