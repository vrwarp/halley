import type { ImprovementReport, ReportStatus } from '@halley/shared';
import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { improvementsApi } from '../api.js';
import { LoadState } from '../Dialog.js';
import { useImprovements } from '../ImprovementsContext.js';
import { ReportRow } from '../ReportsPage.js';
import { useLoad } from '../useLoad.js';

type Group = 'all' | 'open' | 'waiting' | 'trying' | 'maintainer' | 'done';

const GROUPS: Array<{ id: Group; label: string; statuses: ReportStatus[] | null }> = [
  { id: 'all', label: 'All', statuses: null },
  { id: 'open', label: 'In progress', statuses: ['filed', 'triage', 'queued', 'working', 'reworking'] },
  { id: 'waiting', label: 'Waiting for an answer', statuses: ['question'] },
  { id: 'trying', label: 'Ready to try', statuses: ['live', 'checking', 'ready'] },
  { id: 'maintainer', label: 'Needs the maintainer', statuses: ['needs_maintainer'] },
  { id: 'done', label: 'Finished', statuses: ['released', 'withdrawn', 'closed'] },
];

const SELECT = 'rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-800';

export function filterReports(reports: ImprovementReport[], group: Group, kind: 'any' | 'bug' | 'feature', query: string): ImprovementReport[] {
  const statuses = GROUPS.find((g) => g.id === group)?.statuses ?? null;
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return reports.filter((r) => {
    if (statuses && !statuses.includes(r.status)) return false;
    if (kind !== 'any' && r.kind !== kind) return false;
    if (words.length === 0) return true;
    const hay = `${r.title} ${r.reporter.name} ${r.reporter.email} ${r.onBehalfOf ?? ''} report ${r.number}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Every report on this Halley, with filters. */
export function ReportsSection() {
  const { openReport, openReportDialog } = useImprovements();
  const { data, loading, error, reload } = useLoad(() => improvementsApi.listReports('all'));
  const [group, setGroup] = useState<Group>('all');
  const [kind, setKind] = useState<'any' | 'bug' | 'feature'>('any');
  const [query, setQuery] = useState('');
  const all = data ?? [];
  const shown = useMemo(() => filterReports(all, group, kind, query), [all, group, kind, query]);

  return (
    <section>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="reports-filter-status" className="mb-1 block text-xs font-semibold text-stone-700">
            Show
          </label>
          <select id="reports-filter-status" value={group} onChange={(e) => setGroup(e.target.value as Group)} className={SELECT}>
            {GROUPS.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="reports-filter-kind" className="mb-1 block text-xs font-semibold text-stone-700">
            Kind
          </label>
          <select id="reports-filter-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className={SELECT}>
            <option value="any">Problems and ideas</option>
            <option value="bug">Problems</option>
            <option value="feature">Ideas</option>
          </select>
        </div>
        <div className="min-w-[180px] flex-1">
          <label htmlFor="reports-filter-search" className="mb-1 block text-xs font-semibold text-stone-700">
            Search
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
            <input
              id="reports-filter-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Title, person or number"
              className="w-full rounded-lg border border-stone-300 bg-white py-2 pl-9 pr-3 text-sm text-stone-900"
            />
          </div>
        </div>
        <button
          type="button"
          onClick={() => openReportDialog()}
          className="min-h-[38px] rounded-lg border border-stone-200 bg-white px-3.5 text-xs font-semibold text-stone-800 hover:bg-stone-50"
        >
          File a report for someone
        </button>
      </div>

      <div className="mt-4">
        <LoadState
          loading={loading}
          error={error}
          onRetry={() => void reload()}
          empty={shown.length === 0}
          emptyText={all.length === 0 ? 'Nobody has reported anything yet.' : 'No reports match these filters.'}
        >
          <p className="mb-2 px-1 text-xs text-stone-500">
            {shown.length} of {all.length} {all.length === 1 ? 'report' : 'reports'}
          </p>
          <ul className="divide-y divide-stone-100 overflow-hidden rounded-2xl border border-[#E7E5E4] bg-white">
            {shown.map((r) => (
              <ReportRow key={r.id} report={r} showReporter onOpen={() => openReport(r.id)} />
            ))}
          </ul>
        </LoadState>
      </div>
    </section>
  );
}
