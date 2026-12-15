import { useState } from 'react';
import { improvementsApi, plainError } from '../api.js';
import { ConfirmDialog, ErrorNote, PrimaryButton, SecondaryButton } from '../Dialog.js';
import { useImprovements } from '../ImprovementsContext.js';
import { Card } from '../PageShell.js';
import { DEVELOPER_STATE_WORDS, developerSentence, formatDate, formatDateTime } from '../wording.js';

const CANARY_WORDS = {
  ok: 'Running',
  frozen: 'Running, but not taking new changes',
  down: 'Not reachable',
} as const;

const DOT = {
  good: 'bg-emerald-500',
  warn: 'bg-amber-500',
  bad: 'bg-red-500',
  idle: 'bg-stone-400',
} as const;

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">{label}</dt>
      <dd className="mt-0.5 text-sm text-stone-900">{children}</dd>
    </div>
  );
}

/** Tomorrow, as the earliest date for "pause until". */
function tomorrow(): string {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The one switch for all of it. Off: the developer starts nothing, nobody is offered the improved
 * version, everyone is set to the normal version and the drafts there are moved back. Everyone sees
 * that it is off; only admins can flip it.
 */
function SwitchCard() {
  const { status, refreshStatus } = useImprovements();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!status) return null;
  const off = status.switchedOff;
  const admin = status.role === 'admin';
  if (!off && !admin) return null;

  const flip = async () => {
    setBusy(true);
    setError(null);
    try {
      await improvementsApi.switchImprovements(!off);
      setConfirm(false);
      await refreshStatus();
    } catch (err) {
      setError(plainError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {off ? (
        <Card>
          <div className="rounded-xl bg-amber-50 px-4 py-3" data-testid="switched-off">
            <h2 className="text-base font-semibold text-amber-950">Improvements are switched off</h2>
            <p className="mt-1 text-xs leading-relaxed text-amber-950">
              {off.byName ? `${off.byName} switched them off` : 'They were switched off'} on {formatDateTime(off.since)}. The developer starts no
              new work, and nobody is offered the improved version. Reports can still be filed; they wait.
            </p>
            {off.draftsLeft > 0 && (
              <p className="mt-2 text-xs leading-relaxed text-amber-950" data-testid="switched-off-drafts">
                {off.draftsLeft} {off.draftsLeft === 1 ? 'draft is' : 'drafts are'} still being moved back to the normal version. A draft that
                is busy right now is tried again every minute.
              </p>
            )}
          </div>
          {admin && (
            <div className="mt-4">
              <PrimaryButton
                onClick={() => {
                  setError(null);
                  setConfirm(true);
                }}
              >
                Switch improvements on again
              </PrimaryButton>
            </div>
          )}
        </Card>
      ) : (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-stone-900">Improvements are on</h2>
              <p className="mt-1 text-xs leading-relaxed text-stone-600">
                To stop everything at once, switch them off. Everyone goes back to the normal version, drafts included.
              </p>
            </div>
            <SecondaryButton
              onClick={() => {
                setError(null);
                setConfirm(true);
              }}
            >
              Switch improvements off
            </SecondaryButton>
          </div>
        </Card>
      )}
      {confirm && (
        <ConfirmDialog
          title={off ? 'Switch improvements on again?' : 'Switch improvements off?'}
          confirmLabel={off ? 'Switch on' : 'Switch off'}
          danger={!off}
          busy={busy}
          error={error}
          onConfirm={() => void flip()}
          onCancel={() => setConfirm(false)}
        >
          {off ? (
            <p>
              The developer picks up the waiting reports again, and people are invited to try changes again. Nobody is moved to the improved
              version; people choose it again themselves.
            </p>
          ) : (
            <ul className="list-disc space-y-1 pl-5">
              <li>The developer starts no new work. A step that is already running finishes.</li>
              <li>Everyone is set to the normal version, and every draft on the improved version is moved back to it. Its page is kept; its chat starts fresh with a note of what happened.</li>
              <li>Nobody is offered the improved version until it is switched on again.</li>
              <li>Reports can still be filed. They wait.</li>
            </ul>
          )}
          <p className="text-xs text-stone-500">This is noted in the activity log with your name.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

/** What the developer and the improved version are doing right now, and the switch and pause controls. */
export function OverviewSection() {
  const { status, refreshStatus, openImprovementsAdmin } = useImprovements();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [until, setUntil] = useState('');
  if (!status || !status.developer || !status.canary) return null;
  const { developer, canary, pause } = status;

  const run = async (what: string, req: Parameters<typeof improvementsApi.pause>[0]) => {
    setBusy(what);
    setError(null);
    try {
      await improvementsApi.pause(req);
      await refreshStatus();
      if (what === 'until') setUntil('');
    } catch (err) {
      setError(plainError(err));
    } finally {
      setBusy(null);
    }
  };

  const devDot = developer.state === 'working' ? DOT.good : developer.state === 'unavailable' ? DOT.bad : developer.state === 'idle' ? DOT.idle : DOT.warn;
  const canaryDot = canary.state === 'ok' ? DOT.good : canary.state === 'frozen' ? DOT.warn : DOT.bad;
  const pausedUntilFuture = pause.pausedUntil && Date.parse(pause.pausedUntil) > Date.now();

  return (
    <>
      <SwitchCard />
      <div className="grid gap-5 md:grid-cols-2">
        <Card>
          <h2 className="text-base font-semibold text-stone-900">The developer</h2>
          <p className="mt-1 text-xs text-stone-600">The AI that works on reports, one at a time.</p>
          <p className="mt-4 flex items-center gap-2 text-sm font-semibold text-stone-900" data-testid="developer-state">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${devDot}`} aria-hidden="true" />
            {developerSentence(developer)}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-4">
            <Fact label="State">{DEVELOPER_STATE_WORDS[developer.state]}</Fact>
            <Fact label="Waiting in line">{developer.queued}</Fact>
          </dl>
          {developer.modelProblems && developer.modelProblems.length > 0 && (
            <div className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-xs leading-relaxed text-red-900" data-testid="model-problems">
              <p className="font-semibold">The developer cannot work until this is fixed:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {developer.modelProblems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              {status.role === 'admin' && (
                <button type="button" className="mt-1.5 font-semibold underline underline-offset-2" onClick={() => openImprovementsAdmin('settings')}>
                  Choose another model
                </button>
              )}
            </div>
          )}
          {(status.openQuestions > 0 || status.editorQuestions > 0) && (
            <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-950">
              {status.editorQuestions > 0 && (
                <>
                  {status.editorQuestions} {status.editorQuestions === 1 ? 'report is' : 'reports are'} waiting for an editor to choose.{' '}
                </>
              )}
              {status.openQuestions > 0 && (
                <>
                  {status.openQuestions} of your own {status.openQuestions === 1 ? 'reports has' : 'reports have'} a question for you.{' '}
                </>
              )}
              <button type="button" className="font-semibold underline underline-offset-2" onClick={() => openImprovementsAdmin('reports')}>
                See the reports
              </button>
            </p>
          )}
        </Card>

        <Card>
          <h2 className="text-base font-semibold text-stone-900">The improved version</h2>
          <p className="mt-1 text-xs text-stone-600">Where people try changes before they become part of normal Halley.</p>
          <p className="mt-4 flex items-center gap-2 text-sm font-semibold text-stone-900" data-testid="canary-state">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${canaryDot}`} aria-hidden="true" />
            {CANARY_WORDS[canary.state]}
          </p>
          {canary.state === 'frozen' && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-950">
              {canary.frozenReason || 'It takes no new changes until Halley is updated.'}
            </p>
          )}
          {canary.invitationsHeld && canary.state !== 'down' && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-950" data-testid="invitations-held">
              A test move of a draft to the improved version and back did not work, so nobody is invited to try new changes for now.
              People already there keep working. The activity log names the step that failed.
            </p>
          )}
          {canary.state === 'down' && (
            <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs leading-relaxed text-red-900">
              People with drafts there are offered to continue on the normal version. Their pages are safe.
            </p>
          )}
          <dl className="mt-4 grid grid-cols-2 gap-4">
            <Fact label="Running build">
              <span className="break-all font-mono text-xs">{canary.buildId === 'image' ? 'as shipped' : canary.buildId || 'not known'}</span>
            </Fact>
            <Fact label="Since">{canary.since ? formatDateTime(canary.since) : 'not known'}</Fact>
          </dl>
          {status.role === 'admin' && (
            <button
              type="button"
              onClick={() => openImprovementsAdmin('version')}
              className="mt-4 text-xs font-semibold text-stone-800 underline underline-offset-2"
            >
              Restart, roll back and snapshots
            </button>
          )}
        </Card>
      </div>

      <Card>
        <h2 className="text-base font-semibold text-stone-900">Pause</h2>
        <p className="mt-1 text-xs leading-relaxed text-stone-600">
          For a week when nothing should change, or when the developer is in the way. Reports can still be filed while paused; they wait.
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-stone-900">{pause.developerPaused ? 'The developer is paused' : 'The developer is running'}</p>
            <p className="text-xs text-stone-500">
              {pause.developerPaused ? 'It starts no new work until someone resumes it.' : 'Pausing lets the current step finish, then nothing new starts.'}
            </p>
          </div>
          {pause.developerPaused ? (
            <PrimaryButton busy={busy === 'dev'} onClick={() => void run('dev', { developerPaused: false })}>
              Resume the developer
            </PrimaryButton>
          ) : (
            <SecondaryButton disabled={busy !== null} onClick={() => void run('dev', { developerPaused: true })}>
              Pause the developer
            </SecondaryButton>
          )}
        </div>

        <div className="mt-3 rounded-xl border border-stone-200 px-4 py-3">
          {pausedUntilFuture ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-medium text-stone-900" data-testid="paused-until">
                Improvements are paused until {formatDate(pause.pausedUntil)}
              </p>
              <SecondaryButton disabled={busy !== null} onClick={() => void run('until', { pausedUntil: null })}>
                End the pause
              </SecondaryButton>
            </div>
          ) : (
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (until) void run('until', { pausedUntil: until });
              }}
            >
              <div>
                <label htmlFor="pause-until" className="block text-sm font-medium text-stone-900">
                  Pause improvements until
                </label>
                <input
                  id="pause-until"
                  type="date"
                  min={tomorrow()}
                  value={until}
                  onChange={(e) => setUntil(e.target.value)}
                  className="mt-1.5 rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
                />
              </div>
              <PrimaryButton type="submit" busy={busy === 'until'} disabled={!until}>
                Pause until this date
              </PrimaryButton>
            </form>
          )}
        </div>
        {error && <ErrorNote className="mt-3">{error}</ErrorNote>}
      </Card>
    </>
  );
}
