import type { UserDto } from '@halley/shared';
import { ArrowLeft, Check, ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type EmailSettingsDto, type EmailStatusDto } from '../api.js';
import type { EmailPart } from '../lib/app-route.js';
import { errorMessage, useStableCallback } from '../lib/retry.js';
import { ConnectionSection } from './ConnectionSection.js';
import { MailSection, type WaitingDraft } from './MailSection.js';
import { SettingsSection } from './SettingsSection.js';
import { RenewSection, SetupSection } from './SetupSection.js';
import { btn, btnDark, Card, ErrorNote, H2, useAction } from './ui.js';

type Mode = EmailSettingsDto['mode'];
const SELF_TEST_CHECK_MS = 3000;

interface Props {
  /** From the address bar; null opens the part that was open here last, or else the one that fits. */
  part: EmailPart | null;
  /** False while another tab of the admin page is shown: this one is then kept, but hidden. */
  active: boolean;
  user: UserDto;
  /** Goes to another part of this tab. */
  onOpen: (part: EmailPart) => void;
  onOpenSession: (id: string, opts?: { openEmailReview?: boolean }) => void;
  onOpenTeamAccess: () => void;
}

/** Admin → Email requests: the mail, its settings and its connection, or the setup until email is connected. */
export function EmailAdminTab({ part, active, user, onOpen, onOpenSession, onOpenTeamAccess }: Props) {
  const [status, setStatus] = useState<EmailStatusDto | null>(null);
  const [waiting, setWaiting] = useState<WaitingDraft[]>([]);
  const [people, setPeople] = useState<UserDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState(part);
  if (part && part !== last) setLast(part);
  const chosen = part ?? last;
  const open = useStableCallback((next: EmailPart) => {
    setLast(next);
    onOpen(next);
  });

  const reload = useCallback(async () => {
    try {
      const [st, w, p] = await Promise.all([api.emailStatus(), api.waitingEmails(), api.emailPeople()]);
      setStatus(st);
      setWaiting(w.waiting);
      setPeople(p.users);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  // Again each time the tab is opened: people and mail may have changed on the other tabs
  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);
  useEffect(() => {
    if (active) window.scrollTo(0, 0); // in braces: newer browsers return a promise here
  }, [active, chosen]);

  // Not connected yet: only the setup makes sense. It stays open when the connection starts working halfway through
  const unconnected = active && status !== null && !status.configured && chosen !== 'setup';
  useEffect(() => {
    if (unconnected) open('setup');
  }, [unconnected, open]);

  // The self-test's email takes a moment to come back: keep looking until it does
  const testing = active && Boolean(status?.selfTestSentAt);
  useEffect(() => {
    if (!testing) return;
    const t = setInterval(() => void reload(), SELF_TEST_CHECK_MS);
    return () => clearInterval(t);
  }, [testing, reload]);

  const save = async (patch: Partial<EmailSettingsDto>) => {
    const { settings } = await api.updateEmailSettings(patch);
    setStatus((st) => st && { ...st, settings, mode: settings.mode });
    await reload();
  };

  const view: EmailPart | null = !status ? null : !status.configured ? 'setup' : (chosen ?? 'mail');
  const inSetup = view === 'setup' || view === 'renew';
  const leaveSetup = () => open(view === 'renew' ? 'connection' : 'mail');
  const needsYou = (status?.heldCount ?? 0) + waiting.length;

  return (
    <div className="text-stone-700">
      {status?.configured && inSetup && (
        <button type="button" onClick={() => open('connection')} className="-ml-2 mb-2 inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-medium text-stone-600 hover:bg-stone-100 hover:text-stone-900">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Email
        </button>
      )}
      {status && view && !inSetup && (
        <div className="border-b border-stone-200">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-xl font-bold leading-tight text-stone-900">Email requests</h2>
              <p className="mt-1 text-sm leading-relaxed text-stone-600">
                Staff write to <strong className="break-all font-semibold text-stone-900">{status.settings.mailbox}</strong> and Halley answers by email. Email can never publish.
              </p>
            </div>
            <ModeMenu mode={status.mode} save={save} />
          </div>
          <nav aria-label="Email sections" className="mt-3 flex gap-6 sm:gap-7">
            {(
              [
                ['mail', 'Mail'],
                ['settings', 'Settings'],
                ['connection', 'Connection'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-current={view === key ? 'page' : undefined}
                onClick={() => open(key)}
                className={`inline-flex min-h-12 items-center gap-2 border-b-2 text-[15px] font-semibold ${view === key ? 'border-stone-900 text-stone-900' : 'border-transparent text-stone-500 hover:text-stone-900'}`}
              >
                {label}
                {key === 'mail' && needsYou > 0 && (
                  <span className="min-w-5 rounded-full bg-amber-100 px-1.5 text-center text-xs leading-5 text-amber-900">
                    {needsYou}
                    <span className="sr-only"> {needsYou === 1 ? 'needs you' : 'need you'}</span>
                  </span>
                )}
                {key === 'connection' && status.issues.some((i) => i.severity === 'problem') && <span className="h-2 w-2 rounded-full bg-amber-600" role="img" aria-label="Needs attention" />}
              </button>
            ))}
          </nav>
        </div>
      )}
      <div className={`flex flex-col gap-6 ${inSetup ? 'max-w-3xl' : 'pt-6'}`}>
        {error && (
          <div className="space-y-3">
            <ErrorNote>{error}</ErrorNote>
            <button type="button" className={btn} onClick={() => void reload()}>
              Try again
            </button>
          </div>
        )}
        {!status && !error && <p className="text-sm text-stone-600">Loading…</p>}
        {status && view && !inSetup && status.mode === 'off' && <SwitchedOff save={save} />}
        {status && view === 'mail' && <MailSection status={status} waiting={waiting} people={people} meId={user.id} onOpenSession={onOpenSession} onChanged={() => void reload()} />}
        {status && view === 'settings' && <SettingsSection status={status} people={people} save={save} onOpenTeamAccess={onOpenTeamAccess} />}
        {status && view === 'connection' && <ConnectionSection status={status} save={save} reload={reload} onOpen={open} />}
        {status && view === 'setup' && <SetupSection status={status} save={save} reload={reload} onDone={leaveSetup} />}
        {status && view === 'renew' && <RenewSection status={status} save={save} reload={reload} onDone={leaveSetup} />}
      </div>
    </div>
  );
}

function SwitchedOff({ save }: { save: (patch: Partial<EmailSettingsDto>) => Promise<void> }) {
  const { busy, error, run } = useAction();
  return (
    <Card className="px-4 py-5 sm:px-5">
      <H2>Email is switched off</H2>
      <p className="mt-1 text-sm leading-relaxed text-stone-600">Mail waits in the mailbox. In a dry run, Halley reads it and notes what it would do, but sends nothing.</p>
      {error && (
        <div className="mt-3">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={btnDark} disabled={busy} onClick={() => void run(() => save({ mode: 'on' }))}>
          Switch on
        </button>
        <button type="button" className={btn} disabled={busy} onClick={() => void run(() => save({ mode: 'dry_run' }))}>
          Start a dry run
        </button>
      </div>
    </Card>
  );
}

const MODE_LABEL: Record<Mode, string> = { on: 'On', dry_run: 'Dry run', off: 'Off' };
const MODE_DOT: Record<Mode, string> = { on: 'bg-emerald-600', dry_run: 'bg-amber-600', off: 'bg-stone-400' };

function ModeMenu({ mode, save }: { mode: Mode; save: (patch: Partial<EmailSettingsDto>) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', escape);
    };
  }, [open]);
  const options: Array<[Mode, string]> = [
    ['on', mode === 'dry_run' ? 'Halley works on email and answers it, starting with the mail from the dry run.' : 'Halley works on email and answers it.'],
    ['dry_run', 'Halley reads mail and notes what it would do. Nothing is sent.'],
    ['off', 'Mail waits in the mailbox until you switch it back on.'],
  ];
  return (
    <div ref={ref} className="relative shrink-0">
      <button type="button" className={btn} aria-haspopup="true" aria-expanded={open} disabled={busy} onClick={() => setOpen(!open)}>
        <span className={`h-2 w-2 rounded-full ${MODE_DOT[mode]}`} aria-hidden="true" />
        <span className="sr-only">Email requests: </span>
        {MODE_LABEL[mode]}
        <ChevronDown className="h-3.5 w-3.5 text-stone-500" aria-hidden="true" />
      </button>
      {open && (
        <div role="group" aria-label="Email requests" className="absolute right-0 top-12 z-20 w-72 rounded-[14px] border border-[#E7E5E4] bg-white p-1.5 shadow-xl">
          {options.map(([key, text]) => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              className="flex w-full items-start gap-2.5 rounded-[10px] px-3 py-2.5 text-left hover:bg-stone-50"
              onClick={() => {
                setOpen(false);
                if (key !== mode) void run(() => save({ mode: key }));
              }}
            >
              <span className="flex h-5 w-4 shrink-0 items-center">{mode === key && <Check className="h-4 w-4 text-stone-900" aria-hidden="true" />}</span>
              <span>
                <span className="block text-sm font-semibold leading-5 text-stone-900">{MODE_LABEL[key]}</span>
                <span className="mt-0.5 block text-[13px] leading-snug text-stone-600">{text}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      {error && (
        <div className="absolute right-0 top-12 z-20 w-72">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </div>
  );
}
