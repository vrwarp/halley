import type { ImprovementsSection } from '../../lib/app-route.js';
import { useImprovements } from '../ImprovementsContext.js';
import { PageShell } from '../PageShell.js';
import { LogSection } from './LogSection.js';
import { ReportsSection } from './ReportsSection.js';

interface TabDef {
  id: ImprovementsSection;
  label: string;
}

export const IMPROVEMENT_TABS: TabDef[] = [
  { id: 'reports', label: 'Reports' },
  { id: 'log', label: 'Activity log' },
];

interface Props {
  section: ImprovementsSection | null;
  onBack: () => void;
  onOpenSession: (sessionId: string) => void;
}

/**
 * "Improvements" for editors and admins: every report, and the activity log. Contributors never
 * get here; the server refuses them as well.
 */
export function ImprovementsAdminPage({ section, onBack }: Props) {
  const { status, openImprovementsAdmin } = useImprovements();
  if (!status) return null;

  if (status.role === 'contributor') {
    return (
      <PageShell title="Improvements" onBack={onBack} backLabel="Back to Halley">
        <p role="alert" className="rounded-xl border border-stone-200 bg-white px-4 py-6 text-center text-sm text-stone-700">
          This area is for editors and admins.
        </p>
      </PageShell>
    );
  }

  const tabs = IMPROVEMENT_TABS;
  const active = tabs.find((t) => t.id === section) ?? tabs[0]!;

  return (
    <PageShell title="Improvements" onBack={onBack} backLabel="Back to Halley" wide>
      <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <div role="tablist" aria-label="Improvements" className="inline-flex min-w-max gap-1 rounded-xl border border-stone-200 bg-white p-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`improvements-tab-${t.id}`}
              aria-selected={active.id === t.id}
              aria-controls="improvements-panel"
              onClick={() => openImprovementsAdmin(t.id)}
              className={`min-h-[36px] whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition ${
                active.id === t.id ? 'bg-stone-900 text-white' : 'text-stone-600 hover:bg-stone-100'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div id="improvements-panel" role="tabpanel" aria-labelledby={`improvements-tab-${active.id}`} className="mt-5 space-y-5">
        {active.id === 'reports' && <ReportsSection />}
        {active.id === 'log' && <LogSection />}
      </div>
    </PageShell>
  );
}
