/**
 * The Help board (editors and admins): Halley's status in one line, what is waiting to reach GitHub
 * (only when something is), and every report, newest first, with its GitHub issue.
 */
import { type HelpBoard as Board, type HelpCase } from '@halley/shared';
import { useEffect, useState } from 'react';
import { helpApi, plainHelpError } from '../api.js';
import { useHelp } from '../HelpProvider.js';

const C = { border: '#CFE0D5', ink: '#1F3A2E', soft: '#4B6B5C', accent: '#2F5D4A', note: '#FCEFD6', noteInk: '#7A4B00' };

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** "#119 · Open", "#119 · Closed", "Waiting to reach GitHub", or "Not sent". */
export function issueWords(issue: HelpCase['issue']): string {
  if (!issue) return 'Not sent';
  if (issue.number === null) return 'Waiting to reach GitHub';
  return `#${issue.number} · ${issue.state === 'closed' ? 'Closed' : 'Open'}`;
}

export function HelpBoard({ onOpenCase }: { onOpenCase: (id: string) => void }) {
  const admin = useHelp().status?.role === 'admin';
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    helpApi.board().then(setBoard).catch((err) => setError(plainHelpError(err)));
    helpApi
      .checkNow()
      .then((c) => setStatus(c.sentence))
      .catch((err) => setStatus(plainHelpError(err)));
  }, []);
  const run = async (fn: () => Promise<Board>) => {
    setBusy(true);
    try {
      setBoard(await fn());
    } catch (err) {
      setError(plainHelpError(err));
    } finally {
      setBusy(false);
    }
  };
  const tryNow = () =>
    run(async () => {
      let next = board!;
      for (const item of board!.outbox) next = await helpApi.retryOutbox(item.id);
      return next;
    });
  const waiting = board?.outbox ?? [];
  const reports = new Set(waiting.map((o) => o.caseCode ?? o.id)).size;
  return (
    <div className="flex flex-col gap-4" data-testid="help-board">
      <p data-testid="help-board-status" className="text-base" style={{ color: C.ink }}>
        {status ?? 'Checking Halley…'}
      </p>
      {waiting.length > 0 && (
        <p data-testid="help-board-outbox" className="rounded-2xl px-4 py-3 text-sm" style={{ background: C.note, color: C.noteInk }}>
          {reports} {reports === 1 ? 'report is' : 'reports are'} waiting to reach GitHub: {waiting[0]!.reason ?? 'not tried yet'}
          {admin && (
            <>
              {' · '}
              <button type="button" data-testid="help-outbox-retry" disabled={busy} className="font-semibold underline disabled:opacity-50" onClick={() => void tryNow()}>
                Try now
              </button>
            </>
          )}
        </p>
      )}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <section>
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">Reports</h2>
          {admin && (
            <button type="button" data-testid="help-sync-github" disabled={busy} className="text-xs underline disabled:opacity-50" style={{ color: C.soft }} onClick={() => void run(() => helpApi.syncGitHub())}>
              {busy ? 'Checking…' : 'Check GitHub now'}
            </button>
          )}
        </div>
        {board && board.cases.length === 0 && <p className="text-sm" style={{ color: C.soft }}>No reports yet.</p>}
        <ul className="flex flex-col divide-y rounded-2xl border bg-white" style={{ borderColor: C.border }} data-testid="help-board-list">
          {board?.cases.map((c) => (
            <li key={c.id} data-testid="help-board-row" className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3 text-sm" style={{ borderColor: C.border }}>
              <button type="button" data-testid="help-board-open" onClick={() => onOpenCase(c.id)} className="min-w-0 flex-1 text-left font-semibold underline-offset-4 hover:underline" style={{ color: C.ink }}>
                {c.summary}
              </button>
              <span style={{ color: C.soft }}>
                {c.person?.name ?? c.onBehalfOf ?? 'Not signed in'} · {when(c.createdAt)}
              </span>
              {c.issue?.number && c.issue.url ? (
                <a data-testid="help-board-issue" href={c.issue.url} target="_blank" rel="noreferrer" className="font-semibold underline" style={{ color: C.accent }}>
                  {issueWords(c.issue)}
                </a>
              ) : (
                <span data-testid="help-board-issue" style={{ color: C.soft }}>
                  {issueWords(c.issue)}
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
