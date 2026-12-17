/**
 * A case's three renderings in the app:
 *
 * - `PersonPanel`: the tracker line, the ending message with **Try again**,
 *   the thank-you trail, what was sent and the "what leaves" note with the exact text;
 * - `JoyPanel` (editors and admins): the 10-second card, steps as plain sentences, what was already
 *   tried, suggested replies in two lengths, one reply for everyone with the same problem, Send to
 *   the developer, Sorted, and one message box (a reply, or an email or call notes they sent);
 * - `DeveloperPanel` (admins): the brief in its fixed shape, the stitched trace, the unmasked trail,
 *   the issue (its GitHub number is shown here only), approving the ending message and Copy
 *   everything for my coding agent.
 */
import {
  HELP_CONFIDENCE_WORDS,
  HELP_GOALS,
  isHelpGoalId,
  replayCheckLine,
  replayCheckProvesFix,
  replayCheckNotProof,
  personCompletenessLine,
  inFrontOfHalley,
  HELP_ANSWERING_AGAIN_MESSAGE,
  HELP_APPROVE_WAITS_LINE,
  noReplayLine,
  HELP_CHANGED_MAX,
  type HelpCaseDetail,
  type HelpDeveloperCase,
  type HelpJoyCard,
  type HelpReceipt,
  type HelpTracker,
} from '@halley/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { helpApi, plainHelpError } from '../api.js';
import { useHelp } from '../HelpProvider.js';

const C = { border: '#CFE0D5', ink: '#1F3A2E', soft: '#4B6B5C', accent: '#2F5D4A', accentSoft: '#E3EEE7', note: '#FCEFD6', noteInk: '#7A4B00' };

function Section({ title, children, testId, tone }: { title: string | null; children: ReactNode; testId?: string; tone?: 'note' }) {
  return (
    <section data-testid={testId} className="rounded-2xl border p-5 text-sm" style={{ borderColor: C.border, background: tone === 'note' ? C.note : '#FFFFFF' }}>
      {title && <h2 className="text-sm font-semibold">{title}</h2>}
      <div className={title ? 'mt-2' : undefined}>{children}</div>
    </section>
  );
}

function Button({ children, onClick, testId, quiet, disabled }: { children: ReactNode; onClick: () => void; testId?: string; quiet?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className="min-h-11 rounded-2xl px-4 text-sm font-semibold disabled:opacity-50"
      style={quiet ? { border: `1px solid ${C.border}`, color: C.ink, background: '#FFFFFF' } : { background: C.accent, color: '#FFFFFF' }}
    >
      {children}
    </button>
  );
}

async function copy(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard) await navigator.clipboard.writeText(text);
}

// ---------------------------------------------------------------------------------------------
// For the person
// ---------------------------------------------------------------------------------------------

export function PersonPanel({ detail, onOpenSession, onChanged }: { detail: HelpCaseDetail; onOpenSession: (id: string) => void; onChanged: () => void }) {
  const help = useHelp();
  const [tracker, setTracker] = useState<HelpTracker | null>(null);
  const [receipt, setReceipt] = useState<HelpReceipt | null>(null);
  const [exact, setExact] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Decision 73: a stuck note stays quiet for the person, even once the office passed it on: what the
  // office sees, and nothing about GitHub once it went (nothing false either)
  const quietStuck = detail.moment === 'stuck' || receipt?.outward.state === 'not_sent';
  const hideOutward = detail.moment === 'stuck' && receipt?.outward.state !== 'not_sent';
  // The office logged it, or an email made it: no device of theirs, so no list of what came from one (fix round 11)
  const noDevice = detail.source === 'office_log' || detail.source === 'email' || Boolean(detail.onBehalfOf);
  // Gone to the developer: the receipt is in the past tense (fix round 11: "What was sent" before it went)
  const went = Boolean(receipt && (receipt.confirmed || tracker?.stage !== 'received' || receipt.outward.state === 'sent'));
  useEffect(() => {
    helpApi.tracker(detail.code).then(setTracker).catch((err) => setError(plainHelpError(err)));
    helpApi.receipt(detail.code).then(setReceipt).catch((err) => console.warn('[halley] help: the receipt could not be read', err));
  }, [detail.code, detail.updatedAt]);
  const tryAgain = () => {
    const t = tracker?.fixed?.tryAgain;
    // Back to the exact draft and step; with no draft, back to the start
    if (!t?.sessionId && !t?.goalId) {
      window.location.assign('/');
      return;
    }
    if (t.sessionId) onOpenSession(t.sessionId);
    // The strip and the outline on the step that failed ("Tap Publish"), straight away (fix round 1)
    if (t.goalId && isHelpGoalId(t.goalId)) help.walk(t.goalId, Math.min(t.step ?? 0, HELP_GOALS[t.goalId].steps.length - 1), detail.code);
  };
  if (!tracker) return error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null;
  return (
    <>
      <p data-testid="help-tracker-line" className="text-base font-medium" style={{ color: C.ink }}>
        {tracker.line}
      </p>
      {tracker.people > 1 && (
        <p className="text-sm" style={{ color: C.soft }}>
          {tracker.people} people have had this problem. Each report helps.
        </p>
      )}
      {tracker.fixed && (
        // Decision 91: no "What changed" heading when Sam wrote no sentence (fix round 7)
        <Section title={tracker.fixed.changed ? 'What changed' : null} testId="help-fixed-message" tone="note">
          {/* Decision 72: said once; the tracker line above already says the one ending (fix round 5) */}
          {tracker.fixed.text !== tracker.line && (
            <p className="text-base" style={{ color: C.ink }}>
              {tracker.fixed.text}
            </p>
          )}
          {/* Decision 91: Sam's one sentence of what changed, when he wrote one */}
          {tracker.fixed.changed && (
            <p data-testid="help-what-changed" className="text-base" style={{ color: C.ink }}>
              {tracker.fixed.changed}
            </p>
          )}
          <p data-testid="help-thanks" className="mt-1 font-medium" style={{ color: C.noteInk }}>
            {tracker.fixed.thanks}
          </p>
          {/* Decision 72: a stuck case has no failed step, so no Try again */}
          {tracker.fixed.tryAgain && (
            <div className="mt-3">
              <Button testId="help-try-again" onClick={tryAgain}>
                Try again
              </Button>
            </div>
          )}
        </Section>
      )}
      {receipt && (
        <Section title={quietStuck ? 'What the office sees' : went ? 'What was sent' : 'What will be sent'} testId="help-case-receipt">
          <p className="leading-relaxed whitespace-pre-line">{receipt.sentence}</p>
          {/* The person's words, past tense once sent, a circle for "not yet" (fix round 3: no "goal ×");
              nothing about the developer while nothing goes to them (fix round 4) */}
          {!quietStuck && !noDevice && (
            <p className="mt-2 text-xs" style={{ color: C.soft }} data-testid="help-case-meter">
              {personCompletenessLine(receipt.completeness.items, help.status?.developerName ?? 'the developer', went)}
            </p>
          )}
          {receipt.attachments.length > 0 && (
            <ul className="mt-2 flex flex-col gap-2">
              {receipt.attachments.map((a) => (
                <li key={a.id}>
                  <img alt="Your screenshot" className="max-h-48 rounded-xl" src={helpApi.attachmentUrl(detail.code, a.id)} />
                </li>
              ))}
            </ul>
          )}
          {/* Only once it went: before, "The rest went." isn't true yet (fix round 10) */}
          {!hideOutward && receipt.outward.state === 'sent' && (receipt.outward.held ?? []).length > 0 && (
            <p data-testid="help-case-held" className="mt-2 text-sm" style={{ color: C.noteInk }}>
              Kept in Halley (the export gate left it out of what went to GitHub): {(receipt.outward.held ?? []).map((h) => h.field).join(', ')}. The rest went.
            </p>
          )}
          {!hideOutward && (
          <button type="button" data-testid="help-case-what-leaves" onClick={() => setExact((v) => !v)} className="mt-3 text-left text-xs underline-offset-4 hover:underline" style={{ color: C.soft }}>
            {receipt.outward.line} {receipt.outward.body ? (exact ? 'Hide' : 'See exactly what went') : ''}
          </button>
          )}
          {!hideOutward && exact && receipt.outward.body && <pre className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[#FAF9F7] p-2 text-xs">{`${receipt.outward.title}\n${receipt.outward.labels.join(', ')}\n\n${receipt.outward.body}`}</pre>}
        </Section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// For Joy
// ---------------------------------------------------------------------------------------------

export function JoyPanel({ detail, onChanged }: { detail: HelpCaseDetail; onChanged: () => void }) {
  const help = useHelp();
  const [card, setCard] = useState<HelpJoyCard | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const [sendReason, setSendReason] = useState('');
  const load = () => helpApi.card(detail.code).then(setCard).catch((err) => setNotice(plainHelpError(err)));
  useEffect(() => {
    void load();
    // the card follows the case
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.code, detail.updatedAt]);
  if (!card) return notice ? <p className="text-sm text-red-700">{notice}</p> : null;
  const act = async (fn: () => Promise<unknown>, done: string | ((r: unknown) => string)) => {
    try {
      const r = await fn();
      setNotice(typeof done === 'string' ? done : done(r));
      await load();
      onChanged();
    } catch (err) {
      setNotice(plainHelpError(err));
    }
  };
  const everyone = [card.caseId, ...card.same.map((s) => s.caseId)];
  // Fix round 4: say what went; never "Sent" while the gate holds it, and say when it held her reason
  const sentWords = (r: unknown): string => {
    const res = (r ?? {}) as { result?: string; held?: Array<{ field: string; reason: string }> };
    const developer = help.status?.developerName ?? 'the developer';
    if (res.result === 'held') return `Not sent yet: the export gate is holding it until an admin looks at it.`;
    const reason = res.held?.find((h) => h.field === 'office reason');
    return reason ? `Sent to ${developer}. Your reason wasn't sent: it had ${reason.reason} in it.` : `Sent to ${developer}.`;
  };
  return (
    <Section title="For the helper" testId="help-joy-card">
      <p data-testid="help-joy-ten-seconds" className="text-base font-medium" style={{ color: C.ink }}>
        {card.tenSeconds}
      </p>
      {card.steps.length > 0 && (
        <ol className="mt-2 list-decimal pl-5" data-testid="help-joy-steps">
          {card.steps.map((s, i) => (
            <li key={`${s}-${i}`}>{s}</li>
          ))}
        </ol>
      )}
      {card.fixed && (
        <p className="mt-3 rounded-xl p-3" style={{ background: C.accentSoft }} data-testid="help-joy-fixed">
          {card.fixed.approvedAt ? 'They have been told: ' : 'The message waiting for approval: '}“{card.fixed.text}”
        </p>
      )}
      {/* Decision 51: email only, so one suggested reply, an email (no text-message version) */}
      <div className="mt-4 rounded-xl border p-3" style={{ borderColor: C.border }}>
        <p className="text-xs font-semibold">Suggested reply</p>
        <p className="mt-1 whitespace-pre-wrap" data-testid="help-joy-reply-email">{card.replies.email}</p>
        <button type="button" className="mt-1 text-xs underline" onClick={() => void copy(card.replies.email)}>
          Copy
        </button>
      </div>
      {/* Nobody signed in (the /help page): there is no one to reply to in Halley (fix round 3) */}
      {card.who.startsWith('Someone') && (
        <p data-testid="help-joy-no-reply" className="mt-4 text-sm" style={{ color: C.soft }}>
          No one to reply to in Halley: they weren't signed in. If they ring, ask for code {card.code}.
        </p>
      )}
      {/* One message box on the case (fix round 4): a reply in Halley, or what they sent you, kept on the case */}
      <label className="mt-4 block text-xs font-medium" htmlFor="help-joy-reply">
        {card.who.startsWith('Someone') ? 'What they emailed or told you on the phone' : `A message${card.same.length > 0 ? ` (to ${card.who} or to everyone with this problem)` : ''}, or what they emailed or told you on the phone`}
      </label>
      <textarea id="help-joy-reply" value={reply} onChange={(e) => setReply(e.target.value)} rows={2} className="mt-1 w-full rounded-xl border p-2" style={{ borderColor: C.border }} />
      <div className="mt-1 flex flex-wrap gap-2">
        {!card.who.startsWith('Someone') && (
          <Button disabled={!reply.trim()} onClick={() => void act(() => helpApi.reply([card.caseId], reply), 'Replied.').then(() => setReply(''))}>
            Reply to {card.who.split(' ')[0]}
          </Button>
        )}
        {!card.who.startsWith('Someone') && card.same.length > 0 && (
          <Button testId="help-joy-reply-everyone" quiet disabled={!reply.trim()} onClick={() => void act(() => helpApi.reply(everyone, reply), `Replied to ${everyone.length} people.`).then(() => setReply(''))}>
            One reply for everyone ({[card.who, ...card.same.map((s) => s.who)].join(', ')})
          </Button>
        )}
        {(['email', 'call'] as const).map((k) => (
          <Button key={k} quiet disabled={!reply.trim()} onClick={() => void act(() => helpApi.forward(card.caseId, k, reply), 'Added to the case. It stays in Halley.').then(() => setReply(''))}>
            {k === 'email' ? 'Add as an email they sent' : 'Add as call notes'}
          </Button>
        ))}
      </div>
      {/* Decision 45: a short reason of the office's own goes with it, through the export gate */}
      {!card.issue && (
        <label className="mt-4 block text-xs font-medium" htmlFor="help-joy-send-reason">
          Why are you sending this to the developer? (optional; it goes to GitHub without names)
          <input id="help-joy-send-reason" data-testid="help-joy-send-reason" value={sendReason} maxLength={300} onChange={(e) => setSendReason(e.target.value)} className="mt-1 block min-h-10 w-full rounded-xl border px-2 font-normal" style={{ borderColor: C.border }} />
        </label>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {/* Decision 32: a stuck case too, by hand (it never goes by itself) */}
        {!card.issue && (
          <Button testId="help-joy-send" onClick={() => void act(() => helpApi.sendToDeveloper(card.caseId, sendReason.trim() || undefined), sentWords)}>
            Send to the developer
          </Button>
        )}
        {!card.issue && card.outcome !== 'sorted' && (
          <Button quiet testId="help-joy-sorted" onClick={() => void act(() => helpApi.sorted(card.caseId), 'Marked as sorted.')}>
            Sorted, no need to send
          </Button>
        )}
      </div>
      {notice && <p className="mt-2 text-xs" style={{ color: C.accent }}>{notice}</p>}
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// For the developer
// ---------------------------------------------------------------------------------------------

/**
 * Admins: the developer's view, in two parts (fix round 1, between Joy's "fold it away" and the
 * developer's "put it first"): a one-line bar at the top of the case (the triage line, the issue and
 * Copy everything for my coding agent), and the full brief, GitHub and the trace folded at the bottom.
 */
export function DeveloperBar({ detail, developer }: { detail: HelpCaseDetail; developer: string }) {
  const [dev, setDev] = useState<HelpDeveloperCase | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    helpApi
      .developerCase(detail.code)
      .then(setDev)
      .catch((err) => setNotice(plainHelpError(err)));
  }, [detail.code, detail.updatedAt]);
  if (!dev) return notice ? <p className="text-sm text-red-700">{notice}</p> : null;
  return (
    <div data-testid="help-dev-bar" className="rounded-2xl border bg-white px-4 py-3 text-sm" style={{ borderColor: C.border }}>
      <p className="text-xs font-semibold" style={{ color: C.soft }}>
        For {developer}
        {dev.issue?.number ? (
          <>
            {' · '}
            <a className="underline" href={dev.issue.url ?? '#'} target="_blank" rel="noreferrer">
              #{dev.issue.number}
            </a>
          </>
        ) : null}
      </p>
      <p className="mt-1" style={{ color: C.ink }}>
        {dev.brief.triage}
      </p>
      <button type="button" className="mt-1 text-xs font-semibold underline" style={{ color: C.accent }} onClick={() => void copy(dev.forCodingAgent).then(() => setNotice('Copied. Paste it to your coding agent.'))}>
        Copy everything for my coding agent
      </button>
      {notice && <span className="ml-2 text-xs">{notice}</span>}
    </div>
  );
}

export function DeveloperPanel({ detail, onChanged }: { detail: HelpCaseDetail; onChanged: () => void }) {
  const [dev, setDev] = useState<HelpDeveloperCase | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [changed, setChanged] = useState('');
  const load = () => helpApi.developerCase(detail.code).then(setDev).catch((err) => setNotice(plainHelpError(err)));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.code, detail.updatedAt]);
  if (!dev) return notice ? <p className="text-sm text-red-700">{notice}</p> : null;
  const b = dev.brief;
  const row = (label: string, value: ReactNode) => (
    <div className="grid grid-cols-[9rem_1fr] gap-2 border-t py-1.5" style={{ borderColor: C.border }}>
      <dt className="text-xs font-semibold" style={{ color: C.soft }}>
        {label}
      </dt>
      <dd>{value}</dd>
    </div>
  );
  const fixed = dev.issue?.fixedMessage ?? null;
  // Decision 71: a stuck case skips the replay check, as decision 43's failures in front of Halley do
  const stuckIssue = Boolean(dev.issue?.labels.includes('help:stuck'));
  // Decision 96: only those (a case where nothing failed uses "Can't be replayed, send anyway")
  const approvable = stuckIssue || replayCheckProvesFix(dev.issue?.replayCheck);
  return (
    <div className="flex flex-col gap-4" data-testid="help-developer">
      <Section title="The brief" testId="help-brief">
        <p data-testid="help-brief-triage" className="font-medium" style={{ color: C.ink }}>
          {b.triage}
        </p>
        <dl className="mt-2">
          {row('Goal', `${b.goal.text} (${b.goal.confidence === 'confirmed' ? 'confirmed by the reporter' : b.goal.confidence})`)}
          {row('What happened', b.whatHappened)}
          {b.expected && row('Expected', b.expected)}
          {/* Not drawn empty (fix round 9: an office-log case has no device, so no steps or evidence) */}
          {b.steps.length > 0 && row('Steps', <ol className="list-decimal pl-5">{b.steps.map((s, i) => <li key={`${s}-${i}`}>{s}</li>)}</ol>)}
          {b.evidence.length > 0 && row('Evidence', <ul>{b.evidence.map((e, i) => <li key={i}>{e.text} <span style={{ color: C.soft }}>({e.seen === 'live' ? 'seen live' : 'filled in afterwards'}{e.ref ? ` · ${e.ref}` : ''})</span></li>)}</ul>)}
          {row('Already tried', b.alreadyTried.length ? <ul>{b.alreadyTried.map((t) => <li key={t}>{t}</li>)}</ul> : 'Nothing')}
          {row('Suspected component', b.component)}
          {row('Likely cause', `${b.likelyCause.text} (${HELP_CONFIDENCE_WORDS[b.likelyCause.confidence]})${b.likelyCause.codeArea ? ` · ${b.likelyCause.codeArea}` : ''}`)}
          {row('Questions', b.questions.length ? <ul>{b.questions.map((q) => <li key={q}>{q}</li>)}</ul> : 'None')}
          {row('They think', b.personThinks ?? 'Not asked')}
          {/* Never "confirmed" beside a goal that was only guessed (fix round 3) */}
          {row('Brief', b.confirmedBy !== 'reporter' ? 'Agent-written, not confirmed' : b.goal.confidence === 'confirmed' ? 'Confirmed by the reporter' : 'Read and sent by the reporter; the goal was not confirmed')}
          {row('Would prove it', b.wouldProve)}
          {row('Severity', b.severity.words)}
          {row('Since last good', b.sinceLastGood ?? 'Not known')}
          {row('Completeness', dev.completeness.line)}
        </dl>
        {/* Nothing to replay on a rehearsal, a failure in front of Halley or a stuck case (fix round 6) */}
        {!dev.noReplay && (
          <p className="mt-3 text-xs" style={{ color: C.soft }} data-testid="help-dev-repro">
            Reproduce it: <code>pnpm repro --case {detail.code}</code> (typed text becomes placeholders; nothing personal is in it).
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button testId="help-copy-for-agent" onClick={() => void copy(dev.forCodingAgent).then(() => setNotice('Copied. Paste it to your coding agent.'))}>
            Copy everything for my coding agent
          </Button>
        </div>
      </Section>
      <Section title="GitHub" testId="help-dev-issue">
        {dev.issue ? (
          <>
            <p>
              {dev.issue.number ? (
                <a className="font-semibold underline" href={dev.issue.url ?? '#'} target="_blank" rel="noreferrer" data-testid="help-dev-issue-number">
                  #{dev.issue.number}
                </a>
              ) : (
                'Waiting to open'
              )}{' '}
              · {dev.issue.title} · {dev.issue.people} {dev.issue.people === 1 ? 'person' : 'people'}, {dev.issue.times} {dev.issue.times === 1 ? 'time' : 'times'} · fingerprint <code>{dev.issue.fingerprint}</code> (v{dev.issue.fingerprintV})
            </p>
            {/* Decision 43: in front of Halley there is no code fix to replay: one plain message instead
                (an outage ends by itself, decision 88: one ending, so no button for it) */}
            {inFrontOfHalley(dev.issue) && !detail.outage && dev.issue.state !== 'closed' && !fixed?.approvedAt && (
              <div className="mt-3 rounded-xl p-3" style={{ background: C.note }} data-testid="help-dev-answering-again">
                {/* The server's own reason, never a second guess here (fix round 9: an office-log case read "in front of Halley") */}
                {dev.noReplay === 'no replay check (in front of Halley)' && <p>The failure was in front of Halley: there is no code fix to replay.</p>}
                <Button testId="help-answering-again" onClick={() => void helpApi.answeringAgain(dev.issue!.id).then(load).then(onChanged).catch((err) => setNotice(plainHelpError(err)))}>
                  Tell them: “{HELP_ANSWERING_AGAIN_MESSAGE}”
                </Button>
              </div>
            )}
            {fixed && (
              <div className="mt-3 rounded-xl p-3" style={{ background: C.note }} data-testid="help-dev-fixed">
                {stuckIssue && <p className="text-xs" style={{ color: C.soft }} data-testid="help-dev-no-replay">A stuck case: nothing broke, so there is nothing to replay.</p>}
                <p className="font-medium">The message to send:</p>
                <p className="mt-1">{[fixed.text, fixed.changed, fixed.thanks].filter(Boolean).join(' ')}</p>
                {/* Once it went, the instruction to run the replay is history: show the outcome only (fix round 3) */}
                {!(fixed.approvedAt && !dev.issue.replayCheck) && !stuckIssue && (
                  <p data-testid="help-dev-replay-check" className="mt-2 font-medium" style={{ color: dev.issue.replayCheck?.state === 'fails' || replayCheckNotProof(dev.issue.replayCheck) ? '#B42318' : C.ink }}>
                    {replayCheckLine(dev.issue.replayCheck ?? null, detail.code, dev.noReplay)}
                  </p>
                )}
                {fixed.approvedAt ? (
                  <p className="mt-1 text-xs" style={{ color: C.soft }} data-testid="help-dev-fixed-sent">
                    Approved by {fixed.approvedBy}; it went out.
                    {fixed.sentAnyway ? ` ${dev.issue.replayCheck ? 'Sent without proof from the replay check' : 'Sent without a replay check'} (“${fixed.sentAnyway.reason}”); this is on the issue too.` : ''}
                  </p>
                ) : (
                  <div className="mt-2 flex flex-col gap-2">
                    {/* Decision 23: Approve and send waits for "failed before ✓ · passes after ✓" */}
                    {/* Nothing to replay: the reason line above and the button say it, one line as on the stuck panel (fix round 12) */}
                    {!approvable && !(noReplayLine(dev.noReplay) && !dev.issue.replayCheck) && (
                      <p className="text-xs" style={{ color: C.soft }} data-testid="help-approve-waits">
                        {HELP_APPROVE_WAITS_LINE}
                      </p>
                    )}
                    {/* Decision 91: optional; nothing is shown to the person when it is empty */}
                    <label className="text-xs" style={{ color: C.soft }}>
                      What changed, in one plain sentence (optional)
                      <input data-testid="help-what-changed-input" className="mt-1 block w-full rounded-lg border px-2 py-1 text-sm" style={{ borderColor: C.border, color: C.ink }} maxLength={HELP_CHANGED_MAX} value={changed} placeholder="For example: “The New edit button works again.”" onChange={(e) => setChanged(e.target.value)} />
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <Button testId="help-approve-fixed" disabled={!approvable} onClick={() => void helpApi.approveFixed(dev.issue!.id, { changed }).then(load).then(onChanged).catch((err) => setNotice(plainHelpError(err)))}>
                        Approve and send
                      </Button>
                      {!approvable && (
                        <Button testId="help-send-anyway" quiet onClick={() => void helpApi.approveFixed(dev.issue!.id, { anyway: true, changed }).then(load).then(onChanged).catch((err) => setNotice(plainHelpError(err)))}>
                          {"Can't be replayed, send anyway"}
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <p style={{ color: C.soft }}>Not on GitHub{dev.outward.state === 'not_sent' ? ': it stays in Halley.' : ' yet.'}</p>
        )}
        <details className="mt-2">
          <summary className="cursor-pointer text-xs" style={{ color: C.soft }}>
            Exactly what leaves ({dev.outward.state.replace('_', ' ')})
          </summary>
          <pre className="mt-2 max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[#FAF9F7] p-2 text-xs">{dev.outward.body ?? dev.outward.line}</pre>
        </details>
      </Section>
      {dev.trace.length > 0 && (
        <Section title="The stitched trace" testId="help-dev-trace">
          {/* The failing request is marked and scrolled to; routine polling is one count line (fix round 1) */}
          <ul className="max-h-80 overflow-y-auto font-mono text-xs" ref={(el) => el?.querySelector('[data-failed="true"]')?.scrollIntoView?.({ block: 'center' })}>
            {dev.trace.map((t, i) => (
              <li key={i} data-failed={t.failed ? 'true' : undefined} className={t.failed ? 'rounded px-1 font-semibold' : undefined} style={{ color: t.failed ? '#B42318' : t.side === 'server' ? C.noteInk : C.ink, background: t.failed ? '#FDECEA' : undefined }}>
                {t.at.slice(11, 23)} {t.side === 'device' ? 'device' : 'server'} {t.text}
                {t.requestId ? ` [${t.requestId}]` : ''}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="What they did and said (inside Halley only)" testId="help-dev-trail">
        <ul className="flex flex-col gap-1">
          {dev.trail.map((t, i) => (
            <li key={i} className="whitespace-pre-line">{t}</li>
          ))}
        </ul>
      </Section>
      {notice && <p className="text-xs" style={{ color: C.accent }}>{notice}</p>}
    </div>
  );
}
