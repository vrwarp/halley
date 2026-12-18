/**
 * My help (replacing My reports): each case with its reference code and one line saying where it is
 * (sent to the developer, or how it ended). A case's page shows what happened, what Help noted, the
 * evidence and the replay. Editors and admins also have the Help board; admins set Help's own AI
 * allowance and how the developer is named.
 */
import { HELP_GOALS, HELP_GOAL_IDS, HELP_MOMENT_LABELS, goalCardLine, type HelpCase, type HelpCaseDetail, type HelpCaseSteps, type HelpGoalId, type HelpLiveLines, type HelpSettings } from '@halley/shared';
import { ArrowLeft, Check } from 'lucide-react';
import { Children, useCallback, useEffect, useState, type ReactNode } from 'react';
import { helpApi, plainHelpError } from '../api.js';
import { notedSentences, repairNoted } from './noted.js';
import { useHelp } from '../HelpProvider.js';
import { DeveloperPanel, PersonPanel } from './FeedbackPanels.js';
import { ReplaySection } from '../replay/ReplayView.js';
import { TicketStub } from '../TicketStub.js';
import { HelpBoard, issueWords } from './HelpBoard.js';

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

function when(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function CaseRow({ c, onOpen }: { c: HelpCase; onOpen: () => void }) {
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
        <p className="mt-0.5 text-xs" style={{ color: C.soft }}>
          {HELP_MOMENT_LABELS[c.moment]} · {when(c.createdAt)}
        </p>
        <p data-testid="help-case-line" className="mt-2 text-sm font-semibold" style={{ color: C.ink }}>
          {c.line}
        </p>
      </button>
    </li>
  );
}

export function MyHelpPage({ onBack, onOpenCase }: { onBack: () => void; onOpenCase: (id: string) => void }) {
  const help = useHelp();
  const { data, error } = useLoad(() => helpApi.listCases());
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
  const role = useHelp().status?.role ?? null;
  const developer = useHelpDeveloper();
  const staff = role === 'editor' || role === 'admin';
  const admin = role === 'admin';
  const [detail, setDetail] = useState<HelpCaseDetail | null>(null);
  // The helpers see the counts and Help's own workings; the person sees their case in their words
  const helperView = staff && !(detail?.ownProblem ?? true);
  // Filed for them, or an email made it: no device of theirs was there (fix round 9: one condition)
  const noDevice = Boolean(detail && (detail.source === 'email' || detail.onBehalfOf));
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    helpApi
      .getCase(caseId)
      .then(setDetail)
      .catch((err) => setError(plainHelpError(err)));
  }, [caseId]);
  useEffect(load, [load]);
  return (
    <Shell title={detail ? detail.code : 'Help'} onBack={onBack}>
      {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
      {detail && (
        <div className="flex flex-col gap-4" data-testid="help-case-page">
          <section className="rounded-2xl border bg-white p-5" style={{ borderColor: C.border }}>
            <div className="inline-flex">
              <TicketStub code={detail.code} size="small" testId="help-case-page-stub" notch="#FFFFFF" />
            </div>
            <p className="mt-1 text-lg font-semibold" style={{ color: C.ink }}>
              {detail.summary}
            </p>
            <p className="mt-0.5 text-xs" style={{ color: C.soft }}>
              {HELP_MOMENT_LABELS[detail.moment]} · {when(detail.createdAt)}
              {detail.person ? ` · ${detail.person.name}` : detail.onBehalfOf ? ` · for ${detail.onBehalfOf}` : ''}
            </p>
            <p data-testid="help-case-line" className="mt-4 text-base font-medium" style={{ color: C.ink }}>
              {detail.line}
            </p>
            {/* The GitHub issue, for the people who help */}
            {staff && detail.issue && (
              <p data-testid="help-case-issue" className="mt-1 text-sm" style={{ color: C.soft }}>
                GitHub:{' '}
                {detail.issue.number && detail.issue.url ? (
                  <a className="font-semibold underline" href={detail.issue.url} target="_blank" rel="noreferrer">
                    {issueWords(detail.issue)}
                  </a>
                ) : (
                  issueWords(detail.issue)
                )}
                {admin && detail.issue.state === 'open' ? '. Close the issue on GitHub to close this case.' : ''}
              </p>
            )}
          </section>
          <PersonPanel detail={detail} />
          {/* Not drawn when it has nothing to say (fix round 8: Margaret's case showed the heading alone) */}
          {(() => {
            const noted = (
              <>
                {/* The goal once: not again when the form's own words already say it (fix round 6) */}
                {detail.goal?.words && !detail.words?.includes(detail.goal.words) && <li>Wanted to: {detail.goal.words}</li>}
                {/* Sentences, not button labels (fix round 3) */}
                {notedSentences(detail.answers).map((line, i) => (
                  <li key={`${i}-${line}`} data-testid="help-case-noted">
                    {line}
                  </li>
                ))}
                {detail.words && <li className="whitespace-pre-wrap">{detail.words}</li>}
                {/* Not "Publishing didn't go through." again under the headline that says it (fix round 9) */}
                {detail.lights && <li>Status check: {detail.lights.sentence.replace(/^[^.]*didn't go through\. (?=\S)/, '')}</li>}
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
          {/* A case filed for them or made from an email has no device, so no steps to replay (fix round 7);
              a replay with nothing to draw isn't shown either (ReplaySection) */}
          {!noDevice && <ReplaySection code={detail.code} person={(!staff || detail.ownProblem) && !admin} />}
          {/* What Help showed them, for the helpers: on the person's own case its old buttons read as live (fix round 8) */}
          {helperView && <WhatTheySaw detail={detail} />}
          {staff && !detail.ownProblem && <HelpingSomeone detail={detail} />}
          {admin && <WatchLive detail={detail} />}
          {admin && (
            <details data-testid="help-dev-fold" className="rounded-2xl border bg-white p-4" style={{ borderColor: C.border }}>
              <summary className="cursor-pointer text-sm font-semibold">For {developer}: the brief and the stitched trace</summary>
              <div className="mt-3">
                <DeveloperPanel detail={detail} />
              </div>
            </details>
          )}
        </div>
      )}
    </Shell>
  );
}

/** Editors and admins: the Help board. */
export function HelpAdminPage({ onBack, onOpenCase }: { onBack: () => void; onOpenCase: (id: string) => void }) {
  return (
    <Shell title="Help board" onBack={onBack} wide>
      <HelpBoard onOpenCase={onOpenCase} />
    </Shell>
  );
}

/** Admin screen: Help's own daily AI allowance and how messages name the developer (decision 1). */
export function AdminHelpPanel({ onOpenCases }: { onOpenCases: () => void }) {
  const [settings, setSettings] = useState<HelpSettings | null>(null);
  const [cap, setCap] = useState('');
  const [name, setName] = useState('');
  const [repo, setRepo] = useState('');
  const [diskCap, setDiskCap] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    helpApi
      .settings()
      .then((s) => {
        setSettings(s);
        setCap(String(s.helpDailyCapUsd));
        setName(s.developerName ?? '');
        setRepo(s.repo ?? '');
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
        // Decision 64: the one disk cap, saved with the other settings
        ...(Number(diskCap) >= 100 ? { helpCapMb: Math.round(Number(diskCap)) } : {}),
      });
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
          <p className="mt-1 text-xs leading-relaxed text-stone-600">Every help report, and Help's own settings.</p>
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
