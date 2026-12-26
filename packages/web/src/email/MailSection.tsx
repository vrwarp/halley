import type { UserDto } from '@halley/shared';
import { ChevronRight, Download, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type EmailLogRowDto, type EmailStatusDto, type HeldEmailDto } from '../api.js';
import { useBackDismiss } from '../lib/app-history.js';
import { errorMessage } from '../lib/retry.js';
import { HeldMailRow } from './HeldMail.js';
import { btn, btnDark, btnQuiet, Card, ConfirmButton, Disclosure, ErrorNote, field, fullTime, H2, useAction, whenText } from './ui.js';

const LOG_LIMIT = 200;
export type WaitingDraft = Awaited<ReturnType<typeof api.waitingEmails>>['waiting'][number];
type Filter = 'all' | EmailLogRowDto['group'];
const FILTERS: Array<[Filter, string]> = [
  ['all', 'All'],
  ['worked', 'Worked on'],
  ['held', 'Held'],
  ['ignored', 'Ignored'],
];

/** The email screen's first tab: what waits for a person, then everything that came in. */
export function MailSection({
  status,
  waiting,
  people,
  meId,
  onOpenSession,
  onChanged,
}: {
  status: EmailStatusDto;
  waiting: WaitingDraft[];
  people: UserDto[];
  meId: string;
  onOpenSession: (id: string, opts?: { openEmailReview?: boolean }) => void;
  /** Something was handled here: the counts on the page are out of date. */
  onChanged: () => void;
}) {
  const [held, setHeld] = useState<HeldEmailDto[] | null>(null);
  const [log, setLog] = useState<EmailLogRowDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [h, l] = await Promise.all([api.heldEmails(), api.emailLog(LOG_LIMIT)]);
      setHeld(h.held);
      setLog(l.emails);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => void load(), [load, status.lastPollOkAt]);
  const changed = () => {
    void load();
    onChanged();
  };
  const open = log?.find((r) => r.id === openId) ?? null;

  if (!held || !log) return error ? <ErrorNote>{error}</ErrorNote> : <p className="text-sm text-stone-600">Loading…</p>;
  return (
    <>
      {error && <ErrorNote>{error}</ErrorNote>}
      {(held.length > 0 || waiting.length > 0) && (
        <Card>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-stone-200 px-4 py-4 sm:px-5">
            <H2>Needs you</H2>
            <p className="text-[13px] text-stone-600">Halley hasn't acted on these.</p>
          </div>
          <ul className="divide-y divide-stone-200">
            {held.map((h) => (
              <li key={h.id} className="px-4 py-4 sm:px-5">
                <HeldMailRow mail={h} people={people} meId={meId} onOpenSession={onOpenSession} onChanged={changed} />
              </li>
            ))}
            {waiting.map((w) => (
              <li key={w.sessionId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
                <p className="min-w-0 flex-1 basis-60 text-sm leading-relaxed text-stone-700">
                  <strong className="font-semibold text-stone-900">{w.title}</strong> has {w.count} email{w.count === 1 ? '' : 's'} waiting to be added.
                </p>
                <button type="button" className={btn} aria-label={`Review the ${w.count === 1 ? 'email' : 'emails'} for ${w.title}`} onClick={() => onOpenSession(w.sessionId, { openEmailReview: true })}>
                  Review
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {(log.length > 0 || status.mode !== 'off') && <AllMail rows={log} mailbox={status.settings.mailbox} onOpen={setOpenId} />}
      {open && (
        <MailDetails
          key={open.id}
          row={open}
          onClose={() => setOpenId(null)}
          onOpenSession={onOpenSession}
          onDeleted={() => {
            setOpenId(null);
            changed();
          }}
        />
      )}
    </>
  );
}

const subjectOf = (r: EmailLogRowDto) => (r.purged ? '(deleted)' : r.subject || '(no subject)');

function AllMail({ rows, mailbox, onOpen }: { rows: EmailLogRowDto[]; mailbox: string; onOpen: (id: string) => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const words = q.trim().toLowerCase();
  const shown = rows.filter((r) => (filter === 'all' || r.group === filter) && `${r.fromName} ${r.from} ${r.subject}`.toLowerCase().includes(words));
  const cols = 'sm:grid sm:grid-cols-[7rem_minmax(0,1.1fr)_minmax(0,2fr)_minmax(0,1.5fr)_1rem] sm:items-baseline sm:gap-x-5';
  if (rows.length === 0) {
    return (
      <Card className="px-5 py-6">
        <H2>No email yet</H2>
        <p className="mt-1 text-sm leading-relaxed text-stone-600">Write to {mailbox} from your church address and ask for a small change. It shows up here within a minute.</p>
      </Card>
    );
  }
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
        <H2>All mail</H2>
        <div role="group" aria-label="Show" className="-mx-1 flex gap-1 overflow-x-auto">
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className={`min-h-9 whitespace-nowrap rounded-[10px] px-3 text-[13px] font-semibold ${filter === key ? 'bg-stone-900 text-white' : 'text-stone-600 hover:bg-stone-100'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:ml-auto sm:w-60">
          <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-stone-500" aria-hidden="true" />
          <input type="search" aria-label="Search mail" placeholder="Search sender or subject" value={q} onChange={(e) => setQ(e.target.value)} className={`${field} w-full pl-9`} />
        </div>
      </div>
      <div aria-hidden="true" className={`hidden border-y border-stone-200 bg-[#FAF9F7] px-5 py-2 text-[13px] font-medium text-stone-500 ${cols}`}>
        <span>When</span>
        <span>From</span>
        <span>Subject</span>
        <span>What Halley did</span>
      </div>
      <ul className="divide-y divide-stone-100 border-t border-stone-200 sm:border-t-0">
        {shown.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => onOpen(r.id)} className={`relative block w-full px-4 py-3 text-left text-sm leading-normal hover:bg-stone-50 sm:px-5 ${cols}`}>
              <span className="float-right text-[13px] text-stone-500 sm:float-none sm:text-sm sm:text-stone-600">{whenText(r.receivedAt)}</span>
              <span className="block truncate text-stone-600 sm:text-stone-900">{r.fromName || r.from || 'Unknown'}</span>
              <span className={`block truncate font-medium ${r.purged ? 'text-stone-500' : 'text-stone-900'}`}>{subjectOf(r)}</span>
              <span className={`block ${r.group === 'held' ? 'font-semibold text-amber-800' : r.group === 'ignored' ? 'text-stone-500' : 'text-stone-700'}`}>{r.did}</span>
              <ChevronRight className="hidden h-4 w-4 self-center text-stone-400 sm:block" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="px-5 py-5 text-sm text-stone-600">No mail matches.</p>}
      {rows.length >= LOG_LIMIT && <p className="border-t border-stone-100 px-5 py-3 text-[13px] text-stone-500">These are the newest {LOG_LIMIT} emails.</p>}
    </Card>
  );
}

function MailDetails({ row, onClose, onOpenSession, onDeleted }: { row: EmailLogRowDto; onClose: () => void; onOpenSession: (id: string) => void; onDeleted: () => void }) {
  const { busy, error, run } = useAction();
  const closeRef = useRef<HTMLButtonElement>(null);
  useBackDismiss('email-details', onClose);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => before?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // A dry run and mail left in Junk never move the email, so only Halley's copy can be deleted
  const copyOnly = row.status === 'dry_run' || row.status === 'left_in_junk';
  const question = copyOnly
    ? "Delete Halley's copy? The email stays in the mailbox."
    : `Delete it from Halley and the mailbox?${row.sessionId ? ' The draft stays.' : ''} This can't be undone.`;
  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-stone-950/25" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Email details"
        className="absolute inset-y-0 right-0 flex w-full max-w-[440px] flex-col gap-5 overflow-y-auto bg-white px-5 py-5 shadow-2xl sm:px-6"
        style={{ paddingTop: 'max(1.25rem, env(safe-area-inset-top))', paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="break-words text-lg font-semibold leading-snug text-stone-900">{subjectOf(row)}</h2>
            <p className="mt-1 break-words text-sm leading-relaxed text-stone-600">
              {row.fromName ? `${row.fromName} (${row.from})` : row.from || 'Unknown sender'}
              <br />
              {fullTime(row.receivedAt)}
            </p>
          </div>
          <button ref={closeRef} type="button" aria-label="Close" onClick={onClose} className={`${btnQuiet} w-10 shrink-0 px-0`}>
            <X className="h-5 w-5" />
          </button>
        </div>
        <div>
          <h3 className="text-sm font-semibold text-stone-900">What happened</h3>
          <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-stone-700">
            {(row.steps.length ? row.steps : [`${row.did}${/[.!?]$/.test(row.did) ? '' : '.'}`]).map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          {row.purged && <p className="mt-3 text-sm text-stone-600">The email itself has been deleted.</p>}
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        {(row.sessionId || !row.purged) && (
          <div className="flex flex-wrap gap-2">
            {row.purged ? (
              <button type="button" className={btnDark} onClick={() => onOpenSession(row.sessionId!)}>
                Open draft
              </button>
            ) : (
              <ConfirmButton
                label="Delete this email"
                question={question}
                confirmLabel="Delete"
                busy={busy}
                onConfirm={() => void run(() => api.emailDeleteNow(row.id)).then((ok) => ok && onDeleted())}
              >
                {row.sessionId && (
                  <button type="button" className={btnDark} onClick={() => onOpenSession(row.sessionId!)}>
                    Open draft
                  </button>
                )}
              </ConfirmButton>
            )}
          </div>
        )}
        <div className="border-t border-stone-200 pt-2">
          <Disclosure summary="For support">
            <code className="block break-words rounded-[10px] bg-stone-100 px-3 py-2.5 font-mono text-[13px] leading-relaxed text-stone-700">{row.trace || '(nothing recorded yet)'}</code>
            {row.lastError && (
              <p className="text-red-800">
                Last error, after {row.attempts} {row.attempts === 1 ? 'try' : 'tries'}: {row.lastError}
              </p>
            )}
            {!row.purged && (
              <a className={btn} href={api.emailFixtureUrl(row.id)} download="fixture.eml">
                <Download className="h-4 w-4" aria-hidden="true" /> Save as test fixture
              </a>
            )}
          </Disclosure>
        </div>
      </div>
    </div>
  );
}
