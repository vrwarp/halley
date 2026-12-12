import type { ImprovementChange, ReviewItem } from '@halley/shared';
import { ExternalLink } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { improvementsApi, plainError } from '../api.js';
import { ConfirmDialog, Dialog, ErrorNote, LoadState, PrimaryButton, QuietButton, SecondaryButton } from '../Dialog.js';
import { useImprovements } from '../ImprovementsContext.js';
import { useLoad } from '../useLoad.js';
import { ChangeCard } from '../WhatChangedPage.js';
import { TechnicalDetails } from './ReviewDetails.js';

const LINK = 'inline-flex min-h-[40px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-stone-700 underline underline-offset-2 hover:text-stone-900';

function ReworkDialog({ change, onClose, onDone }: { change: ImprovementChange; onClose: () => void; onDone: (next: ImprovementChange) => void }) {
  const fieldId = useId();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    if (!note.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await improvementsApi.askForRework(change.id, note.trim()));
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Ask for rework"
      description={<>&ldquo;{change.summary || change.title}&rdquo; stays on the improved version while it is reworked.</>}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <QuietButton disabled={busy} onClick={onClose}>
            Cancel
          </QuietButton>
          <PrimaryButton busy={busy} disabled={!note.trim()} onClick={() => void send()}>
            Ask for rework
          </PrimaryButton>
        </>
      }
    >
      <label htmlFor={fieldId} className="mb-1.5 block text-xs font-semibold text-stone-800">
        What should be different?
      </label>
      <textarea
        id={fieldId}
        data-autofocus
        rows={4}
        value={note}
        disabled={busy}
        onChange={(e) => setNote(e.target.value)}
        className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 outline-none focus:border-stone-900 focus:ring-[3px] focus:ring-stone-900/10"
      />
      {error && <ErrorNote className="mt-3">{error}</ErrorNote>}
    </Dialog>
  );
}

/** Every change, with what editors and admins can do about it. */
export function ChangesSection() {
  const { status, openReport, refreshStatus } = useImprovements();
  const isAdmin = status?.role === 'admin';
  const changes = useLoad(() => improvementsApi.listChanges('all'));
  // Technical detail comes from the review list; the page works without it
  const review = useLoad(() => improvementsApi.review());
  // Only admins may read the settings, which say whether a main repository is set up
  const settings = useLoad(async () => (isAdmin ? await improvementsApi.getSettings() : null), isAdmin ? 'admin' : 'editor');
  const [rework, setRework] = useState<ImprovementChange | null>(null);
  const [offer, setOffer] = useState<ImprovementChange | null>(null);
  const [offerBusy, setOfferBusy] = useState(false);
  const [offerError, setOfferError] = useState<string | null>(null);

  const byChange = useMemo(() => {
    const map = new Map<string, ReviewItem>();
    for (const g of review.data?.groups ?? []) for (const item of g.items) map.set(item.changeId, item);
    return map;
  }, [review.data]);

  const list = changes.data ?? [];
  const upstreamRepo = settings.data?.upstreamRepo ?? null;
  const replace = (next: ImprovementChange) => {
    changes.setData((prev) => (prev ? prev.map((c) => (c.id === next.id ? next : c)) : prev));
    void refreshStatus();
  };

  const sendUpstream = async () => {
    if (!offer) return;
    setOfferBusy(true);
    setOfferError(null);
    try {
      replace(await improvementsApi.offerUpstream(offer.id));
      setOffer(null);
    } catch (err) {
      setOfferError(plainError(err));
    } finally {
      setOfferBusy(false);
    }
  };

  return (
    <section>
      <p className="text-sm text-stone-600">
        Every change the developer has made: on the improved version, still being prepared, waiting for the maintainer, taken back, or part of Halley now.
        Turning one off or asking for rework is noted with your name.
      </p>
      <div className="mt-4">
        <LoadState
          loading={changes.loading}
          error={changes.error}
          onRetry={() => void changes.reload()}
          empty={list.length === 0}
          emptyText="The developer has not made any change yet."
        >
          <ul className="space-y-3">
            {list.map((c) => {
              const item = byChange.get(c.id);
              const canRework = c.state !== 'released' && c.state !== 'withdrawn' && c.state !== 'blocked';
              return (
                <ChangeCard
                  key={c.id}
                  change={c}
                  isNew={false}
                  canTurnOn
                  onChanged={replace}
                  onOpenReport={openReport}
                  extra={
                    <>
                      {canRework && <SecondaryButton onClick={() => setRework(c)}>Ask for rework</SecondaryButton>}
                      {c.prUrl && (
                        <a href={c.prUrl} target="_blank" rel="noreferrer" className={LINK}>
                          Pull request{c.prNumber ? ` #${c.prNumber}` : ''}
                          {c.prDraft ? ' (draft)' : ''}
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                      {c.upstreamPrUrl ? (
                        <a href={c.upstreamPrUrl} target="_blank" rel="noreferrer" className={LINK}>
                          Offered to the main repository
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        isAdmin && upstreamRepo && c.state !== 'withdrawn' && <QuietButton onClick={() => setOffer(c)}>Offer upstream</QuietButton>
                      )}
                      {item && (
                        <div className="basis-full">
                          <TechnicalDetails item={item} />
                        </div>
                      )}
                    </>
                  }
                />
              );
            })}
          </ul>
        </LoadState>
      </div>

      {rework && (
        <ReworkDialog
          change={rework}
          onClose={() => setRework(null)}
          onDone={(next) => {
            replace(next);
            setRework(null);
          }}
        />
      )}
      {offer && (
        <ConfirmDialog
          title="Offer this change upstream?"
          confirmLabel="Offer upstream"
          busy={offerBusy}
          error={offerError}
          onConfirm={() => void sendUpstream()}
          onCancel={() => {
            setOffer(null);
            setOfferError(null);
          }}
        >
          <p>&ldquo;{offer.summary || offer.title}&rdquo;</p>
          <p>
            This opens a pull request on the main repository <strong className="font-mono text-xs">{upstreamRepo}</strong>, so other churches can
            get the change too. The code is checked once more for private text first. Nothing from the report itself is sent.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
