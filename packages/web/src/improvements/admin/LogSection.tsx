import { improvementsApi } from '../api.js';
import { LoadState } from '../Dialog.js';
import { useLoad } from '../useLoad.js';
import { formatDateTime } from '../wording.js';

/** Who did what, newest first (the audit log). */
export function LogSection() {
  const { data, loading, error, reload } = useLoad(() => improvementsApi.audit());
  const rows = data ?? [];
  return (
    <section>
      <p className="text-sm text-stone-600">Everything people and Halley itself did about improvements, newest first.</p>
      <div className="mt-4">
        <LoadState loading={loading} error={error} onRetry={() => void reload()} empty={rows.length === 0} emptyText="Nothing has happened yet.">
          <ul className="divide-y divide-stone-100 overflow-hidden rounded-2xl border border-[#E7E5E4] bg-white" data-testid="audit-log">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:items-baseline sm:gap-4">
                <span className="shrink-0 text-xs tabular-nums text-stone-500 sm:w-36">{formatDateTime(row.at)}</span>
                <span className="min-w-0 flex-1 text-sm text-stone-800 [overflow-wrap:anywhere]">
                  {row.summary}
                  {row.reportNumber !== null && !row.summary.includes(`Report ${row.reportNumber}`) ? ` (Report ${row.reportNumber})` : ''}
                  {row.technical && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-xs font-medium text-stone-600">Technical detail</summary>
                      <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-stone-50 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-stone-700 [overflow-wrap:anywhere]">
                        {row.technical}
                      </pre>
                    </details>
                  )}
                </span>
                <span className="shrink-0 font-mono text-[11px] text-stone-400">{row.action}</span>
              </li>
            ))}
          </ul>
        </LoadState>
      </div>
    </section>
  );
}
