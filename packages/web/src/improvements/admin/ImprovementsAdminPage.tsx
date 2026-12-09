import type { ImprovementsSection } from '../../lib/app-route.js';
import { useImprovements } from '../ImprovementsContext.js';
import { PageShell } from '../PageShell.js';
import { ChangesSection } from './ChangesSection.js';
import { LogSection } from './LogSection.js';
import { OverviewSection } from './OverviewSection.js';
import { ReportsSection } from './ReportsSection.js';
import { ReviewSection } from './ReviewSection.js';
import { SettingsSection } from './SettingsSection.js';
import { SpendSection } from './SpendSection.js';
import { VersionSection } from './VersionSection.js';

interface TabDef {
  id: ImprovementsSection;
  label: string;
  /** Needs the developer and the improved version (level `full`). */
  full: boolean;
  adminOnly: boolean;
}

export const IMPROVEMENT_TABS: TabDef[] = [
  { id: 'overview', label: 'Overview', full: true, adminOnly: false },
  { id: 'reports', label: 'Reports', full: false, adminOnly: false },
  { id: 'changes', label: 'Changes', full: true, adminOnly: false },
  { id: 'review', label: 'Review', full: true, adminOnly: false },
  { id: 'spend', label: 'Spend', full: true, adminOnly: false },
  { id: 'log', label: 'Activity log', full: false, adminOnly: false },
  { id: 'settings', label: 'Settings', full: true, adminOnly: true },
  { id: 'version', label: 'Improved version', full: true, adminOnly: true },
];

interface Props {
  section: ImprovementsSection | null;
  onBack: () => void;
  onOpenSession: (sessionId: string) => void;
}

/**
 * "Improvements" for editors and admins: what the developer is doing, every report and change,
 * what it costs, what waits for the maintainer, and (admins) the settings and the improved
 * version itself. Contributors never get here; the server refuses them as well.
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

  const tabs = IMPROVEMENT_TABS.filter((t) => (!t.full || status.level === 'full') && (!t.adminOnly || status.role === 'admin'));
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
              {t.id === 'reports' && status.editorQuestions > 0 ? ` (${status.editorQuestions})` : ''}
            </button>
          ))}
        </div>
      </div>

      <div id="improvements-panel" role="tabpanel" aria-labelledby={`improvements-tab-${active.id}`} className="mt-5 space-y-5">
        {active.id === 'overview' && <OverviewSection />}
        {active.id === 'reports' && <ReportsSection />}
        {active.id === 'changes' && <ChangesSection />}
        {active.id === 'review' && <ReviewSection />}
        {active.id === 'spend' && <SpendSection />}
        {active.id === 'log' && <LogSection />}
        {active.id === 'settings' && <SettingsSection />}
        {active.id === 'version' && <VersionSection />}
      </div>
    </PageShell>
  );
}
