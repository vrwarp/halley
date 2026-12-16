/**
 * Joy's board (editors and admins): every case by stage, oldest first; the way to the office log
 * (decision 68); Check now (the lights chain, one sentence, and who else had trouble).
 *
 * The developer's issue health board (admins, the same admin area): open help issues, people
 * affected, last seen, seen in the last hour, the outbox and why it waits, Check GitHub now, Help's
 * disk use and its one disk cap (decision 64), and where issues go.
 */
import { BrokenDayKit } from './BrokenDays.js';
import {
  HELP_STAGES,
  HELP_STAGE_LABELS_HELPER,
  type HelpBoard as Board,
  type HelpCheckNow,
  type HelpHealthBoard,
} from '@halley/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { helpApi, plainHelpError } from '../api.js';

const C = { border: '#CFE0D5', ink: '#1F3A2E', soft: '#4B6B5C', accent: '#2F5D4A', accentSoft: '#E3EEE7', note: '#FCEFD6', noteInk: '#7A4B00' };

function Box({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section data-testid={testId} className="rounded-2xl border bg-white p-4 text-sm" style={{ borderColor: C.border }}>
      <h2 className="text-sm font-semibold">{title}</h2>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function Btn({ children, onClick, testId, quiet, disabled }: { children: ReactNode; onClick: () => void; testId?: string; quiet?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className="min-h-10 rounded-xl px-3 text-sm font-semibold disabled:opacity-50"
      style={quiet ? { border: `1px solid ${C.border}`, color: C.ink } : { background: C.accent, color: 'white' }}
    >
      {children}
    </button>
  );
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–');

export function JoyBoard({ onOpenCase }: { onOpenCase: (id: string) => void }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<HelpCheckNow | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    helpApi.board().then(setBoard).catch((err) => setError(plainHelpError(err)));
  }, []);
  const runCheck = async () => {
    setChecking(true);
    try {
      setCheck(await helpApi.checkNow());
    } catch (err) {
      setCheck({ sentence: plainHelpError(err), others: '', lenses: [] });
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="flex flex-col gap-4" data-testid="help-board">
      <BrokenDayKit />
      <div className="grid gap-4 lg:grid-cols-3">
        <Box title="Is Halley the problem?" testId="help-check-now">
          <Btn testId="help-check-now-button" onClick={() => void runCheck()} disabled={checking}>
            {checking ? 'Checking…' : 'Check now'}
          </Btn>
          {check && (
            <>
              <p data-testid="help-check-sentence" className="mt-2 text-base" style={{ color: C.ink }}>
                {check.sentence}
              </p>
              <p className="mt-1" style={{ color: C.soft }}>
                {check.others}
              </p>
            </>
          )}
        </Box>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {/* Someone asked for a person: first, in their own row, with when they asked (fix round 1) */}
      {(board?.cards.filter((c) => c.askedPerson && c.stage !== 'told' && c.outcome !== 'sorted').length ?? 0) > 0 && (
        <section data-testid="help-board-asked" className="rounded-2xl border p-3" style={{ background: C.note, borderColor: '#F2D49B' }}>
          <h3 className="text-sm font-semibold" style={{ color: C.noteInk }}>
            Asked for a person
          </h3>
          <ul className="mt-2 grid gap-2 md:grid-cols-2">
            {board!.cards
              .filter((c) => c.askedPerson && c.stage !== 'told' && c.outcome !== 'sorted')
              .map((c) => (
                <li key={c.caseId}>
                  <button type="button" data-testid="help-board-asked-card" onClick={() => onOpenCase(c.caseId)} className="w-full rounded-xl border bg-white p-3 text-left" style={{ borderColor: '#F2D49B' }}>
                    <p className="text-sm font-semibold" style={{ color: C.noteInk }}>
                      {c.who} asked at {when(c.askedAt ?? c.updatedAt)}
                      {c.practice ? ' · Practice' : ''}
                    </p>
                    <p className="mt-1 text-sm" style={{ color: C.ink }}>
                      {c.tenSeconds}
                    </p>
                  </button>
                </li>
              ))}
          </ul>
        </section>
      )}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4" data-testid="help-board-stages">
        {HELP_STAGES.map((stage) => {
          // Stuck moments that went nowhere are counted under "Where people get stuck", not here
          const cards = board?.cards.filter((c) => c.stage === stage && !c.stuckOnly && !(c.askedPerson && c.stage !== 'told' && c.outcome !== 'sorted')) ?? [];
          return (
            <section key={stage} data-stage={stage} className="rounded-2xl p-3" style={{ background: '#F3F8F5' }}>
              <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: C.soft }}>
                {HELP_STAGE_LABELS_HELPER[stage]} · {cards.length}
              </h3>
              <ul className="mt-2 flex flex-col gap-2">
                {cards.map((c) => (
                  <li key={c.caseId}>
                    <button type="button" data-testid="help-board-card" onClick={() => onOpenCase(c.caseId)} className="w-full rounded-xl border bg-white p-3 text-left hover:bg-stone-50" style={{ borderColor: C.border }}>
                      <p className="font-mono text-xs font-semibold" style={{ color: C.accent }}>
                        {c.code}
                        {c.practice ? ' · Practice' : ''}
                        {c.askedPerson ? ' · asked for a person' : ''}
                        {c.outcome === 'sorted' ? ' · Sorted, not sent' : c.outcome === 'kept_back' ? ' · Kept back' : c.outcome === 'stuck_note' ? ' · hard to find' : ''}
                      </p>
                      <p className="mt-1 text-sm" style={{ color: C.ink }}>
                        {c.tenSeconds}
                      </p>
                      {c.same.length > 0 && (
                        <p className="mt-1 text-xs" style={{ color: C.soft }}>
                          Same problem: {c.same.map((s) => s.who).join(', ')}
                        </p>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** `canChange`: admins check GitHub and clear the outbox; editors see the same, read only. The disk cap is in Admin's Help settings (decision 64). */
export function IssueHealthBoard({ canChange = true }: { canChange?: boolean }) {
  const [board, setBoard] = useState<HelpHealthBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    helpApi
      .healthBoard()
      .then((b) => setBoard(b))
      .catch((err) => setError(plainHelpError(err)));
  }, []);
  const sync = async () => {
    setBusy(true);
    try {
      setBoard(await helpApi.syncGitHub());
    } catch (err) {
      setError(plainHelpError(err));
    } finally {
      setBusy(false);
    }
  };
  // Small amounts in KB, so the rolling logs can be seen being written (fix round 1: "logs 0 MB")
  const mb = (b: number) => (b < 1024 * 1024 ? `${Math.max(b > 0 ? 1 : 0, Math.round(b / 1024))} KB` : `${Math.round(b / (1024 * 1024))} MB`);
  return (
    <div className="flex flex-col gap-4" data-testid="help-health-board">
      <Box title="Help issues on GitHub">
        <div className="flex flex-wrap items-center gap-3">
          {canChange && (
            <Btn testId="help-sync-github" onClick={() => void sync()} disabled={busy}>
              {busy ? 'Checking…' : 'Check GitHub now'}
            </Btn>
          )}
          {board && <span style={{ color: C.soft }}>Issues go to {board.repo}.</span>}
        </div>
        {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs" data-testid="help-issues-table">
            <thead>
              <tr style={{ color: C.soft }}>
                <th className="py-1 pr-2">Issue</th>
                <th className="pr-2">Stage</th>
                <th className="pr-2">People</th>
                <th className="pr-2">Last seen</th>
                {/* Decision 59 cut the question; this is evidence: seen in the last hour */}
                <th className="pr-2">Seen in the last hour</th>
                {/* Each cell says how sure it is ("(likely)"), so the column is just "Cause" (fix round 5) */}
                <th className="pr-2">Cause</th>
              </tr>
            </thead>
            <tbody>
              {board?.issues.map((i) => (
                <tr key={i.id} className="border-t" style={{ borderColor: C.border }}>
                  <td className="py-1 pr-2">
                    {i.number ? (
                      <a href={i.url ?? '#'} target="_blank" rel="noreferrer" className="font-semibold underline">
                        #{i.number}
                      </a>
                    ) : (
                      'waiting'
                    )}{' '}
                    {i.title}
                  </td>
                  <td className="pr-2">{HELP_STAGE_LABELS_HELPER[i.stage]}{i.state === 'closed' ? ` (closed${i.closedReason ? `: ${i.closedReason.replace('_', ' ')}` : ''})` : ''}</td>
                  <td className="pr-2">{i.people} · {i.times}×</td>
                  <td className="pr-2">{when(i.lastAt)}</td>
                  {/* Fix round 3: "not since 03:46" rather than a bare no */}
                  <td className="pr-2">{i.stillHappening ? 'yes' : i.lastAt ? `not since ${new Date(i.lastAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : 'no'}</td>
                  <td className="pr-2">{i.hypothesis ? `${i.hypothesis.text} (${i.hypothesis.confidence.replace('_', ' ')})` : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {board?.issues.length === 0 && <p className="mt-2" style={{ color: C.soft }}>No help issues yet.</p>}
        </div>
      </Box>
      <Box title="The outbox" testId="help-outbox">
        {board?.outbox.filter((o) => o.state !== 'sent').length === 0 && <p style={{ color: C.soft }}>Nothing waiting. Everything reached GitHub.</p>}
        <ul className="flex flex-col gap-1.5">
          {board?.outbox
            .filter((o) => o.state !== 'sent')
            .map((o) => (
              <li key={o.id} data-testid="help-outbox-item">
                {o.kind.replace('_', ' ')} {o.caseCode ?? ''} · {o.reason ?? o.state}
                {canChange && (o.state === 'waiting' || o.state === 'held') && (
                  <button type="button" data-testid="help-outbox-retry" className="ml-2 underline" onClick={() => void helpApi.retryOutbox(o.id).then(setBoard).catch((err) => setError(plainHelpError(err)))}>
                    {o.state === 'waiting' ? 'Try now' : o.kind === 'open_issue' || o.kind === 'comment' ? 'Send without it' : 'Clear'}
                  </button>
                )}
              </li>
            ))}
        </ul>
      </Box>
      <Box title="Help's disk" testId="help-retention">
        {board && (
          <p>
            Help uses {mb(board.usage.bytes)} of {mb(board.usage.capBytes)} ({board.usage.cases} cases, logs {mb(board.usage.logsBytes)}, replays {mb(board.usage.replaysBytes)}).
          </p>
        )}
        {board && board.usage.logs.length > 0 && (
          <p data-testid="help-log-files" className="mt-1 text-xs" style={{ color: C.soft }}>
            Log files: {board.usage.logs.map((l) => `${l.component} ${l.files} ${l.files === 1 ? 'file' : 'files'} (${mb(l.bytes)})`).join(', ')}.
          </p>
        )}
        {board && board.replayShedding !== 'none' && (
          <p data-testid="help-replay-shedding" className="mt-1" style={{ color: '#7A4B00' }}>
            {board.replayShedding === 'a' ? 'New replays keep the steps and rebuilt screens, not the masked recording, until there is room again.' : 'New replays keep only the steps and the logs until there is room again.'}
          </p>
        )}
        {!canChange && (
          <p className="mt-2 text-xs" style={{ color: C.soft }} data-testid="help-dev-sections-readonly">
            Only admins can change these.
          </p>
        )}
        {board && (
          <p className="mt-2 text-xs" style={{ color: C.soft }} data-testid="help-retention-helpCapMb">
            {/* Fix round 5: one sentence about changing it (editors read "Only admins can change these.") */}
            The cap is {mb(board.usage.capBytes)}; the oldest goes first.{canChange ? ' Change it in Admin, Halley Help.' : ''}
          </p>
        )}
      </Box>
    </div>
  );
}
