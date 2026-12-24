import type { UserDto } from '@halley/shared';
import { useCallback, useEffect, useState } from 'react';
import { api, type HeldEmailDto } from '../api.js';
import { errorMessage } from '../lib/retry.js';
import { agoText, btnDark, btnQuiet, ConfirmButton, ErrorNote, field, fullTime, useAction } from './ui.js';

const LONG_TEXT = 700;

interface RowProps {
  mail: HeldEmailDto;
  /** People a draft can be started for; the viewer (`meId`) is offered as "Me". */
  people: UserDto[];
  meId: string;
  onOpenSession: (id: string) => void;
  onChanged: () => void;
}

/** One email Halley held: what it says, why it waits, and the two things a person can do with it. */
export function HeldMailRow({ mail, people, meId, onOpenSession, onChanged }: RowProps) {
  const [forUser, setForUser] = useState('');
  const [remember, setRemember] = useState(false);
  const [whole, setWhole] = useState(false);
  const [formatted, setFormatted] = useState(false);
  const { busy, error, run } = useAction();
  const long = mail.text.length > LONG_TEXT;
  const person = people.find((p) => p.id === forUser);

  const start = () =>
    run(async () => {
      const { sessionId } = await api.claimHeld(mail.id, { forUserId: mail.spoof ? null : forUser || null, suggestAlias: Boolean(person) && remember });
      onChanged();
      onOpenSession(sessionId);
    });
  const remove = () =>
    run(async () => {
      await api.dismissHeld(mail.id);
      onChanged();
    });
  const deleteProps = { label: 'Delete', confirmLabel: 'Delete', question: "Delete it from Halley and the mailbox? This can't be undone.", busy, onConfirm: () => void remove() };

  return (
    <article className="space-y-2.5" aria-label={mail.subject || 'Email without a subject'}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm leading-relaxed">
        <span className="font-semibold text-stone-900">{mail.spoof ? `Says it's ${mail.fromName || mail.from}` : mail.fromName || mail.from}</span>
        {(mail.fromName || mail.spoof) && <span className="min-w-0 break-all text-stone-600">{mail.from}</span>}
        <time dateTime={mail.receivedAt} title={fullTime(mail.receivedAt)} className="text-[13px] text-stone-500 sm:ml-auto">
          {agoText(mail.receivedAt)}
        </time>
      </div>
      <div>
        <h3 className="text-[15px] font-semibold text-stone-900">{mail.subject || '(no subject)'}</h3>
        <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-stone-700">{(long && !whole ? `${mail.text.slice(0, LONG_TEXT).trimEnd()}…` : mail.text) || '(no text)'}</p>
        {mail.quoted && (whole || !long) && <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-[10px] bg-stone-50 p-3 font-sans text-[13px] leading-relaxed text-stone-600">{mail.quoted}</pre>}
        {mail.attachments.length > 0 && <p className="mt-1.5 text-[13px] text-stone-600">Attached: {mail.attachments.map((a) => a.filename).join(', ')}</p>}
        {(long || mail.hasHtml) && (
          <p className="mt-1.5 flex flex-wrap gap-x-4 text-[13px] font-medium text-stone-600">
            {long && (
              <button type="button" className="underline underline-offset-2 hover:text-stone-900" onClick={() => setWhole(!whole)}>
                {whole ? 'Show less' : 'Show the whole email'}
              </button>
            )}
            {mail.hasHtml && (
              <button type="button" className="underline underline-offset-2 hover:text-stone-900" onClick={() => setFormatted(!formatted)}>
                {formatted ? 'Hide formatted version' : 'Show formatted version'}
              </button>
            )}
          </p>
        )}
        {formatted && <iframe title={`Formatted email from ${mail.from}`} src={api.heldHtmlUrl(mail.id)} sandbox="" className="mt-2 h-64 w-full rounded-[10px] border border-stone-200 bg-white" />}
      </div>
      {mail.spoof ? <ErrorNote>{mail.why}</ErrorNote> : <p className="text-[13px] leading-relaxed text-stone-600">{mail.why}</p>}
      {error && <ErrorNote>{error}</ErrorNote>}
      {mail.spoof ? (
        <div className="flex flex-wrap items-center gap-2">
          <ConfirmButton {...deleteProps} className={btnDark} />
          <button type="button" className={btnQuiet} disabled={busy} onClick={() => void start()}>
            It's real, start a draft as me
          </button>
        </div>
      ) : (
        <>
          <ConfirmButton {...deleteProps} className={btnQuiet}>
            <label className="flex flex-wrap items-center gap-2 text-sm text-stone-700">
              Start a draft for
              <select className={field} value={forUser} onChange={(e) => setForUser(e.target.value)}>
                <option value="">Me</option>
                {people
                  .filter((p) => p.id !== meId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </label>
            <button type="button" className={btnDark} disabled={busy} onClick={() => void start()}>
              Start draft
            </button>
          </ConfirmButton>
          {person && mail.canSuggestAlias && (
            <label className="flex items-start gap-2 text-sm leading-relaxed text-stone-700">
              <input type="checkbox" className="mt-1" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              <span>
                {mail.from} belongs to {person.name}. Once they confirm it, Halley answers this address too.
              </span>
            </label>
          )}
        </>
      )}
    </article>
  );
}

/** The held mail on the dashboard, for staff editors. */
export function HeldMailList({ people, meId, onOpenSession, onChanged }: Omit<RowProps, 'mail'>) {
  const [held, setHeld] = useState<HeldEmailDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api
      .heldEmails()
      .then((r) => {
        setHeld(r.held);
        setError(null);
      })
      .catch((err) => setError(errorMessage(err)));
  }, []);
  useEffect(load, [load]);
  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!held) return <p className="text-sm text-stone-600">Loading…</p>;
  if (held.length === 0) return <p className="text-sm text-stone-600">No held mail.</p>;
  return (
    <ul className="divide-y divide-stone-200">
      {held.map((h) => (
        <li key={h.id} className="py-4 first:pt-1 last:pb-0">
          <HeldMailRow
            mail={h}
            people={people}
            meId={meId}
            onOpenSession={onOpenSession}
            onChanged={() => {
              load();
              onChanged();
            }}
          />
        </li>
      ))}
    </ul>
  );
}
