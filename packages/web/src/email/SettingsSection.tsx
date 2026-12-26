import type { UserDto } from '@halley/shared';
import { MapPin, Plus, Trash2 } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { api, type EmailSettingsDto, type EmailStatusDto } from '../api.js';
import { errorMessage } from '../lib/retry.js';
import { deviceTimeZone, hourName, zoneChoices, zoneName } from './time-zones.js';
import { agoText, btn, btnDark, btnQuiet, Card, ConfirmButton, ErrorNote, field, H2, Labelled, SavedNote, useAction } from './ui.js';
import { type ListDraft, useUnsaved, useWarnBeforeUnload } from './unsaved.js';

type Save = (patch: Partial<EmailSettingsDto>) => Promise<void>;
type Lists = EmailSettingsDto['watchedLists'];

const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** The email screen's second tab. Every item saves on its own, where it is edited. */
export function SettingsSection({ status, people, save, onOpenTeamAccess }: { status: EmailStatusDto; people: UserDto[]; save: Save; onOpenTeamAccess: () => void }) {
  const s = status.settings;
  return (
    <Card className="divide-y divide-stone-200">
      <SettingRow title="Instructions" text="Halley follows these for every email. Write them the way you would brief a person.">
        <Instructions saved={s.standingInstructions} save={save} />
      </SettingRow>
      <SettingRow title="Mailing lists" text="Halley reads every post to these Google Groups. A new conversation starts a draft, and replies update it.">
        <MailingLists lists={s.watchedLists} mailbox={s.mailbox} lastPosts={status.lastListPosts} people={people} save={save} />
      </SettingRow>
      <SettingRow title="Other addresses" text="Mail from these counts as coming from the person they belong to (for example, a pastor's personal Gmail). They confirm each one first.">
        <OtherAddresses people={people} />
      </SettingRow>
      <SettingRow title="Held mail" text="Staff editors and admins can start a draft from held mail, or delete it.">
        <p className="text-sm leading-relaxed text-stone-700">{status.staffEditors.map((u) => u.name || u.email).join(', ') || 'Nobody yet'}</p>
        <button type="button" onClick={onOpenTeamAccess} className="self-start text-left text-sm font-medium text-stone-900 underline underline-offset-2 hover:text-stone-600">
          Change this in Team access levels
        </button>
      </SettingRow>
      <SettingRow title="Time and limits" text="These save as soon as you change them.">
        <TimeAndLimits settings={s} save={save} />
      </SettingRow>
    </Card>
  );
}

function SettingRow({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-x-10 gap-y-4 px-4 py-6 sm:px-6 md:flex-row">
      <div className="md:w-[270px] md:shrink-0">
        <H2>{title}</H2>
        <p className="mt-1 text-sm leading-relaxed text-stone-600">{text}</p>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">{children}</div>
    </section>
  );
}

function Instructions({ saved, save }: { saved: string; save: Save }) {
  const [draft, setDraft] = useUnsaved('instructions');
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();
  const dirty = draft !== null && draft !== saved;
  useWarnBeforeUnload(dirty);
  return (
    <>
      <textarea
        aria-label="Instructions for every email"
        value={draft ?? saved}
        maxLength={4000}
        onChange={(e) => {
          setDraft(e.target.value);
          setDone(false);
        }}
        placeholder="The weekly bulletin PDF replaces the bulletin on the home page."
        className={`${field} min-h-48 w-full resize-y py-2.5 leading-relaxed`}
      />
      {error && <ErrorNote>{error}</ErrorNote>}
      {dirty && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={btnDark}
            disabled={busy}
            onClick={() =>
              void run(() => save({ standingInstructions: draft })).then((ok) => {
                if (!ok) return;
                setDraft(null);
                setDone(true);
              })
            }
          >
            Save instructions
          </button>
          <button type="button" className={btnQuiet} disabled={busy} onClick={() => setDraft(null)}>
            Discard
          </button>
        </div>
      )}
      {done && !dirty && <SavedNote />}
    </>
  );
}

function MailingLists({ lists, mailbox, lastPosts, people, save }: { lists: Lists; mailbox: string; lastPosts: Record<string, string>; people: UserDto[]; save: Save }) {
  const [draft, setDraft] = useUnsaved('list');
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();
  useWarnBeforeUnload(Boolean(draft && (draft.address || draft.instructions)));

  const close = () => {
    setDraft(null);
    setProblem(null);
    setError(null);
  };
  const edit = (next: ListDraft) => {
    setDraft(next);
    setProblem(null);
    setError(null);
    setSaved(null);
  };
  const submit = async () => {
    if (!draft) return;
    const address = draft.address.trim().toLowerCase();
    if (!ADDRESS.test(address)) return setProblem('Enter the mailing list address.');
    if (!draft.ownerUserId) return setProblem('Choose who looks after it.');
    if (address !== draft.editing && lists.some((l) => l.address === address)) return setProblem('Halley already reads this mailing list.');
    setProblem(null);
    const entry = { address, ownerUserId: draft.ownerUserId, instructions: draft.instructions.trim() };
    const next = draft.editing === null ? [...lists, entry] : lists.map((l) => (l.address === draft.editing ? entry : l));
    if (await run(() => save({ watchedLists: next }))) {
      close();
      setSaved(address);
    }
  };
  const remove = async (address: string) => {
    if (await run(() => save({ watchedLists: lists.filter((l) => l.address !== address) }))) close();
  };
  const form = draft && (
    <form
      noValidate
      aria-label={draft.editing === null ? 'New mailing list' : 'Edit mailing list'}
      className="space-y-4 rounded-[14px] border border-stone-300 bg-[#FAF9F7] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3 className="text-[15px] font-semibold text-stone-900">{draft.editing === null ? 'New mailing list' : 'Edit mailing list'}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Labelled label="Mailing list address">
          <input type="email" autoFocus={draft.editing === null && !draft.address} className={`${field} w-full`} value={draft.address} onChange={(e) => edit({ ...draft, address: e.target.value })} placeholder="weekly-updates@googlegroups.com" />
        </Labelled>
        <Labelled label="Who looks after it" hint="The only person Halley emails about it.">
          <select className={`${field} w-full`} value={draft.ownerUserId} onChange={(e) => edit({ ...draft, ownerUserId: e.target.value })}>
            <option value="">Choose a person</option>
            {people.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </Labelled>
      </div>
      <Labelled label="What to do with its posts (optional)">
        <textarea
          rows={3}
          maxLength={4000}
          className={`${field} w-full resize-y py-2.5 leading-relaxed`}
          value={draft.instructions}
          onChange={(e) => edit({ ...draft, instructions: e.target.value })}
          placeholder="Add or update upcoming events, and remove past ones."
        />
      </Labelled>
      <p className="text-[13px] leading-relaxed text-stone-600">
        In Google Groups, add <strong className="break-all font-semibold text-stone-900">{mailbox}</strong> as a member and let only members post. Anyone who can post can suggest changes.
      </p>
      {(problem || error) && <ErrorNote>{problem ?? error}</ErrorNote>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={btnDark} disabled={busy}>
          Save mailing list
        </button>
        <button type="button" className={btnQuiet} disabled={busy} onClick={close}>
          Cancel
        </button>
        {draft.editing !== null && (
          <div className="sm:ml-auto">
            <ConfirmButton label="Stop reading it" className={`${btnQuiet} text-red-800`} question="Stop reading this list? Its drafts stay." confirmLabel="Stop reading" keepLabel="Keep reading" busy={busy} onConfirm={() => void remove(draft.editing!)} />
          </div>
        )}
      </div>
    </form>
  );
  return (
    <>
      {lists.length > 0 && (
        <ul className="divide-y divide-stone-200">
          {lists.map((l) => {
            const owner = people.find((p) => p.id === l.ownerUserId);
            const last = lastPosts[l.address];
            if (draft?.editing === l.address) return <li key={l.address} className="py-3 first:pt-0">{form}</li>;
            return (
              <li key={l.address} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-sm leading-relaxed first:pt-0">
                <div className="min-w-0 flex-1 basis-60">
                  <p className="font-semibold text-stone-900 [overflow-wrap:anywhere]">{l.address}</p>
                  <p className="text-stone-600">
                    {owner ? `${owner.name} looks after it.` : people.length > 0 && <span className="text-amber-800">Nobody looks after it anymore. Choose someone.</span>}
                    {last && ` Last post ${agoText(last)}.`}
                  </p>
                  {!last && (
                    <p className="text-amber-800">
                      No posts yet. Is {mailbox} a member of the group?
                    </p>
                  )}
                  {saved === l.address && <SavedNote />}
                </div>
                <button
                  type="button"
                  className={btnQuiet}
                  aria-label={`Edit ${l.address}`}
                  disabled={Boolean(draft)}
                  onClick={() => edit({ editing: l.address, address: l.address, ownerUserId: l.ownerUserId, instructions: l.instructions })}
                >
                  Edit
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {draft?.editing === null && form}
      {!draft && (
        <button type="button" className={`${btn} self-start`} onClick={() => edit({ editing: null, address: '', ownerUserId: '', instructions: '' })}>
          <Plus className="h-4 w-4" aria-hidden="true" /> Add a mailing list
        </button>
      )}
    </>
  );
}

type Alias = Awaited<ReturnType<typeof api.adminAliases>>['aliases'][number];

function OtherAddresses({ people }: { people: UserDto[] }) {
  const [aliases, setAliases] = useState<Alias[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [who, setWho] = useState('');
  const [address, setAddress] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();
  const load = useCallback(async () => setAliases((await api.adminAliases()).aliases), []);
  useEffect(() => void load().catch((err) => setError(errorMessage(err))), [load, setError]);
  const close = () => {
    setAdding(false);
    setWho('');
    setAddress('');
    setProblem(null);
    setError(null);
  };
  const submit = async () => {
    if (!who) return setProblem('Choose whose address it is.');
    if (!ADDRESS.test(address.trim())) return setProblem('Enter the email address.');
    setProblem(null);
    const ok = await run(async () => {
      await api.adminAddAlias(who, address.trim());
      await load();
    });
    if (ok) close();
  };
  return (
    <>
      {aliases && aliases.length > 0 && (
        <ul className="divide-y divide-stone-200">
          {aliases.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-sm leading-relaxed first:pt-0">
              <div className="min-w-0 flex-1 basis-56">
                <p className="font-semibold text-stone-900 [overflow-wrap:anywhere]">{a.address}</p>
                <p className="text-stone-600">{a.status === 'confirmed' ? a.userName : `${a.userName}, who hasn't confirmed it yet`}</p>
              </div>
              <ConfirmButton
                label={
                  <>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    <span className="sr-only">Remove {a.address}</span>
                  </>
                }
                className={`${btnQuiet} w-10 px-0`}
                question="Remove this address? Halley will hold future mail from it."
                confirmLabel="Remove"
                busy={busy}
                onConfirm={() =>
                  void run(async () => {
                    await api.adminRemoveAlias(a.id);
                    await load();
                  })
                }
              />
            </li>
          ))}
        </ul>
      )}
      {error && !adding && <ErrorNote>{error}</ErrorNote>}
      {adding ? (
        <form
          noValidate
          aria-label="New address"
          className="space-y-4 rounded-[14px] border border-stone-300 bg-[#FAF9F7] p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Labelled label="Whose address is this?">
              <select autoFocus className={`${field} w-full`} value={who} onChange={(e) => setWho(e.target.value)}>
                <option value="">Choose a person</option>
                {people.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </Labelled>
            <Labelled label="Email address">
              <input type="email" className={`${field} w-full`} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="name@gmail.com" />
            </Labelled>
          </div>
          <p className="text-[13px] leading-relaxed text-stone-600">They'll be asked to confirm it the next time they open Halley. Until they say yes, mail from this address is held.</p>
          {(problem || error) && <ErrorNote>{problem ?? error}</ErrorNote>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnDark} disabled={busy}>
              Save address
            </button>
            <button type="button" className={btnQuiet} disabled={busy} onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className={`${btn} self-start`} onClick={() => setAdding(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" /> Add an address
        </button>
      )}
    </>
  );
}

function TimeAndLimits({ settings: s, save }: { settings: EmailSettingsDto; save: Save }) {
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const [limit, setLimit] = useState(String(s.maxSessionsPerUserPerDay));
  useEffect(() => setLimit(String(s.maxSessionsPerUserPerDay)), [s.maxSessionsPerUserPerDay]);
  const device = deviceTimeZone();
  const zones = zoneChoices([s.timeZone, device]);
  const change = async (patch: Partial<EmailSettingsDto>, message: string) => {
    setDone(null);
    if (await run(() => save(patch))) setDone(message);
  };
  const saveLimit = () => {
    const n = Math.round(Number(limit));
    if (!(n >= 1 && n <= 100)) return setLimit(String(s.maxSessionsPerUserPerDay));
    if (n !== s.maxSessionsPerUserPerDay) void change({ maxSessionsPerUserPerDay: n }, 'Saved');
  };
  return (
    <>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-64">
          <Labelled label="Church time zone">
            <select className={`${field} w-full`} value={s.timeZone} disabled={busy} onChange={(e) => void change({ timeZone: e.target.value }, 'Saved')}>
              <optgroup label="Common">
                {zones.common.map((z) => (
                  <option key={z} value={z}>
                    {zoneName(z)}
                  </option>
                ))}
              </optgroup>
              <optgroup label="All others">
                {zones.others.map((z) => (
                  <option key={z} value={z}>
                    {z.replace(/_/g, ' ')}
                  </option>
                ))}
              </optgroup>
            </select>
          </Labelled>
        </div>
        <button type="button" className={btn} disabled={busy} onClick={() => void change({ timeZone: device }, `Set to this device's time zone: ${zoneName(device)}`)}>
          <MapPin className="h-4 w-4" aria-hidden="true" /> Use this device's time zone
        </button>
      </div>
      <p className="text-[13px] leading-relaxed text-stone-600">Halley reads "Sunday at 10" and sends the daily summary in this time zone.</p>
      <div className="grid gap-5 pt-2 sm:grid-cols-2">
        <Labelled label="Send the daily summary at" hint="Only sent when something is new.">
          <select className={`${field} w-full`} value={s.digestHour} disabled={busy} onChange={(e) => void change({ digestHour: Number(e.target.value) }, 'Saved')}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {hourName(h)}
              </option>
            ))}
          </select>
        </Labelled>
        <Labelled label="New drafts per person per day" hint="Halley holds any email over this.">
          <input
            type="number"
            min={1}
            max={100}
            className={`${field} w-full`}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            onBlur={saveLimit}
            onKeyDown={(e) => e.key === 'Enter' && saveLimit()}
          />
        </Labelled>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {done && !busy && <SavedNote>{done}</SavedNote>}
    </>
  );
}
