import { useImprovements } from '../ImprovementsContext.js';
import { developerSentence } from '../wording.js';

/**
 * The "Improvements" section of the admin page: a short summary and the way into the full area.
 * Renders nothing while self-improvement is off.
 */
export function AdminImprovementsPanel() {
  const { status, openImprovementsAdmin } = useImprovements();
  if (!status) return null;
  const full = status.level === 'full';
  return (
    <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6" data-testid="admin-improvements-panel">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-stone-900">Improvements</h2>
          <p className="mt-1 text-xs leading-relaxed text-stone-600">
            {full
              ? 'People report problems and ideas, the developer changes Halley, and they try the result on the improved version.'
              : 'People can report problems and ideas about Halley. Reports are collected here for you to read.'}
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
      <div className="mt-4 flex flex-wrap gap-2 text-xs text-stone-700">
        {full && status.developer && (
          <span className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5">
            <strong>Developer</strong>: {developerSentence(status.developer)} · {status.developer.queued} waiting
          </span>
        )}
        {full && status.canary && (
          <span className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5">
            <strong>Improved version</strong>:{' '}
            {status.canary.state === 'ok' ? 'running' : status.canary.state === 'frozen' ? 'not taking new changes' : 'not reachable'}
          </span>
        )}
        {status.editorQuestions > 0 && (
          <span className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-amber-950">
            {status.editorQuestions} waiting for an editor to choose
          </span>
        )}
        {status.pause.developerPaused && <span className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-amber-950">Developer paused</span>}
      </div>
    </section>
  );
}
