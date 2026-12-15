import type { ImprovementMessage, ImprovementReportDetail } from '@halley/shared';
import { FileText, Image as ImageIcon, Mail, MessageCircleQuestion } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { reportIgnored } from '../lib/retry.js';
import { improvementsApi, plainError } from './api.js';
import { ConfirmDialog, ErrorNote, LoadState, PrimaryButton, QuietButton, SecondaryButton } from './Dialog.js';
import { useImprovements } from './ImprovementsContext.js';
import { Card, PageShell, StatusPill } from './PageShell.js';
import { useLoad } from './useLoad.js';
import {
  REPORT_KIND_WORDS,
  TONE_CLASS,
  TRIAGE_OUTCOME_WORDS,
  formatDate,
  formatDateTime,
  formatUsd,
  reportStatusTone,
  reportStatusWords,
} from './wording.js';

const FIELD =
  'w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 outline-none transition focus:border-stone-900 focus:ring-[3px] focus:ring-stone-900/10 disabled:opacity-50';

/** Statuses at which the change can be tried, so "Is your problem fixed?" makes sense. */
const TRY_IT_STATUSES = new Set(['live', 'checking', 'ready', 'reworking', 'released']);
/** Statuses after which a report cannot be closed any more. */
const FINISHED = new Set(['closed', 'released']);

function authorName(m: ImprovementMessage): string {
  if (m.authorKind === 'user') return m.person?.name || 'Someone';
  return m.authorKind === 'developer' ? 'Halley’s developer (AI)' : 'Halley';
}

function ThreadMessage({ message }: { message: ImprovementMessage }) {
  if (message.kind === 'status') {
    return (
      <li className="flex items-center gap-2 py-0.5 text-[11px] text-stone-500" data-kind="status">
        <span className="h-px flex-1 bg-stone-200" />
        <span className="max-w-[80%] text-center">
          {message.body} · {formatDateTime(message.createdAt)}
        </span>
        <span className="h-px flex-1 bg-stone-200" />
      </li>
    );
  }
  const fromPerson = message.authorKind === 'user';
  const isQuestion = message.kind === 'question';
  return (
    <li className={`flex flex-col ${fromPerson ? 'items-end' : 'items-start'}`} data-kind={message.kind}>
      <p className="mb-1 px-1 text-[11px] text-stone-500">
        <span className="font-semibold text-stone-700">{authorName(message)}</span> · {formatDateTime(message.createdAt)}
        {message.audience === 'editors' ? ' · only editors see this' : ''}
      </p>
      <div
        className={`max-w-[92%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed [overflow-wrap:anywhere] sm:max-w-[85%] ${
          fromPerson
            ? 'rounded-tr-sm bg-stone-800 text-white'
            : isQuestion
              ? 'rounded-tl-sm border border-amber-200 bg-amber-50 text-stone-900'
              : 'rounded-tl-sm border border-stone-200 bg-white text-stone-800'
        }`}
      >
        {isQuestion && (
          <span className="mb-1 flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-amber-800">
            <MessageCircleQuestion className="h-3.5 w-3.5" /> Question
          </span>
        )}
        {message.body}
      </div>
    </li>
  );
}

interface Props {
  reportId: string;
  onBack: () => void;
  onOpenSession: (sessionId: string) => void;
}

/** One report: what was asked, what is attached, the conversation about it, and what to do next. */
export function ReportPage({ reportId, onBack, onOpenSession }: Props) {
  const { status, refreshStatus, askToSwitchSide, setReadingReport } = useImprovements();
  const { data: report, setData, loading, error, reload } = useLoad(() => improvementsApi.getReport(reportId), reportId);
  const replyId = useId();
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notQuite, setNotQuite] = useState(false);
  const [notQuiteNote, setNotQuiteNote] = useState('');
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [closing, setClosing] = useState(false);
  const [retrying, setRetrying] = useState(false);

  // The card "Your change is ready to try" for this very report would cover the answer buttons
  useEffect(() => {
    setReadingReport(reportId);
    return () => setReadingReport(null);
  }, [reportId, setReadingReport]);

  // Follow along while the page is open (the status poll is the clock)
  useEffect(() => {
    if (status && !sending && !feedbackBusy) void reload({ quiet: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const applied = (next: ImprovementReportDetail) => {
    setData(next);
    void refreshStatus();
  };

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!report || !reply.trim() || sending) return;
    setSending(true);
    setActionError(null);
    try {
      applied(await improvementsApi.postMessage(report.id, reply.trim()));
      setReply('');
    } catch (err) {
      setActionError(plainError(err, 'Your message could not be sent. Please try again.'));
    } finally {
      setSending(false);
    }
  };

  const sendFeedback = async (fixed: boolean) => {
    if (!report || feedbackBusy) return;
    setFeedbackBusy(true);
    setActionError(null);
    try {
      applied(await improvementsApi.sendFeedback(report.id, fixed, fixed ? undefined : notQuiteNote.trim() || undefined));
      setNotQuite(false);
      setNotQuiteNote('');
    } catch (err) {
      setActionError(plainError(err));
    } finally {
      setFeedbackBusy(false);
    }
  };

  const close = async () => {
    if (!report) return;
    setClosing(true);
    setActionError(null);
    try {
      applied(await improvementsApi.closeReport(report.id));
      setConfirmClose(false);
    } catch (err) {
      setActionError(plainError(err));
    } finally {
      setClosing(false);
    }
  };

  const retry = async () => {
    if (!report) return;
    setRetrying(true);
    setActionError(null);
    try {
      applied(await improvementsApi.retryReport(report.id));
    } catch (err) {
      setActionError(plainError(err, 'It could not be started again. Please try again in a moment.'));
    } finally {
      setRetrying(false);
    }
  };

  const askSiteAssistant = (sessionId: string, message: string) => {
    // Put the words in the draft's message box (not sent): the person reads them and presses send
    try {
      const key = `halley:prompt-draft:${sessionId}`;
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, message);
    } catch (err) {
      reportIgnored(err, 'could not prepare the message for the site assistant');
    }
    onOpenSession(sessionId);
  };

  const isEditor = status ? status.role !== 'contributor' : false;
  const title = report ? `Report ${report.number}` : 'Report';

  return (
    <PageShell title={title} onBack={onBack} backLabel="Back to the reports">
      <LoadState
        loading={loading}
        error={error ? (/not found/i.test(error) ? 'This report is not available. It may not be yours to see.' : error) : null}
        onRetry={() => void reload()}
      >
        {report && (
          <div className="space-y-5">
            <Card>
              <p className="text-[11px] font-medium uppercase tracking-wide text-stone-500">
                Report {report.number} · {REPORT_KIND_WORDS[report.kind]} · {formatDate(report.createdAt)}
              </p>
              <h2 className="mt-1 break-words text-lg font-semibold text-stone-900">{report.title}</h2>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <StatusPill tone={TONE_CLASS[reportStatusTone(report)]}>
                  <span data-testid="report-status">{reportStatusWords(report)}</span>
                </StatusPill>
                <span className="text-xs text-stone-500">
                  {report.onBehalfOf
                    ? `For ${report.onBehalfOf}, reported by ${(report.filedBy ?? report.reporter).name}`
                    : `Reported by ${report.mine && !isEditor ? 'you' : report.reporter.name}`}
                </span>
              </div>

              {report.progress && (
                <p className="mt-3 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900">
                  <strong className="font-semibold">Right now:</strong> {report.progress}
                </p>
              )}
              {report.triageOutcome && report.triageOutcome !== 'ready' && (
                <p className="mt-3 text-sm leading-relaxed text-stone-700">{TRIAGE_OUTCOME_WORDS[report.triageOutcome]}</p>
              )}
              {report.duplicateOfNumber !== null && (
                <p className="mt-2 text-sm text-stone-700">
                  It was joined to <strong className="font-semibold">Report {report.duplicateOfNumber}</strong>. You will hear about that one from now on.
                </p>
              )}
              {report.bestGuess && (
                <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-950">
                  <strong className="font-semibold">Best guess.</strong> A question went unanswered for a while, so this was done the way that seemed
                  most likely. If it is not what you meant, say so below.
                </p>
              )}

              <div className="mt-4 whitespace-pre-wrap rounded-xl bg-[#FAF9F7] px-3.5 py-3 text-sm leading-relaxed text-stone-800 [overflow-wrap:anywhere]">
                {report.body}
              </div>

              {report.attachments.length > 0 && (
                <div className="mt-4">
                  <p className="text-xs font-semibold text-stone-800">Attached</p>
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {report.attachments.map((a) =>
                      a.kind === 'screen_capture' && a.url ? (
                        <li key={a.id}>
                          <a
                            href={a.url}
                            target="_blank"
                            rel="noreferrer"
                            className="block overflow-hidden rounded-xl border border-stone-200 bg-white hover:border-stone-400"
                          >
                            <img src={a.url} alt={a.label} className="h-28 w-44 object-cover" />
                            <span className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-stone-700">
                              <ImageIcon className="h-3 w-3" /> {a.label}
                            </span>
                          </a>
                        </li>
                      ) : a.kind === 'draft' && a.ref ? (
                        <li key={a.id}>
                          <button
                            type="button"
                            onClick={() => onOpenSession(a.ref!)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 text-xs font-medium text-stone-800 hover:border-stone-400"
                          >
                            <FileText className="h-3.5 w-3.5 text-stone-500" /> Draft: {a.label}
                          </button>
                        </li>
                      ) : (
                        <li
                          key={a.id}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 text-xs font-medium text-stone-700"
                        >
                          {a.kind === 'email' ? <Mail className="h-3.5 w-3.5 text-stone-500" /> : <ImageIcon className="h-3.5 w-3.5 text-stone-500" />}
                          {a.kind === 'email' ? `Email: ${a.label}` : a.label}
                        </li>
                      ),
                    )}
                  </ul>
                </div>
              )}

              {isEditor && (report.lastProblem || report.canRetry) && (
                <div className="mt-4 rounded-xl border border-red-200 bg-red-50/60 px-3.5 py-3" data-testid="report-problem">
                  <p className="text-xs font-semibold text-red-950">For editors: what went wrong</p>
                  {report.lastProblem ? (
                    <>
                      <p className="mt-0.5 text-[11px] text-red-900/80">The developer&rsquo;s last attempt, {formatDateTime(report.lastProblem.at)}:</p>
                      <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-white px-2.5 py-2 font-mono text-[11px] leading-relaxed text-stone-800 [overflow-wrap:anywhere]">
                        {report.lastProblem.detail}
                      </pre>
                    </>
                  ) : (
                    <p className="mt-0.5 text-[11px] text-red-900/80">The developer gave no technical reason. The developer&rsquo;s log on the server may say more.</p>
                  )}
                  {report.canRetry && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <SecondaryButton disabled={retrying} onClick={() => void retry()}>
                        {retrying ? 'Starting…' : 'Try again'}
                      </SecondaryButton>
                      <span className="text-[11px] text-red-900/80">Fix the cause first (for example the model in the settings); the developer then starts this over.</span>
                    </div>
                  )}
                </div>
              )}

              {isEditor && (report.change?.prUrl || report.spendUsd !== null) && (
                <p className="mt-4 border-t border-stone-100 pt-3 text-[11px] text-stone-500">
                  For editors:
                  {report.spendUsd !== null ? ` cost so far ${formatUsd(report.spendUsd)}` : ''}
                  {report.change?.prUrl && (
                    <>
                      {report.spendUsd !== null ? ' · ' : ' '}
                      <a href={report.change.prUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                        pull request
                      </a>
                    </>
                  )}
                </p>
              )}
            </Card>

            {report.siteAgentSuggestion && (
              <Card className="border-sky-200 bg-sky-50/50">
                <h3 className="text-sm font-semibold text-stone-900">The site assistant can help with this</h3>
                <p className="mt-1 text-sm leading-relaxed text-stone-700">
                  This is about what is on the website, not about how Halley works. Ask the assistant in your draft. We have written the request
                  for you; it will be waiting in the message box, and nothing is sent until you press send.
                </p>
                <p className="mt-2 whitespace-pre-wrap rounded-lg border border-sky-200 bg-white px-3 py-2 text-xs text-stone-700 [overflow-wrap:anywhere]">
                  {report.siteAgentSuggestion.message}
                </p>
                <PrimaryButton
                  className="mt-3"
                  onClick={() => askSiteAssistant(report.siteAgentSuggestion!.sessionId, report.siteAgentSuggestion!.message)}
                >
                  Ask the site assistant
                </PrimaryButton>
              </Card>
            )}

            {report.mine && report.change && TRY_IT_STATUSES.has(report.status) && (
              <Card className="border-emerald-200">
                {report.feedback === 'fixed' ? (
                  <p className="text-sm text-stone-700" data-testid="feedback-given">
                    You said this is sorted. Thank you!
                  </p>
                ) : report.feedback === 'not_quite' && !notQuite ? (
                  <p className="text-sm text-stone-700" data-testid="feedback-given">
                    You said this is not quite right yet. It has gone back to be looked at again.
                  </p>
                ) : (
                  <>
                    <h3 className="text-sm font-semibold text-stone-900">
                      {report.kind === 'bug' ? 'Is your problem fixed?' : 'Is this what you asked for?'}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-stone-600">
                      {/[.!?]$/.test(report.change.summary.trim()) ? report.change.summary.trim() : `${report.change.summary.trim()}.`}
                      {report.status !== 'released' && status?.level === 'full' && !status.switchedOff && status.side !== 'improved'
                        ? ' You can try it on the improved version of Halley.'
                        : ''}
                    </p>
                    {notQuite ? (
                      <div className="mt-3">
                        <label htmlFor={`${replyId}-nq`} className="mb-1.5 block text-xs font-semibold text-stone-800">
                          What is still not right?
                        </label>
                        <textarea
                          id={`${replyId}-nq`}
                          rows={3}
                          value={notQuiteNote}
                          disabled={feedbackBusy}
                          onChange={(e) => setNotQuiteNote(e.target.value)}
                          className={FIELD}
                        />
                        <div className="mt-2 flex flex-wrap justify-end gap-2">
                          <QuietButton disabled={feedbackBusy} onClick={() => setNotQuite(false)}>
                            Cancel
                          </QuietButton>
                          <PrimaryButton busy={feedbackBusy} onClick={() => void sendFeedback(false)}>
                            Send
                          </PrimaryButton>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <PrimaryButton busy={feedbackBusy} onClick={() => void sendFeedback(true)}>
                          Yes
                        </PrimaryButton>
                        <SecondaryButton disabled={feedbackBusy} onClick={() => setNotQuite(true)}>
                          Not quite
                        </SecondaryButton>
                        {report.status !== 'released' && status?.level === 'full' && !status.switchedOff && status.side !== 'improved' && (
                          <QuietButton onClick={() => askToSwitchSide('improved')}>Try the improved version</QuietButton>
                        )}
                      </div>
                    )}
                  </>
                )}
              </Card>
            )}

            <section aria-label="Conversation about this report">
              <h3 className="px-1 text-xs font-semibold uppercase tracking-wider text-stone-600">Conversation</h3>
              {report.thread.length === 0 ? (
                <p className="mt-2 rounded-xl border border-dashed border-stone-300 bg-stone-50/60 px-4 py-5 text-center text-sm text-stone-600">
                  Nothing yet. Updates and questions about this report will show up here.
                </p>
              ) : (
                <ol className="mt-3 space-y-3" data-testid="report-thread">
                  {report.thread.map((m) => (
                    <ThreadMessage key={m.id} message={m} />
                  ))}
                </ol>
              )}
            </section>

            {report.duplicateOfNumber !== null ? null : (
              <form onSubmit={(e) => void send(e)} className="rounded-2xl border border-[#E7E5E4] bg-white p-4">
                <label htmlFor={replyId} className="mb-1.5 block text-xs font-semibold text-stone-800">
                  {report.waitingForAnswer ? 'Your answer' : 'Add a message'}
                </label>
                {report.waitingForAnswer && (
                  <p className="mb-2 text-xs text-amber-800">A question is waiting. Work on this report continues once it is answered.</p>
                )}
                <textarea
                  id={replyId}
                  rows={3}
                  value={reply}
                  disabled={sending}
                  onChange={(e) => setReply(e.target.value)}
                  placeholder={report.waitingForAnswer ? 'Write your answer here' : 'Anything to add? More detail always helps.'}
                  className={FIELD}
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  {!FINISHED.has(report.status) && (report.mine || isEditor) ? (
                    <QuietButton onClick={() => setConfirmClose(true)}>Close this report</QuietButton>
                  ) : (
                    <span />
                  )}
                  <PrimaryButton type="submit" busy={sending} disabled={!reply.trim()}>
                    {report.waitingForAnswer ? 'Send answer' : 'Send message'}
                  </PrimaryButton>
                </div>
              </form>
            )}

            {actionError && <ErrorNote>{actionError}</ErrorNote>}

            {report.duplicateOfNumber !== null && (
              <p className="text-center text-xs text-stone-500">
                This report was joined to Report {report.duplicateOfNumber}; add messages there.{' '}
                <button type="button" className="underline underline-offset-2" onClick={onBack}>
                  Back to the reports
                </button>
              </p>
            )}
          </div>
        )}
      </LoadState>

      {confirmClose && report && (
        <ConfirmDialog
          title={`Close Report ${report.number}?`}
          confirmLabel="Close this report"
          cancelLabel="Keep it open"
          busy={closing}
          error={actionError}
          onConfirm={() => void close()}
          onCancel={() => setConfirmClose(false)}
        >
          <p>Closing says that nothing more needs to be done about this. Work on it stops. You can still read it afterwards.</p>
        </ConfirmDialog>
      )}
    </PageShell>
  );
}
