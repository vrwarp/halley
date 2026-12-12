import type { ImprovementReport } from '@halley/shared';
import { ChevronRight, MessageCircleQuestion, Plus } from 'lucide-react';
import { useEffect, useState, type MouseEvent } from 'react';
import { reportsUrl } from '../lib/app-route.js';
import { improvementsApi } from './api.js';
import { LoadState, PrimaryButton } from './Dialog.js';
import { useImprovements } from './ImprovementsContext.js';
import { PageShell, StatusPill } from './PageShell.js';
import { useLoad } from './useLoad.js';
import { REPORT_KIND_WORDS, TONE_CLASS, formatDate, reportStatusTone, reportStatusWords } from './wording.js';

/** One report in a list: number, kind, title, who, and its status in plain words. */
export function ReportRow({ report, showReporter, onOpen }: { report: ImprovementReport; showReporter: boolean; onOpen: () => void }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen();
  };
  const needsAnswer = report.waitingForAnswer && report.mine && report.triageOutcome !== 'contradicts';
  return (
    <li>
      <a
        href={reportsUrl(report.id)}
        onClick={onClick}
        data-testid={`report-row-${report.number}`}
        className="group flex items-center gap-3 px-4 py-3.5 transition hover:bg-stone-50"
      >
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium uppercase tracking-wide text-stone-500">
            Report {report.number} · {REPORT_KIND_WORDS[report.kind]}
          </p>
          <p className="mt-0.5 break-words text-sm font-semibold text-stone-900 group-hover:text-amber-800">{report.title}</p>
          <p className="mt-1 text-xs text-stone-500">
            {showReporter ? `${report.onBehalfOf ? `For ${report.onBehalfOf}, by ${report.reporter.name}` : report.reporter.name} · ` : ''}
            {formatDate(report.createdAt)}
            {report.progress ? ` · ${report.progress}` : ''}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <StatusPill tone={TONE_CLASS[reportStatusTone(report)]}>{reportStatusWords(report)}</StatusPill>
            {needsAnswer && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800">
                <MessageCircleQuestion className="h-3.5 w-3.5" />
                Please answer
              </span>
            )}
          </div>
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-stone-400" />
      </a>
    </li>
  );
}

interface Props {
  onBack: () => void;
}

/** "My reports" for everyone; editors and admins can switch to "All reports". */
export function ReportsPage({ onBack }: Props) {
  const { status, openReport, openReportDialog } = useImprovements();
  const canSeeAll = status ? status.role !== 'contributor' : false;
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const { data, loading, error, reload } = useLoad(() => improvementsApi.listReports(scope), scope);

  // The status is refreshed every so often and after a report is filed: keep the list in step
  useEffect(() => {
    if (status) void reload({ quiet: true });
  }, [status, reload]);

  const reports = data ?? [];

  return (
    <PageShell
      title={scope === 'all' ? 'All reports' : 'My reports'}
      onBack={onBack}
      backLabel="Back to Halley"
      actions={
        <PrimaryButton onClick={() => openReportDialog()}>
          <Plus className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">New report</span>
          <span className="sm:hidden">New</span>
        </PrimaryButton>
      }
    >
      <p className="text-sm leading-relaxed text-stone-600">
        Problems you have reported and ideas you have suggested for Halley, and how each one is coming along.
      </p>

      {canSeeAll && (
        <div role="tablist" aria-label="Which reports to show" className="mt-4 inline-flex rounded-xl border border-stone-200 bg-white p-1">
          {(
            [
              { id: 'mine', label: 'My reports' },
              { id: 'all', label: 'All reports' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={scope === t.id}
              onClick={() => setScope(t.id)}
              className={`min-h-[36px] rounded-lg px-3.5 text-xs font-semibold transition ${
                scope === t.id ? 'bg-stone-900 text-white' : 'text-stone-600 hover:bg-stone-100'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      <div className="mt-4">
        <LoadState
          loading={loading}
          error={error}
          onRetry={() => void reload()}
          empty={reports.length === 0}
          emptyText={
            <>
              <p className="font-medium text-stone-800">{scope === 'all' ? 'Nobody has reported anything yet.' : 'You have not reported anything yet.'}</p>
              <p className="mt-1 text-xs text-stone-600">
                If something in Halley gets in your way, or you have an idea, use <strong>New report</strong> above.
              </p>
            </>
          }
        >
          <ul className="divide-y divide-stone-100 overflow-hidden rounded-2xl border border-[#E7E5E4] bg-white">
            {reports.map((r) => (
              <ReportRow key={r.id} report={r} showReporter={scope === 'all'} onOpen={() => openReport(r.id)} />
            ))}
          </ul>
        </LoadState>
      </div>
    </PageShell>
  );
}
