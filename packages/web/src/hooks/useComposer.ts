import type {
  ElementContext,
  GoogleResourceAttachment,
  GoogleResourceIntent,
  GoogleResourceKind,
  PreviewMode,
  StagedAttachment,
} from '@halley/shared';
import {
  DRIVE_FOLDER_NOTICE_BODY,
  elementKey,
  extractGoogleUrlsFromText,
  friendlyElementKind,
  parseGoogleUrl,
} from '@halley/shared';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import type { GoogleChipState } from '../components/GoogleResourceChips.js';
import { sendPromptDraft } from '../lib/prompt-draft.js';
import { errorMessage, reportIgnored } from '../lib/retry.js';

const GOOGLE_KIND_TITLE: Record<GoogleResourceKind, string> = {
  doc: 'Google Doc',
  sheet: 'Google Sheet',
  slide: 'Google Slides',
  form: 'Google Form',
  drive_file: 'Google Drive file',
};

const draftKey = (sessionId: string) => `halley:prompt-draft:${sessionId}`;

function readSavedDraft(sessionId: string): string {
  try {
    return window.localStorage.getItem(draftKey(sessionId)) ?? '';
  } catch (err) {
    reportIgnored(err, 'reading the saved prompt draft failed');
    return '';
  }
}

/** Chips are unique per element + highlighted phrase. */
export const chipKeyOf = (c: ElementContext) => `${elementKey(c)}|${c.selectedText ?? ''}`;
export const chipLabelOf = (c: ElementContext, persona: 'non-technical' | 'developer' = 'non-technical') => {
  if (c.selectedText) return `"${c.selectedText}"`;
  const kind = persona === 'developer' ? `<${c.tagName}>` : friendlyElementKind(c.tagName);
  return c.renderedText ? `${kind}: ${c.renderedText}` : kind;
};

export interface UseComposerOptions {
  sessionId: string;
  canEdit: boolean;
  editorContext: { currentRoute: string; viewport: 'desktop' | 'tablet' | 'mobile'; mode: PreviewMode };
  /** Delivers a client message; resolves true once accepted (socket or HTTP fallback). */
  dispatch: (payload: Record<string, unknown>) => Promise<boolean>;
}

/** Photos, PDFs, Word .docx documents and fonts (Word and font files often arrive with an empty or generic type). */
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export function isAttachable(file: { name: string; type: string }): boolean {
  return file.type.startsWith('image/') || file.type === 'application/pdf' || file.type === DOCX_TYPE || /\.(pdf|docx|docm|dotx|woff2|woff|ttf|otf)$/i.test(file.name);
}

/** What the file picker offers; the same kinds `isAttachable` accepts. */
export const ATTACH_ACCEPT = `image/*,application/pdf,.docx,${DOCX_TYPE},.woff2,.woff,.ttf,.otf`;

/**
 * The message that is sent when Send is pressed with nothing typed. The phone shows this same
 * text in its instant bubble, so what appears there is what Halley receives.
 */
export function defaultPromptFor(draft: {
  chipCount: number;
  attachments: ReadonlyArray<{ mimeType: string }>;
  /** Titles of the Google links that are ready to send. */
  googleTitles: readonly string[];
}): string {
  const { chipCount, attachments, googleTitles } = draft;
  if (googleTitles.length > 0 && chipCount === 0 && attachments.length === 0) {
    return googleTitles.length === 1
      ? `Please add "${googleTitles[0]}" to this page.`
      : 'Please add these Google files to this page.';
  }
  if (attachments.length > 0 && chipCount === 0) {
    // "photo" only when every attachment is one: a PDF, Word document, or font is a file
    const plural = attachments.length > 1;
    return attachments.every((a) => a.mimeType.startsWith('image/'))
      ? `Please use the attached ${plural ? 'photos' : 'photo'}.`
      : `Please use the attached ${plural ? 'files' : 'file'}.`;
  }
  return chipCount === 1
    ? 'What is this section on the page and how could I update or improve it?'
    : 'How could I update or improve these selected sections?';
}

/** The chat composer draft: text, attached element chips, staged image uploads, Google resources and sending. */
export function useComposer({ sessionId, canEdit, editorContext, dispatch }: UseComposerOptions) {
  // The unsent prompt text survives leaving the editor (Back, reload, the PWA being killed).
  const [input, setInput] = useState(() => readSavedDraft(sessionId));
  useEffect(() => {
    try {
      if (input) window.localStorage.setItem(draftKey(sessionId), input);
      else window.localStorage.removeItem(draftKey(sessionId));
    } catch (err) {
      reportIgnored(err, 'saving the prompt draft failed');
    }
  }, [sessionId, input]);
  const [chips, setChips] = useState<ElementContext[]>([]);
  const [attachments, setAttachments] = useState<StagedAttachment[]>([]);
  const [googleChips, setGoogleChips] = useState<GoogleChipState[]>([]);
  const [activeGoogleKey, setActiveGoogleKey] = useState<string | null>(null);
  /** Body of the notice for a refused Drive folder link that has no field of its own to report in (a pasted link). */
  const [folderNotice, setFolderNotice] = useState<string | null>(null);
  /** Names of dropped or picked files that were left out because Halley can't read their type. */
  const [skippedFileList, setSkippedFileList] = useState<string[]>([]);
  const skippedFiles = skippedFileList.length > 0 ? skippedFileList.join(', ') : null;
  const skippedFileCount = skippedFileList.length;
  const setSkippedFiles = (value: string | null) => {
    setSkippedFileList(value ? [value] : []);
  };
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [sendingPrompt, setSendingPrompt] = useState(false);
  const sendingPromptRef = useRef(false);

  /** Attaches an element chip unless an identical one (same element + phrase) is attached already. */
  const addChip = (ctx: ElementContext) => {
    const key = chipKeyOf(ctx);
    setChips((prev) => (prev.some((c) => chipKeyOf(c) === key) ? prev : [...prev, ctx]));
  };

  /**
   * Inspects a Google Docs/Sheets/Slides/Forms/Drive-file URL via the control plane
   * (without calling the LLM agent) and attaches it as a smart chip.
   * Returns a synchronous validation error string if invalid/folder, or `null` if accepted. The
   * caller (the "Attach a Google link" field) shows that error itself, so no notice is raised here.
   */
  const attachGoogleUrl = (rawUrl: string): string | null => {
    if (!canEdit) return 'This draft is read-only.';
    const parsed = parseGoogleUrl(rawUrl);
    if (!parsed) {
      return 'Please paste a Google Docs, Sheets, Slides, Forms, or Drive file link.';
    }
    if (!parsed.supported) return parsed.message;

    const key = parsed.canonicalKey;
    setFolderNotice(null);
    setGoogleChips((prev) => {
      if (prev.some((c) => c.canonicalKey === key)) return prev;
      return [
        ...prev,
        {
          status: 'checking',
          canonicalKey: key,
          kind: parsed.kind,
          originalUrl: parsed.originalUrl,
        },
      ];
    });

    void api
      .inspectGoogleUrl(sessionId, parsed.originalUrl)
      .then((resource) => {
        setGoogleChips((prev) => {
          const exists = prev.some((c) => c.canonicalKey === key || c.canonicalKey === resource.canonicalKey);
          if (!exists) return prev; // user dismissed it while checking
          const next: GoogleChipState = {
            status: 'ready',
            canonicalKey: resource.canonicalKey,
            resource,
          };
          const deduped = prev.filter(
            (c) => c.canonicalKey !== key && c.canonicalKey !== resource.canonicalKey,
          );
          return [...deduped, next];
        });
        // Auto-open the inspector when a link is private so the editor sees the fix steps immediately
        if (resource.visibility === 'private') {
          setActiveGoogleKey(resource.canonicalKey);
        }
      })
      .catch((err) => {
        const msg = errorMessage(err);
        if (/folder/i.test(msg)) {
          // Found to be a folder only after the link field had closed: the notice is all there is.
          setFolderNotice(DRIVE_FOLDER_NOTICE_BODY);
          setGoogleChips((prev) => prev.filter((c) => c.canonicalKey !== key));
          return;
        }
        setGoogleChips((prev) =>
          prev.map((c) =>
            c.canonicalKey === key
              ? {
                  status: 'ready',
                  canonicalKey: key,
                  resource: {
                    canonicalKey: key,
                    kind: parsed.kind,
                    id: parsed.id,
                    title: GOOGLE_KIND_TITLE[parsed.kind],
                    originalUrl: parsed.originalUrl,
                    viewUrl: parsed.viewUrl,
                    visibility: 'error',
                    instructions: 'Could not verify this link right now. You can re-check access or still send it as a link.',
                    fixSteps: [],
                    warnings: [msg],
                    intent: 'link',
                    availableIntents: ['link'],
                    downloadStatus: 'failed',
                  },
                }
              : c,
          ),
        );
      });

    return null;
  };

  /** Re-checks visitor access for an already-attached Google chip (e.g. after user updates Share settings). */
  const recheckGoogleChip = (canonicalKey: string) => {
    const existing = googleChips.find((c) => c.canonicalKey === canonicalKey);
    if (!existing || existing.status !== 'ready') return;
    const url = existing.resource.originalUrl;
    setGoogleChips((prev) =>
      prev.map((c) =>
        c.canonicalKey === canonicalKey && c.status === 'ready' ? { ...c, rechecking: true } : c,
      ),
    );
    void api
      .inspectGoogleUrl(sessionId, url)
      .then((resource) => {
        setGoogleChips((prev) =>
          prev.map((c) =>
            c.canonicalKey === canonicalKey
              ? { status: 'ready', canonicalKey: resource.canonicalKey, resource }
              : c,
          ),
        );
        if (activeGoogleKey === canonicalKey) {
          setActiveGoogleKey(resource.canonicalKey);
        }
      })
      .catch((err) => {
        reportIgnored(err, 're-checking Google resource failed');
        setGoogleChips((prev) =>
          prev.map((c) =>
            c.canonicalKey === canonicalKey && c.status === 'ready' ? { ...c, rechecking: false } : c,
          ),
        );
      });
  };

  const setGoogleIntent = (canonicalKey: string, intent: GoogleResourceIntent) => {
    setGoogleChips((prev) =>
      prev.map((c) =>
        c.canonicalKey === canonicalKey && c.status === 'ready'
          ? { ...c, resource: { ...c.resource, intent } }
          : c,
      ),
    );
  };

  const removeGoogleChip = (canonicalKey: string) => {
    setGoogleChips((prev) => prev.filter((c) => c.canonicalKey !== canonicalKey));
    setActiveGoogleKey((prev) => (prev === canonicalKey ? null : prev));
  };

  const clearGoogleChips = () => {
    setGoogleChips([]);
    setActiveGoogleKey(null);
  };

  /**
   * Handles paste events on the composer textarea.
   * Returns `true` when the paste consisted exclusively of Google URLs (so the caller should preventDefault
   * and keep the textarea clean while promoting the URL(s) into smart chips).
   */
  const handlePasteText = (pastedText: string): boolean => {
    if (!canEdit || !pastedText) return false;
    const extracted = extractGoogleUrlsFromText(pastedText);
    if (extracted.supported.length === 0 && extracted.rejectedFolders.length === 0) {
      return false;
    }
    for (const item of extracted.supported) {
      attachGoogleUrl(item.originalUrl);
    }
    // after the links above, each of which clears the notice when it is accepted
    if (extracted.rejectedFolders.length > 0) {
      setFolderNotice(DRIVE_FOLDER_NOTICE_BODY);
    }
    return extracted.isOnlyGoogleUrls;
  };

  /** Keeps the draft (text, chips, attachments, Google resources) until the send is confirmed; resolves to success. */
  const sendPrompt = async (whenBusy?: 'steer' | 'followUp', overrideText?: string): Promise<boolean> => {
    if (!canEdit || sendingPromptRef.current) return false;
    const readyGoogleResources: GoogleResourceAttachment[] = googleChips
      .filter((c): c is Extract<GoogleChipState, { status: 'ready' }> => c.status === 'ready')
      .map((c) => c.resource);
    const sentGoogleKeys = new Set(readyGoogleResources.map((r) => r.canonicalKey));

    const defaultEmptyPrompt = defaultPromptFor({
      chipCount: chips.length,
      attachments,
      googleTitles: readyGoogleResources.map((r) => r.title),
    });
    return sendPromptDraft({
      draft: { input, chips, attachments },
      overrideText,
      chipKey: chipKeyOf,
      attachmentKey: (a) => a.stagedId,
      setInput,
      setChips,
      setAttachments,
      hasExtraAttachments: readyGoogleResources.length > 0,
      clearExtra: () => {
        setGoogleChips((prev) => prev.filter((c) => !sentGoogleKeys.has(c.canonicalKey)));
        setActiveGoogleKey((prev) => (prev && sentGoogleKeys.has(prev) ? null : prev));
      },
      dispatch: async (textToSend) => {
        sendingPromptRef.current = true;
        setSendingPrompt(true);
        try {
          return await dispatch({
            type: 'submit_input',
            requestId: crypto.randomUUID(),
            text: textToSend || defaultEmptyPrompt,
            contextChips: chips,
            attachments,
            googleResources: readyGoogleResources,
            editorContext: {
              currentRoute: editorContext.currentRoute,
              viewport: editorContext.viewport,
              mode: editorContext.mode,
            },
            whenBusy,
          });
        } finally {
          sendingPromptRef.current = false;
          setSendingPrompt(false);
        }
      },
    });
  };

  const addImageFile = async (file: File) => {
    if (!canEdit || !file.type.startsWith('image/')) return;
    setUploading(true);
    try {
      const att = await api.uploadImage(sessionId, file);
      setAttachments((prev) => [...prev, att]);
    } finally {
      setUploading(false);
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || !canEdit) return;
    const all = Array.from(files);
    const skipped = all.filter((f) => !isAttachable(f)).map((f) => f.name);
    setSkippedFileList(skipped);
    setUploading(true);
    try {
      for (const file of all) {
        if (!isAttachable(file)) continue;
        const att = await api.uploadImage(sessionId, file);
        setAttachments((prev) => [...prev, att]);
      }
    } finally {
      setUploading(false);
    }
  };

  return {
    input,
    setInput,
    chips,
    setChips,
    addChip,
    attachments,
    setAttachments,
    googleChips,
    activeGoogleKey,
    setActiveGoogleKey,
    folderNotice,
    skippedFiles,
    skippedFileCount,
    setSkippedFiles,
    setFolderNotice,
    attachGoogleUrl,
    recheckGoogleChip,
    setGoogleIntent,
    removeGoogleChip,
    clearGoogleChips,
    handlePasteText,
    uploading,
    dragOver,
    setDragOver,
    sendingPrompt,
    sendPrompt,
    handleFiles,
    addImageFile,
  };
}
