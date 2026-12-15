import type { EditorSessionDto, ImprovementReportDetail, ImprovementRole, ReportKind } from '@halley/shared';
import { Camera, CheckCircle2, ImagePlus, Lock, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { reportIgnored } from '../lib/retry.js';
import { improvementsApi, plainError } from './api.js';
import { Dialog, ErrorNote, PrimaryButton, QuietButton, SecondaryButton } from './Dialog.js';
import type { ReportPrefill } from './ImprovementsContext.js';
import { canCaptureScreen, captureThisScreen, imageFileForReport } from './screen-capture.js';
import { formatDate } from './wording.js';
import { useIntentOnMount } from '../help/use-intent.js';

interface Props {
  role: ImprovementRole;
  prefill: ReportPrefill;
  drafts: EditorSessionDto[];
  onClose: () => void;
  onFiled?: (report: ImprovementReportDetail) => void;
  /** "Follow this report" on the confirmation. */
  onFollow: (reportId: string) => void;
}

interface Picture {
  blob: Blob;
  url: string;
  /** `capture`: a picture of this screen. `file`: chosen from the person's own files. */
  from: 'capture' | 'file';
}

interface EmailChoice {
  id: string;
  label: string;
}

const FIELD =
  'w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 outline-none transition focus:border-stone-900 focus:ring-[3px] focus:ring-stone-900/10 disabled:opacity-50';
const LABEL = 'mb-1.5 block text-xs font-semibold text-stone-800';

/**
 * "Report a problem or suggest an improvement". The reporter sees everything that will be sent:
 * the text, the draft it is about, and the picture, which is only uploaded while its box is ticked.
 */
export function ReportDialog({ role, prefill, drafts, onClose, onFiled, onFollow }: Props) {
  useIntentOnMount('report.open');
  const formId = useId();
  const [kind, setKind] = useState<ReportKind>(prefill.kind ?? 'bug');
  const [title, setTitle] = useState(prefill.title ?? '');
  const [body, setBody] = useState(prefill.body ?? '');
  const [sessionId, setSessionId] = useState(prefill.sessionId ?? '');
  const [picture, setPicture] = useState<Picture | null>(null);
  const [attachPicture, setAttachPicture] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [pictureNote, setPictureNote] = useState<string | null>(null);
  const [onBehalfOf, setOnBehalfOf] = useState('');
  const [emailId, setEmailId] = useState('');
  const [emails, setEmails] = useState<EmailChoice[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filed, setFiled] = useState<ImprovementReportDetail | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pictureUrlRef = useRef<string | null>(null);

  const canFileForOthers = role !== 'contributor';
  const canCapture = canCaptureScreen();

  // The draft the report is about may not be in the list (an editor looking at a colleague's)
  const draftChoices = drafts.filter((d) => d.kind !== 'browse' || d.id === prefill.sessionId);
  const knownPrefilled = !prefill.sessionId || draftChoices.some((d) => d.id === prefill.sessionId);

  useEffect(() => {
    return () => {
      if (pictureUrlRef.current) URL.revokeObjectURL(pictureUrlRef.current);
    };
  }, []);

  // Editors and admins may attach the email a request came in with
  useEffect(() => {
    if (role === 'contributor') return;
    let cancelled = false;
    improvementsApi
      .listInboundEmails()
      .then((list) => {
        if (cancelled) return;
        setEmails(
          list.map((m) => ({
            id: m.id,
            label: `${m.from}: ${m.subject || '(no subject)'}${formatDate(m.receivedAt) ? ` (${formatDate(m.receivedAt)})` : ''}`,
          })),
        );
      })
      .catch((err) => reportIgnored(err, 'the list of received emails is not available for the report dialog'));
    return () => {
      cancelled = true;
    };
  }, [role]);

  const usePicture = (blob: Blob, from: Picture['from']) => {
    if (pictureUrlRef.current) URL.revokeObjectURL(pictureUrlRef.current);
    const url = URL.createObjectURL(blob);
    pictureUrlRef.current = url;
    setPicture({ blob, url, from });
    setAttachPicture(true);
    setPictureNote(null);
  };

  const removePicture = () => {
    if (pictureUrlRef.current) URL.revokeObjectURL(pictureUrlRef.current);
    pictureUrlRef.current = null;
    setPicture(null);
    setPictureNote(null);
  };

  const takePicture = async () => {
    setCapturing(true);
    setPictureNote(null);
    try {
      const blob = await captureThisScreen();
      if (blob) usePicture(blob, 'capture');
      else setPictureNote('No picture was taken. You can choose a picture from your files instead.');
    } finally {
      setCapturing(false);
    }
  };

  const chooseFile = async (file: File | undefined) => {
    if (!file) return;
    const blob = await imageFileForReport(file);
    if (blob) usePicture(blob, 'file');
    else setPictureNote('That file is not a picture Halley can read. Please choose a PNG or JPEG picture.');
  };

  const titleOk = title.trim().length >= 3;
  const bodyOk = body.trim().length >= 1;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!titleOk || !bodyOk) {
      setError(!titleOk ? 'Please give your report a short title.' : 'Please describe what happened or what you would like.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const sendPicture = picture && attachPicture ? picture : null;
      // Only a ticked picture ever leaves the browser
      const screenCaptureId = sendPicture ? await improvementsApi.uploadScreenCapture(sendPicture.blob) : undefined;
      const report = await improvementsApi.fileReport({
        kind,
        title: title.trim(),
        body: body.trim(),
        ...(sessionId ? { sessionId } : {}),
        // Whether Halley took the picture or the reporter chose it from their files travels with it
        ...(screenCaptureId && sendPicture ? { screenCaptureId, screenCaptureSource: sendPicture.from } : {}),
        ...(canFileForOthers && onBehalfOf.trim() ? { onBehalfOf: onBehalfOf.trim() } : {}),
        ...(canFileForOthers && emailId ? { inboundEmailId: emailId } : {}),
      });
      setFiled(report);
      onFiled?.(report);
    } catch (err) {
      setError(plainError(err, 'Your report could not be sent. Nothing was lost; please try again.'));
    } finally {
      setBusy(false);
    }
  };

  if (filed) {
    return (
      <Dialog
        title="Thank you, we have your report"
        size="sm"
        onClose={onClose}
        testId="report-filed"
        footer={
          <>
            <QuietButton onClick={onClose}>Done</QuietButton>
            <PrimaryButton data-autofocus onClick={() => onFollow(filed.id)}>
              Follow this report
            </PrimaryButton>
          </>
        }
      >
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
          <div className="space-y-1.5 text-sm leading-relaxed text-stone-700">
            <p>
              This is <strong className="font-semibold text-stone-900">Report {filed.number}</strong>: &ldquo;{filed.title}&rdquo;.
            </p>
            <p>
              You can follow it any time under <strong className="font-semibold text-stone-900">My reports</strong> in the account menu. Replies
              to it will show up there.
            </p>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      title="Report a problem or suggest an improvement"
      description="Tell us what went wrong in Halley, or what would make it better for you."
      onClose={onClose}
      busy={busy}
      hidden={capturing}
      testId="report-dialog"
      footer={
        <>
          <QuietButton disabled={busy} onClick={onClose}>
            Cancel
          </QuietButton>
          <PrimaryButton type="submit" form={formId} busy={busy}>
            {busy ? 'Sending…' : 'Send report'}
          </PrimaryButton>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
        <fieldset>
          <legend className={LABEL}>What is this about?</legend>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { value: 'bug', label: 'A problem', hint: 'Something is broken or confusing' },
                { value: 'feature', label: 'An idea', hint: 'Something Halley could do better' },
              ] as const
            ).map((opt) => (
              <label
                key={opt.value}
                className={`flex cursor-pointer flex-col rounded-xl border px-3 py-2.5 transition ${
                  kind === opt.value ? 'border-stone-900 bg-stone-50 ring-[3px] ring-stone-900/10' : 'border-stone-300 bg-white hover:border-stone-400'
                }`}
              >
                <span className="flex items-center gap-2 text-sm font-semibold text-stone-900">
                  <input
                    type="radio"
                    name={`${formId}-kind`}
                    value={opt.value}
                    checked={kind === opt.value}
                    disabled={busy}
                    onChange={() => setKind(opt.value)}
                    className="h-4 w-4 accent-stone-900"
                  />
                  {opt.label}
                </span>
                <span className="mt-0.5 pl-6 text-[11px] leading-snug text-stone-500">{opt.hint}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor={`${formId}-title`} className={LABEL}>
            In a few words
          </label>
          <input
            id={`${formId}-title`}
            data-autofocus
            type="text"
            value={title}
            maxLength={200}
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={kind === 'bug' ? 'For example: The photo I added does not show up' : 'For example: Let me copy a page from last year'}
            className={FIELD}
          />
        </div>

        <div>
          <label htmlFor={`${formId}-body`} className={LABEL}>
            {kind === 'bug' ? 'What happened?' : 'What would you like?'}
          </label>
          <textarea
            id={`${formId}-body`}
            value={body}
            rows={5}
            maxLength={19_000}
            disabled={busy}
            onChange={(e) => setBody(e.target.value)}
            placeholder={
              kind === 'bug'
                ? 'What were you doing, what did you expect, and what happened instead?'
                : 'What are you trying to do, and how would this help?'
            }
            className={`${FIELD} resize-y leading-relaxed`}
          />
        </div>

        <div>
          <label htmlFor={`${formId}-draft`} className={LABEL}>
            Which draft is this about?
          </label>
          <select
            id={`${formId}-draft`}
            value={sessionId}
            disabled={busy}
            onChange={(e) => setSessionId(e.target.value)}
            className={FIELD}
          >
            <option value="">No particular draft</option>
            {!knownPrefilled && prefill.sessionId && <option value={prefill.sessionId}>{prefill.sessionTitle || 'The draft you have open'}</option>}
            {draftChoices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </div>

        <div>
          <p className={LABEL}>A picture of the screen (optional)</p>
          {picture ? (
            <div className="rounded-xl border border-stone-200 bg-[#FAF9F7] p-3">
              <img
                src={picture.url}
                alt="The picture that will be attached to your report"
                className={`max-h-56 w-full rounded-lg border border-stone-200 bg-white object-contain transition ${attachPicture ? '' : 'opacity-40 grayscale'}`}
              />
              <div className="mt-2.5 flex items-start justify-between gap-3">
                <label className="flex min-h-[32px] cursor-pointer items-start gap-2 text-xs font-medium text-stone-800">
                  <input
                    type="checkbox"
                    checked={attachPicture}
                    disabled={busy}
                    onChange={(e) => setAttachPicture(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-stone-900"
                  />
                  <span>
                    Attach this picture
                    <span className="mt-0.5 block font-normal text-stone-500">
                      {attachPicture
                        ? 'This is exactly what will be sent. Untick it if it shows something private.'
                        : 'The picture will not be sent.'}
                    </span>
                  </span>
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={removePicture}
                  aria-label="Remove the picture"
                  title="Remove the picture"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-200/60 hover:text-red-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {canCapture && (
                <SecondaryButton disabled={busy || capturing} onClick={() => void takePicture()}>
                  <Camera className="h-3.5 w-3.5" />
                  Take a picture of this screen
                </SecondaryButton>
              )}
              <SecondaryButton disabled={busy} onClick={() => fileRef.current?.click()}>
                <ImagePlus className="h-3.5 w-3.5" />
                Choose a picture
              </SecondaryButton>
              {canCapture && (
                <p className="basis-full text-[11px] leading-snug text-stone-500">
                  Your browser will ask which screen to share; choose this tab. You will see the picture before anything is sent.
                </p>
              )}
            </div>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            aria-label="Choose a picture to attach"
            onChange={(e) => {
              void chooseFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          {pictureNote && <p className="mt-2 text-xs text-amber-800">{pictureNote}</p>}
        </div>

        {canFileForOthers && (
          <div className="rounded-xl border border-stone-200 bg-[#FAF9F7] p-3">
            <label htmlFor={`${formId}-behalf`} className={LABEL}>
              On behalf of (optional)
            </label>
            <input
              id={`${formId}-behalf`}
              type="text"
              value={onBehalfOf}
              maxLength={200}
              disabled={busy}
              onChange={(e) => setOnBehalfOf(e.target.value)}
              placeholder="Name or email of the person who asked"
              className={FIELD}
            />
            <p className="mt-1.5 text-[11px] leading-snug text-stone-500">
              For someone who does not sign in to Halley. The report is listed under your name, with theirs on it.
            </p>
            {emails.length > 0 && (
              <div className="mt-3">
                <label htmlFor={`${formId}-email`} className={LABEL}>
                  The email it came in with (optional)
                </label>
                <select id={`${formId}-email`} value={emailId} disabled={busy} onChange={(e) => setEmailId(e.target.value)} className={FIELD}>
                  <option value="">No email</option>
                  {emails.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        <p className="flex items-start gap-2 rounded-xl bg-[#FAF9F7] px-3 py-2.5 text-xs leading-relaxed text-stone-600">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-500" />
          <span>
            Your report stays on this church&rsquo;s Halley. It is read here to work on it and is never posted anywhere else.
          </span>
        </p>

        {error && <ErrorNote>{error}</ErrorNote>}
      </form>
    </Dialog>
  );
}
