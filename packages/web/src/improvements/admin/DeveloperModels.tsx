import type { DeveloperModelRole, ImprovementSettings, UpdateImprovementSettingsRequest } from '@halley/shared';
import { useEffect, useState } from 'react';
import { improvementsApi, plainError } from '../api.js';
import { ErrorNote, LoadState, PrimaryButton } from '../Dialog.js';
import { useImprovements } from '../ImprovementsContext.js';
import { useLoad } from '../useLoad.js';

const INPUT = 'rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 disabled:opacity-50';
const LABEL = 'block text-sm font-medium text-stone-900';
const HINT = 'mt-1 text-xs leading-relaxed text-stone-500';

export const MODEL_ROLES: Array<{ role: DeveloperModelRole; key: 'developerModel' | 'triageModel' | 'reviewModel'; label: string; hint: string }> = [
  { role: 'developer', key: 'developerModel', label: 'The developer', hint: 'Reads the code, makes the change and tests it. Most of the cost is here.' },
  { role: 'triage', key: 'triageModel', label: 'Reading new reports', hint: 'Sorts each new report and asks questions when something is unclear.' },
  { role: 'review', key: 'reviewModel', label: 'The reviewer', hint: 'Reads each change before it goes to the improved version.' },
];

/** The model an admin chose for a role, or '' for the default. */
export const chosenOf = (s: ImprovementSettings, role: DeveloperModelRole) => (s.models[role].chosen ? s.models[role].ref : '');

/** One of the developer's models: "Default (…)", or one of the models Halley can use. */
export function ModelPicker({
  data,
  role,
  label,
  hint,
  value,
  disabled,
  onChange,
}: {
  data: ImprovementSettings;
  role: DeveloperModelRole;
  label: string;
  hint: string;
  value: string;
  disabled: boolean;
  onChange: (v: string) => void;
}) {
  const current = data.models[role];
  const options = data.availableModels.some((m) => m.ref === value) || !value ? data.availableModels : [{ ref: value, name: `${value} (not available)` }, ...data.availableModels];
  const id = `set-model-${role}`;
  return (
    <div>
      <label htmlFor={id} className={LABEL}>
        {label}
      </label>
      <p className={HINT}>{hint}</p>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={`${INPUT} mt-1.5 w-full`}>
        <option value="">Default ({current.defaultRef})</option>
        {options.map((m) => (
          <option key={m.ref} value={m.ref}>
            {m.name === m.ref ? m.ref : `${m.name} (${m.ref})`}
          </option>
        ))}
      </select>
      {current.problem && (value || '') === (current.chosen ? current.ref : '') && (
        <p className="mt-1.5 rounded-lg bg-red-50 px-3 py-2 text-xs leading-relaxed text-red-900" data-testid={`model-problem-${role}`}>
          This model cannot be used right now: {current.problem}
        </p>
      )}
    </div>
  );
}


/**
 * The admin page's "Developer models" section (level `full`, admins): the same three choices as
 * Improvements → Settings, saved on their own.
 */
export function DeveloperModelsPanel() {
  const { status, refreshStatus } = useImprovements();
  const show = status?.level === 'full' && status.role === 'admin';
  return show ? <DeveloperModelsForm onSaved={() => void refreshStatus()} /> : null;
}

function DeveloperModelsForm({ onSaved }: { onSaved: () => void }) {
  const { data, setData, loading, error, reload } = useLoad(() => improvementsApi.getSettings());
  const [models, setModels] = useState<Record<DeveloperModelRole, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (data && !models) setModels({ developer: chosenOf(data, 'developer'), triage: chosenOf(data, 'triage'), review: chosenOf(data, 'review') });
  }, [data, models]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || !models || saving) return;
    const req: UpdateImprovementSettingsRequest = {};
    for (const { role, key } of MODEL_ROLES) if (models[role] !== chosenOf(data, role)) req[key] = models[role] || null;
    setSaving(true);
    setSaveError(null);
    try {
      const next = await improvementsApi.updateSettings(req);
      setData(next);
      setModels({ developer: chosenOf(next, 'developer'), triage: chosenOf(next, 'triage'), review: chosenOf(next, 'review') });
      setSaved(true);
      onSaved();
    } catch (err) {
      setSaveError(plainError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6" data-testid="admin-developer-models">
      <h2 className="text-base font-semibold text-stone-900">Developer models</h2>
      <p className="mt-1 text-xs leading-relaxed text-stone-500">
        Which AI models the improvements developer uses (the chat assistant&rsquo;s models are set above). &ldquo;Default&rdquo; follows how Halley
        is installed. Only models Halley has a key for are listed.
      </p>
      <LoadState loading={loading} error={error} onRetry={() => void reload()}>
        {data && models && (
          <form onSubmit={(e) => void save(e)} className="mt-4 space-y-4">
            {MODEL_ROLES.map(({ role, label, hint }) => (
              <ModelPicker
                key={role}
                data={data}
                role={role}
                label={label}
                hint={hint}
                value={models[role]}
                disabled={saving}
                onChange={(v) => {
                  setSaved(false);
                  setModels({ ...models, [role]: v });
                }}
              />
            ))}
            {saveError && <ErrorNote>{saveError}</ErrorNote>}
            <div className="flex items-center justify-end gap-3">
              {saved && (
                <span role="status" className="text-xs font-medium text-emerald-700">
                  Saved
                </span>
              )}
              <PrimaryButton type="submit" busy={saving}>
                Save developer models
              </PrimaryButton>
            </div>
          </form>
        )}
      </LoadState>
    </section>
  );
}
