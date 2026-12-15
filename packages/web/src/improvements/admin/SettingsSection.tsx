import type { DeveloperModelRole, ImprovementSettings, UpdateImprovementSettingsRequest } from '@halley/shared';
import { useEffect, useState } from 'react';
import { improvementsApi, plainError } from '../api.js';
import { ErrorNote, LoadState, PrimaryButton } from '../Dialog.js';
import { useImprovements } from '../ImprovementsContext.js';
import { Card } from '../PageShell.js';
import { useLoad } from '../useLoad.js';
import { formatUsd } from '../wording.js';
import { chosenOf, MODEL_ROLES, ModelPicker } from './DeveloperModels.js';

const INPUT = 'rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 disabled:opacity-50';
const LABEL = 'block text-sm font-medium text-stone-900';
const HINT = 'mt-1 text-xs leading-relaxed text-stone-500';

interface Form {
  dailyCap: string;
  limitHours: boolean;
  start: string;
  end: string;
  timeZone: string;
  sharePercent: string;
  timeoutDays: string;
  timeoutAction: 'proceed' | 'close';
  /** '' = the default; else a model reference. */
  models: Record<DeveloperModelRole, string>;
}


function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

function toForm(s: ImprovementSettings): Form {
  return {
    dailyCap: String(s.dailyCapUsd),
    limitHours: s.workingHours !== null,
    start: s.workingHours?.start ?? '18:00',
    end: s.workingHours?.end ?? '07:00',
    timeZone: s.workingHours?.timeZone ?? browserTimeZone(),
    sharePercent: String(Math.round(s.subscriptionShare * 100)),
    timeoutDays: String(s.questionTimeoutDays),
    timeoutAction: s.questionTimeoutAction,
    models: { developer: chosenOf(s, 'developer'), triage: chosenOf(s, 'triage'), review: chosenOf(s, 'review') },
  };
}

/** Admins: the developer's models, the daily cap, working hours, share of the subscription and what happens to unanswered questions. */
export function SettingsSection() {
  const { refreshStatus } = useImprovements();
  const { data, setData, loading, error, reload } = useLoad(() => improvementsApi.getSettings());
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (data && !form) setForm(toForm(data));
  }, [data, form]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setSaved(false);
    setForm((f) => (f ? { ...f, [key]: value } : f));
  };

  const save = async (e: React.FormEvent, opts?: { resetCap?: boolean }) => {
    e.preventDefault();
    if (!form || saving) return;
    const cap = Number(form.dailyCap);
    const share = Number(form.sharePercent);
    const days = Number(form.timeoutDays);
    if (!opts?.resetCap && (!Number.isFinite(cap) || cap < 0 || cap > 1000)) return setSaveError('The daily cap must be between 0 and 1000 dollars.');
    if (!Number.isFinite(share) || share < 0 || share > 100) return setSaveError('The share must be between 0 and 100 percent.');
    if (!Number.isInteger(days) || days < 1 || days > 90) return setSaveError('The number of days must be between 1 and 90.');
    const req: UpdateImprovementSettingsRequest = {
      dailyCapUsd: opts?.resetCap ? null : cap,
      workingHours: form.limitHours ? { start: form.start, end: form.end, timeZone: form.timeZone.trim() } : null,
      subscriptionShare: share / 100,
      questionTimeoutDays: days,
      questionTimeoutAction: form.timeoutAction,
    };
    // Only the models that changed: an unchanged one is not checked again
    for (const { role, key } of MODEL_ROLES) {
      if (form.models[role] !== chosenOf(data!, role)) req[key] = form.models[role] || null;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const next = await improvementsApi.updateSettings(req);
      setData(next);
      setForm(toForm(next));
      setSaved(true);
      void refreshStatus();
    } catch (err) {
      setSaveError(plainError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <LoadState loading={loading} error={error} onRetry={() => void reload()}>
      {data && form && (
        <form onSubmit={(e) => void save(e)} className="space-y-5" data-testid="improvement-settings">
          <Card>
            <h2 className="text-base font-semibold text-stone-900">Models</h2>
            <p className={HINT}>
              Which AI models the developer uses. &ldquo;Default&rdquo; follows how Halley is installed. Only models Halley has a key for are listed.
            </p>
            <div className="mt-3 space-y-4">
              {MODEL_ROLES.map(({ role, label, hint }) => (
                <ModelPicker
                  key={role}
                  data={data}
                  role={role}
                  label={label}
                  hint={hint}
                  value={form.models[role]}
                  disabled={saving}
                  onChange={(v) => set('models', { ...form.models, [role]: v })}
                />
              ))}
            </div>
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-stone-900">Daily cap</h2>
            <p className={HINT}>
              The most the developer may use in a day across everyone, in US dollars at list price. Today so far:{' '}
              <strong className="font-semibold text-stone-700">{formatUsd(data.spentTodayUsd)}</strong>.
            </p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="set-cap" className={LABEL}>
                  Dollars a day
                </label>
                <input
                  id="set-cap"
                  type="number"
                  min="0"
                  max="1000"
                  step="0.5"
                  value={form.dailyCap}
                  disabled={saving}
                  onChange={(e) => set('dailyCap', e.target.value)}
                  className={`${INPUT} mt-1.5 w-28`}
                />
              </div>
              {data.dailyCapUsd !== data.dailyCapDefaultUsd && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={(e) => void save(e, { resetCap: true })}
                  className="min-h-[40px] text-xs font-semibold text-stone-700 underline underline-offset-2"
                >
                  Use the default ({formatUsd(data.dailyCapDefaultUsd)})
                </button>
              )}
            </div>
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-stone-900">Working hours</h2>
            <p className={HINT}>So the developer does not build while the office is editing. Sorting new reports still happens at any time.</p>
            <label className="mt-3 flex min-h-[32px] items-center gap-2 text-sm font-medium text-stone-900">
              <input
                type="checkbox"
                checked={form.limitHours}
                disabled={saving}
                onChange={(e) => set('limitHours', e.target.checked)}
                className="h-4 w-4 accent-stone-900"
              />
              Only start work between these hours
            </label>
            {form.limitHours && (
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <div>
                  <label htmlFor="set-start" className={LABEL}>
                    From
                  </label>
                  <input id="set-start" type="time" required value={form.start} disabled={saving} onChange={(e) => set('start', e.target.value)} className={`${INPUT} mt-1.5`} />
                </div>
                <div>
                  <label htmlFor="set-end" className={LABEL}>
                    Until
                  </label>
                  <input id="set-end" type="time" required value={form.end} disabled={saving} onChange={(e) => set('end', e.target.value)} className={`${INPUT} mt-1.5`} />
                </div>
                <div className="min-w-[200px] flex-1">
                  <label htmlFor="set-tz" className={LABEL}>
                    Time zone
                  </label>
                  <input
                    id="set-tz"
                    type="text"
                    required
                    value={form.timeZone}
                    disabled={saving}
                    onChange={(e) => set('timeZone', e.target.value)}
                    placeholder="America/Los_Angeles"
                    className={`${INPUT} mt-1.5 w-full`}
                  />
                </div>
              </div>
            )}
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-stone-900">Share of the subscription</h2>
            <p className={HINT}>
              How much of the daily cap the developer may use on the shared subscription (OpenCode Go), so it cannot lock editors out. 100 means
              no extra limit.
            </p>
            <div className="mt-3 flex items-center gap-2">
              <label htmlFor="set-share" className="sr-only">
                Share of the subscription, in percent
              </label>
              <input
                id="set-share"
                type="number"
                min="0"
                max="100"
                step="5"
                value={form.sharePercent}
                disabled={saving}
                onChange={(e) => set('sharePercent', e.target.value)}
                className={`${INPUT} w-24`}
              />
              <span className="text-sm text-stone-700">percent</span>
            </div>
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-stone-900">Unanswered questions</h2>
            <p className={HINT}>People are often away for days. This says how long a question waits and what happens then.</p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="set-days" className={LABEL}>
                  Wait this many days
                </label>
                <input
                  id="set-days"
                  type="number"
                  min="1"
                  max="90"
                  step="1"
                  value={form.timeoutDays}
                  disabled={saving}
                  onChange={(e) => set('timeoutDays', e.target.value)}
                  className={`${INPUT} mt-1.5 w-24`}
                />
              </div>
              <div className="min-w-[220px] flex-1">
                <label htmlFor="set-action" className={LABEL}>
                  Then
                </label>
                <select
                  id="set-action"
                  value={form.timeoutAction}
                  disabled={saving}
                  onChange={(e) => set('timeoutAction', e.target.value as Form['timeoutAction'])}
                  className={`${INPUT} mt-1.5 w-full`}
                >
                  <option value="proceed">Go ahead on the developer&rsquo;s best guess (clearly marked)</option>
                  <option value="close">Close the report</option>
                </select>
              </div>
            </div>
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-stone-900">Where the code goes</h2>
            <p className={HINT}>Set where Halley is installed; shown here so you know.</p>
            <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">Code repository</dt>
                <dd className="mt-0.5 break-all font-mono text-xs text-stone-900">{data.codeRepo}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">Main repository (upstream)</dt>
                <dd className="mt-0.5 break-all font-mono text-xs text-stone-900">{data.upstreamRepo ?? 'not set'}</dd>
              </div>
            </dl>
          </Card>

          {saveError && <ErrorNote>{saveError}</ErrorNote>}
          <div className="flex items-center justify-end gap-3">
            {saved && (
              <span role="status" className="text-xs font-medium text-emerald-700">
                Saved
              </span>
            )}
            <PrimaryButton type="submit" busy={saving}>
              Save settings
            </PrimaryButton>
          </div>
        </form>
      )}
    </LoadState>
  );
}
