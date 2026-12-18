import {
  Activity,
  AlertCircle,
  ArrowUp,
  Camera,
  Check,
  ChevronDown,
  History,
  ImagePlus,
  Link2,
  Loader2,
  Plus,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';

export interface DesktopComposerProps {
  composerRef: RefObject<HTMLDivElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  input: string;
  onChangeInput: (val: string) => void;
  onPasteText: (text: string) => boolean;
  onHandleFiles: (files: FileList | null) => void;
  currentRoute: string;
  chipsCount: number;
  googleChipsCount: number;
  attachmentsCount: number;
  liveBusy: boolean;
  isBrowseOnly?: boolean;
  sendingPrompt: boolean;
  uploading: boolean;
  capturingScreenshot: boolean;
  spendCapped: boolean;
  canCapturePreview: boolean;
  isPreviewPaused: boolean;
  markupActive: boolean;
  showCapturePrimer: boolean;
  onOpenAddGooglePopover: () => void;
  /** Attach a published edit for context (the "Earlier edit" picker). */
  onOpenEarlierEdit?: () => void;
  onTriggerScreenshot: () => void;
  onCloseOtherPopovers: () => void;
  persona: 'non-technical' | 'developer';
  onChangePersona: (next: 'non-technical' | 'developer') => void;
  onOpenDiagnostics?: () => void;
  onSend: (whenBusy?: 'steer' | 'followUp') => void;
}

export function DesktopComposer({
  composerRef,
  textareaRef,
  fileInputRef,
  input,
  onChangeInput,
  onPasteText,
  onHandleFiles,
  currentRoute,
  chipsCount,
  googleChipsCount,
  attachmentsCount,
  liveBusy,
  isBrowseOnly = false,
  sendingPrompt,
  uploading,
  capturingScreenshot,
  spendCapped,
  canCapturePreview,
  isPreviewPaused,
  markupActive,
  showCapturePrimer,
  onOpenAddGooglePopover,
  onOpenEarlierEdit,
  onTriggerScreenshot,
  onCloseOtherPopovers,
  persona,
  onChangePersona,
  onOpenDiagnostics,
  onSend,
}: DesktopComposerProps) {
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [showToneMenu, setShowToneMenu] = useState(false);
  const addMenuContainerRef = useRef<HTMLDivElement>(null);
  const toneMenuContainerRef = useRef<HTMLDivElement>(null);

  const hasContent =
    input.trim().length > 0 ||
    attachmentsCount > 0 ||
    chipsCount > 0 ||
    googleChipsCount > 0;

  // Dismiss + Add popover on Escape or outside click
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

  // Dismiss Tone popover on Escape or outside click
  useEffect(() => {
    if (!showToneMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowToneMenu(false);
    };
    const onPointerDown = (e: MouseEvent) => {
      if (
        toneMenuContainerRef.current &&
        !toneMenuContainerRef.current.contains(e.target as Node)
      ) {
        setShowToneMenu(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [showToneMenu]);

  if (spendCapped) {
    return (
      <div
        role="status"
        className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 flex items-start gap-2.5"
      >
        <AlertCircle className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
        <div className="min-w-0">
          <p className="text-xs font-semibold text-amber-950">Daily AI budget reached</p>
          <p className="mt-0.5 text-[11px] leading-snug text-amber-900">
            Ask an admin to grant extra allowance to keep sending requests.
          </p>
        </div>
      </div>
    );
  }

  const isBusyUploading = uploading || capturingScreenshot;

  return (
    <div ref={addMenuContainerRef} className="relative">
      {/* Hidden file input shared with + Add -> Photo or PDF */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,application/pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        multiple
        className="hidden"
        onChange={(e) => onHandleFiles(e.target.files)}
      />

      {/* Upward + Add popover */}
      {showAddMenu && !markupActive && (
        <div
          role="menu"
          aria-label="Add to message"
          className="absolute bottom-full left-0 right-0 z-30 mb-2 rounded-xl border border-stone-300 bg-white p-1.5 shadow-[0_14px_32px_rgba(28,25,23,0.16),0_2px_6px_rgba(28,25,23,0.06)]"
        >
          <button
            type="button"
            role="menuitem"
            disabled={uploading}
            onClick={() => {
              setShowAddMenu(false);
              fileInputRef.current?.click();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-stone-100 disabled:opacity-50"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-stone-200 bg-[#FAF9F7] text-stone-700">
              <ImagePlus className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold leading-tight text-stone-900">
                Photo or PDF
              </span>
              <span className="mt-0.5 block truncate text-[10.5px] leading-tight text-stone-500">
                JPG, PNG, PDF, or Word
              </span>
            </span>
          </button>

          {canCapturePreview && (
            <button
              type="button"
              role="menuitem"
              disabled={uploading || capturingScreenshot || isPreviewPaused}
              onClick={() => {
                setShowAddMenu(false);
                onTriggerScreenshot();
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-transparent"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-stone-200 bg-[#FAF9F7] text-stone-700">
                <Camera className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold leading-tight text-stone-900">
                  Screenshot preview
                </span>
                <span className="mt-0.5 block truncate text-[10.5px] leading-tight text-stone-500">
                  {isPreviewPaused
                    ? 'Resume preview to capture'
                    : 'Capture & mark up the page'}
                </span>
              </span>
            </button>
          )}

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setShowAddMenu(false);
              onOpenAddGooglePopover();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-stone-100"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-stone-200 bg-[#FAF9F7] text-stone-700">
              <Link2 className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold leading-tight text-stone-900">
                Google link
              </span>
              <span className="mt-0.5 block truncate text-[10.5px] leading-tight text-stone-500">
                Docs, Sheets, Slides, or Drive
              </span>
            </span>
          </button>

          {onOpenEarlierEdit && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setShowAddMenu(false);
                onOpenEarlierEdit();
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-stone-100"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-stone-200 bg-[#FAF9F7] text-stone-700">
                <History className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold leading-tight text-stone-900">Earlier edit</span>
                <span className="mt-0.5 block truncate text-[10.5px] leading-tight text-stone-500">A published edit, for context</span>
              </span>
            </button>
          )}
        </div>
      )}

      {/* Composer Box */}
      <div
        ref={composerRef}
        className={`rounded-xl border border-stone-300 px-2.5 pt-2.5 pb-2 transition focus-within:border-amber-600/60 focus-within:bg-white focus-within:ring-[3px] focus-within:ring-amber-500/10 ${
          liveBusy ? 'bg-white' : 'bg-[#FAF9F7]'
        } ${markupActive ? 'pointer-events-none opacity-50' : ''}`}
      >
        <textarea
          ref={textareaRef}
          data-help-id="composer-input"
          rows={2}
          value={input}
          onChange={(e) => onChangeInput(e.target.value)}
          onPaste={(e) => {
            const text = e.clipboardData?.getData('text/plain');
            if (text && onPasteText(text)) {
              e.preventDefault();
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (hasContent) {
                onSend(liveBusy ? 'followUp' : undefined);
              }
            }
          }}
          placeholder={
            liveBusy
              ? 'Type a correction or your next request…'
              : chipsCount > 0
                ? isBrowseOnly
                  ? `Ask Halley about ${chipsCount === 1 ? 'this' : 'these'}…`
                  : `What should Halley change about ${chipsCount === 1 ? 'this' : 'these'}?`
                : googleChipsCount > 0
                  ? isBrowseOnly
                    ? 'Ask Halley to compare or inspect these Google links…'
                    : 'What should Halley do with these Google links?'
                  : isBrowseOnly
                    ? 'Ask a question about the site, or describe a change you\'d like to plan…'
                    : `Ask Halley about ${currentRoute === '/' ? 'Home Page' : currentRoute}, or paste a Google link…`
          }
          className="w-full resize-none bg-transparent text-sm leading-snug text-stone-900 placeholder:text-stone-400 outline-none"
        />

        <div
          className={`mt-1.5 flex items-center justify-between gap-2 transition-opacity ${
            showCapturePrimer ? 'opacity-55' : ''
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              data-help-id="chat.add"
              disabled={isBusyUploading}
              aria-haspopup="menu"
              aria-expanded={showAddMenu}
              onClick={() => {
                if (!showAddMenu) {
                  setShowToneMenu(false);
                  onCloseOtherPopovers();
                }
                setShowAddMenu((v) => !v);
              }}
              className={`inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition ${
                isBusyUploading
                  ? 'border-amber-200 bg-amber-50 font-medium text-amber-900'
                  : showAddMenu
                    ? 'border-stone-300 bg-[#EFECE7] font-semibold text-stone-900'
                    : 'border-[#E2DFDA] bg-white font-medium text-stone-700 hover:bg-stone-100 hover:text-stone-900'
              }`}
            >
              {isBusyUploading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{capturingScreenshot ? 'Capturing…' : 'Uploading…'}</span>
                </>
              ) : showAddMenu ? (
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
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {liveBusy ? (
              hasContent ? (
                <>
                  <button
                    type="button"
                    onClick={() => onSend('steer')}
                    title="Redirect Halley right now"
                    className="inline-flex h-[30px] items-center rounded-lg border border-amber-600/35 bg-amber-50 px-2.5 text-xs font-semibold text-amber-900 transition hover:bg-amber-100"
                  >
                    Redirect
                  </button>
                  <button
                    type="button"
                    onClick={() => onSend('followUp')}
                    title="Run this after Halley finishes"
                    className="inline-flex h-[30px] items-center rounded-lg bg-stone-900 px-2.5 text-xs font-semibold text-white transition hover:bg-stone-800"
                  >
                    Send next
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled
                  title="Type a message to send next"
                  className="inline-flex h-[30px] cursor-not-allowed items-center rounded-lg bg-stone-200 px-2.5 text-xs font-semibold text-stone-400"
                >
                  Send next
                </button>
              )
            ) : (
              <>
              <button
                type="button"
                disabled={!hasContent || sendingPrompt}
                onClick={() => onSend()}
                title={hasContent ? 'Send message (Enter)' : 'Type a message to send'}
                data-help-id="composer-send"
                className={`inline-flex h-[30px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition ${
                  hasContent && !sendingPrompt
                    ? 'bg-stone-900 text-white hover:bg-stone-800'
                    : 'cursor-not-allowed bg-stone-200 text-stone-400'
                }`}
              >
                {sendingPrompt ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <ArrowUp className="h-3.5 w-3.5" />
                )}
                <span>{sendingPrompt ? 'Sending…' : 'Send'}</span>
              </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Quiet Micro-Footer: Tone Popover + Keyboard Hint */}
      <div className="mt-1.5 flex min-h-[26px] items-center justify-between gap-2">
        <div ref={toneMenuContainerRef} className="relative">
          {showToneMenu && (
            <div
              role="menu"
              aria-label="Editor wording"
              className="absolute bottom-full left-0 z-30 mb-1.5 w-[252px] rounded-xl border border-stone-300 bg-white p-1 shadow-[0_12px_28px_rgba(28,25,23,0.14)]"
            >
              <button
                type="button"
                role="menuitemradio"
                aria-checked={persona === 'non-technical'}
                onClick={() => {
                  setShowToneMenu(false);
                  if (persona !== 'non-technical') onChangePersona('non-technical');
                }}
                className={`flex w-full items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-stone-100 ${
                  persona === 'non-technical' ? 'bg-[#FAF9F7]' : ''
                }`}
              >
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-stone-900">Everyday</span>
                  <span className="mt-0.5 block text-[10.5px] leading-snug text-stone-500">
                    Plain language, no code jargon
                  </span>
                </span>
                {persona === 'non-technical' && (
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                )}
              </button>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={persona === 'developer'}
                onClick={() => {
                  setShowToneMenu(false);
                  if (persona !== 'developer') onChangePersona('developer');
                }}
                className={`flex w-full items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-stone-100 ${
                  persona === 'developer' ? 'bg-[#FAF9F7]' : ''
                }`}
              >
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-stone-900">Developer</span>
                  <span className="mt-0.5 block text-[10.5px] leading-snug text-stone-500">
                    Include file paths, code, &amp; CSS details
                  </span>
                </span>
                {persona === 'developer' && (
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                )}
              </button>

              {onOpenDiagnostics && (
                <>
                  <div className="my-1 h-px bg-stone-100" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setShowToneMenu(false);
                      onOpenDiagnostics();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] font-medium text-stone-500 transition hover:bg-stone-100 hover:text-stone-800"
                  >
                    <Activity className="h-3.5 w-3.5 shrink-0 text-stone-400" />
                    <span>Diagnostics (for support)</span>
                  </button>
                </>
              )}
            </div>
          )}

          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={showToneMenu}
            aria-label={
              persona === 'developer'
                ? 'Editor wording: Developer'
                : 'Editor wording: Everyday'
            }
            onClick={() => {
              if (!showToneMenu) setShowAddMenu(false);
              setShowToneMenu((v) => !v);
            }}
            className={`inline-flex h-[26px] items-center gap-1 rounded-md text-[11px] font-medium transition ${
              persona === 'developer'
                ? 'border border-amber-200 bg-amber-50 px-2 text-amber-900 hover:bg-amber-100/80'
                : showToneMenu
                  ? 'border border-stone-200 bg-stone-100 px-1.5 text-stone-900'
                  : 'border border-transparent px-1.5 text-stone-600 hover:bg-stone-100 hover:text-stone-900'
            }`}
          >
            {persona === 'developer' ? (
              <>
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-600" />
                <strong className="font-semibold text-amber-950">Developer</strong>
              </>
            ) : (
              <span>
                Wording: <strong className="font-semibold text-stone-800">Everyday</strong>
              </span>
            )}
            <ChevronDown
              className={`h-3 w-3 shrink-0 transition-transform ${showToneMenu ? 'rotate-180' : ''}`}
            />
          </button>
        </div>

        <span className="shrink-0 pr-0.5 text-[10.5px] text-stone-400">
          {liveBusy ? 'Enter to send next' : 'Enter to send'}
        </span>
      </div>
    </div>
  );
}
