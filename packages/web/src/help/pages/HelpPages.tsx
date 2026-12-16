/**
 * My help (replacing My reports): each case with its reference code and the parcel tracker
 * (Received → Understood → Sent to the developer → Being worked on → Fixed → You've been told).
 * A case's page shows what was sent and its conversation. Editors and admins also have the list of
 * everyone's cases, the quiet "people get stuck here" notes and filing for someone who emailed in;
 * admins set Help's own AI allowance and how the developer is named.
 */
import { OfficeCard, PracticeSwitch } from './BrokenDays.js';
import { refreshConfig } from '../broken/config.js';
import {
  HELP_GOALS,
  HELP_GOAL_IDS,
  HELP_MOMENT_LABELS,
  HELP_OUTCOME_LABELS,
  HELP_STAGES,
  HELP_STAGE_LABELS,
  HELP_STAGE_LABELS_HELPER,
  goalCardLine,
  helpStageLine,
  isHelpGoalId,
  labelWords,
  outageSpan,
  repairLine,
  type HelpCase,
  type HelpCaseDetail,
  type HelpMe,
  type HelpCaseSteps,
  type HelpContact,
  type HelpGoalId,
  type HelpListen,
  type HelpLiveLines,
  type HelpSettings,
  type HelpStage,
  type HelpStuckNote,
} from '@halley/shared';
import { ArrowLeft, Check } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { helpApi, plainHelpError } from '../api.js';
import { notedSentences } from './noted.js';
import { useHelp } from '../HelpProvider.js';
import { getRecorder } from '../instance.js';
import { DeveloperBar, DeveloperPanel, JoyPanel, PersonPanel } from './FeedbackPanels.js';
import { ReplaySection } from '../replay/ReplayView.js';
import { TicketStub } from '../TicketStub.js';
import { IssueHealthBoard, JoyBoard } from './HelpBoard.js';

function useHelpDeveloper(): string {
  return useHelp().status?.developerName ?? 'the developer';
}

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

/**
 * The parcel tracker: where it is, in one line of words ("Sent to Sam. Sam has it."), with the seven
 * dots underneath. On a phone the dots carry no labels (fix round 1: "Receiv… Unders…" helped no
 * one); on a wider screen each dot has its short name. Helpers see their own words ("Person told").
 */
export function ParcelTracker({ stage, developer = 'the developer', helper = false, words = true }: { stage: HelpStage; developer?: string; helper?: boolean; words?: boolean }) {
  const at = HELP_STAGES.indexOf(stage);
  return (
    <div data-testid="help-tracker-wrap">
      {!helper && words && (
        <p data-testid="help-tracker-words" className="mb-1.5 text-sm font-semibold" style={{ color: C.ink }}>
          {helpStageLine(stage, developer)}
        </p>
      )}
      <ol data-testid="help-tracker" aria-label="Where it is" className="flex w-full items-start gap-1">
        {HELP_STAGES.map((s, i) => (
          <li key={s} aria-current={s === stage ? 'step' : undefined} aria-label={helper ? HELP_STAGE_LABELS_HELPER[s] : s === 'sent' ? `Sent to ${developer}` : HELP_STAGE_LABELS[s]} className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="h-1.5 rounded-full" style={{ background: i <= at ? C.accent : C.border }} />
            <span className="hidden text-[11px] leading-tight sm:block" style={{ color: i === at ? C.ink : C.soft, fontWeight: i === at ? 600 : 400 }}>
              {helper ? HELP_STAGE_LABELS_HELPER[s] : s === 'sent' ? `Sent to ${developer}` : HELP_STAGE_LABELS[s]}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function when(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function CaseRow({ c, onOpen, showPerson }: { c: HelpCase; onOpen: () => void; showPerson?: boolean }) {
  const developer = useHelp().status?.developerName ?? 'the developer';
  return (
    <li>
      <button type="button" data-testid="help-case-row" onClick={onOpen} className="w-full rounded-2xl border bg-white p-4 text-left hover:bg-stone-50" style={{ borderColor: C.border }}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-base font-semibold" style={{ color: C.ink }}>
            {c.summary}
          </span>
          <TicketStub code={c.code} size="small" testId="help-case-stub" codeTestId="help-case-code" notch="#FFFFFF" />
        </div>
        {c.news && (
          <p data-testid="help-case-news" className="mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-semibold" style={{ background: C.accentSoft, color: C.accent }}>
            Something new
          </p>
        )}
        {c.outcome && (
          <p className="mt-1 text-xs" style={{ color: C.soft }}>
            {HELP_OUTCOME_LABELS[c.outcome]}
          </p>
        )}
        {c.practice && (
          <p data-testid="help-case-practice" className="mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-semibold" style={{ background: '#FFF7E6', color: '#6B4A10' }}>
            Practice: a rehearsal, nothing was really down
          </p>
        )}
        {c.askedPerson && (
          <p data-testid="help-case-asked" className="mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-semibold" style={{ background: '#FCEFD6', color: '#7A4B00' }}>
            Asked for a person · {c.askedPerson.name}
          </p>
        )}
        <p className="mt-0.5 text-xs" style={{ color: C.soft }}>
          {HELP_MOMENT_LABELS[c.moment]} · {when(c.createdAt)}
          {showPerson ? ` · ${c.person?.name ?? c.onBehalfOf ?? 'Not signed in'}` : ''}
          {c.brain === 'scripted' || c.brain === 'mixed' ? ' · write-up to finish after recovery' : ''}
        </p>
        <div className="mt-3">
          <ParcelTracker stage={c.stage} developer={developer} helper={showPerson} />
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
      <WasThisYou onClaimed={() => window.location.reload()} />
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

/** Cases a phone sent while the person's sign-in had expired: filed under them, confirmed here. */
function WasThisYou({ onClaimed }: { onClaimed: () => void }) {
  const [list, setList] = useState<HelpMe['unconfirmed']>([]);
  useEffect(() => {
    helpApi
      .me()
      .then((m) => setList(m.unconfirmed))
      .catch((err) => console.warn('[halley] help: cases to confirm could not be read', err));
  }, []);
  if (list.length === 0) return null;
  return (
    <div data-testid="help-was-this-you" className="mb-4 rounded-2xl border bg-white p-4 text-sm" style={{ borderColor: C.border, color: C.ink }}>
      <p className="font-semibold">Sent from your phone while you were signed out</p>
      {list.map((u) => (
        <div key={u.code} className="mt-2 flex flex-wrap items-center gap-3">
          <span>
            {u.title} · <span className="font-mono">{u.code}</span> · {when(u.at)}
          </span>
          <button
            type="button"
            className="min-h-10 rounded-2xl px-3 font-semibold text-white"
            style={{ background: C.accent }}
            onClick={() =>
              void helpApi
                .claim(u.code)
                .then(onClaimed)
                .catch((err) => console.warn('[halley] help: the case could not be confirmed', err))
            }
          >
            Yes, this was me
          </button>
        </div>
      ))}
    </div>
  );
}

export function HelpCasePage({ caseId, onBack, onOpenSession }: { caseId: string; onBack: () => void; onOpenSession: (id: string) => void }) {
  const role = useHelp().status?.role ?? null;
  const developer = useHelpDeveloper();
  const staff = role === 'editor' || role === 'admin';
  const admin = role === 'admin';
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
          {admin && <DeveloperBar detail={detail} developer={developer} />}
          <section className="rounded-2xl border bg-white p-5" style={{ borderColor: C.border }}>
            <div className="inline-flex">
              <TicketStub code={detail.code} size="small" testId="help-case-page-stub" notch="#FFFFFF" />
            </div>
            <p className="mt-1 text-lg font-semibold" style={{ color: C.ink }}>
              {detail.summary}
            </p>
            {detail.practice && (
              <p data-testid="help-case-practice" className="mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-semibold" style={{ background: '#FFF7E6', color: '#6B4A10' }}>
                Practice: this was a rehearsal. Nothing was really down.
              </p>
            )}
            <p className="mt-0.5 text-xs" style={{ color: C.soft }}>
              {HELP_MOMENT_LABELS[detail.moment]} · {when(detail.createdAt)}
              {detail.person ? ` · ${detail.person.name}` : detail.onBehalfOf ? ` · for ${detail.onBehalfOf}` : ''}
            </p>
            <div className="mt-4">
              <ParcelTracker stage={detail.stage} developer={developer} helper={staff && !detail.ownProblem} words={false} />
            </div>
            <div className="mt-3 flex flex-col gap-3">
              <PersonPanel detail={detail} onOpenSession={onOpenSession} onChanged={load} />
            </div>
          </section>
          {/* "For the helper" is for someone helping a person other than themselves (fix round 1) */}
          {staff && !detail.ownProblem && <JoyPanel detail={detail} onChanged={load} />}
          <section className="rounded-2xl border bg-white p-5 text-sm" style={{ borderColor: C.border }}>
            <h2 className="text-sm font-semibold">What Help noted</h2>
            <ul className="mt-2 flex flex-col gap-1">
              {detail.goal?.words && <li>Wanted to: {detail.goal.words}</li>}
              {/* Sentences, not button labels (fix round 3) */}
              {notedSentences(detail.answers).map((line, i) => (
                <li key={`${i}-${line}`} data-testid="help-case-noted">
                  {line}
                </li>
              ))}
              {detail.words && <li className="whitespace-pre-wrap">{detail.words}</li>}
              {detail.lights && <li>The lights said: {detail.lights.sentence}</li>}
              {detail.workaround && <li>Help gave a workaround.</li>}
              {detail.repairs.map((r, i) => (
                <li key={`${r.repair}-${i}`} data-testid="help-case-repair">
                  Already tried: {repairLine(r)}
                  {r.reportQuietly ? ' (it worked; told anyway)' : ''}
                </li>
              ))}
              {detail.clarify && (
                <>
                  <li>What they think happened: {detail.clarify.personThinks}</li>
                  <li>What the evidence shows: {detail.clarify.evidenceShows}</li>
                </>
              )}
              {detail.afterRecovery && <li>Help ran without its AI for this case; the write-up is finished after recovery.</li>}
              {detail.queued && (
                <li data-testid="help-case-queued">
                  It waited on the device while Halley was away: it happened at {when(detail.queued.happenedAt)} and arrived at {when(detail.queued.arrivedAt)}.
                </li>
              )}
              {detail.outage && (
                <li data-testid="help-case-outage">
                  {detail.practice ? 'Part of a rehearsal: ' : 'Part of an outage: '}Halley was down {detail.outage.to ? outageSpan(detail.outage.from, detail.outage.to) : `from ${when(detail.outage.from)}`}.
                </li>
              )}
              {detail.claimed && <li data-testid="help-case-claimed">Filed under {detail.claimed.name} (their sign-in had expired); not confirmed by them yet.</li>}
              {detail.helpFailedAt && <li data-testid="help-case-help-failed">Help itself stopped at step {detail.helpFailedAt} and fell back to its simplest layer.</li>}
              {detail.deviceStorage && <li data-testid="help-case-device-storage">{detail.deviceStorage}</li>}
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
          {/* The person sees their own replay in their words; helpers and admins the full one */}
          <ReplaySection code={detail.code} person={(!staff || detail.ownProblem) && !admin} />
          <WhatTheySaw detail={detail} />
          {staff && !detail.ownProblem && <HelpingSomeone detail={detail} />}
          {admin && <WatchLive detail={detail} />}
          {admin && <ListenCloser detail={detail} />}
          {admin && (
            <details data-testid="help-dev-fold" className="rounded-2xl border bg-white p-4" style={{ borderColor: C.border }}>
              <summary className="cursor-pointer text-sm font-semibold">For {developer}: the brief, GitHub and the stitched trace</summary>
              <div className="mt-3">
                <DeveloperPanel detail={detail} onChanged={load} />
              </div>
            </details>
          )}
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
  hard_to_find: 'took a long time to find the next step while Help showed them how',
  // Decision 28: a report taken back during its undo stays only as this quiet note
  withdrawn: 'tapped “That didn’t work”, then took it back',
};

/** Where someone got stuck, in Joy's words: "while trying to publish your changes", "the Publish button". */
function placeWords(helpId: string): string {
  if (helpId.startsWith('goal.')) {
    const g = helpId.slice(5);
    return isHelpGoalId(g) ? `while trying to ${HELP_GOALS[g].title.toLowerCase()}` : 'while working towards a goal';
  }
  if (helpId.startsWith('doc.')) return 'covered by a help page';
  return `the ${labelWords(helpId)} button`;
}

/**
 * Editors and admins: the Help board (Joy's board; for admins also the issue health board), everyone's
 * cases, the quiet notes, and filing for someone who emailed in. One admin area, not two.
 */
export function HelpAdminPage({ onBack, onOpenCase }: { onBack: () => void; onOpenCase: (id: string) => void }) {
  const cases = useLoad(() => helpApi.listCases('all'));
  const notes = useLoad(() => helpApi.notes());
  const admin = useHelp().status?.role === 'admin';
  return (
    <Shell title="Help board" onBack={onBack} wide>
      <JoyBoard onOpenCase={onOpenCase} />
      {/* Decision 33: everyone on the board sees the developer's and admins' sections, open; only admins change them */}
      <section className="mt-6 rounded-2xl border bg-white p-4" style={{ borderColor: C.border }} data-testid="help-dev-sections">
        <h2 className="text-sm font-semibold">For the developer and admins: GitHub, the outbox, disk and retention</h2>
        <div className="mt-4">
          <IssueHealthBoard canChange={admin} />
        </div>
      </section>
      <div className="mt-6 grid gap-6 lg:grid-cols-[2fr_1fr]">
        <section>
          <h2 className="mb-3 text-sm font-semibold">Everyone's cases</h2>
          {cases.error && <p role="alert" className="text-sm text-red-700">{cases.error}</p>}
          {cases.data && cases.data.length === 0 && <p className="text-sm" style={{ color: C.soft }}>No cases yet.</p>}
          <ul className="flex flex-col gap-3" data-testid="help-admin-list">
            {cases.data?.map((c) => <CaseRow key={c.id} c={c} showPerson onOpen={() => onOpenCase(c.id)} />)}
          </ul>
        </section>
        <aside className="flex flex-col gap-6">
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
                  {n.helpId ? ` (${placeWords(n.helpId)})` : ''}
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

/** Admin screen: Help's own daily AI allowance and how messages name the developer (decision 1). */
export function AdminHelpPanel({ onOpenCases }: { onOpenCases: () => void }) {
  const [settings, setSettings] = useState<HelpSettings | null>(null);
  const [cap, setCap] = useState('');
  const [name, setName] = useState('');
  const [repo, setRepo] = useState('');
  const [contacts, setContacts] = useState<HelpContact[]>([]);
  const [recorder, setRecorder] = useState(true);
  const [practiceClose, setPracticeClose] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [saved, setSaved] = useState(0);
  useEffect(() => {
    helpApi
      .settings()
      .then((s) => {
        setSettings(s);
        setCap(String(s.helpDailyCapUsd));
        setName(s.developerName ?? '');
        setRepo(s.repo ?? '');
        setContacts(s.contacts);
        setRecorder(s.recorder);
        setPracticeClose(s.practiceCloseIssues);
      })
      .catch((err) => setNotice(plainHelpError(err)));
  }, []);
  const save = async () => {
    try {
      const s = await helpApi.saveSettings({
        helpDailyCapUsd: Math.max(0, Number(cap) || 0),
        developerName: name.trim() || null,
        repo: repo.trim() || null,
        recorder,
        practiceCloseIssues: practiceClose,
        contacts: contacts.filter((c) => c.name.trim()).map((c) => ({ name: c.name.trim(), how: c.how.trim(), email: c.email, phone: (c.phone ?? '').trim(), hours: (c.hours ?? '').trim() })),
      });
      setContacts(s.contacts);
      setSettings(s);
      setSaved((n) => n + 1);
      // The help bundle keeps the new contacts for broken days
      void refreshConfig();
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
          Open the Help board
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
          <label className="text-xs font-medium text-stone-700">
            Help issues go to (GitHub repository; empty for {settings.repoInUse})
            <input value={repo} placeholder={settings.repoInUse} onChange={(e) => setRepo(e.target.value)} className="mt-1 block min-h-10 w-full rounded-xl border border-stone-300 px-3 text-sm" />
          </label>
          {/* Help's settings in one place (fix round 1 leftover): the model is picked with the other models; a link takes you there */}
          <p className="text-xs font-medium text-stone-700 sm:col-span-2" data-testid="admin-help-model-link">
            Help's AI model: <span className="font-mono">{settings.modelInUse}</span>.{' '}
            <button
              type="button"
              className="underline underline-offset-2"
              onClick={() => {
                const el = document.getElementById('admin-help-model');
                el?.scrollIntoView?.({ block: 'center' });
                el?.focus();
              }}
            >
              Change Help's model
            </button>{' '}
            · Retention and disk are on the Help board.
          </p>
          <label className="flex items-start gap-2 text-xs font-medium text-stone-700 sm:col-span-2" data-testid="admin-help-recorder">
            <input type="checkbox" checked={recorder && !settings.recorderServerOff} disabled={settings.recorderServerOff} onChange={(e) => setRecorder(e.target.checked)} className="mt-0.5 h-4 w-4" />
            <span>
              Keep Help's notes on people's devices (the last few minutes of what they did in Halley, so Help knows what happened)
              {settings.recorderServerOff && <span className="block text-stone-500">Switched off on the server, so it stays off here.</span>}
              {!recorder && !settings.recorderServerOff && <span className="block text-stone-500">Off: Help tells people an admin switched its notes off.</span>}
            </span>
          </label>
          <label className="flex items-start gap-2 text-xs font-medium text-stone-700 sm:col-span-2" data-testid="admin-help-practice-close">
            <input type="checkbox" checked={practiceClose} onChange={(e) => setPracticeClose(e.target.checked)} className="mt-0.5 h-4 w-4" />
            <span>
              Close rehearsal issues on GitHub when the practice ends
              <span className="block text-stone-500">On: each closes itself with a note that it was practice. Off: they stay open for the developer to look at.</span>
            </span>
          </label>
        </div>
      )}
      {settings && <ContactsEditor contacts={contacts} onChange={setContacts} />}
      <div className="mt-3 flex items-center gap-3">
        <button type="button" onClick={() => void save()} disabled={!settings} className="min-h-[38px] rounded-xl border border-stone-300 px-4 text-sm font-semibold text-stone-800 hover:bg-stone-50 disabled:opacity-50">
          Save Help settings
        </button>
        {notice && <span className="text-xs text-stone-600">{notice}</span>}
      </div>
      {settings && <OfficeCard refreshKey={saved} />}
      {settings && <PracticeSwitch />}
    </section>
  );
}

/** The same goal card and card the person saw (Joy opens the case and sees what Ruth saw). */
function WhatTheySaw({ detail }: { detail: HelpCaseDetail }) {
  if (!detail.goalState && !detail.lastCard) return null;
  return (
    <section data-testid="help-case-saw" className="rounded-2xl border p-5" style={{ borderColor: C.border, background: '#F3F8F5' }}>
      <h2 className="text-sm font-semibold">{detail.ownProblem ? 'What you saw in Help' : 'What they saw in Help'}</h2>
      {detail.goalState && (
        <p data-testid="help-goal-card" className="mt-2 flex items-center gap-2 rounded-2xl border bg-white px-3 py-2 text-sm font-semibold" style={{ borderColor: C.border, color: C.accent }}>
          {detail.goalState.achievedAt && <Check className="h-4 w-4" />}
          {goalCardLine(detail.goalState)}
          {detail.goalState.paused ? ' · saved for later' : ''}
          {detail.goalState.confidence === 'guessed' ? ' · guessed' : ''}
        </p>
      )}
      {detail.lastCard && (
        <div data-testid="help-case-last-card" className="mt-3 rounded-2xl border bg-white p-3" style={{ borderColor: C.border }}>
          <p className="text-base font-semibold" style={{ color: C.ink }}>
            {detail.lastCard.line}
          </p>
          <ul className="mt-2 flex flex-wrap gap-2 text-sm">
            {detail.lastCard.answers.map((a) => (
              <li key={a} className="rounded-xl border px-2.5 py-1" style={{ borderColor: C.border }}>
                {a}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/**
 * Helping someone mode: with the person on the phone, what to say one line at a time, ticking off
 * as their device shows them doing it.
 */
function HelpingSomeone({ detail }: { detail: HelpCaseDetail }) {
  const [on, setOn] = useState(false);
  const [steps, setSteps] = useState<HelpCaseSteps | null>(null);
  useEffect(() => {
    if (!on) return;
    let stop = false;
    const load = () =>
      helpApi
        .steps(detail.code)
        .then((s) => !stop && setSteps(s))
        .catch((err) => console.warn('[halley] help: the steps could not be read', err));
    load();
    const t = setInterval(load, 3_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [on, detail.code]);
  const next = steps?.steps.find((s) => !s.done) ?? null;
  // No goal yet (someone rang because they don't know what to do): start from the same picture
  // choices Help shows them, then walk the chosen goal line by line (fix round 1)
  const pick = async (goalId: HelpGoalId) => {
    const g = HELP_GOALS[goalId];
    try {
      await helpApi.setGoal(detail.code, { goalId, words: g.title.toLowerCase(), confidence: 'confirmed', step: 0, steps: g.steps.length, since: Date.now() - 2 * 60_000, achievedAt: null, paused: false, sessionId: detail.sessionId });
      setSteps(await helpApi.steps(detail.code));
    } catch (err) {
      console.warn('[halley] help: the goal could not be set for them', err);
    }
  };
  return (
    <section data-testid="help-helping" className="rounded-2xl border bg-white p-5" style={{ borderColor: C.border }}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Help them now</h2>
        <button type="button" data-testid="help-helping-toggle" onClick={() => setOn((v) => !v)} className="min-h-10 rounded-2xl px-4 text-sm font-semibold text-white" style={{ background: C.accent }}>
          {on ? 'Stop' : 'Help them now'}
        </button>
      </div>
      {on && steps && !steps.goal && (
        <div data-testid="help-helping-pick">
          <p className="mt-3 text-lg font-semibold" style={{ color: C.ink }}>
            Ask them which of these they were trying to do:
          </p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {HELP_GOAL_IDS.map((g) => (
              <button key={g} type="button" data-testid={`help-helping-goal-${g}`} onClick={() => void pick(g)} className="min-h-11 rounded-xl border px-3 text-left text-sm font-medium" style={{ borderColor: C.border }}>
                {HELP_GOALS[g].title}
              </button>
            ))}
          </div>
        </div>
      )}
      {on && steps && steps.goal && (
        <>
          <p data-testid="help-helping-say" className="mt-3 text-lg font-semibold" style={{ color: C.ink }}>
            {next ? next.say : 'Done. Thank them for sticking with it.'}
          </p>
          <ol className="mt-2 flex flex-col gap-1 text-sm">
            {steps.steps.map((s) => (
              <li key={s.id} data-done={s.done ? 'true' : 'false'} style={{ color: s.done ? C.accent : C.soft }}>
                {s.done ? '✓ ' : '○ '}
                {s.say}
              </li>
            ))}
          </ol>
          <p className="mt-2 text-xs" style={{ color: C.soft }}>
            {steps.lastHeardAt ? `Their device last sent its steps at ${when(steps.lastHeardAt)}.` : "Their device hasn't sent any steps yet; it does while they have Help's case open."}
          </p>
        </>
      )}
    </section>
  );
}

/** Admins: the case's request ids arriving live while "Try it while I watch" runs. */
function WatchLive({ detail }: { detail: HelpCaseDetail }) {
  const [live, setLive] = useState<HelpLiveLines | null>(null);
  useEffect(() => {
    if (!detail.watch?.prefix) return;
    let stop = false;
    const load = () =>
      helpApi
        .live(detail.code)
        .then((l) => !stop && setLive(l))
        .catch((err) => console.warn('[halley] help: the live view could not be read', err));
    load();
    const t = setInterval(load, 2_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [detail.code, detail.watch?.prefix]);
  if (!detail.watch) return null;
  return (
    <section data-testid="help-watch-live" className="rounded-2xl border bg-white p-5 text-sm" style={{ borderColor: C.border }}>
      <h2 className="text-sm font-semibold">Try it while I watch</h2>
      <p className="mt-1" style={{ color: C.soft }}>
        {detail.watch.state === 'later' ? 'Saved for later; offered again at their next visit.' : live?.watching ? 'Watching now: their requests are logged in detail for 2 minutes.' : 'Watched.'}
      </p>
      {live && live.lines.length > 0 && (
        <ul className="mt-2 max-h-72 overflow-y-auto font-mono text-xs">
          {live.lines.map((l, i) => (
            <li key={`${l.ts}-${i}`}>
              {l.ts.slice(11, 23)} {l.level} {l.code ?? ''} {l.requestId} {l.msg}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Admins: listen closer to this person or this draft for a day, without them doing anything. */
function ListenCloser({ detail }: { detail: HelpCaseDetail }) {
  const [list, setList] = useState<HelpListen[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    helpApi.listens().then(setList).catch((err) => setError(plainHelpError(err)));
  }, []);
  const targets: Array<{ kind: 'person' | 'draft'; target: string; label: string }> = [
    ...(detail.person ? [{ kind: 'person' as const, target: detail.person.email, label: `${detail.person.name}` }] : []),
    ...(detail.sessionId ? [{ kind: 'draft' as const, target: detail.sessionId, label: 'this draft' }] : []),
  ];
  if (targets.length === 0) return null;
  const on = (k: string, t: string) => list?.find((l) => l.kind === k && l.target.toLowerCase() === t.toLowerCase()) ?? null;
  const toggle = async (k: 'person' | 'draft', t: string) => {
    try {
      setList(on(k, t) ? await helpApi.stopListening(k, t) : await helpApi.listen(k, t, 24));
    } catch (err) {
      setError(plainHelpError(err));
    }
  };
  return (
    <section data-testid="help-listen" className="rounded-2xl border bg-white p-5 text-sm" style={{ borderColor: C.border }}>
      <h2 className="text-sm font-semibold">Listen closer</h2>
      <p className="mt-1 text-xs" style={{ color: C.soft }}>
        For a day, their device keeps more detailed notes and Halley logs their requests in detail. They don't need to do anything.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {targets.map((x) => {
          const l = on(x.kind, x.target);
          return (
            <button key={x.kind} type="button" onClick={() => void toggle(x.kind, x.target)} className="min-h-10 rounded-2xl border px-3 text-sm font-medium" style={{ borderColor: C.border }}>
              {l ? `Stop listening to ${x.label} (until ${when(l.until)})` : `Listen closer to ${x.label} for a day`}
            </button>
          );
        })}
      </div>
      {targets.map((x) => on(x.kind, x.target)).some(Boolean) && (
        <p data-testid="help-listen-state" className="mt-2 text-xs font-semibold" style={{ color: C.accent }}>
          On: {targets.filter((x) => on(x.kind, x.target)).map((x) => `${x.label} until ${when(on(x.kind, x.target)!.until)}`).join('; ')}. The detailed lines arrive on the stitched trace as debug lines.
        </p>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
    </section>
  );
}

/** Admins: who "Ask … now" hands a case to (decision 8: names and how to reach them). */
function ContactsEditor({ contacts, onChange }: { contacts: HelpContact[]; onChange: (c: HelpContact[]) => void }) {
  const set = (i: number, patch: Partial<HelpContact>) => onChange(contacts.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <div className="mt-4" data-testid="help-contacts">
      <p className="text-xs font-medium text-stone-700">People to ask (the first is shown as “Ask … now”; with none, Help says “Ask a person” and the case waits on the Help board)</p>
      <p className="mt-1 text-xs text-stone-500">When Halley is down, the help page and the office card show these people, with Text and Call for the first one.</p>
      {contacts.map((c, i) => (
        <div key={i} className="mt-2 grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
          <input aria-label="Name" placeholder="Name" value={c.name} maxLength={40} onChange={(e) => set(i, { name: e.target.value })} className="min-h-10 rounded-xl border border-stone-300 px-3 text-sm" />
          <input aria-label="How to reach them" placeholder="How to reach them" value={c.how} maxLength={200} onChange={(e) => set(i, { how: e.target.value })} className="min-h-10 rounded-xl border border-stone-300 px-3 text-sm" />
          <button type="button" onClick={() => onChange(contacts.filter((_, j) => j !== i))} className="min-h-10 rounded-xl px-3 text-xs text-stone-600 underline">
            Remove
          </button>
          <input aria-label="Phone number (for Text and Call)" placeholder="Phone number (for Text and Call)" value={c.phone ?? ''} maxLength={30} inputMode="tel" onChange={(e) => set(i, { phone: e.target.value.replace(/[^0-9+()\s.-]/g, '') })} className="min-h-10 rounded-xl border border-stone-300 px-3 text-sm" />
          <input aria-label="When they can be reached" placeholder="When they can be reached (Mon to Fri, 9 to 1)" value={c.hours ?? ''} maxLength={80} onChange={(e) => set(i, { hours: e.target.value })} className="min-h-10 rounded-xl border border-stone-300 px-3 text-sm sm:col-span-2" />
        </div>
      ))}
      {contacts.length < 5 && (
        <button type="button" onClick={() => onChange([...contacts, { name: '', how: '', email: null, phone: '', hours: '' }])} className="mt-2 text-xs font-semibold text-stone-700 underline">
          Add a person
        </button>
      )}
    </div>
  );
}
