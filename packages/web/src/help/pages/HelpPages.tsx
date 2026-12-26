/**
 * My help: each case with its reference code and one line saying where it is (sent to the
 * developer, or how it ended). A case's page shows what happened, what the person said in Help, the
 * evidence and the replay. Editors and admins also have the Help board; admins set Help's own AI
 * model and allowance and how the developer is named.
 */
import { DEFAULT_HELP_THINKING_LEVEL, HELP_MOMENT_LABELS, repairLine, type HelpAnswer, type HelpCase, type HelpCaseDetail, type HelpSettings, type ThinkingLevel } from '@halley/shared';
import { ArrowLeft } from 'lucide-react';
import { Children, useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from '../../api.js';
import { catalogModelRefs, ModelOptionGroups, THINKING_OPTIONS, type ModelCatalog } from '../../components/ModelOptions.js';
import { helpApi, plainHelpError } from '../api.js';
import { useHelp } from '../HelpProvider.js';
import { DeveloperPanel } from './FeedbackPanels.js';
import { ReplaySection } from '../replay/ReplayView.js';
import { HelpBoard, issueWords } from './HelpBoard.js';

/** What the person said in Help, in order: what they typed, or the answer they tapped. */
function saidLines(answers: readonly HelpAnswer[]): string[] {
  return answers.map((a) => (a.typed ? `Typed: "${a.typed}"` : `Chose "${a.label.replace(/\.$/, '')}"`));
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
          <span data-testid="help-case-code" className="font-mono text-sm font-semibold" style={{ color: C.soft }}>
            {c.code}
          </span>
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

/** `onOpenBoard` is given for editors and admins only: the way from here to everyone's reports. */
export function MyHelpPage({ onBack, onOpenCase, onOpenBoard }: { onBack: () => void; onOpenCase: (id: string) => void; onOpenBoard?: () => void }) {
  const help = useHelp();
  const { data, error } = useLoad(() => helpApi.listCases());
  return (
    <Shell title="My help" onBack={onBack}>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm" style={{ color: C.soft }}>
          Everything you asked Help about, newest first. Each has a code you can read out to whoever helps you.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenBoard && (
            <button type="button" data-testid="my-help-open-board" onClick={onOpenBoard} className="min-h-11 rounded-2xl border bg-white px-4 text-sm font-semibold" style={{ borderColor: C.border, color: C.ink }}>
              Help board
            </button>
          )}
          <button type="button" onClick={() => help.open({ source: 'menu' })} className="min-h-11 rounded-2xl px-4 text-sm font-semibold text-white" style={{ background: C.accent }}>
            Get help
          </button>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {data && data.length === 0 && <p className="text-sm" style={{ color: C.soft }}>Nothing yet. When you use Help, it shows up here.</p>}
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
    <Shell title="Help report" onBack={onBack}>
      {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
      {detail && (
        <div className="flex flex-col gap-4" data-testid="help-case-page">
          <section className="rounded-2xl border bg-white p-5" style={{ borderColor: C.border }}>
            <p data-testid="help-case-page-code" className="font-mono text-sm font-semibold" style={{ color: C.soft }}>
              {detail.code}
            </p>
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
                {admin && detail.issue.state === 'open' ? '. Close the issue on GitHub to close this report.' : ''}
              </p>
            )}
          </section>
          {/* Not drawn when it has nothing to say */}
          {(() => {
            const noted = (
              <>
                {saidLines(detail.answers).map((line, i) => (
                  <li key={`${i}-${line}`} data-testid="help-case-noted">
                    {line}
                  </li>
                ))}
                {detail.words && <li className="whitespace-pre-wrap">{detail.words}</li>}
                {detail.repairs.map((r, i) => (
                  <li key={`${r.repair}-${i}`} data-testid="help-case-repair">
                    Already tried: {repairLine(r)}
                  </li>
                ))}
                {/* Counts are for the helpers, not the person's page */}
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
                Open draft
              </button>
            )}
          </section>
            );
          })()}
          {/* The person sees their own replay in their words; helpers and admins the full one. A case
              filed for them or made from an email has no device, so no steps to replay */}
          {!noDevice && <ReplaySection code={detail.code} person={(!staff || detail.ownProblem) && !admin} />}
          {admin && (
            <details data-testid="help-dev-fold" className="rounded-2xl border bg-white p-4" style={{ borderColor: C.border }}>
              <summary className="cursor-pointer text-sm font-semibold">For the developer: the brief and the stitched trace</summary>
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

/**
 * Admin screen: Help's own AI model and daily AI allowance, and how messages name the developer
 * (decision 1). Everything here is saved by the one button, in one request, so that no other
 * screen's save can put an old allowance or name back (Help's model was once saved from the AI
 * models panel, with a copy of the rest).
 * Without `onOpenCases` the Help board is right beside it (admin's Help tab), so no button to it.
 */
export function AdminHelpPanel({ onOpenCases }: { onOpenCases?: () => void }) {
  const [settings, setSettings] = useState<HelpSettings | null>(null);
  const [cap, setCap] = useState('');
  const [name, setName] = useState('');
  const [repo, setRepo] = useState('');
  // Help's own AI model as `provider/modelId`; empty follows the install
  const [model, setModel] = useState('');
  // How much that model thinks before it answers
  const [thinking, setThinking] = useState<ThinkingLevel>(DEFAULT_HELP_THINKING_LEVEL);
  // The models to pick from: the same list as the editing models on the AI & budget tab
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [catalogFailed, setCatalogFailed] = useState(false);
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
        setModel(s.model ?? '');
        setThinking(s.thinkingLevel);
        setDiskCap(String(s.helpCapMb));
      })
      .catch((err) => setNotice(plainHelpError(err)));
    api
      .adminGetModels()
      .then((m) => setCatalog(m.providers))
      .catch((err) => {
        // The other settings still work; the picker then keeps the model it has
        console.warn('[halley] admin: the list of AI models could not be read', err);
        setCatalogFailed(true);
      });
  }, []);
  const save = async () => {
    try {
      const s = await helpApi.saveSettings({
        helpDailyCapUsd: Math.max(0, Number(cap) || 0),
        developerName: name.trim() || null,
        repo: repo.trim() || null,
        model: model || null,
        thinkingLevel: thinking,
        // Decision 64: the one disk cap, saved with the other settings
        ...(Number(diskCap) >= 100 ? { helpCapMb: Math.round(Number(diskCap)) } : {}),
      });
      setSettings(s);
      setModel(s.model ?? '');
      setThinking(s.thinkingLevel);
      setNotice('Saved');
    } catch (err) {
      setNotice(plainHelpError(err));
    }
  };
  return (
    <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6" data-testid="admin-help-panel">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-stone-900">{onOpenCases ? 'Halley Help' : 'Help settings'}</h2>
          <p className="mt-1 text-xs leading-relaxed text-stone-600">
            {onOpenCases ? "Every help report and Help's own settings." : "Help's own AI model and allowance, where its reports go, and how much it keeps."}
          </p>
        </div>
        {onOpenCases && (
          <button type="button" onClick={onOpenCases} className="min-h-[38px] shrink-0 rounded-xl bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-800">
            Open the Help board
          </button>
        )}
      </div>
      {settings && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium text-stone-700">
            Help's daily AI allowance (USD), separate from editing
            <input type="number" min={0} step={0.1} value={cap} onChange={(e) => setCap(e.target.value)} className="mt-1 block min-h-10 w-full rounded-xl border border-stone-300 px-3 text-sm" />
          </label>
          <label className="text-xs font-medium text-stone-700">
            Developer name (leave empty for "the developer")
            <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} className="mt-1 block min-h-10 w-full rounded-xl border border-stone-300 px-3 text-sm" />
          </label>
          <label className="text-xs font-medium text-stone-700">
            Help reports go to (GitHub repository; leave empty for {settings.repoInUse})
            <input value={repo} placeholder={settings.repoInUse} onChange={(e) => setRepo(e.target.value)} className="mt-1 block min-h-10 w-full rounded-xl border border-stone-300 px-3 text-sm" />
          </label>
          {/* Help's settings in one place: its model is picked here and saved with the rest */}
          <label className="text-xs font-medium text-stone-700" data-testid="admin-help-model">
            Help's AI model
            <select id="admin-help-model" value={model} onChange={(e) => setModel(e.target.value)} className="mt-1 block min-h-10 w-full rounded-xl border border-stone-300 bg-white px-3 text-sm">
              <option value="">Use default (currently: {settings.modelInUse === 'none' ? 'no AI, simple mode' : settings.modelInUse})</option>
              {/* A saved model the list does not have (yet) stays shown and stays saved */}
              {model && !catalogModelRefs(catalog).has(model) && <option value={model}>{model} (current)</option>}
              {catalog && <ModelOptionGroups catalog={catalog} />}
            </select>
            {catalogFailed && <span className="mt-1 block font-normal text-stone-500">The list of AI models didn't load. Reload the page to choose a different one.</span>}
          </label>
          <label className="text-xs font-medium text-stone-700" data-testid="admin-help-thinking">
            Help thinking
            <select id="admin-help-thinking" value={thinking} onChange={(e) => setThinking(e.target.value as ThinkingLevel)} className="mt-1 block min-h-10 w-full rounded-xl border border-stone-300 bg-white px-3 text-sm">
              {THINKING_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <span className="mt-1 block font-normal text-stone-500">More thinking uses more of Help's allowance, and answers take longer.</span>
          </label>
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
