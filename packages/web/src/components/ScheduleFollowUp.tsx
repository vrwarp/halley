import { CalendarClock, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { errorMessage } from '../lib/retry.js';

type FollowUp = Awaited<ReturnType<typeof api.followUps>>['followUps'][number];

function defaultWhen(): string {
  const d = new Date(Date.now() + 2 * 86_400_000);
  d.setHours(18, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * "Schedule follow-up": at the chosen time Halley starts a draft from the live site with the
 * instruction (e.g. take a temporary banner down) and emails you. A person still publishes it.
 */
export function ScheduleFollowUp({ sessionId, onOpenSession }: { sessionId: string; onOpenSession: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<FollowUp[]>([]);
  const [when, setWhen] = useState(defaultWhen);
  const [what, setWhat] = useState('Take down the temporary notice or banner this change added.');
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api
      .followUps(sessionId)
      .then((r) => setItems(r.followUps))
      .catch((err) => console.warn('follow-ups unavailable', err));
  }, [sessionId]);
  useEffect(load, [load]);
  const scheduled = items.filter((f) => f.status === 'scheduled');
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Schedule a follow-up change (e.g., take down a banner on a specific date)"
        className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-50"
      >
        <CalendarClock className="h-3.5 w-3.5" />
        {scheduled.length ? `Follow-up · ${new Date(scheduled[0]!.runAt).toLocaleDateString()}` : 'Schedule follow-up'}
      </button>
      {open && (
        <div role="dialog" aria-modal="true" aria-labelledby="fu-title" className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/35 p-4">
          <div className="w-full max-w-md space-y-3 rounded-2xl border border-stone-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 id="fu-title" className="text-sm font-semibold text-stone-900">Schedule a follow-up</h2>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="rounded p-1 text-stone-400 hover:bg-stone-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-stone-500">At the time you choose, Halley prepares a draft from the live site and emails you. Nothing goes live until someone publishes it.</p>
            <label className="block text-xs font-medium text-stone-600" htmlFor="fu-when">
              When
              <input id="fu-when" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-1.5 text-sm" />
            </label>
            <label className="block text-xs font-medium text-stone-600" htmlFor="fu-what">
              What Halley should do
              <textarea id="fu-what" rows={3} value={what} onChange={(e) => setWhat(e.target.value)} className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-1.5 text-sm" />
            </label>
            {error && <p className="text-xs text-red-700">{error}</p>}
            <div className="flex justify-end">
              <button
                type="button"
                className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white"
                onClick={() =>
                  void api
                    .scheduleFollowUp(sessionId, new Date(when).toISOString(), what)
                    .then(() => {
                      setError(null);
                      load();
                    })
                    .catch((err) => setError(errorMessage(err)))
                }
              >
                Schedule
              </button>
            </div>
            {items.length > 0 && (
              <div className="divide-y divide-stone-100 rounded-lg border border-stone-200">
                {items.map((f) => (
                  <div key={f.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <span className="min-w-0">
                      <strong>{new Date(f.runAt).toLocaleString()}</strong> ·{' '}
                      {f.status === 'scheduled'
                        ? 'Scheduled'
                        : f.status === 'done'
                          ? 'Completed'
                          : f.status === 'cancelled'
                            ? 'Canceled'
                            : f.status === 'failed'
                              ? "Couldn't run"
                              : f.status}
                      <span className="block truncate text-stone-500">{f.instruction}</span>
                    </span>
                    {f.status === 'scheduled' ? (
                      <button type="button" className="text-stone-500 underline" onClick={() => void api.cancelFollowUp(f.id).then(load).catch((err) => setError(errorMessage(err)))}>
                        Cancel
                      </button>
                    ) : f.resultSessionId ? (
                      <button type="button" className="text-stone-700 underline" onClick={() => onOpenSession(f.resultSessionId!)}>
                        Open draft
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
