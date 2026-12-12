import type { ImprovementSnapshot } from '@halley/shared';
import { useState } from 'react';
import { improvementsApi, plainError } from '../api.js';
import { ConfirmDialog, Dialog, ErrorNote, LoadState, PrimaryButton, QuietButton, SecondaryButton } from '../Dialog.js';
import { useImprovements } from '../ImprovementsContext.js';
import { Card } from '../PageShell.js';
import { useLoad } from '../useLoad.js';
import { formatDateTime } from '../wording.js';

type Action = 'restart' | 'rollback' | 'everyone-normal';

const ACTIONS: Record<Action, { button: string; title: string; confirm: string; body: string; done: (moved?: number) => string; danger?: boolean }> = {
  restart: {
    button: 'Restart the improved version',
    title: 'Restart the improved version?',
    confirm: 'Restart',
    body: 'Drafts that are open there stop for a moment and reopen by themselves. No page and no conversation is lost.',
    done: () => 'The improved version is restarting.',
  },
  rollback: {
    button: 'Roll back to the last good build',
    title: 'Roll back the improved version?',
    confirm: 'Roll back',
    body: 'The improved version returns to the build that last ran well. The newest changes disappear from it until the developer builds again. Drafts and conversations stay.',
    done: () => 'The improved version is going back to its last good build.',
    danger: true,
  },
  'everyone-normal': {
    button: 'Move everyone to the normal version',
    title: 'Move everyone to the normal version?',
    confirm: 'Move everyone',
    body: 'Everyone’s new drafts start on the normal version again, and people land on the normal screens. Drafts that are already on the improved version stay there until their owner moves them.',
    done: (moved) => `Done. ${moved ?? 0} ${moved === 1 ? 'person was' : 'people were'} moved to the normal version.`,
    danger: true,
  },
};

function RestoreDialog({ snapshot, onClose }: { snapshot: ImprovementSnapshot; onClose: () => void }) {
  const [sessionId, setSessionId] = useState<string>(snapshot.drafts.length === 1 ? snapshot.drafts[0]!.sessionId : '');
  const [step, setStep] = useState<'pick' | 'confirm' | 'done'>('pick');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = snapshot.drafts.find((d) => d.sessionId === sessionId);
  const draftName = draft ? draft.title || 'Untitled draft' : '';

  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      await improvementsApi.restoreSnapshot(snapshot.id, sessionId);
      setStep('done');
    } catch (err) {
      setError(plainError(err, 'The conversation could not be restored. Nothing was changed.'));
    } finally {
      setBusy(false);
    }
  };

  if (step === 'done') {
    return (
      <Dialog title="The conversation was restored" size="sm" onClose={onClose} footer={<PrimaryButton data-autofocus onClick={onClose}>Done</PrimaryButton>}>
        <p className="text-sm leading-relaxed text-stone-700">
          &ldquo;{draftName}&rdquo; has its conversation from {formatDateTime(snapshot.createdAt)} again. It opens with it the next time someone
          opens the draft.
        </p>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={step === 'pick' ? 'Restore a conversation: choose the draft' : 'Restore this conversation?'}
      description={`Snapshot taken ${formatDateTime(snapshot.createdAt)}, before build ${snapshot.id} first opened these drafts.`}
      onClose={onClose}
      busy={busy}
      testId="restore-dialog"
      footer={
        step === 'pick' ? (
          <>
            <QuietButton onClick={onClose}>Cancel</QuietButton>
            <PrimaryButton disabled={!sessionId} onClick={() => setStep('confirm')}>
              Continue
            </PrimaryButton>
          </>
        ) : (
          <>
            <QuietButton disabled={busy} onClick={() => setStep('pick')}>
              Back
            </QuietButton>
            <PrimaryButton danger busy={busy} onClick={() => void restore()}>
              Restore the conversation
            </PrimaryButton>
          </>
        )
      }
    >
      {step === 'pick' ? (
        <fieldset>
          <legend className="mb-2 text-xs font-semibold text-stone-800">Which draft?</legend>
          <ul className="max-h-64 space-y-1.5 overflow-y-auto">
            {snapshot.drafts.map((d) => (
              <li key={d.sessionId}>
                <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl border border-stone-200 px-3 py-2 text-sm text-stone-900 hover:bg-stone-50">
                  <input
                    type="radio"
                    name="restore-draft"
                    value={d.sessionId}
                    checked={sessionId === d.sessionId}
                    onChange={() => setSessionId(d.sessionId)}
                    className="h-4 w-4 accent-stone-900"
                  />
                  <span className="min-w-0 break-words">{d.title || 'Untitled draft'}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      ) : (
        <div className="space-y-2 text-sm leading-relaxed text-stone-700">
          <p>
            This puts the conversation of <strong>&ldquo;{draftName}&rdquo;</strong> back to how it was when the snapshot was taken.
          </p>
          <ul className="list-disc space-y-1 pl-5 text-[13px]">
            <li>The draft is stopped first. Anyone working in it has to open it again.</li>
            <li>Messages written after the snapshot are no longer shown. The conversation as it is now is kept beside it as a backup file.</li>
            <li>The page itself is not changed.</li>
          </ul>
          {error && <ErrorNote>{error}</ErrorNote>}
        </div>
      )}
    </Dialog>
  );
}

/** Admins: restart, roll back, move everyone to the normal version, and restore a conversation from a snapshot. */
export function VersionSection() {
  const { status, refreshStatus } = useImprovements();
  const snapshots = useLoad(() => improvementsApi.listSnapshots());
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [restore, setRestore] = useState<ImprovementSnapshot | null>(null);
  const canary = status?.canary;

  const run = async () => {
    if (!confirm) return;
    setBusy(true);
    setError(null);
    try {
      const res = await improvementsApi.canaryAction(confirm);
      setDone(ACTIONS[confirm].done(res.moved));
      setConfirm(null);
      void refreshStatus();
    } catch (err) {
      setError(plainError(err));
    } finally {
      setBusy(false);
    }
  };

  const list = snapshots.data ?? [];

  return (
    <>
      <Card>
        <h2 className="text-base font-semibold text-stone-900">The improved version</h2>
        <p className="mt-1 text-xs leading-relaxed text-stone-600">
          {canary
            ? `State: ${canary.state === 'ok' ? 'running' : canary.state === 'frozen' ? 'running, not taking new changes' : 'not reachable'} · build ${
                canary.buildId === 'image' ? 'as shipped' : canary.buildId || 'not known'
              }${canary.since ? ` · since ${formatDateTime(canary.since)}` : ''}`
            : 'State not known.'}
        </p>
        {canary?.frozenReason && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-950">{canary.frozenReason}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {(Object.keys(ACTIONS) as Action[]).map((a) => (
            <SecondaryButton
              key={a}
              onClick={() => {
                setDone(null);
                setError(null);
                setConfirm(a);
              }}
            >
              {ACTIONS[a].button}
            </SecondaryButton>
          ))}
        </div>
        {done && (
          <p role="status" className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
            {done}
          </p>
        )}
      </Card>

      <Card>
        <h2 className="text-base font-semibold text-stone-900">Snapshots of conversations</h2>
        <p className="mt-1 text-xs leading-relaxed text-stone-600">
          Before a new build first opens a draft, Halley saves that draft&rsquo;s conversation. If a build damaged a conversation, restore it
          from here.
        </p>
        <div className="mt-4">
          <LoadState
            loading={snapshots.loading}
            error={snapshots.error}
            onRetry={() => void snapshots.reload()}
            empty={list.length === 0}
            emptyText="There are no snapshots yet."
          >
            <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200" data-testid="snapshot-list">
              {list.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-stone-900">{formatDateTime(s.createdAt)}</p>
                    <p className="text-xs text-stone-500">
                      Before build <span className="font-mono">{s.id}</span> · {s.drafts.length} {s.drafts.length === 1 ? 'draft' : 'drafts'}
                    </p>
                  </div>
                  <SecondaryButton disabled={s.drafts.length === 0} onClick={() => setRestore(s)}>
                    Restore…
                  </SecondaryButton>
                </li>
              ))}
            </ul>
          </LoadState>
        </div>
      </Card>

      {confirm && (
        <ConfirmDialog
          title={ACTIONS[confirm].title}
          confirmLabel={ACTIONS[confirm].confirm}
          danger={ACTIONS[confirm].danger}
          busy={busy}
          error={error}
          onConfirm={() => void run()}
          onCancel={() => setConfirm(null)}
        >
          <p>{ACTIONS[confirm].body}</p>
          <p className="text-xs text-stone-500">This is noted in the activity log with your name.</p>
        </ConfirmDialog>
      )}
      {restore && <RestoreDialog snapshot={restore} onClose={() => setRestore(null)} />}
    </>
  );
}
