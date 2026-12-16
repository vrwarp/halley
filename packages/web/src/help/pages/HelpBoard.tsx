/**
 * Joy's board (editors and admins): every case by stage, oldest first; New case for… (pick the
 * person, see their recent cases and the failures Halley saw, or type the code they read out);
 * Check now (the lights chain, one sentence, and who else had trouble); known problems right now.
 *
 * The developer's issue health board (admins, the same admin area): open help issues, people
 * affected, last seen, still happening, the outbox and why it waits, Check GitHub now, Help's disk
 * use and the retention settings (decision 10), and where issues go.
 */
import { BrokenDayKit } from './BrokenDays.js';
import {
  HELP_STAGES,
  HELP_STAGE_LABELS_HELPER,
  type HelpBoard as Board,
  type HelpCheckNow,
  type HelpHealthBoard,
  type HelpPersonFailures,
  type HelpRetention,
} from '@halley/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { helpApi, plainHelpError } from '../api.js';
import { getRecorder } from '../instance.js';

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
        <NewCaseFor onOpenCase={onOpenCase} />
        <Box title="Known problems right now" testId="help-known-now">
          {board?.known.length === 0 && <p style={{ color: C.soft }}>None open.</p>}
          <ul className="flex flex-col gap-1.5">
            {board?.known.map((k) => (
              <li key={k.issueId}>
                <span className="font-medium">{k.title}</span> · {k.people} {k.people === 1 ? 'person' : 'people'} · last {when(k.lastAt)}
                {k.workaround ? <span style={{ color: C.soft }}> · For now: {k.workaround}</span> : null}
              </li>
            ))}
          </ul>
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

/**
 * "Someone rang or emailed you?": one box for filing for someone (fix round 1: it used to be two,
 * "New case for…" and "File help for someone"). Pick the person (their recent cases and the failures
 * Halley saw appear), or type their name; the code they read out; what happened in their words; and
 * the email it came in with, if any.
 */
function NewCaseFor({ onOpenCase }: { onOpenCase: (id: string) => void }) {
  const [people, setPeople] = useState<Array<{ email: string; name: string }>>([]);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [words, setWords] = useState('');
  const [emailId, setEmailId] = useState('');
  const [inbound, setInbound] = useState<Array<{ id: string; from: string; subject: string }>>([]);
  const [info, setInfo] = useState<HelpPersonFailures | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    helpApi.people().then(setPeople).catch((err) => console.warn('[halley] help: the people list could not be read', err));
    helpApi.inboundEmails().then(setInbound).catch((err) => console.warn('[halley] help: the emails could not be read', err));
  }, []);
  useEffect(() => {
    if (!email) return setInfo(null);
    helpApi.personFailures(email).then(setInfo).catch((err) => setError(plainHelpError(err)));
  }, [email]);
  const open = async () => {
    setError(null);
    try {
      const w = words.trim();
      const c = emailId
        ? await helpApi.fileCase({
            code: code.trim() || getRecorder().newReferenceCode(),
            moment: 'broken',
            source: 'email',
            ...(email ? { forPerson: email } : { onBehalfOf: name.trim() || 'Someone who emailed' }),
            ...(w ? { words: w } : {}),
            inboundEmailId: emailId,
            sentByPerson: true,
          })
        : await helpApi.newCaseFor({ ...(email ? { email } : {}), ...(name.trim() ? { name: name.trim() } : {}), ...(code.trim() ? { code: code.trim() } : {}), ...(w ? { words: w } : {}) });
      onOpenCase(c.id);
    } catch (err) {
      setError(plainHelpError(err));
    }
  };
  return (
    <Box title="Someone rang or emailed you?" testId="help-new-case-for">
      <select aria-label="Who it is for" value={email} onChange={(e) => setEmail(e.target.value)} className="min-h-10 w-full rounded-xl border px-2" style={{ borderColor: C.border }}>
        <option value="">Pick a person…</option>
        {people.map((p) => (
          <option key={p.email} value={p.email}>
            {p.name}
          </option>
        ))}
      </select>
      {!email && <input aria-label="Or their name" placeholder="Or their name" value={name} onChange={(e) => setName(e.target.value)} className="mt-2 min-h-10 w-full rounded-xl border px-2" style={{ borderColor: C.border }} />}
      {info && (
        <div className="mt-2 text-xs" data-testid="help-person-failures">
          {info.cases.length > 0 && <p className="font-semibold">Their recent cases</p>}
          <ul>
            {info.cases.map((c) => (
              <li key={c.id}>
                <button type="button" className="underline" onClick={() => onOpenCase(c.id)}>
                  {c.code}
                </button>{' '}
                {c.summary} · {when(c.createdAt)}
              </li>
            ))}
          </ul>
          <p className="mt-1 font-semibold">What Halley saw go wrong for them</p>
          {info.failures.length === 0 ? <p style={{ color: C.soft }}>Nothing in the last day.</p> : null}
          <ul>
            {info.failures.map((f, i) => (
              <li key={i}>
                {when(f.at)}: {f.line}
              </li>
            ))}
          </ul>
          <p className="mt-1" style={{ color: C.soft }}>
            Their device adds its notes from the last few minutes the next time they open Halley.
          </p>
        </div>
      )}
      <input aria-label="The code they read out" placeholder="The code they read out (optional)" value={code} onChange={(e) => setCode(e.target.value)} className="mt-2 min-h-10 w-full rounded-xl border px-2 font-mono" style={{ borderColor: C.border }} />
      <textarea aria-label="What happened, in their words" placeholder="What happened, in their words (optional)" value={words} onChange={(e) => setWords(e.target.value)} rows={2} className="mt-2 w-full rounded-xl border p-2" style={{ borderColor: C.border }} />
      {inbound.length > 0 && (
        <select aria-label="The email it came in with (optional)" value={emailId} onChange={(e) => setEmailId(e.target.value)} className="mt-2 min-h-10 w-full rounded-xl border px-2" style={{ borderColor: C.border }}>
          <option value="">No email</option>
          {inbound.map((m) => (
            <option key={m.id} value={m.id}>
              {m.from}: {m.subject}
            </option>
          ))}
        </select>
      )}
      {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
      <div className="mt-2">
        <Btn testId="help-new-case-open" disabled={!email && !name.trim() && !code.trim()} onClick={() => void open()}>
          Open the case
        </Btn>
      </div>
    </Box>
  );
}

/** `canChange`: admins check GitHub, clear the outbox and save retention; editors see the same, read only. */
export function IssueHealthBoard({ canChange = true }: { canChange?: boolean }) {
  const [board, setBoard] = useState<HelpHealthBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ret, setRet] = useState<HelpRetention | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    helpApi
      .healthBoard()
      .then((b) => {
        setBoard(b);
        setRet(b.retention);
      })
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
  // For editors, plain text: a box looks like something they could type in (fix round 3)
  const field = (k: keyof HelpRetention, label: string) =>
    !canChange ? (
      <p key={k} className="text-xs" data-testid={`help-retention-${k}`}>
        <span className="font-medium">{label}:</span> {ret?.[k] ?? '-'}
      </p>
    ) : (
    <label key={k} className="text-xs font-medium">
      {label}
      <input
        type="number"
        value={ret?.[k] ?? ''}
        readOnly={!canChange}
        onChange={(e) => setRet((r) => (r ? { ...r, [k]: Number(e.target.value) } : r))}
        className="mt-1 block min-h-9 w-full rounded-lg border px-2"
        style={{ borderColor: C.border }}
      />
    </label>
  );
  return (
    <div className="flex flex-col gap-4" data-testid="help-health-board">
      <Box title="Help issues on GitHub">
        <div className="flex flex-wrap items-center gap-3">
          {canChange && (
            <Btn testId="help-sync-github" onClick={() => void sync()} disabled={busy}>
              {busy ? 'Checking…' : 'Check GitHub now'}
            </Btn>
          )}
          {board && <span style={{ color: C.soft }}>Issues go to {board.repo}. Briefs marked useful: {board.briefExamples.up} 👍, {board.briefExamples.down} 👎.</span>}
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
                <th className="pr-2">Still happening?</th>
                <th className="pr-2">Likely cause</th>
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
      <Box title="Help's disk and retention" testId="help-retention">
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
        {ret && (
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {field('deviceMinutes', 'Device: minutes kept')}
            {field('deviceMb', 'Device: MB kept')}
            {field('frozenCaseDays', 'Device: frozen cases, days')}
            {field('logDays', 'Logs: days')}
            {field('logMb', 'Logs: MB')}
            {field('caseDays', 'Cases: days')}
            {field('caseDaysAfterClose', 'Cases: days after the issue closes')}
            {field('replayDays', 'Replays: days')}
            {field('replayCaseMb', 'One replay: MB at most')}
            {field('helpCapMb', 'Help cap: MB (oldest replays go first)')}
          </div>
        )}
        <div className={canChange ? 'mt-2 flex items-center gap-2' : 'hidden'}>
          <Btn
            quiet
            testId="help-retention-save"
            onClick={() =>
              void helpApi
                .saveRetention(ret ?? {})
                .then((r) => {
                  setRet(r);
                  setNotice('Saved.');
                })
                .catch((err) => setNotice(plainHelpError(err)))
            }
          >
            Save retention
          </Btn>
          {notice && <span className="text-xs">{notice}</span>}
        </div>
      </Box>
    </div>
  );
}
