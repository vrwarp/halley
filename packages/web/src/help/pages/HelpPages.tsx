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
  type HelpCase,
  type HelpCaseDetail,
  type HelpMe,
  type HelpCaseSteps,
  type HelpContact,
  type HelpGoalId,
  type HelpLiveLines,
  type HelpSettings,
  type HelpStage,
  personStage,
  type HelpStuckNote,
} from '@halley/shared';
import { ArrowLeft, Check } from 'lucide-react';
import { Children, useCallback, useEffect, useState, type ReactNode } from 'react';
import { helpApi, plainHelpError } from '../api.js';
import { notedSentences, officeTimeNoted, repairNoted } from './noted.js';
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
export function ParcelTracker({ stage, line = null, ending = null, changed = null, developer = 'the developer', helper = false, words = true }: { stage: HelpStage; line?: string | null; ending?: string | null; changed?: string | null; developer?: string; helper?: boolean; words?: boolean }) {
  const at = HELP_STAGES.indexOf(stage);
  return (
    <div data-testid="help-tracker-wrap">
      {/* A helper sees a case's own ending in place of the dots, as the person does (fix round 8) */}
      {(!helper || ending) && words && (
        <p data-testid="help-tracker-words" className="mb-1.5 text-sm font-semibold" style={{ color: C.ink }}>
          {/* The server works the line out once, endings included (fix round 6) */}
          {line ?? ending ?? helpStageLine(stage, developer)}
        </p>
      )}
      {/* Decision 91: Sam's one sentence of what changed, under the ending (nothing when he wrote none) */}
      {!helper && words && changed && (
        <p data-testid="help-tracker-changed" className="mb-1.5 text-sm" style={{ color: C.ink }}>
          {changed}
        </p>
      )}
      {/* The dots run to "Changed": a case with its own ending (answering again, an outage, practice) never went that way */}
      {!ending && (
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
      )}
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
        {c.outcome && c.outcome !== 'answering_again' && (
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
          {showPerson && (c.brain === 'scripted' || c.brain === 'mixed') ? ' · Help ran without its AI' : ''}
        </p>
        <div className="mt-3">
          <ParcelTracker stage={showPerson ? c.stage : personStage(c.moment, c.stage)} line={showPerson ? null : c.line} ending={c.ending} changed={c.changed} developer={developer} helper={showPerson} />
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

/**
 * The conversation under the case's headline: Halley's own message that says the ending again
 * ("Halley is working again…") is said once, at the top (fix round 10). Only an ending is left out,
 * never a message that merely starts like a progress step (fix round 11).
 */
export function conversation<M extends { authorKind: string; body: string }>(thread: readonly M[], ending: string | null | undefined): M[] {
  return thread.filter((m) => !(ending && m.authorKind === 'system' && m.body.startsWith(ending)));
}

/** The case's ending, when it has one: its own (43, 81, a rehearsal) or decision 72's once told. */
export function endingLine(detail: Pick<HelpCaseDetail, 'ending' | 'stage' | 'line'>): string | null {
  return detail.ending ?? (detail.stage === 'told' ? detail.line : null);
}

export function HelpCasePage({ caseId, onBack, onOpenSession }: { caseId: string; onBack: () => void; onOpenSession: (id: string) => void }) {
  const role = useHelp().status?.role ?? null;
  const developer = useHelpDeveloper();
  const staff = role === 'editor' || role === 'admin';
  const admin = role === 'admin';
  const [detail, setDetail] = useState<HelpCaseDetail | null>(null);
  // The helpers see the counts and Help's own workings; the person sees their case in their words
  const helperView = staff && !(detail?.ownProblem ?? true);
  // The office logged it, or an email made it: no device of theirs was there (fix round 9: one condition)
  const noDevice = Boolean(detail && (detail.source === 'office_log' || detail.source === 'email' || detail.onBehalfOf));
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = detail ? conversation(detail.thread, endingLine(detail)) : [];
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
                Practice: this was a rehearsal.
              </p>
            )}
            <p className="mt-0.5 text-xs" style={{ color: C.soft }}>
              {HELP_MOMENT_LABELS[detail.moment]} · {when(detail.createdAt)}
              {detail.person ? ` · ${detail.person.name}` : detail.onBehalfOf ? ` · for ${detail.onBehalfOf}` : ''}
            </p>
            <div className="mt-4">
              <ParcelTracker stage={staff && !detail.ownProblem ? detail.stage : personStage(detail.moment, detail.stage)} ending={detail.ending} developer={developer} helper={staff && !detail.ownProblem} words={false} />
            </div>
            <div className="mt-3 flex flex-col gap-3">
              <PersonPanel detail={detail} onOpenSession={onOpenSession} onChanged={load} />
            </div>
          </section>
          {/* "For the helper" is for someone helping a person other than themselves (fix round 1) */}
          {staff && !detail.ownProblem && <JoyPanel detail={detail} onChanged={load} />}
          {/* Not drawn when it has nothing to say (fix round 8: Margaret's case showed the heading alone) */}
          {(() => {
            const noted = (
              <>
                {/* The goal once: not again when the form's own words already say it (fix round 6) */}
                {detail.goal?.words && !detail.words?.includes(detail.goal.words) && <li>Wanted to: {detail.goal.words}</li>}
                {/* Sentences, not button labels (fix round 3) */}
                {notedSentences(detail.answers, { stuck: detail.moment === 'stuck' }).map((line, i) => (
                  <li key={`${i}-${line}`} data-testid="help-case-noted">
                    {line}
                  </li>
                ))}
                {/* The office's words are in What was sent already (fix round 7: said once) */}
                {detail.words && detail.source !== 'office_log' && <li className="whitespace-pre-wrap">{detail.words}</li>}
                {/* Not "Publishing didn't go through." again under the headline that says it (fix round 9) */}
                {detail.lights && <li>The lights said: {detail.lights.sentence.replace(/^[^.]*didn't go through\. (?=\S)/, '')}</li>}
                {detail.repairs.map((r, i) => (
                  <li key={`${r.repair}-${i}`} data-testid="help-case-repair">
                    {repairNoted(r, developer)}
                  </li>
                ))}
                {detail.clarify && (
                  <>
                    <li>What they think happened: {detail.clarify.personThinks}</li>
                    <li>What the evidence shows: {detail.clarify.evidenceShows}</li>
                  </>
                )}
                {/* Counts and Help's own workings are for the helpers, not the person's page (fix round 4) */}
                {helperView && (detail.brain === 'scripted' || detail.brain === 'mixed') && <li>Help ran without its AI for this case.</li>}
                {/* The office log's time is the office's estimate: it never waited on the person's device (fix round 5) */}
                {detail.queued && detail.source !== 'office_log' && Date.parse(detail.queued.arrivedAt) - Date.parse(detail.queued.happenedAt) > 60_000 && (
                  <li data-testid="help-case-queued">
                    It waited on the device while Halley was away: it happened at {when(detail.queued.happenedAt)} and arrived at {when(detail.queued.arrivedAt)}.
                  </li>
                )}
                {officeTimeNoted(detail, when) && <li data-testid="help-case-office-time">{officeTimeNoted(detail, when)}</li>}
                {/* Not again under the tracker line that already says the outage's ending (fix round 7) */}
                {detail.outage && !detail.ending && (
                  <li data-testid="help-case-outage">
                    {detail.practice ? 'Part of a rehearsal: ' : 'Part of an outage: '}Halley was down {detail.outage.to ? outageSpan(detail.outage.from, detail.outage.to) : `from ${when(detail.outage.from)}`}.
                  </li>
                )}
                {detail.helpFailedAt && <li data-testid="help-case-help-failed">Help itself stopped at step {detail.helpFailedAt} and fell back to its simplest layer.</li>}
                {detail.deviceStorage && <li data-testid="help-case-device-storage">{detail.deviceStorage}</li>}
                {helperView && !noDevice && (
                  <li>
                    What this device noticed: {detail.device.events} {detail.device.events === 1 ? 'note' : 'notes'}
                    {detail.server ? `; Halley's server added ${detail.server.lines} log ${detail.server.lines === 1 ? 'line' : 'lines'}` : ''}.
                  </li>
                )}
              </>
            );
            const items = Children.toArray(noted.props.children).filter(Boolean);
            if (items.length === 0 && !detail.sessionId) return null;
            return (
          <section className="rounded-2xl border bg-white p-5 text-sm" style={{ borderColor: C.border }}>
            <h2 className="text-sm font-semibold">What Help noted</h2>
            {items.length > 0 && <ul className="mt-2 flex flex-col gap-1">{items}</ul>}
            {detail.sessionId && (
              <button type="button" className="mt-3 underline underline-offset-4" onClick={() => onOpenSession(detail.sessionId!)}>
                Open the draft
              </button>
            )}
          </section>
            );
          })()}
          {/* The person sees their own replay in their words; helpers and admins the full one */}
          {/* A case the office logged or an email made has no device, so no steps to replay (fix round 7);
              a replay with nothing to draw isn't shown either (ReplaySection) */}
          {!noDevice && <ReplaySection code={detail.code} person={(!staff || detail.ownProblem) && !admin} />}
          {/* What Help showed them, for the helpers: on the person's own case its old buttons read as live (fix round 8) */}
          {helperView && <WhatTheySaw detail={detail} />}
          {staff && !detail.ownProblem && <HelpingSomeone detail={detail} />}
          {admin && <WatchLive detail={detail} />}
          {admin && (
            <details data-testid="help-dev-fold" className="rounded-2xl border bg-white p-4" style={{ borderColor: C.border }}>
              <summary className="cursor-pointer text-sm font-semibold">For {developer}: the brief, GitHub and the stitched trace</summary>
              <div className="mt-3">
                <DeveloperPanel detail={detail} onChanged={load} />
              </div>
            </details>
          )}
          {/* A helper writes in "For the helper": with nothing to show, no empty card on their view (fix round 12) */}
          {(!helperView || shown.length > 0) && (
          <section className="rounded-2xl border bg-white p-5" style={{ borderColor: C.border }}>
            <h2 className="text-sm font-semibold">Conversation</h2>
            {/* Not "No messages yet." when the only message was the ending said at the top (fix round 11) */}
            {detail.thread.length === 0 && <p className="mt-2 text-sm" style={{ color: C.soft }}>No messages yet.</p>}
            <ul className="mt-2 flex flex-col gap-2">
              {shown.map((m) => (
                <li key={m.id} className="rounded-xl p-3 text-sm" style={{ background: C.accentSoft }}>
                  <p className="text-xs font-semibold">{m.person?.name ?? 'Halley'} · {when(m.createdAt)}</p>
                  <p className="mt-1 whitespace-pre-wrap">{m.body}</p>
                </li>
              ))}
            </ul>
            {/* One message box per case (fix round 4): a helper writes in "For the helper"; this one is the person's */}
            {!helperView && (
              <>
                <label htmlFor="help-message" className="mt-3 block text-sm font-medium">
                  Add a message
                </label>
                <textarea id="help-message" value={message} onChange={(e) => setMessage(e.target.value)} rows={3} className="mt-1 w-full rounded-xl border p-3 text-sm" style={{ borderColor: C.border }} />
                <button type="button" disabled={busy || !message.trim()} onClick={() => void send()} className="mt-2 min-h-11 rounded-2xl px-4 text-sm font-semibold text-white disabled:opacity-50" style={{ background: C.accent }}>
                  Send message
                </button>
              </>
            )}
          </section>
          )}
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
        <h2 className="text-sm font-semibold">For the developer and admins: GitHub, the outbox and Help's disk</h2>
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
  const [practiceClose, setPracticeClose] = useState(true);
  const [diskCap, setDiskCap] = useState('');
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
        setPracticeClose(s.practiceCloseIssues);
        setDiskCap(String(s.helpCapMb));
      })
      .catch((err) => setNotice(plainHelpError(err)));
  }, []);
  const save = async () => {
    try {
      const s = await helpApi.saveSettings({
        helpDailyCapUsd: Math.max(0, Number(cap) || 0),
        developerName: name.trim() || null,
        repo: repo.trim() || null,
        practiceCloseIssues: practiceClose,
        // Decision 64: the one disk cap, saved with the other settings
        ...(Number(diskCap) >= 100 ? { helpCapMb: Math.round(Number(diskCap)) } : {}),
        contacts: contacts.filter((c) => c.name.trim()).map((c) => ({ name: c.name.trim(), how: c.how.trim(), email: (c.email ?? '').trim() || null })),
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
            </button>
          </p>
          <label className="text-xs font-medium text-stone-700" data-testid="admin-help-disk-cap">
            Help's disk cap (MB; the oldest goes first)
            <input type="number" min={100} step={100} value={diskCap} onChange={(e) => setDiskCap(e.target.value)} className="mt-1 block min-h-10 w-full rounded-xl border border-stone-300 px-3 text-sm" />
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
          {/* Its choices as plain words: a copy, not buttons that look live (fix round 12) */}
          <p data-testid="help-case-last-card-answers" className="mt-1 text-sm" style={{ color: C.soft }}>
            Choices: {detail.lastCard.answers.join(' · ')}
          </p>
        </div>
      )}
    </section>
  );
}

/**
 * Helping someone mode: with the person on the phone, what to say one line at a time, ticked from
 * the steps their device already sent (decision 60: no live stream of them).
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
        {/* Said once: the button is its own heading (fix round 5) */}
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
            {/* Decision 60: no live stream of their steps; ticks are only from what their device already sent */}
            {steps.lastHeardAt ? `Ticked from what their device sent, last at ${when(steps.lastHeardAt)}. Ask them to say when each step is done.` : 'Ask them to say when each step is done.'}
          </p>
        </>
      )}
    </section>
  );
}

/** One of Halley Help's own lines (its requests and notes), not the person's. */
const helpOwnLine = (l: { code: string | null; msg: string }) => /\/api\/help\//.test(l.msg) || /^HELP_/.test(l.code ?? '');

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
        {detail.watch.state === 'later' ? 'Saved for later; offered again at their next visit.' : live?.watching ? 'Watching now: their requests are logged in detail for 2 minutes.' : detail.watch.result === 'went_through' ? 'Watched: it went through.' : detail.watch.result === 'failed' ? 'Watched: it failed again.' : 'Watched.'}
      </p>
      {live && live.lines.length > 0 && (
        <ul className="mt-2 max-h-72 overflow-y-auto font-mono text-xs">
          {live.lines.filter((l) => !helpOwnLine(l)).map((l, i) => (
            <li key={`${l.ts}-${i}`}>
              {l.ts.slice(11, 23)} {l.level} {l.code ?? ''} {l.requestId} {l.msg}
            </li>
          ))}
          {/* Help's own requests folded into one count, as on the issue (decision 53; fix round 9) */}
          {live.lines.some(helpOwnLine) && <li style={{ color: C.soft }}>+{live.lines.filter(helpOwnLine).length} Help lines</li>}
        </ul>
      )}
    </section>
  );
}

/** Admins: who "Ask … now" hands a case to (decision 8: names and how to reach them). */
function ContactsEditor({ contacts, onChange }: { contacts: HelpContact[]; onChange: (c: HelpContact[]) => void }) {
  const set = (i: number, patch: Partial<HelpContact>) => onChange(contacts.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <div className="mt-4" data-testid="help-contacts">
      <p className="text-xs font-medium text-stone-700">People to ask (the first is shown as “Ask … now”; with none, Help says “Ask a person” and the case waits on the Help board)</p>
      <p className="mt-1 text-xs text-stone-500">When Halley is down, the help page and the office card show these people and their email, in this order, with Email for the first one.</p>
      {contacts.map((c, i) => (
        <div key={i} className="mt-2 grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
          <input aria-label="Name" placeholder="Name" value={c.name} maxLength={40} onChange={(e) => set(i, { name: e.target.value })} className="min-h-10 rounded-xl border border-stone-300 px-3 text-sm" />
          <input aria-label="Who they are" placeholder="Who they are (Church office)" value={c.how} maxLength={200} onChange={(e) => set(i, { how: e.target.value })} className="min-h-10 rounded-xl border border-stone-300 px-3 text-sm" />
          <button type="button" onClick={() => onChange(contacts.filter((_, j) => j !== i))} className="min-h-10 rounded-xl px-3 text-xs text-stone-600 underline">
            Remove
          </button>
          <input aria-label="Email" placeholder="Email" type="email" value={c.email ?? ''} maxLength={200} onChange={(e) => set(i, { email: e.target.value || null })} className="min-h-10 rounded-xl border border-stone-300 px-3 text-sm sm:col-span-2" />
        </div>
      ))}
      {contacts.length < 5 && (
        <button type="button" onClick={() => onChange([...contacts, { name: '', how: '', email: null }])} className="mt-2 text-xs font-semibold text-stone-700 underline">
          Add a person
        </button>
      )}
    </div>
  );
}
