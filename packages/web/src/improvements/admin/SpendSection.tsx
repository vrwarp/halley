import { useState } from 'react';
import { improvementsApi } from '../api.js';
import { LoadState } from '../Dialog.js';
import { useImprovements } from '../ImprovementsContext.js';
import { Card } from '../PageShell.js';
import { useLoad } from '../useLoad.js';
import { formatUsd } from '../wording.js';

function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** What the developer has cost: today against the daily cap, the month, per report and per person. */
export function SpendSection() {
  const { openReport } = useImprovements();
  const [month, setMonth] = useState(thisMonth());
  const { data, loading, error, reload } = useLoad(() => improvementsApi.spend(month), month);
  const share = data && data.dailyCapUsd > 0 ? Math.min(1, data.todayUsd / data.dailyCapUsd) : 0;

  return (
    <section>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-xl text-sm text-stone-600">
          What the developer has used, in US dollars at list price. This counts use that the shared subscription already covers.
        </p>
        <div>
          <label htmlFor="spend-month" className="mb-1 block text-xs font-semibold text-stone-700">
            Month
          </label>
          <input
            id="spend-month"
            type="month"
            value={month}
            max={thisMonth()}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
            className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
          />
        </div>
      </div>
      <div className="mt-4">
        <LoadState loading={loading} error={error} onRetry={() => void reload()}>
          {data && (
            <div className="space-y-5">
              <div className="grid gap-5 sm:grid-cols-2">
                <Card>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">Today</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-stone-900" data-testid="spend-today">
                    {formatUsd(data.todayUsd)} <span className="text-sm font-medium text-stone-500">of {formatUsd(data.dailyCapUsd)}</span>
                  </p>
                  <div
                    role="meter"
                    aria-label="Used today of the daily cap"
                    aria-valuemin={0}
                    aria-valuemax={data.dailyCapUsd}
                    aria-valuenow={Math.min(data.todayUsd, data.dailyCapUsd)}
                    className="mt-3 h-2 overflow-hidden rounded-full bg-stone-100"
                  >
                    <div className={`h-full rounded-full ${share >= 1 ? 'bg-amber-600' : 'bg-stone-700'}`} style={{ width: `${Math.round(share * 100)}%` }} />
                  </div>
                  <p className="mt-2 text-xs text-stone-500">
                    {share >= 1 ? 'The daily cap is reached. The developer continues tomorrow.' : 'The developer stops for the day when the cap is reached.'}
                  </p>
                </Card>
                <Card>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">Month {data.month}</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-stone-900" data-testid="spend-month-total">
                    {formatUsd(data.monthTotalUsd)}
                  </p>
                  <p className="mt-2 text-xs text-stone-500">
                    Across {data.byReport.length} {data.byReport.length === 1 ? 'report' : 'reports'}.
                  </p>
                </Card>
              </div>

              <Card>
                <h2 className="text-base font-semibold text-stone-900">By report</h2>
                {data.byReport.length === 0 ? (
                  <p className="mt-3 text-sm text-stone-500">Nothing was spent in this month.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-stone-100">
                    {data.byReport.map((r) => (
                      <li key={r.reportId} className="flex items-baseline justify-between gap-3 py-2.5 text-sm">
                        <span className="min-w-0">
                          {r.reportNumber !== null ? (
                            <button type="button" onClick={() => openReport(r.reportId)} className="text-left font-medium text-stone-900 underline-offset-2 hover:underline">
                              Report {r.reportNumber}: {r.title}
                            </button>
                          ) : (
                            <span className="font-medium text-stone-900">{r.title}</span>
                          )}
                          {r.reporter && <span className="block text-xs text-stone-500">{r.reporter.name}</span>}
                        </span>
                        <span className="shrink-0 font-semibold tabular-nums text-stone-900">{formatUsd(r.usd)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card>
                <h2 className="text-base font-semibold text-stone-900">By person</h2>
                {data.byPerson.length === 0 ? (
                  <p className="mt-3 text-sm text-stone-500">Nothing was spent in this month.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-stone-100">
                    {data.byPerson.map((p) => (
                      <li key={p.person.email} className="flex items-baseline justify-between gap-3 py-2.5 text-sm">
                        <span className="min-w-0">
                          <span className="font-medium text-stone-900">{p.person.name}</span>
                          <span className="block text-xs text-stone-500">
                            {p.reports} {p.reports === 1 ? 'report' : 'reports'}
                          </span>
                        </span>
                        <span className="shrink-0 font-semibold tabular-nums text-stone-900">{formatUsd(p.usd)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          )}
        </LoadState>
      </div>
    </section>
  );
}
