import type {
  ElementContext,
  GoogleResourceIntent,
  LiveRunStateDto,
  SpendStatusDto,
  StagedAttachment,
  TranscriptEntryDto,
} from '@halley/shared';
import { elementKey, formatRunFailureMessage, friendlyElementKind } from '@halley/shared';
import type { PageVisibility } from '@halley/shared';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUp,
  FilePlus,
  FileText,
  History,
  ImagePlus,
  Link2,
  Loader2,
  Mail,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { defaultPromptFor } from '../hooks/useComposer.js';
import { useVisualViewport } from '../hooks/useVisualViewport.js';
import {
  ADD_FILE_HINT,
  ADD_FILE_LABEL,
  attachmentLabel,
  BUDGET_REACHED_BODY,
  BUDGET_REACHED_TITLE,
  budgetUsedLine,
  chatStarters,
  newEmailsLabel,
  RUN_FAILED_LABEL,
} from '../lib/copy.js';
import { ChatMessageContent, parseUserMessageDisplay } from './ChatMessageContent.js';
import { EditProposalCard } from './EditProposalCard.js';
import { OpenHelpCard } from './OpenHelpCard.js';
import {
  AddGoogleLinkPopover,
  GoogleFolderNotice,
  GoogleResourceChipStrip,
  GoogleResourceInspector,
  type GoogleChipState,
} from './GoogleResourceChips.js';
import type { BubblePos } from './MobileChatBubble.js';
import { NewPageCard } from './NewPageCard.js';
import { QueuedMessagesShelf } from './QueuedMessagesShelf.js';
import { WorkingStatusBar } from './WorkingStatusBar.js';

export interface MobileNotice {
  text: string;
  actionLabel: string;
  onAction: () => void;
  tone?: 'amber' | 'teal';
}

interface Props {
  open: boolean;
  bubblePos: BubblePos;
  canEdit: boolean;
  currentRoute: string;
  astroBase: string;
  knownRoutes: Set<string>;
  persona: 'non-technical' | 'developer';
  spend: SpendStatusDto;
  entries: TranscriptEntryDto[];
  live: LiveRunStateDto;
  input: string;
  onChangeInput: (val: string) => void;
  chips: ElementContext[];
  onRemoveChip: (key: string) => void;
  onClearChips: () => void;
  onFocusChip: (c: ElementContext) => void;
  attachments: StagedAttachment[];
  onRemoveAttachment: (stagedId: string) => void;
  googleChips?: GoogleChipState[];
  activeGoogleKey?: string | null;
  folderNotice?: string | null;
  skippedFiles?: string | null;
  onDismissSkippedFiles?: () => void;
  onSelectGoogleChip?: (key: string | null) => void;
  onRemoveGoogleChip?: (key: string) => void;
  onChangeGoogleIntent?: (key: string, intent: GoogleResourceIntent) => void;
  onRecheckGoogleChip?: (key: string) => void;
  onAttachGoogleUrl?: (url: string) => string | null;
  /** Attach a published edit for context (the "Earlier edit" picker). */
  onOpenEarlierEdit?: () => void;
  onDismissFolderNotice?: () => void;
  onPasteText?: (text: string) => boolean;
  uploading: boolean;
  onTriggerPhotoUpload: () => void;
  /** May resolve to false when the send failed (the draft is kept and an error shown by the parent). */
  onSend: (whenBusy?: 'steer' | 'followUp', overrideText?: string) => void | Promise<boolean>;
  onAbort: () => void;
  onContinueRun?: () => void | Promise<boolean>;
  onCancelQueued?: (submissionId: string) => void;
  /** Row for the background site checks, shown above the queued messages. */
  siteChecksNotice?: ReactNode;
  onOpenNewPage: () => void;
  onNavigateRouteAndClose: (route: string) => void;
  onRetryPageRequest?: (pageRequestId: string) => Promise<void>;
  onDeletePageRequest?: (route: string) => Promise<void>;
  liveVisibilityByRoute?: Map<string, PageVisibility>;
  pageRequestsMap?: Record<string, import('@halley/shared').PageRequestMetadata>;
  isBrowseOnly?: boolean;
  onStartEditingFromProposal?: (proposal: import('@halley/shared').EditProposalMetadata) => void;
  onShowHistory: () => void;
  /** Emails waiting to be added to this session (the desktop chat shows the same as a Review chip). */
  emailReview?: { count: number; onOpen: () => void };
  onClose: () => void;
  notice: MobileNotice | null;
  friendlyToolLabel: (name?: string) => string;
  chipRowRef: RefObject<HTMLDivElement | null>;
  composerRef: RefObject<HTMLDivElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}

const chipKeyOf = (c: ElementContext) => `${elementKey(c)}|${c.selectedText ?? ''}`;
const chipLabelOf = (c: ElementContext, persona: 'non-technical' | 'developer') => {
  if (c.selectedText) return `"${c.selectedText}"`;
  const kind = persona === 'developer' ? `<${c.tagName}>` : friendlyElementKind(c.tagName);
  return c.renderedText ? `${kind}: ${c.renderedText}` : kind;
};

export function MobileChatCard({
  open,
  bubblePos,
  canEdit,
  currentRoute,
  astroBase,
  knownRoutes,
  persona,
  spend,
  entries,
  live,
  input,
  onChangeInput,
  chips,
  onRemoveChip,
  onClearChips,
  onFocusChip,
  attachments,
  onRemoveAttachment,
  googleChips = [],
  activeGoogleKey = null,
  folderNotice = null,
  skippedFiles = null,
  onDismissSkippedFiles,
  onSelectGoogleChip,
  onRemoveGoogleChip,
  onChangeGoogleIntent,
  onRecheckGoogleChip,
  onAttachGoogleUrl,
  onOpenEarlierEdit,
  onDismissFolderNotice,
  onPasteText,
  uploading,
  onTriggerPhotoUpload,
  onSend,
  onAbort,
  onContinueRun,
  onCancelQueued,
  siteChecksNotice,
  onOpenNewPage,
  onNavigateRouteAndClose,
  onRetryPageRequest,
  onDeletePageRequest,
  liveVisibilityByRoute,
  pageRequestsMap,
  isBrowseOnly = false,
  onStartEditingFromProposal,
  onShowHistory,
  emailReview,
  onClose,
  notice,
  friendlyToolLabel,
  chipRowRef,
  composerRef,
  textareaRef,
}: Props) {
  const [rendered, setRendered] = useState(open);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [showAddGoogle, setShowAddGoogle] = useState(false);
  const [hasAttachmentOverflow, setHasAttachmentOverflow] = useState(false);
  const addMenuContainerRef = useRef<HTMLDivElement>(null);
  const attachmentsScrollRef = useRef<HTMLDivElement>(null);
  const [pendingSend, setPendingSend] = useState<{
    text: string;
    baselineEntryCount: number;
  } | null>(null);
  const vvMetrics = useVisualViewport();

  useEffect(() => {
    if (open) {
      setRendered(true);
      return;
    }
    setShowAddMenu(false);
    const timer = setTimeout(() => setRendered(false), 170);
    return () => clearTimeout(timer);
  }, [open]);

  // Dismiss + Add menu on Escape or outside click/tap
  useEffect(() => {
    if (!showAddMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowAddMenu(false);
    };
    const onPointerDown = (e: MouseEvent) => {
      if (
        addMenuContainerRef.current &&
        !addMenuContainerRef.current.contains(e.target as Node)
      ) {
        setShowAddMenu(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [showAddMenu]);

  // Track horizontal overflow on the 1-row attachment strip so the right-edge fade only shows when scrollable
  useEffect(() => {
    const el = attachmentsScrollRef.current;
    if (!el) {
      setHasAttachmentOverflow(false);
      return;
    }
    const update = () => {
      setHasAttachmentOverflow(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [attachments.length, open, rendered]);

  const [continuingRun, setContinuingRun] = useState(false);
  useEffect(() => {
    if (live.busy || !live.runFailure) setContinuingRun(false);
  }, [live.busy, live.runFailure]);

  // Clear optimistic pending state once the server starts the turn, fails, or already replied
  useEffect(() => {
    if (!pendingSend) return;
    const hasNewAssistant = entries
      .slice(pendingSend.baselineEntryCount)
      .some((e) => e.role === 'assistant' && !e.isIntermediate && e.text.trim().length > 0);
    if (live.busy || live.runFailure || hasNewAssistant) {
      setPendingSend(null);
    }
  }, [pendingSend, live.busy, live.runFailure, entries]);

  // Auto-grow composer textarea as the user types multiple lines (capped at ~4 lines / 100px)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 100)}px`;
    el.style.overflowY = el.scrollHeight > 100 ? 'auto' : 'hidden';
  }, [input, open, rendered, textareaRef]);

  if (!rendered) return null;

  const readyGoogleChips = googleChips.filter(
    (c): c is Extract<GoogleChipState, { status: 'ready' }> => c.status === 'ready',
  );
  const activeGoogleChip = activeGoogleKey
    ? readyGoogleChips.find((c) => c.canonicalKey === activeGoogleKey) ?? null
    : null;

  const submitPrompt = (whenBusy?: 'steer' | 'followUp', overrideText?: string) => {
    const raw = (overrideText ?? input).trim();
    if (!raw && attachments.length === 0 && chips.length === 0 && readyGoogleChips.length === 0) return;
    // With nothing typed, the bubble shows the message that is sent in its place
    const displayText =
      raw ||
      defaultPromptFor({
        chipCount: chips.length,
        attachments,
        googleTitles: readyGoogleChips.map((c) => c.resource.title),
      });
    if (!live.busy) {
      setPendingSend({ text: displayText, baselineEntryCount: entries.length });
    }
    void Promise.resolve(onSend(whenBusy, overrideText)).then((ok) => {
      if (ok === false) setPendingSend(null);
    });
  };

  // Scope the compact view strictly to the latest turn so older replies never flicker back while working
  let lastUserIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]!.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const lastUser = lastUserIdx >= 0 ? entries[lastUserIdx]! : null;
  const turnEntries = lastUserIdx >= 0 ? entries.slice(lastUserIdx + 1) : entries;
  let lastAssistant: TranscriptEntryDto | null = null;
  let turnPageRequest = lastUser?.pageRequest ?? null;
  let turnEditProposal: import('@halley/shared').EditProposalMetadata | null = null;
  let turnHelpOffer: { summary: string } | null = null;
  for (let i = 0; i < turnEntries.length; i++) {
    const e = turnEntries[i]!;
    if (e.role === 'tool' && e.pageRequest) {
      turnPageRequest = e.pageRequest;
    }
    if (e.role === 'tool' && e.editProposal) {
      turnEditProposal = e.editProposal;
    }
    if (e.role === 'tool' && e.helpOffer) {
      turnHelpOffer = e.helpOffer;
    }
    if (e.role === 'assistant' && !e.isIntermediate && e.text.trim()) {
      lastAssistant = e;
    }
  }
  const liveTurnPageRequest = turnPageRequest
    ? (pageRequestsMap?.[turnPageRequest.pageRequestId] ?? turnPageRequest)
    : null;

  const totalBudget = spend.dailyCapUsd + spend.extraGrantedUsd;
  const spendPct = totalBudget > 0 ? Math.round((spend.spentTodayUsd / totalBudget) * 100) : 0;

  const isWorking = live.busy || Boolean(pendingSend);
  // A new-page request is shown by its card, which has the title and the address; a bubble above
  // the card would say the same again.
  const showsPageCard = Boolean(liveTurnPageRequest && onRetryPageRequest && onDeletePageRequest);
  const displayedUserText = pendingSend
    ? pendingSend.text
    : lastUser
      ? lastUser.checkRepair
        ? lastUser.text
        : lastUser.pageRequest
          ? showsPageCard
            ? null
            : `New page: ${lastUser.pageRequest.title} (${lastUser.pageRequest.route})`
          : parseUserMessageDisplay(lastUser.text).body
      : null;
  const starters = chatStarters(currentRoute);

  const isEmpty = !displayedUserText && !lastAssistant && !liveTurnPageRequest && !isWorking && !live.runFailure;
  const keyboardOpen = vvMetrics.offsetBottom > 80;
  const winW = typeof window !== 'undefined' ? window.innerWidth : 390;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 844;
  const anchorTop = !keyboardOpen && bubblePos.y < winH * 0.35;
  const targetMaxH = Math.max(210, Math.min(Math.round(winH * 0.43), vvMetrics.height - 72));
  const originXPct = Math.max(8, Math.min(92, Math.round(((bubblePos.x + 27) / Math.max(1, winW)) * 100)));

  return (
    <div
      role="dialog"
      aria-label="Halley chat"
      inert={!open || undefined}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        width: 'min(92vw, 360px)',
        maxHeight: `${targetMaxH}px`,
        left: '50%',
        transformOrigin: `${originXPct}% ${anchorTop ? '0%' : '100%'}`,
        ...(anchorTop
          ? { top: '56px' }
          : { bottom: `${vvMetrics.offsetBottom + 12}px` }),
      }}
      className={`fixed z-40 flex flex-col overflow-visible rounded-2xl border border-stone-200 bg-white shadow-2xl ring-1 ring-black/5 ${
        open ? 'halley-card-enter' : 'halley-card-exit pointer-events-none'
      }`}
    >
      {/* Slim Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 rounded-t-2xl border-b border-stone-100 bg-[#FAF9F7] px-3 py-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-xs font-semibold text-stone-900">Halley</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onShowHistory}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-stone-600 hover:bg-stone-200/60 hover:text-stone-900"
          >
            <History className="h-3 w-3" />
            Show history
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              onClose();
            }}
            aria-label="Close chat card"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-200/60 hover:text-stone-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* One-line blocking notice */}
      {notice && (
        <div
          className={`flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px] ${
            notice.tone === 'teal'
              ? 'border-teal-200 bg-teal-50 text-teal-900'
              : 'border-amber-200 bg-amber-50 text-amber-950'
          }`}
        >
          <span className="flex items-center gap-1.5 truncate">
            <AlertTriangle className="h-3 w-3 shrink-0 text-amber-700" />
            <span className="truncate">{notice.text}</span>
          </span>
          <button
            type="button"
            onClick={notice.onAction}
            className="shrink-0 rounded-md bg-stone-900 px-2 py-0.5 text-[11px] font-semibold text-white"
          >
            {notice.actionLabel}
          </button>
        </div>
      )}

      {emailReview && emailReview.count > 0 && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-950">
          <span className="flex items-center gap-1.5 truncate">
            <Mail className="h-3 w-3 shrink-0 text-amber-700" />
            <span className="truncate">{newEmailsLabel(emailReview.count)}</span>
          </span>
          <button
            type="button"
            onClick={emailReview.onOpen}
            className="shrink-0 rounded-md bg-stone-900 px-2 py-0.5 text-[11px] font-semibold text-white"
          >
            Review
          </button>
        </div>
      )}

      {/* Compact Body: Starter pills when empty OR latest exchange / calm working state */}
      <div className="flex-1 overflow-y-auto px-3 py-2.5 space-y-2">
        {isEmpty ? (
          canEdit ? (
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={onOpenNewPage}
                className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50/80 px-2.5 py-1 text-[11px] font-medium text-amber-900"
              >
                <FilePlus className="h-3 w-3" />
                Add a new page
              </button>
              <button
                type="button"
                onClick={() => submitPrompt(undefined, starters.whatsOnThisPage)}
                className="rounded-full border border-stone-200 bg-[#FAF9F7] px-2.5 py-1 text-[11px] font-medium text-stone-700"
              >
                {starters.whatsOnThisPage}
              </button>
              <button
                type="button"
                onClick={() => submitPrompt(undefined, starters.addEvent)}
                className="rounded-full border border-stone-200 bg-[#FAF9F7] px-2.5 py-1 text-[11px] font-medium text-stone-700"
              >
                {starters.addEvent}
              </button>
            </div>
          ) : (
            <p className="text-xs text-stone-500">No messages in this published edit.</p>
          )
        ) : (
          <>
            {displayedUserText && (
              <div className="flex justify-end">
                <div className="max-w-[88%] rounded-2xl rounded-tr-sm [overflow-wrap:anywhere] bg-stone-900 px-3 py-1.5 text-xs leading-relaxed text-white">
                  <p className="line-clamp-3 whitespace-pre-wrap break-words">
                    {displayedUserText}
                  </p>
                </div>
              </div>
            )}

            {turnEditProposal && (
              <EditProposalCard
                proposal={turnEditProposal}
                isBrowseOnly={isBrowseOnly}
                onStartEditing={
                  onStartEditingFromProposal
                    ? (proposal) => {
                        onClose();
                        onStartEditingFromProposal(proposal);
                      }
                    : undefined
                }
              />
            )}

            {liveTurnPageRequest && onRetryPageRequest && onDeletePageRequest && (
              <NewPageCard
                pageRequest={liveTurnPageRequest}
                liveVisibility={liveVisibilityByRoute?.get(liveTurnPageRequest.route)}
                persona={persona}
                canEdit={canEdit}
                spendCapped={spend.capped}
                onNavigateRoute={onNavigateRouteAndClose}
                onRetry={onRetryPageRequest}
                onDelete={onDeletePageRequest}
              />
            )}

            {isWorking ? (
              <WorkingStatusBar
                entries={entries}
                live={live}
                sending={Boolean(pendingSend)}
                formatToolLabel={friendlyToolLabel}
                onStop={
                  canEdit
                    ? () => {
                        setPendingSend(null);
                        onAbort();
                      }
                    : undefined
                }
              />
            ) : lastAssistant ? (
              <div className="text-xs leading-relaxed text-stone-800">
                <ChatMessageContent
                  text={lastAssistant.text}
                  onNavigateRoute={onNavigateRouteAndClose}
                  knownRoutes={knownRoutes}
                  astroBase={astroBase}
                />
              </div>
            ) : null}

            {/* Under the reply, once it is written */}
            {turnHelpOffer && !isWorking && (
              <OpenHelpCard
                summary={turnHelpOffer.summary}
              />
            )}

            {live.runFailure && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-800">
                <div>
                  <strong>{RUN_FAILED_LABEL}</strong>{' '}
                  {formatRunFailureMessage(live.runFailure.detail || live.runFailure.reason)}
                </div>
                {canEdit && !spend.capped && !live.busy && onContinueRun && live.runFailure.reason !== 'nothing_to_answer' && (
                  <button
                    type="button"
                    disabled={continuingRun}
                    onClick={() => {
                      if (continuingRun) return;
                      setContinuingRun(true);
                      void Promise.resolve(onContinueRun()).then((ok) => {
                        if (ok === false) setContinuingRun(false);
                      });
                    }}
                    className="shrink-0 rounded-md border border-red-300 bg-white px-2 py-0.5 text-[11px] font-medium text-red-900 hover:bg-red-100 disabled:opacity-50 transition-colors"
                  >
                    {continuingRun ? 'Continuing…' : 'Continue'}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {canEdit && siteChecksNotice}

      {canEdit && (
        <QueuedMessagesShelf
          queuedMessages={live.queuedMessages ?? []}
          onRemove={onCancelQueued}
        />
      )}

      {/* Compact Composer */}
      {canEdit && (
        <div className="shrink-0 rounded-b-2xl border-t border-stone-100 bg-white px-2.5 py-2 space-y-1.5">
          {!spend.capped && spendPct >= 75 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
              {budgetUsedLine(spendPct, spend.spentTodayUsd, totalBudget)}
            </div>
          )}

          {chips.length > 0 && (
            <div className="space-y-1">
              <div ref={chipRowRef} className="flex items-center gap-1 overflow-x-auto pb-0.5">
                {chips.map((c) => {
                  const key = chipKeyOf(c);
                  return (
                    <span
                      key={key}
                      data-chip-key={key}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-200 bg-amber-50 py-0.5 pl-1 pr-1.5 text-[11px] font-medium text-amber-900"
                    >
                      <button
                        type="button"
                        onClick={() => onFocusChip(c)}
                        className="inline-flex items-center gap-1"
                      >
                        <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-600 px-1 text-[10px] font-bold text-white">
                          {[...new Set(chips.map((x) => elementKey(x)))].indexOf(elementKey(c)) + 1}
                        </span>
                        <span className="max-w-[130px] truncate">{chipLabelOf(c, persona)}</span>
                      </button>
                      <button
                        type="button"
                        aria-label="Remove selection"
                        onClick={() => onRemoveChip(key)}
                        className="text-amber-700 hover:text-red-700"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  );
                })}
                {chips.length > 1 && (
                  <button
                    type="button"
                    onClick={onClearChips}
                    className="shrink-0 text-[10px] font-medium text-stone-500 underline"
                  >
                    Clear all
                  </button>
                )}
              </div>
              {!input.trim() && !isWorking && !spend.capped && (
                <div className="flex items-center gap-1 overflow-x-auto">
                  {[
                    {
                      label: 'Make clearer',
                      prompt:
                        chips.length === 1
                          ? 'Rewrite this so it reads more clearly and warmly while keeping all factual details.'
                          : 'Rewrite these selected sections so they read more clearly and warmly while keeping all factual details.',
                    },
                    {
                      label: chips.length === 1 ? 'Remove this' : 'Remove these',
                      prompt:
                        chips.length === 1
                          ? 'Remove this from the page cleanly.'
                          : 'Remove these selected items from the page cleanly.',
                    },
                  ].map((q) => (
                    <button
                      key={q.label}
                      type="button"
                      onClick={() => submitPrompt(undefined, q.prompt)}
                      className="shrink-0 rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] font-medium text-stone-600"
                    >
                      {q.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {spend.capped ? (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-amber-950">{BUDGET_REACHED_TITLE}</p>
                <p className="mt-0.5 text-[11.5px] leading-snug text-amber-900">{BUDGET_REACHED_BODY}</p>
              </div>
            </div>
          ) : (
            <>
              {folderNotice && onDismissFolderNotice && (
                <GoogleFolderNotice message={folderNotice} onDismiss={onDismissFolderNotice} />
              )}
              {skippedFiles && onDismissSkippedFiles && (
                <GoogleFolderNotice
                  title={
                    skippedFiles.includes(', ')
                      ? "These file types can't be attached"
                      : "This file type can't be attached"
                  }
                  message={`${skippedFiles} ${skippedFiles.includes(', ') ? 'were' : 'was'} left out. Attach photos, PDFs, Word .docx files, or fonts (.woff2, .woff, .ttf, .otf).`}
                  onDismiss={onDismissSkippedFiles}
                />
              )}

              {googleChips.length > 0 && onSelectGoogleChip && onRemoveGoogleChip && (
                <GoogleResourceChipStrip
                  chips={googleChips}
                  activeKey={activeGoogleKey}
                  onSelect={(k) => onSelectGoogleChip(activeGoogleKey === k ? null : k)}
                  onRemove={onRemoveGoogleChip}
                  variant="mobile"
                />
              )}

              <div ref={addMenuContainerRef} className="relative">
                {showAddGoogle && onAttachGoogleUrl && (
                  <AddGoogleLinkPopover
                    onSubmitUrl={onAttachGoogleUrl}
                    onClose={() => setShowAddGoogle(false)}
                  />
                )}

                {showAddMenu && (
                  <div
                    role="menu"
                    aria-label="Add to message"
                    className="absolute bottom-full left-0 right-0 z-30 mb-2 rounded-[14px] border border-stone-300 bg-white p-1.5 shadow-[0_14px_32px_rgba(28,25,23,0.18),0_2px_6px_rgba(28,25,23,0.06)]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      disabled={uploading}
                      onClick={() => {
                        setShowAddMenu(false);
                        onTriggerPhotoUpload();
                      }}
                      className="flex min-h-[54px] w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition hover:bg-stone-100 active:bg-stone-100 disabled:opacity-50"
                    >
                      <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[9px] border border-stone-200 bg-[#FAF9F7] text-stone-700">
                        <ImagePlus className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13.5px] font-semibold leading-tight text-stone-900">
                          {ADD_FILE_LABEL}
                        </span>
                        <span className="mt-0.5 block text-[11.5px] leading-snug text-stone-500">
                          {ADD_FILE_HINT}
                        </span>
                      </span>
                    </button>

                    {onAttachGoogleUrl && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setShowAddMenu(false);
                          setShowAddGoogle(true);
                        }}
                        className="flex min-h-[54px] w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition hover:bg-stone-100 active:bg-stone-100"
                      >
                        <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[9px] border border-stone-200 bg-[#FAF9F7] text-stone-700">
                          <Link2 className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13.5px] font-semibold leading-tight text-stone-900">
                            Google link
                          </span>
                          <span className="mt-0.5 block text-[11.5px] leading-snug text-stone-500">
                            Docs, Sheets, Slides, Forms, or Drive
                          </span>
                        </span>
                      </button>
                    )}

                    {onOpenEarlierEdit && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setShowAddMenu(false);
                          onOpenEarlierEdit();
                        }}
                        className="flex min-h-[54px] w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition hover:bg-stone-100 active:bg-stone-100"
                      >
                        <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[9px] border border-stone-200 bg-[#FAF9F7] text-stone-700">
                          <History className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13.5px] font-semibold leading-tight text-stone-900">Earlier edit</span>
                          <span className="mt-0.5 block text-[11.5px] leading-snug text-stone-500">A published edit, for context</span>
                        </span>
                      </button>
                    )}
                  </div>
                )}

                {(() => {
                  const hasContent =
                    input.trim().length > 0 ||
                    attachments.length > 0 ||
                    chips.length > 0 ||
                    readyGoogleChips.length > 0;
                  return (
                    <div
                      ref={composerRef}
                      className={`rounded-[14px] border border-stone-300 px-2.5 pt-2.5 pb-2 transition focus-within:border-amber-600/70 focus-within:bg-white focus-within:ring-[3px] focus-within:ring-amber-500/12 ${
                        isWorking ? 'bg-white' : 'bg-[#FAF9F7]'
                      }`}
                    >
                      {attachments.length > 0 && (
                        <div className="relative mb-2 overflow-hidden">
                          <div
                            ref={attachmentsScrollRef}
                            className="flex flex-nowrap items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                          >
                            {attachments.map((a) => (
                              <span
                                key={a.stagedId}
                                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[9px] border border-[#E2DFDA] bg-[#FAF9F7] pl-1.5 text-xs font-medium text-stone-800"
                              >
                                {a.thumbnailDataUrl ? (
                                  <img
                                    src={a.thumbnailDataUrl}
                                    alt={a.filename}
                                    className="h-[22px] w-[22px] shrink-0 rounded-[5px] object-cover"
                                  />
                                ) : (
                                  <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[5px] bg-red-50 text-red-600">
                                    <FileText className="h-3.5 w-3.5" />
                                  </span>
                                )}
                                <span className="max-w-[128px] truncate">{attachmentLabel(a.filename)}</span>
                                <button
                                  type="button"
                                  aria-label={`Remove ${attachmentLabel(a.filename)}`}
                                  onClick={() => onRemoveAttachment(a.stagedId)}
                                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-r-[8px] border-l border-[#ECEAE5] text-stone-600 transition hover:bg-stone-200/70 hover:text-stone-900 active:bg-stone-200"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </span>
                            ))}
                          </div>
                          {hasAttachmentOverflow && (
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-white to-transparent"
                            />
                          )}
                        </div>
                      )}

                      <textarea
                        ref={textareaRef}
                        data-help-id="composer-input"
                        rows={1}
                        enterKeyHint="enter"
                        value={input}
                        onChange={(e) => onChangeInput(e.target.value)}
                        onPaste={(e) => {
                          const text = e.clipboardData?.getData('text/plain');
                          if (text && onPasteText?.(text)) {
                            e.preventDefault();
                          }
                        }}
                        placeholder={
                          isWorking
                            ? 'Type your next request…'
                            : chips.length > 0
                              ? isBrowseOnly
                                ? `Ask Halley about ${chips.length === 1 ? 'this' : 'these'}…`
                                : 'What should Halley change?'
                              : readyGoogleChips.length > 0
                                ? isBrowseOnly
                                  ? `Ask Halley to inspect ${readyGoogleChips.length === 1 ? 'this' : 'these'}…`
                                  : `Tell Halley what to do with ${readyGoogleChips.length === 1 ? 'this' : 'these'}…`
                                : isBrowseOnly
                                  ? 'Ask a question about the site…'
                                  : `Ask Halley about ${currentRoute === '/' ? 'the home page' : currentRoute}…`
                        }
                        className="max-h-[100px] w-full resize-none overflow-y-auto bg-transparent text-base leading-[1.38] text-stone-900 placeholder:text-stone-400 outline-none"
                      />

                      <div className="mt-2 flex items-center justify-between gap-2">
                        {uploading ? (
                          <button
                            type="button"
                            disabled
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] border border-amber-200 bg-amber-50 px-3 text-[13px] font-medium text-amber-900"
                          >
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Uploading…</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            data-help-id="chat.add"
                            aria-haspopup="menu"
                            aria-expanded={showAddMenu}
                            onClick={() => {
                              if (!showAddMenu) {
                                textareaRef.current?.blur();
                                setShowAddGoogle(false);
                              }
                              setShowAddMenu((v) => !v);
                            }}
                            className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] border px-3 text-[13px] transition ${
                              showAddMenu
                                ? 'border-stone-300 bg-stone-200 font-semibold text-stone-900'
                                : 'border-[#E2DFDA] bg-white font-medium text-stone-700 active:bg-stone-100'
                            }`}
                          >
                            {showAddMenu ? (
                              <>
                                <X className="h-3.5 w-3.5" />
                                <span>Close</span>
                              </>
                            ) : (
                              <>
                                <Plus className="h-3.5 w-3.5" />
                                <span>Add</span>
                              </>
                            )}
                          </button>
                        )}

                        {isWorking ? (
                          <button
                            type="button"
                            disabled={!hasContent}
                            onClick={() => submitPrompt('followUp')}
                            aria-label="Send next message"
                            className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] px-3.5 text-[13px] font-semibold transition ${
                              hasContent
                                ? 'bg-stone-900 text-white active:bg-stone-800'
                                : 'cursor-not-allowed bg-stone-200 text-stone-400'
                            }`}
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                            <span>Send next</span>
                          </button>
                        ) : (
                          <>
                          <button
                            type="button"
                            disabled={!hasContent}
                            onClick={() => submitPrompt()}
                            aria-label="Send message"
                            data-help-id="composer-send"
                            className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] px-3.5 text-[13px] font-semibold transition ${
                              hasContent
                                ? 'bg-stone-900 text-white active:bg-stone-800'
                                : 'cursor-not-allowed bg-stone-200 text-stone-400'
                            }`}
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                            <span>Send</span>
                          </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            </>
          )}
        </div>
      )}

      {activeGoogleChip && onSelectGoogleChip && onChangeGoogleIntent && onRecheckGoogleChip && (
        <GoogleResourceInspector
          chip={activeGoogleChip}
          currentRoute={currentRoute}
          onChangeIntent={onChangeGoogleIntent}
          onRecheck={onRecheckGoogleChip}
          onClose={() => onSelectGoogleChip(null)}
          variant="mobile"
        />
      )}
    </div>
  );
}
