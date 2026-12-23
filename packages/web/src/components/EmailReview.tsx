import type { EditorSessionDto } from '@halley/shared';
import { AlertTriangle, Info, Mail, Paperclip, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type PendingEmailDto, type RequestHistoryDto } from '../api.js';
import { errorMessage } from '../lib/retry.js';

const BADGE: Record<PendingEmailDto['badge'], { label: string; cls: string }> = {
  staff: { label: 'Staff', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  editor: { label: 'Editor', cls: 'bg-sky-50 text-sky-800 border-sky-200' },
  outsider: { label: 'Outsider', cls: 'bg-stone-100 text-stone-700 border-stone-200' },
  outsider_unverified: { label: 'Outsider · not verified', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  failed_verification: { label: 'Failed verification', cls: 'bg-red-50 text-red-800 border-red-200' },
};

/** "3 new emails · Review": follow-up emails waiting in this session's thread. */
export function EmailReviewChip({ count, onOpen }: { count: number; onOpen: () => void }) {
  if (count <= 0) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="mx-3 mb-2 inline-flex items-center gap-2 rounded-full border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 shadow-sm hover:bg-amber-100"
    >
      <Mail className="h-3.5 w-3.5" />
      {count} new email{count === 1 ? '' : 's'} · Review
    </button>
  );
}

/** Confirm screen: tick the emails to add; the agent runs once on the batch, the rest are dismissed. */
export function EmailReviewModal({
  session,
  onClose,
  onDone,
}: {
  session: EditorSessionDto;
  onClose: () => void;
  onDone: (result: { sessionId: string; added: number }) => void;
}) {
  const [emails, setEmails] = useState<PendingEmailDto[] | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [openQuoted, setOpenQuoted] = useState<Record<string, boolean>>({});
  const [mute, setMute] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .pendingEmails(session.id)
      .then(({ emails: list }) => {
        if (cancelled) return;
        setEmails(list);
        setChecked(Object.fromEntries(list.map((e) => [e.id, e.defaultChecked])));
        // With no words of the sender's own (a plain forward), what is beneath is the email: show it
        setOpenQuoted(Object.fromEntries(list.map((e) => [e.id, !e.text && Boolean(e.quoted)])));
      })
      .catch((err) => !cancelled && setError(errorMessage(err)));
    return () => {
      cancelled = true;
    };
  }, [session.id]);

  const toAdd = (emails ?? []).filter((e) => checked[e.id]);
  const published = session.status === 'published' || session.status === 'merged';

  const submit = async () => {
    if (!emails) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.reviewEmails(session.id, {
        addIds: toAdd.map((e) => e.id),
        dismissIds: emails.filter((e) => !checked[e.id]).map((e) => e.id),
        muteThread: mute,
      });
      onDone(res);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="email-review-title" className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/35 p-0 sm:p-4">
      <div className="flex h-full w-full flex-col bg-white sm:h-auto sm:max-h-[90vh] sm:max-w-2xl sm:rounded-2xl sm:border sm:border-[#E7E5E4] sm:shadow-xl">
        <div className="flex items-center justify-between border-b border-stone-100 px-5 py-3">
          <h2 id="email-review-title" className="text-base font-semibold text-stone-900">
            Review new emails
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-stone-400 hover:bg-stone-100">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <p className="text-xs text-stone-500">
            Nothing from these emails has reached Halley yet. Tick the ones to add; Halley works on them together in one go.
            {published ? ' This draft is already live, so adding starts a follow-up draft from the live site.' : ''}
          </p>
          {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{error}</p>}
          {!emails && !error && <p className="text-sm text-stone-500">Loading…</p>}
          {emails?.length === 0 && <p className="text-sm text-stone-500">No emails are waiting.</p>}
          {emails?.map((e) => (
            <label key={e.id} htmlFor={`pending-${e.id}`} className="block cursor-pointer rounded-xl border border-stone-200 p-3 hover:border-stone-300">
              <div className="flex items-start gap-3">
                <input
                  id={`pending-${e.id}`}
                  type="checkbox"
                  checked={Boolean(checked[e.id])}
                  onChange={(ev) => setChecked((c) => ({ ...c, [e.id]: ev.target.checked }))}
                  className="mt-1 h-4 w-4"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium text-stone-900">{e.fromName || e.from}</span>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${BADGE[e.badge].cls}`}>{BADGE[e.badge].label}</span>
                    <span className="text-xs text-stone-400">{new Date(e.receivedAt).toLocaleString()}</span>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-sm text-stone-800">{e.text || '(no text of their own)'}</p>
                  {e.quoted && (
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.preventDefault();
                        setOpenQuoted((o) => ({ ...o, [e.id]: !o[e.id] }));
                      }}
                      className="mt-1 text-xs font-medium text-stone-500 underline"
                    >
                      {openQuoted[e.id] ? 'Hide earlier messages' : 'Show earlier messages'}
                    </button>
                  )}
                  {openQuoted[e.id] && <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-stone-50 p-2 text-xs text-stone-600">{e.quoted}</pre>}
                  {e.attachments.length > 0 && (
                    <p className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-stone-500">
                      <Paperclip className="h-3 w-3" />
                      {e.attachments.map((a) => a.filename).join(', ')}
                    </p>
                  )}
                </div>
              </div>
            </label>
          ))}
          {emails && emails.some((e) => e.badge.startsWith('outsider')) && (
            <label className="flex items-center gap-2 text-xs text-stone-600">
              <input type="checkbox" checked={mute} onChange={(e) => setMute(e.target.checked)} />
              Dismiss all from this thread: also ignore future emails from outsiders in this thread
            </label>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-stone-100 px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-lg border border-stone-200 px-3 py-2 text-sm font-medium text-stone-700">
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !emails}
            onClick={() => void submit()}
            className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {toAdd.length > 0 ? `Add ${toAdd.length} email${toAdd.length === 1 ? '' : 's'}` : 'Dismiss all'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Request history + provenance line + heads-ups shown before publishing. Informational only. */
export function RequestHistoryCard({ sessionId }: { sessionId: string }) {
  const [hist, setHist] = useState<RequestHistoryDto | null>(null);
  const [heads, setHeads] = useState<Array<{ kind: string; message: string; file: string }>>([]);
  useEffect(() => {
    let cancelled = false;
    api
      .requestHistory(sessionId)
      .then((h) => !cancelled && setHist(h))
      .catch((err) => console.warn('request history unavailable', err));
    api
      .headsUps(sessionId)
      .then((h) => !cancelled && setHeads(h.headsUps))
      .catch((err) => console.warn('heads-ups unavailable', err));
    return () => {
      cancelled = true;
    };
  }, [sessionId]);
  if (!hist && heads.length === 0) return null;
  const hasHistory = hist && (hist.provenance || hist.originalOwner || hist.publishedBy || hist.reverts.length > 0);
  return (
    <div className="space-y-2">
      {heads.map((h) => (
        <div key={`${h.kind}:${h.message}`} className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>Heads-up: {h.message}</span>
        </div>
      ))}
      {hasHistory && hist && (
        <div className="flex items-start gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-700">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-500" />
          <div className="space-y-0.5">
            {hist.provenance && <p>{hist.provenance}</p>}
            {hist.originalOwner && hist.owner && <p>Taken over by {hist.owner} from {hist.originalOwner}</p>}
            {hist.publishedBy && <p>Published by {hist.publishedBy}{hist.publishedAt ? ` · ${new Date(hist.publishedAt).toLocaleString()}` : ''}</p>}
            {hist.reverts.map((r) => (
              <p key={r.sessionId}>Undone by {r.by ?? 'someone'}{r.at ? ` · ${new Date(r.at).toLocaleString()}` : ''}</p>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
