/**
 * My help (replacing My reports): each case with its reference code and the parcel tracker
 * (Received → Understood → Sent to the developer → Being worked on → Fixed → You've been told).
 * A case's page shows what was sent and its conversation. Editors and admins also have the list of
 * everyone's cases, the quiet "people get stuck here" notes and filing for someone who emailed in;
 * admins set Help's own AI allowance and how the developer is named.
 */
import {
  HELP_MOMENT_LABELS,
  HELP_STAGES,
  HELP_STAGE_LABELS,
  type HelpCase,
  type HelpCaseDetail,
  type HelpSettings,
  type HelpStage,
  type HelpStuckNote,
} from '@halley/shared';
import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { helpApi, plainHelpError } from '../api.js';
import { useHelp } from '../HelpProvider.js';
import { getRecorder } from '../instance.js';

const C = { border: '#CFE0D5', ink: '#1F3A2E', soft: '#4B6B5C', accent: '#2F5D4A', accentSoft: '#E3EEE7' };

function useLoad<T>(load: () => Promise<T>): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    load()
      .then((d) => !cancelled && setData(d))
      .catch((err) => !cancelled && setError(plainHelpError(err)));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n]);
  return { data, error, reload: () => setN((x) => x + 1) };
}

function Shell({ title, onBack, children, wide = false }: { title: string; onBack: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-dvh bg-[#FAF9F7] text-[#1C1917]">
      <header className="sticky top-0 z-20 border-b border-[#E7E5E4] bg-white/92 backdrop-blur" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className={`mx-auto flex min-h-14 ${wide ? 'max-w-5xl' : 'max-w-3xl'} items-center gap-2 px-3 py-2 sm:px-6`}>
          <button type="button" onClick={onBack} aria-label="Back" className="flex h-10 w-10 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold text-stone-900">{title}</h1>
        </div>
      </header>
      <main className={`mx-auto ${wide ? 'max-w-5xl' : 'max-w-3xl'} px-4 py-6 sm:px-6`}>{children}</main>
    </div>
  );
}

/** The parcel tracker strip. Only "Received" is set today; the later stages come with GitHub tracking. */
export function ParcelTracker({ stage }: { stage: HelpStage }) {
  const at = HELP_STAGES.indexOf(stage);
  return (
    <ol data-testid="help-tracker" aria-label="Where it is" className="flex w-full items-start gap-1">
      {HELP_STAGES.map((s, i) => (
        <li key={s} aria-current={s === stage ? 'step' : undefined} className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="h-1.5 rounded-full" style={{ background: i <= at ? C.accent : C.border }} />
          <span className="truncate text-[10px] leading-tight sm:text-[11px]" style={{ color: i === at ? C.ink : C.soft, fontWeight: i === at ? 600 : 400 }}>
            {HELP_STAGE_LABELS[s]}
          </span>
        </li>
      ))}
    </ol>
  );
}

function when(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function CaseRow({ c, onOpen, showPerson }: { c: HelpCase; onOpen: () => void; showPerson?: boolean }) {
  return (
    <li>
      <button type="button" data-testid="help-case-row" onClick={onOpen} className="w-full rounded-2xl border bg-white p-4 text-left hover:bg-stone-50" style={{ borderColor: C.border }}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-base font-semibold" style={{ color: C.ink }}>
            {c.summary}
          </span>
          <span data-testid="help-case-code" className="font-mono text-sm font-semibold" style={{ color: C.accent }}>
            {c.code}
          </span>
        </div>
        <p className="mt-0.5 text-xs" style={{ color: C.soft }}>
          {HELP_MOMENT_LABELS[c.moment]} · {when(c.createdAt)}
          {showPerson ? ` · ${c.person?.name ?? c.onBehalfOf ?? 'Not signed in'}` : ''}
        </p>
        <div className="mt-3">
          <ParcelTracker stage={c.stage} />
        </div>
      </button>
    </li>
  );
}

export function MyHelpPage({ onBack, onOpenCase }: { onBack: () => void; onOpenCase: (id: string) => void }) {
  const help = useHelp();
  const { data, error } = useLoad(() => helpApi.listCases('mine'));
  return (
    <Shell title="My help" onBack={onBack}>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm" style={{ color: C.soft }}>
          Everything you asked Help about, newest first. Each has a code you can read out to whoever helps you.
        </p>
        <button type="button" onClick={() => help.open({ source: 'menu' })} className="min-h-11 rounded-2xl px-4 text-sm font-semibold text-white" style={{ background: C.accent }}>
          Get help
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {data && data.length === 0 && <p className="text-sm" style={{ color: C.soft }}>Nothing yet. When you use Help, it shows here.</p>}
      {data && data.length > 0 && (
        <ul className="flex flex-col gap-3" data-testid="my-help-list">
          {data.map((c) => (
            <CaseRow key={c.id} c={c} onOpen={() => onOpenCase(c.id)} />
          ))}
        </ul>
      )}
    </Shell>
  );
}

export function HelpCasePage({ caseId, onBack, onOpenSession }: { caseId: string; onBack: () => void; onOpenSession: (id: string) => void }) {
  const [detail, setDetail] = useState<HelpCaseDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    helpApi
      .getCase(caseId)
      .then(setDetail)
      .catch((err) => setError(plainHelpError(err)));
  }, [caseId]);
  useEffect(load, [load]);
  const send = async () => {
    setBusy(true);
    try {
      setDetail(await helpApi.postMessage(caseId, message));
      setMessage('');
    } catch (err) {
      setError(plainHelpError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell title={detail ? detail.code : 'Help'} onBack={onBack}>
      {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
      {detail && (
        <div className="flex flex-col gap-4" data-testid="help-case-page">
          <section className="rounded-2xl border bg-white p-5" style={{ borderColor: C.border }}>
            <p className="font-mono text-lg font-semibold" style={{ color: C.accent }}>
              {detail.code}
            </p>
            <p className="mt-1 text-lg font-semibold" style={{ color: C.ink }}>
              {detail.summary}
            </p>
            <p className="mt-0.5 text-xs" style={{ color: C.soft }}>
              {HELP_MOMENT_LABELS[detail.moment]} · {when(detail.createdAt)}
              {detail.person ? ` · ${detail.person.name}` : detail.onBehalfOf ? ` · for ${detail.onBehalfOf}` : ''}
            </p>
            <div className="mt-4">
              <ParcelTracker stage={detail.stage} />
            </div>
            <p className="mt-3 text-sm" style={{ color: C.soft }}>
              {detail.stage === 'received' ? "Received. It's with the developer inside Halley. This page shows when it moves." : detail.stageLabel}
            </p>
          </section>
          <section className="rounded-2xl border bg-white p-5 text-sm" style={{ borderColor: C.border }}>
            <h2 className="text-sm font-semibold">What was sent</h2>
            <ul className="mt-2 flex flex-col gap-1">
              {detail.goal?.words && <li>Wanted to: {detail.goal.words}</li>}
              {detail.answers.map((a, i) => (
                <li key={`${a.card}-${a.answer}-${i}`}>{a.typed ? `“${a.typed}”` : a.label}</li>
              ))}
              {detail.words && <li className="whitespace-pre-wrap">{detail.words}</li>}
              {detail.lights && <li>The lights said: {detail.lights.sentence}</li>}
              <li>
                What this device noticed: {detail.device.events} {detail.device.events === 1 ? 'note' : 'notes'}
                {detail.server ? `; Halley's server added ${detail.server.lines} log ${detail.server.lines === 1 ? 'line' : 'lines'}` : ''}.
              </li>
            </ul>
            {detail.sessionId && (
              <button type="button" className="mt-3 underline underline-offset-4" onClick={() => onOpenSession(detail.sessionId!)}>
                Open the draft
              </button>
            )}
          </section>
          <section className="rounded-2xl border bg-white p-5" style={{ borderColor: C.border }}>
            <h2 className="text-sm font-semibold">Conversation</h2>
            {detail.thread.length === 0 && <p className="mt-2 text-sm" style={{ color: C.soft }}>No messages yet.</p>}
            <ul className="mt-2 flex flex-col gap-2">
              {detail.thread.map((m) => (
                <li key={m.id} className="rounded-xl p-3 text-sm" style={{ background: C.accentSoft }}>
                  <p className="text-xs font-semibold">{m.person?.name ?? 'Halley'} · {when(m.createdAt)}</p>
                  <p className="mt-1 whitespace-pre-wrap">{m.body}</p>
                </li>
              ))}
            </ul>
            <label htmlFor="help-message" className="mt-3 block text-sm font-medium">
              Add a message
            </label>
            <textarea id="help-message" value={message} onChange={(e) => setMessage(e.target.value)} rows={3} className="mt-1 w-full rounded-xl border p-3 text-sm" style={{ borderColor: C.border }} />
            <button type="button" disabled={busy || !message.trim()} onClick={() => void send()} className="mt-2 min-h-11 rounded-2xl px-4 text-sm font-semibold text-white disabled:opacity-50" style={{ background: C.accent }}>
              Send message
            </button>
          </section>
        </div>
      )}
    </Shell>
  );
}

const STRUGGLE_WORDS: Record<HelpStuckNote['kind'], string> = {
  repeated_taps: 'tapped the same thing again and again',
  undo_loop: 'undid several times in a row',
  back_and_forth: 'went back and forth between two screens',
  disabled_tapped: 'tapped a greyed-out button',
  same_question: 'asked the assistant the same thing three times',
};

/** Editors and admins: everyone's cases, the quiet notes, and filing for someone else. */
export function HelpAdminPage({ onBack, onOpenCase }: { onBack: () => void; onOpenCase: (id: string) => void }) {
  const cases = useLoad(() => helpApi.listCases('all'));
  const notes = useLoad(() => helpApi.notes());
  return (
    <Shell title="Help cases" onBack={onBack} wide>
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <section>
          <h2 className="mb-3 text-sm font-semibold">Everyone's cases</h2>
          {cases.error && <p role="alert" className="text-sm text-red-700">{cases.error}</p>}
          {cases.data && cases.data.length === 0 && <p className="text-sm" style={{ color: C.soft }}>No cases yet.</p>}
          <ul className="flex flex-col gap-3" data-testid="help-admin-list">
            {cases.data?.map((c) => <CaseRow key={c.id} c={c} showPerson onOpen={() => onOpenCase(c.id)} />)}
          </ul>
        </section>
        <aside className="flex flex-col gap-6">
          <FileForSomeone onFiled={(id) => onOpenCase(id)} />
          <section className="rounded-2xl border bg-white p-4" style={{ borderColor: C.border }}>
            <h2 className="text-sm font-semibold">Where people get stuck</h2>
            <p className="mt-1 text-xs" style={{ color: C.soft }}>
              Quiet notes Help files when someone seems stuck. Nobody was interrupted.
            </p>
            <ul className="mt-2 flex flex-col gap-1.5 text-sm" data-testid="help-stuck-notes">
              {notes.data?.length === 0 && <li style={{ color: C.soft }}>None yet.</li>}
              {notes.data?.map((n) => (
                <li key={`${n.kind}-${n.route}-${n.helpId}`}>
                  {n.people} {n.people === 1 ? 'person' : 'people'} {STRUGGLE_WORDS[n.kind]}
                  {n.helpId ? ` (${n.helpId})` : ''}
                  {n.route ? ` on ${n.route}` : ''} · {n.count}×
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>
    </Shell>
  );
}

function FileForSomeone({ onFiled }: { onFiled: (id: string) => void }) {
  const [who, setWho] = useState('');
  const [words, setWords] = useState('');
  const [emailId, setEmailId] = useState('');
  const emails = useLoad(() => helpApi.inboundEmails());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const file = async () => {
    setBusy(true);
    setError(null);
    try {
      const c = await helpApi.fileCase({
        code: getRecorder().newReferenceCode(),
        moment: 'broken',
        source: emailId ? 'email' : 'on_behalf',
        onBehalfOf: who.trim(),
        words: words.trim() || undefined,
        ...(emailId ? { inboundEmailId: emailId } : {}),
        sentByPerson: true,
      });
      onFiled(c.id);
    } catch (err) {
      setError(plainHelpError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="rounded-2xl border bg-white p-4" style={{ borderColor: C.border }} data-testid="help-file-for-someone">
      <h2 className="text-sm font-semibold">File help for someone</h2>
      <p className="mt-1 text-xs" style={{ color: C.soft }}>
        For someone who phoned or emailed in. It gets its own code.
      </p>
      <label className="mt-3 block text-xs font-medium" htmlFor="help-for-who">
        Who it is for
      </label>
      <input id="help-for-who" value={who} onChange={(e) => setWho(e.target.value)} className="mt-1 min-h-10 w-full rounded-xl border px-3 text-sm" style={{ borderColor: C.border }} />
      <label className="mt-3 block text-xs font-medium" htmlFor="help-for-words">
        What happened, in their words
      </label>
      <textarea id="help-for-words" value={words} onChange={(e) => setWords(e.target.value)} rows={3} className="mt-1 w-full rounded-xl border p-2 text-sm" style={{ borderColor: C.border }} />
      <label className="mt-3 block text-xs font-medium" htmlFor="help-for-email">
        The email it came in with (optional)
      </label>
      <select id="help-for-email" value={emailId} onChange={(e) => setEmailId(e.target.value)} className="mt-1 min-h-10 w-full rounded-xl border px-2 text-sm" style={{ borderColor: C.border }}>
        <option value="">No email</option>
        {emails.data?.map((m) => (
          <option key={m.id} value={m.id}>
            {m.from}: {m.subject}
          </option>
        ))}
      </select>
      {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
      <button type="button" disabled={busy || !who.trim()} onClick={() => void file()} className="mt-3 min-h-10 rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-50" style={{ background: C.accent }}>
        File it
      </button>
    </section>
  );
}

/** Admin screen: Help's own daily AI allowance and how messages name the developer (decision 1). */
export function AdminHelpPanel({ onOpenCases }: { onOpenCases: () => void }) {
  const [settings, setSettings] = useState<HelpSettings | null>(null);
  const [cap, setCap] = useState('');
  const [name, setName] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    helpApi
      .settings()
      .then((s) => {
        setSettings(s);
        setCap(String(s.helpDailyCapUsd));
        setName(s.developerName ?? '');
      })
      .catch((err) => setNotice(plainHelpError(err)));
  }, []);
  const save = async () => {
    try {
      const s = await helpApi.saveSettings({ helpDailyCapUsd: Math.max(0, Number(cap) || 0), developerName: name.trim() || null });
      setSettings(s);
      setNotice('Saved.');
    } catch (err) {
      setNotice(plainHelpError(err));
    }
  };
  return (
    <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6" data-testid="admin-help-panel">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-stone-900">Halley Help</h2>
          <p className="mt-1 text-xs leading-relaxed text-stone-600">Everyone's help cases, where people get stuck, and Help's own settings.</p>
        </div>
        <button type="button" onClick={onOpenCases} className="min-h-[38px] shrink-0 rounded-xl bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-800">
          Open help cases
        </button>
      </div>
      {settings && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium text-stone-700">
            Help's daily AI allowance (USD), separate from editing
            <input type="number" min={0} step={0.1} value={cap} onChange={(e) => setCap(e.target.value)} className="mt-1 block min-h-10 w-full rounded-xl border border-stone-300 px-3 text-sm" />
          </label>
          <label className="text-xs font-medium text-stone-700">
            Name the developer as (leave empty for "the developer")
            <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} className="mt-1 block min-h-10 w-full rounded-xl border border-stone-300 px-3 text-sm" />
          </label>
        </div>
      )}
      <div className="mt-3 flex items-center gap-3">
        <button type="button" onClick={() => void save()} disabled={!settings} className="min-h-[38px] rounded-xl border border-stone-300 px-4 text-sm font-semibold text-stone-800 hover:bg-stone-50 disabled:opacity-50">
          Save Help settings
        </button>
        {notice && <span className="text-xs text-stone-600">{notice}</span>}
      </div>
    </section>
  );
}
