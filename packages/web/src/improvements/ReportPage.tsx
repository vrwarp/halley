import type { ImprovementMessage, ImprovementReportDetail } from '@halley/shared';
import { FileText, Image as ImageIcon, Mail } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { improvementsApi, plainError } from './api.js';
import { ConfirmDialog, ErrorNote, LoadState, PrimaryButton, QuietButton } from './Dialog.js';
import { useImprovements } from './ImprovementsContext.js';
import { Card, PageShell, StatusPill } from './PageShell.js';
import { useLoad } from './useLoad.js';
import { REPORT_KIND_WORDS, TONE_CLASS, formatDate, formatDateTime, reportStatusTone, reportStatusWords } from './wording.js';

const FIELD =
  'w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 outline-none transition focus:border-stone-900 focus:ring-[3px] focus:ring-stone-900/10 disabled:opacity-50';

function authorName(m: ImprovementMessage): string {
  if (m.authorKind === 'user') return m.person?.name || 'Someone';
  return 'Halley';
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
  return (
    <li className={`flex flex-col ${fromPerson ? 'items-end' : 'items-start'}`} data-kind={message.kind}>
      <p className="mb-1 px-1 text-[11px] text-stone-500">
        <span className="font-semibold text-stone-700">{authorName(message)}</span> · {formatDateTime(message.createdAt)}
      </p>
      <div
        className={`max-w-[92%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed [overflow-wrap:anywhere] sm:max-w-[85%] ${
          fromPerson ? 'rounded-tr-sm bg-stone-800 text-white' : 'rounded-tl-sm border border-stone-200 bg-white text-stone-800'
        }`}
      >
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
  const { status, refreshStatus } = useImprovements();
  const { data: report, setData, loading, error, reload } = useLoad(() => improvementsApi.getReport(reportId), reportId);
  const replyId = useId();
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [closing, setClosing] = useState(false);

  // Follow along while the page is open (the status poll is the clock)
  useEffect(() => {
    if (status && !sending) void reload({ quiet: true });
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
            </Card>

            <section aria-label="Conversation about this report">
              <h3 className="px-1 text-xs font-semibold uppercase tracking-wider text-stone-600">Conversation</h3>
              {report.thread.length === 0 ? (
                <p className="mt-2 rounded-xl border border-dashed border-stone-300 bg-stone-50/60 px-4 py-5 text-center text-sm text-stone-600">
                  Nothing yet. Messages about this report will show up here.
                </p>
              ) : (
                <ol className="mt-3 space-y-3" data-testid="report-thread">
                  {report.thread.map((m) => (
                    <ThreadMessage key={m.id} message={m} />
                  ))}
                </ol>
              )}
            </section>

            <form onSubmit={(e) => void send(e)} className="rounded-2xl border border-[#E7E5E4] bg-white p-4">
              <label htmlFor={replyId} className="mb-1.5 block text-xs font-semibold text-stone-800">
                Add a message
              </label>
              <textarea
                id={replyId}
                rows={3}
                value={reply}
                disabled={sending}
                onChange={(e) => setReply(e.target.value)}
                placeholder="Anything to add? More detail always helps."
                className={FIELD}
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                {report.status !== 'closed' && (report.mine || isEditor) ? (
                  <QuietButton onClick={() => setConfirmClose(true)}>Close this report</QuietButton>
                ) : (
                  <span />
                )}
                <PrimaryButton type="submit" busy={sending} disabled={!reply.trim()}>
                  Send message
                </PrimaryButton>
              </div>
            </form>

            {actionError && <ErrorNote>{actionError}</ErrorNote>}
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
          <p>Closing says that nothing more needs to be done about this. You can still read it afterwards.</p>
        </ConfirmDialog>
      )}
    </PageShell>
  );
}
