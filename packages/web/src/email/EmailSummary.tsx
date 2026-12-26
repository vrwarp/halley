import { useCallback, useEffect, useState } from 'react';
import { api, type EmailStatusDto } from '../api.js';
import type { EmailPart } from '../lib/app-route.js';
import { errorMessage } from '../lib/retry.js';
import { btn, ErrorNote, field, SavedNote, useAction } from './ui.js';

/** What the admin page knows about email: its state, and how much of it waits for a person. */
export interface EmailSummary {
  status: EmailStatusDto;
  needsYou: number;
}

/** Read again each time `wanted` turns true: the email tab may have changed it. */
export function useEmailSummary(wanted: boolean): { summary: EmailSummary | null; error: string | null; reload: () => void } {
  const [summary, setSummary] = useState<EmailSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    Promise.all([api.emailStatus(), api.waitingEmails()])
      .then(([status, w]) => {
        setSummary({ status, needsYou: status.heldCount + w.waiting.length });
        setError(null);
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }, []);
  useEffect(() => {
    if (wanted) reload();
  }, [wanted, reload]);
  return { summary, error, reload };
}

/** What the admin overview says about email, and the part of the email tab to open for it. */
export function emailOverview(summary: EmailSummary | null): { stats: string[]; alert?: string; part?: EmailPart } {
  if (!summary) return { stats: [] };
  const { status, needsYou } = summary;
  const problem = status.issues.find((i) => i.severity === 'problem');
  if (!status.configured) return { stats: [status.settings.mailbox ? 'Setup not finished' : 'Not set up'], alert: problem && 'Needs attention' };
  const stats = [{ on: 'On', dry_run: 'Dry run', off: 'Off' }[status.mode]];
  if (needsYou > 0) stats.push(needsYou === 1 ? '1 email needs you' : `${needsYou} emails need you`);
  if (!problem) return { stats, part: 'mail' };
  const days = status.cert.active?.daysLeft ?? 0;
  const certificate = days < 0 ? 'Certificate has expired' : days === 0 ? 'Certificate expires today' : `Certificate expires in ${days} ${days === 1 ? 'day' : 'days'}`;
  return { stats, alert: problem.kind === 'certificate' ? certificate : 'Needs attention', part: 'connection' };
}

/** The monthly AI budget covers all of Halley's AI use, so it sits with the other spending limits. */
export function MonthlyBudget({ summary, error: loadError, onSaved }: { summary: EmailSummary | null; error: string | null; onSaved: () => void }) {
  const saved = summary?.status.settings.orgMonthlyBudgetUsd ?? 0;
  const [value, setValue] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => setValue(saved ? String(saved) : ''), [saved]);
  if (!summary) {
    return loadError ? (
      <div className="mt-4">
        <ErrorNote>{loadError}</ErrorNote>
      </div>
    ) : null;
  }
  const warning = summary.status.issues.find((i) => i.kind === 'budget');
  return (
    <form
      className="mt-4 border-t border-stone-200 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        setDone(false);
        void run(() => api.updateEmailSettings({ orgMonthlyBudgetUsd: Math.max(0, Number(value) || 0) })).then((ok) => {
          if (!ok) return;
          setDone(true);
          onSaved();
        });
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label className="flex flex-wrap items-center gap-2 text-sm text-stone-700">
          Email admins when this month's AI cost for everyone reaches 80% of $
          <input type="number" min={0} step={1} placeholder="No limit" value={value} onChange={(e) => setValue(e.target.value)} className={`${field} w-28`} />
        </label>
        <button type="submit" className={btn} disabled={busy || Number(value || 0) === saved}>
          Save
        </button>
        {done && Number(value || 0) === saved && <SavedNote />}
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-stone-600">Leave blank for no alert. Halley keeps working past the limit.{summary.status.mode !== 'on' && ' Alerts only send when email requests are on.'}</p>
      {warning && <p className="mt-2 text-sm font-medium text-amber-900">{warning.text}</p>}
      {error && (
        <div className="mt-2">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </form>
  );
}
