import type { StagedAttachment } from '@halley/shared';
import { History, Loader2, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type EarlierEditDto, type SessionSearchResult } from '../api.js';
import { errorMessage } from '../lib/retry.js';

/**
 * "Earlier edit": attach a published edit to the message, so the agent knows what was asked and
 * done before (for example last week's Sunday Worship Thread). Published edits only: their changes
 * are on the live site the new work starts from, and every one has Halley's summary.
 */
export function EarlierEditPicker({
  sessionId,
  onAttach,
  onClose,
}: {
  sessionId: string;
  onAttach: (attachment: StagedAttachment) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SessionSearchResult[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [preview, setPreview] = useState<EarlierEditDto | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Empty: the most recent published edits; otherwise every word must match (same as the dashboard)
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .searchSessions(query.trim(), { publishedOnly: true })
        .then((r) => {
          if (!cancelled) setResults(r.results.filter((x) => x.sessionId !== sessionId));
        })
        .catch((err) => !cancelled && setError(errorMessage(err)));
    }, query ? 250 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, sessionId]);

  const toggle = (id: string) => {
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    setPreview(null);
    api
      .earlierEditPreview(id)
      .then((r) => setPreview(r.earlierEdit))
      .catch((err) => setError(errorMessage(err)));
  };

  const attach = async (id: string) => {
    setAttaching(true);
    setError(null);
    try {
      const r = await api.attachEarlierEdit(sessionId, id);
      onAttach(r.attachment);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setAttaching(false);
    }
  };

  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-stone-900/40 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="earlier-edit-title">
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-t-2xl bg-white shadow-xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-stone-100 px-4 py-3">
          <h2 id="earlier-edit-title" className="flex items-center gap-2 text-base font-semibold text-stone-900">
            <History className="h-4 w-4 text-stone-500" />
            Attach an earlier edit
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-stone-400 hover:bg-stone-100">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-4 pt-3">
          <p className="text-xs text-stone-500">
            A published edit, for context: Halley gets what was asked and a summary of what was done.
          </p>
          <label className="relative mt-2 block">
            <span className="sr-only">Search published edits</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by title, person, date, page, or what was asked"
              className="w-full rounded-xl border border-stone-200 py-2 pl-9 pr-3 text-sm focus:border-stone-400 focus:outline-none"
            />
          </label>
          {error && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{error}</p>}
        </div>
        <ul className="mt-2 flex-1 divide-y divide-stone-100 overflow-y-auto px-4 pb-4">
          {results === null && <li className="py-3 text-sm text-stone-500">Loading…</li>}
          {results?.length === 0 && (
            <li className="py-3 text-sm text-stone-500">{query ? 'No published edits match.' : 'No published edits yet.'}</li>
          )}
          {results?.map((r) => (
            <li key={r.sessionId} className="py-2">
              <button type="button" onClick={() => toggle(r.sessionId)} aria-expanded={openId === r.sessionId} className="w-full text-left">
                <span className="block text-sm font-medium text-stone-900">{r.title}</span>
                <span className="block text-xs text-stone-500">
                  {[r.ownerName, when(r.publishedAt), r.pages.length ? r.pages.slice(0, 3).join(', ') : null].filter(Boolean).join(' · ')}
                </span>
                {r.match && <span className="mt-0.5 block truncate text-[11px] text-stone-500">{r.match.snippet}</span>}
              </button>
              {openId === r.sessionId && (
                <div className="mt-2 rounded-lg border border-stone-200 bg-stone-50 p-3 text-xs text-stone-700">
                  {!preview ? (
                    <p className="text-stone-500">Loading…</p>
                  ) : (
                    <>
                      <p className="font-semibold text-stone-800">What was asked</p>
                      <p className="mt-0.5 line-clamp-4 whitespace-pre-wrap">{preview.request || '(not available)'}</p>
                      <p className="mt-2 font-semibold text-stone-800">What Halley did</p>
                      <p className="mt-0.5 line-clamp-4 whitespace-pre-wrap">{preview.summary || '(no summary was saved)'}</p>
                      <button
                        type="button"
                        disabled={attaching}
                        onClick={() => void attach(r.sessionId)}
                        className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                      >
                        {attaching && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        Attach
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
