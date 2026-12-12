import type { ImprovementChange } from '@halley/shared';
import { Power } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { improvementsApi, plainError } from './api.js';
import { ConfirmDialog, ErrorNote, LoadState, SecondaryButton } from './Dialog.js';
import { useImprovements } from './ImprovementsContext.js';
import { PageShell, StatusPill } from './PageShell.js';
import { useLoad } from './useLoad.js';
import { REPORT_KIND_WORDS, changeStateWords, formatDate } from './wording.js';

/** States in which a change is in use on the improved version. */
const ON_IMPROVED = new Set<ImprovementChange['state']>(['live', 'checking', 'ready', 'reworking']);

function stateTone(change: ImprovementChange): string {
  if (!change.enabled && change.state !== 'released') return 'border-stone-300 bg-stone-100 text-stone-700';
  if (change.state === 'reworking') return 'border-sky-200 bg-sky-50 text-sky-800';
  if (change.state === 'released') return 'border-stone-200 bg-white text-stone-700';
  if (change.state === 'withdrawn' || change.state === 'blocked') return 'border-stone-300 bg-stone-100 text-stone-700';
  if (change.state === 'building') return 'border-sky-200 bg-sky-50 text-sky-800';
  return 'border-emerald-200/70 bg-emerald-50 text-emerald-800';
}

interface CardProps {
  change: ImprovementChange;
  canTurnOn: boolean;
  /** Highlight as new since the person's last visit. */
  isNew: boolean;
  onChanged: (next: ImprovementChange) => void;
  onOpenReport?: (reportId: string) => void;
  /** Extra controls for editors and admins (the admin area adds rework, links and details). */
  extra?: ReactNode;
}

/**
 * One change on the improved version: what, who asked, when, its state in plain words, and the
 * switch that turns it off for everyone (any signed-in person; logged with their name).
 */
export function ChangeCard({ change, canTurnOn, isNew, onChanged, onOpenReport, extra }: CardProps) {
  const [confirm, setConfirm] = useState<'off' | 'on' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canSwitch = change.state !== 'released' && change.state !== 'withdrawn' && change.state !== 'blocked';

  const apply = async (turnOn: boolean) => {
    setBusy(true);
    setError(null);
    try {
      onChanged(turnOn ? await improvementsApi.turnChangeOn(change.id) : await improvementsApi.turnChangeOff(change.id));
      setConfirm(null);
    } catch (err) {
      setError(plainError(err, 'That did not work. Nothing was changed; please try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      data-testid={`change-${change.reportNumber}`}
      data-new={isNew ? 'true' : undefined}
      className={`rounded-2xl border bg-white p-4 sm:p-5 ${isNew ? 'border-emerald-300 shadow-[0_0_0_3px_rgba(16,185,129,0.08)]' : 'border-[#E7E5E4]'}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        {isNew && <span className="rounded-full bg-emerald-700 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">New</span>}
        <StatusPill tone={stateTone(change)}>{changeStateWords(change)}</StatusPill>
        {change.trial && change.enabled && ON_IMPROVED.has(change.state) && (
          <span className="rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] font-medium text-stone-600">Trial, may change</span>
        )}
      </div>
      <h3 className={`mt-2 break-words text-sm font-semibold ${change.enabled ? 'text-stone-900' : 'text-stone-500'}`}>{change.summary || change.title}</h3>
      <p className="mt-1 text-xs leading-relaxed text-stone-600">
        {REPORT_KIND_WORDS[change.kind]} asked for by <strong className="font-semibold text-stone-800">{change.mine ? 'you' : change.askedBy.name}</strong> on{' '}
        {formatDate(change.askedAt)}
        {change.liveAt ? ` · on the improved version since ${formatDate(change.liveAt)}` : ''}
        {' · '}
        {onOpenReport ? (
          <button type="button" onClick={() => onOpenReport(change.reportId)} className="underline underline-offset-2 hover:text-stone-900">
            Report {change.reportNumber}
          </button>
        ) : (
          `Report ${change.reportNumber}`
        )}
        {change.summary && change.title && change.summary !== change.title ? `: “${change.title}”` : ''}
      </p>

      {!change.enabled && change.state !== 'released' && (
        <p className="mt-2 rounded-lg bg-stone-100 px-3 py-2 text-xs text-stone-700" data-testid="turned-off-by">
          Turned off by <strong className="font-semibold">{change.disabledBy?.name ?? 'someone'}</strong>
          {change.disabledAt ? ` on ${formatDate(change.disabledAt)}` : ''}. It is not in use on the improved version.
        </p>
      )}

      {(canSwitch || extra) && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {canSwitch && change.enabled && (
            <SecondaryButton onClick={() => setConfirm('off')} aria-label={`Turn off: ${change.summary || change.title}`}>
              <Power className="h-3.5 w-3.5" />
              Turn this change off
            </SecondaryButton>
          )}
          {canSwitch && !change.enabled && canTurnOn && (
            <SecondaryButton onClick={() => setConfirm('on')} aria-label={`Turn back on: ${change.summary || change.title}`}>
              <Power className="h-3.5 w-3.5" />
              Turn back on
            </SecondaryButton>
          )}
          {extra}
        </div>
      )}

      {confirm === 'off' && (
        <ConfirmDialog
          title="Turn this change off?"
          confirmLabel="Turn it off"
          busy={busy}
          error={error}
          onConfirm={() => void apply(false)}
          onCancel={() => setConfirm(null)}
        >
          <p>&ldquo;{change.summary || change.title}&rdquo;</p>
          <p>
            This turns the change off for <strong>everyone</strong> on the improved version, not only for you. It is noted with your name, and an
            editor can turn it back on.
          </p>
          <p className="text-xs text-stone-500">The improved version takes a few minutes to catch up.</p>
        </ConfirmDialog>
      )}
      {confirm === 'on' && (
        <ConfirmDialog
          title="Turn this change back on?"
          confirmLabel="Turn it back on"
          busy={busy}
          error={error}
          onConfirm={() => void apply(true)}
          onCancel={() => setConfirm(null)}
        >
          <p>&ldquo;{change.summary || change.title}&rdquo;</p>
          <p>Everyone on the improved version gets this change again. It is noted with your name.</p>
        </ConfirmDialog>
      )}
    </li>
  );
}

interface Props {
  onBack: () => void;
}

/** "What changed": every change on the improved version, the new ones since the last visit first in line. */
export function WhatChangedPage({ onBack }: Props) {
  const { status, refreshStatus, openReport, uiSide, askToSwitchSide } = useImprovements();
  const { data, setData, loading, error, reload } = useLoad(() => improvementsApi.listChanges());
  const [seenError, setSeenError] = useState<string | null>(null);
  const markedRef = useRef(false);

  // Seeing the list is what "seen" means: tell the server once the list is on screen. The cards
  // keep their "New" mark until the page is left, since `seen` came with the list we loaded.
  useEffect(() => {
    if (!data || markedRef.current) return;
    markedRef.current = true;
    if (!data.some((c) => !c.seen)) return;
    improvementsApi
      .markChangesSeen()
      .then(() => refreshStatus())
      .catch((err) => setSeenError(plainError(err)));
  }, [data, refreshStatus]);

  const changes = data ?? [];
  const canTurnOn = status ? status.role !== 'contributor' : false;
  const fresh = changes.filter((c) => !c.seen);
  const older = changes.filter((c) => c.seen);
  const replace = (next: ImprovementChange) => {
    setData((prev) => (prev ? prev.map((c) => (c.id === next.id ? { ...next, seen: c.seen } : c)) : prev));
    void refreshStatus();
  };

  return (
    <PageShell title="What changed" onBack={onBack} backLabel="Back to Halley">
      <p className="text-sm leading-relaxed text-stone-600">
        These are the changes people here have asked for that are on the improved version of Halley. Each one is a trial until it becomes part of
        normal Halley. If one gets in your way, you can turn it off.
      </p>
      {status?.level === 'full' && !status.switchedOff && uiSide !== 'improved' && (
        <p className="mt-3 rounded-xl border border-stone-200 bg-white px-3.5 py-2.5 text-xs leading-relaxed text-stone-700">
          You are on the normal version, so you do not have these changes yet.{' '}
          <button type="button" onClick={() => askToSwitchSide('improved')} className="font-semibold underline underline-offset-2">
            Try the improved version
          </button>
        </p>
      )}
      {seenError && <ErrorNote className="mt-3">{seenError}</ErrorNote>}
      <div className="mt-5">
        <LoadState
          loading={loading}
          error={error}
          onRetry={() => void reload()}
          empty={changes.length === 0}
          emptyText={
            <>
              <p className="font-medium text-stone-800">Nothing has changed yet.</p>
              <p className="mt-1 text-xs text-stone-600">When a problem is fixed or an idea is built, it will be listed here.</p>
            </>
          }
        >
          {fresh.length > 0 && (
            <>
              <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-emerald-800">New since your last visit ({fresh.length})</h2>
              <ul className="mt-2 space-y-3">
                {fresh.map((c) => (
                  <ChangeCard key={c.id} change={c} isNew canTurnOn={canTurnOn} onChanged={replace} onOpenReport={c.mine || canTurnOn ? openReport : undefined} />
                ))}
              </ul>
            </>
          )}
          {older.length > 0 && (
            <>
              {fresh.length > 0 && <h2 className="mt-6 px-1 text-xs font-semibold uppercase tracking-wider text-stone-600">Earlier</h2>}
              <ul className="mt-2 space-y-3">
                {older.map((c) => (
                  <ChangeCard key={c.id} change={c} isNew={false} canTurnOn={canTurnOn} onChanged={replace} onOpenReport={c.mine || canTurnOn ? openReport : undefined} />
                ))}
              </ul>
            </>
          )}
        </LoadState>
      </div>
    </PageShell>
  );
}
