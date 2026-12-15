import { useImprovements } from '../ImprovementsContext.js';

/**
 * The "Improvements" section of the admin page: a short summary and the way into the full area.
 * Renders nothing while reporting is off.
 */
export function AdminImprovementsPanel() {
  const { status, openImprovementsAdmin } = useImprovements();
  if (!status) return null;
  return (
    <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6" data-testid="admin-improvements-panel">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-stone-900">Improvements</h2>
          <p className="mt-1 text-xs leading-relaxed text-stone-600">
            People can report problems and ideas about Halley. Reports are collected here for you to read.
          </p>
        </div>
        <button
          type="button"
          onClick={() => openImprovementsAdmin()}
          className="min-h-[38px] shrink-0 rounded-xl bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-800"
        >
          Open improvements
        </button>
      </div>
    </section>
  );
}
