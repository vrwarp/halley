import {
  DRIVE_FOLDER_NOTICE_TITLE,
  friendlyGoogleKind,
  type GoogleResourceAttachment,
  type GoogleResourceIntent,
  type GoogleResourceKind,
} from '@halley/shared';
import {
  AlertCircle,
  Check,
  ClipboardList,
  Copy,
  ExternalLink,
  File,
  FileText,
  Loader2,
  Lock,
  Presentation,
  RefreshCw,
  Table2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export type GoogleChipState =
  | {
      status: 'checking';
      canonicalKey: string;
      kind: GoogleResourceKind;
      originalUrl: string;
    }
  | {
      status: 'ready';
      canonicalKey: string;
      resource: GoogleResourceAttachment;
      rechecking?: boolean;
    };

export function GoogleKindBadge({
  kind,
  thumbnailDataUrl,
  size = 'sm',
  checking = false,
}: {
  kind: GoogleResourceKind;
  thumbnailDataUrl?: string;
  size?: 'sm' | 'md';
  checking?: boolean;
}) {
  const boxClass = size === 'md' ? 'h-8 w-8 rounded-lg' : 'h-6 w-6 rounded-lg';
  const iconClass = size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5';

  if (thumbnailDataUrl && !checking) {
    return (
      <img
        src={thumbnailDataUrl}
        alt=""
        className={`${boxClass} shrink-0 object-cover border border-stone-200`}
      />
    );
  }

  const palette: Record<GoogleResourceKind, string> = {
    doc: 'bg-blue-50 text-blue-700',
    sheet: 'bg-emerald-50 text-emerald-700',
    slide: 'bg-amber-50 text-amber-700',
    form: 'bg-purple-50 text-purple-700',
    drive_file: 'bg-slate-100 text-slate-600',
  };

  if (checking) {
    return (
      <span className={`flex ${boxClass} shrink-0 items-center justify-center ${palette[kind]}`}>
        <Loader2 className={`${iconClass} animate-spin`} />
      </span>
    );
  }

  return (
    <span className={`flex ${boxClass} shrink-0 items-center justify-center ${palette[kind]}`}>
      {kind === 'doc' && <FileText className={iconClass} />}
      {kind === 'sheet' && <Table2 className={iconClass} />}
      {kind === 'slide' && <Presentation className={iconClass} />}
      {kind === 'form' && <ClipboardList className={iconClass} />}
      {kind === 'drive_file' && <File className={iconClass} />}
    </span>
  );
}

export function intentLabelFor(
  kind: GoogleResourceKind,
  intent: GoogleResourceIntent,
  isDriveImage: boolean,
): string {
  if (intent === 'link') return 'Link button';
  if (intent === 'extract') {
    if (kind === 'sheet') return 'Import table';
    if (kind === 'doc' || kind === 'slide') return 'Import text';
    if (kind === 'drive_file' && isDriveImage) return 'Add to site';
    return 'Add file to site';
  }
  switch (kind) {
    case 'form':
      return 'Embed form';
    case 'sheet':
      return 'Embed live';
    case 'doc':
      return 'Embed doc';
    case 'slide':
      return 'Embed slides';
    case 'drive_file':
      return 'Embed viewer';
  }
}

function chipSubline(res: GoogleResourceAttachment): string {
  if (res.visibility === 'private') return 'Fix sharing to use';
  if (res.visibility === 'not_found') return 'Link not found';
  if (res.visibility === 'closed') return 'Form closed';
  if (res.visibility === 'error') return "Couldn't verify";
  if (res.downloadLabel) return res.downloadLabel;
  const isImg = Boolean(res.mimeType?.toLowerCase().startsWith('image/'));
  return intentLabelFor(res.kind, res.intent, isImg);
}

/**
 * The red notice above the message box. By default it reports a pasted Drive folder link; a
 * folder link typed into "Attach a Google link" is reported next to that field instead.
 */
export function GoogleFolderNotice({
  title = DRIVE_FOLDER_NOTICE_TITLE,
  message,
  onDismiss,
}: {
  title?: string;
  message: string;
  onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-start justify-between gap-2 rounded-xl border border-red-200 bg-red-50/90 px-3 py-2 text-[11px] text-red-900"
    >
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
        <div>
          <div className="font-semibold">{title}</div>
          <div className="mt-0.5 text-red-700/90">{message}</div>
        </div>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Close notice"
        className="rounded-md p-0.5 text-red-400 hover:bg-red-100 hover:text-red-700"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function GoogleResourceChipStrip({
  chips,
  activeKey,
  onSelect,
  onRemove,
  onClearAll,
  variant = 'desktop',
}: {
  chips: GoogleChipState[];
  activeKey: string | null;
  onSelect: (canonicalKey: string) => void;
  onRemove: (canonicalKey: string) => void;
  onClearAll?: () => void;
  variant?: 'desktop' | 'mobile';
}) {
  if (chips.length === 0) return null;

  if (variant === 'mobile') {
    return (
      <div className="space-y-1.5 max-h-[116px] overflow-y-auto">
        {chips.map((chip) => {
          if (chip.status === 'checking') {
            return (
              <div
                key={chip.canonicalKey}
                className="flex items-center justify-between rounded-xl border border-dashed border-stone-300 bg-stone-50 overflow-hidden"
              >
                <div className="flex flex-1 items-center gap-2.5 py-1.5 pl-2.5 pr-2 min-w-0">
                  <GoogleKindBadge kind={chip.kind} checking />
                  <div className="min-w-0 leading-tight">
                    <div className="truncate text-xs font-medium text-stone-700">Checking access…</div>
                    <div className="text-[10px] text-stone-400">{friendlyGoogleKind(chip.kind)}</div>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Remove Google link"
                  onClick={() => onRemove(chip.canonicalKey)}
                  className="flex h-10 w-10 shrink-0 items-center justify-center border-l border-stone-200 text-stone-400 hover:text-stone-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          }

          const res = chip.resource;
          const isWarn = res.visibility === 'private' || res.visibility === 'not_found' || res.visibility === 'closed';
          const isSelected = activeKey === chip.canonicalKey;
          return (
            <div
              key={chip.canonicalKey}
              className={`flex items-center justify-between rounded-xl border overflow-hidden ${
                isWarn
                  ? 'border-amber-300 bg-amber-50'
                  : isSelected
                    ? 'border-stone-900 bg-stone-50 ring-2 ring-stone-900/10'
                    : 'border-stone-200 bg-stone-50'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect(chip.canonicalKey)}
                className="flex flex-1 items-center gap-2.5 py-1.5 pl-2.5 pr-2 text-left min-w-0"
              >
                <GoogleKindBadge
                  kind={res.kind}
                  thumbnailDataUrl={res.stagedAttachment?.thumbnailDataUrl}
                  checking={chip.rechecking}
                />
                <div className="min-w-0 leading-tight">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-900">
                    <span className="truncate">{res.title}</span>
                    {res.visibility === 'private' && (
                      <Lock className="h-3 w-3 shrink-0 text-amber-700" />
                    )}
                  </div>
                  <div className={`text-[10px] ${isWarn ? 'font-medium text-amber-800' : 'text-stone-500'}`}>
                    {chip.rechecking ? 'Rechecking…' : chipSubline(res)}
                  </div>
                </div>
              </button>
              <button
                type="button"
                aria-label={`Remove ${res.title}`}
                onClick={() => onRemove(chip.canonicalKey)}
                className={`flex h-10 w-10 shrink-0 items-center justify-center border-l ${
                  isWarn ? 'border-amber-200 text-amber-700' : 'border-stone-200 text-stone-400'
                }`}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px] text-stone-500">
        <span className="font-medium">
          {chips.length} Google {chips.length === 1 ? 'link' : 'links'} · click for options
        </span>
        {chips.length > 1 && onClearAll && (
          <button
            type="button"
            onClick={onClearAll}
            className="font-medium text-stone-500 underline decoration-stone-300 underline-offset-2 hover:text-red-700"
          >
            Clear all
          </button>
        )}
      </div>
      <div
        className={`grid gap-1.5 max-h-[124px] overflow-y-auto ${
          chips.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
        }`}
      >
        {chips.map((chip) => {
          if (chip.status === 'checking') {
            return (
              <div
                key={chip.canonicalKey}
                className="flex items-center justify-between gap-1 rounded-xl border border-dashed border-stone-300 bg-stone-50 py-1 pl-1.5 pr-1 text-[11px]"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <GoogleKindBadge kind={chip.kind} checking />
                  <div className="min-w-0 leading-tight">
                    <div className="truncate font-medium text-stone-700">Checking access…</div>
                    <div className="text-[10px] text-stone-400">{friendlyGoogleKind(chip.kind)}</div>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Remove Google link"
                  onClick={() => onRemove(chip.canonicalKey)}
                  className="shrink-0 rounded p-0.5 text-stone-400 hover:bg-stone-200 hover:text-stone-700"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          }

          const res = chip.resource;
          const isWarn = res.visibility === 'private' || res.visibility === 'not_found' || res.visibility === 'closed';
          const isSelected = activeKey === chip.canonicalKey;
          return (
            <div
              key={chip.canonicalKey}
              className={`flex items-center justify-between gap-1 rounded-xl border py-1 pl-1.5 pr-1 text-[11px] transition ${
                isWarn
                  ? isSelected
                    ? 'border-amber-400 bg-amber-50 ring-2 ring-amber-200/70'
                    : 'border-amber-300 bg-amber-50/80 hover:border-amber-400'
                  : isSelected
                    ? 'border-stone-900 bg-stone-50 ring-2 ring-stone-900/10'
                    : 'border-stone-200 bg-white shadow-xs hover:border-stone-400'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect(chip.canonicalKey)}
                className="flex flex-1 items-center gap-1.5 min-w-0 text-left"
              >
                <GoogleKindBadge
                  kind={res.kind}
                  thumbnailDataUrl={res.stagedAttachment?.thumbnailDataUrl}
                  checking={chip.rechecking}
                />
                <div className="min-w-0 leading-tight">
                  <div className="flex items-center gap-1">
                    <span className="truncate font-semibold text-stone-900">{res.title}</span>
                    {res.visibility === 'private' && (
                      <Lock className="h-3 w-3 shrink-0 text-amber-700" />
                    )}
                  </div>
                  <div className={`truncate text-[10px] ${isWarn ? 'font-medium text-amber-800' : 'text-stone-500'}`}>
                    {chip.rechecking ? 'Rechecking…' : chipSubline(res)}
                  </div>
                </div>
              </button>
              <button
                type="button"
                aria-label={`Remove ${res.title}`}
                onClick={() => onRemove(chip.canonicalKey)}
                className="shrink-0 rounded p-0.5 text-stone-400 hover:bg-stone-200/70 hover:text-stone-700"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function GoogleResourceInspector({
  chip,
  currentRoute,
  onChangeIntent,
  onRecheck,
  onClose,
  variant = 'desktop',
}: {
  chip: Extract<GoogleChipState, { status: 'ready' }>;
  currentRoute: string;
  onChangeIntent: (canonicalKey: string, intent: GoogleResourceIntent) => void;
  onRecheck: (canonicalKey: string) => void;
  onClose: () => void;
  variant?: 'desktop' | 'mobile';
}) {
  const [copied, setCopied] = useState(false);
  const res = chip.resource;
  const isDriveImage = Boolean(res.mimeType?.toLowerCase().startsWith('image/'));
  const isPrivate = res.visibility === 'private';
  /** The steps for a private link end with their own "Open in Google". */
  const hasFixSteps = isPrivate && res.fixSteps.length > 0;

  const handleCopyEmbed = async () => {
    if (!res.embedHtml) return;
    try {
      await navigator.clipboard.writeText(res.embedHtml);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.warn('[halley] clipboard copy failed', err);
    }
  };

  const statusPill =
    res.visibility === 'public' ? (
      <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
        <Check className="h-2.5 w-2.5" strokeWidth={3} />
        Public
      </span>
    ) : res.visibility === 'private' ? (
      <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
        <Lock className="h-2.5 w-2.5" strokeWidth={2.5} />
        Private
      </span>
    ) : res.visibility === 'closed' ? (
      <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
        Closed
      </span>
    ) : (
      <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
        {res.visibility === 'not_found' ? 'Not found' : 'Unverified'}
      </span>
    );

  const body = (
    <div className="space-y-3">
      {/* Private recovery guide */}
      {hasFixSteps && (
        <>
          <div className="rounded-lg border border-stone-200 bg-stone-50 p-2.5 text-[11px] text-stone-700 space-y-1.5">
            <div className="font-semibold text-stone-900">How to make it visible on your site:</div>
            <ol className="list-decimal pl-4 space-y-1">
              {res.fixSteps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </div>
          <div className="flex items-center justify-between gap-2">
            <a
              href={res.viewUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-stone-700 hover:bg-stone-50"
            >
              Open in Google
              <ExternalLink className="h-3 w-3" />
            </a>
            <button
              type="button"
              disabled={chip.rechecking}
              onClick={() => onRecheck(chip.canonicalKey)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${chip.rechecking ? 'animate-spin' : ''}`} />
              {chip.rechecking ? 'Rechecking…' : 'Recheck access'}
            </button>
          </div>
          <div className="border-t border-stone-100 pt-2 text-center">
            <button
              type="button"
              onClick={() => {
                onChangeIntent(chip.canonicalKey, 'link');
                onClose();
              }}
              className="text-[11px] font-medium text-stone-500 underline decoration-stone-300 underline-offset-2 hover:text-stone-900"
            >
              Keep private and add a sign-in link button instead
            </button>
          </div>
        </>
      )}

      {/* Mode toggle for public / non-private resources */}
      {!isPrivate && res.availableIntents.length > 1 && (
        <div>
          <div className="mb-1 text-xs font-medium text-stone-600">
            How should Halley use this?
          </div>
          <div
            className={`grid gap-1 rounded-lg bg-stone-100 p-0.5 text-[11px] ${
              res.availableIntents.length === 2 ? 'grid-cols-2' : 'grid-cols-3'
            }`}
          >
            {res.availableIntents.map((mode) => {
              const active = res.intent === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onChangeIntent(chip.canonicalKey, mode)}
                  className={`rounded-md py-1.5 transition ${
                    active
                      ? 'bg-stone-900 font-semibold text-white shadow-xs'
                      : 'font-medium text-stone-600 hover:text-stone-900'
                  }`}
                >
                  {intentLabelFor(res.kind, mode, isDriveImage)}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Zero-agent copyable embed code */}
      {!isPrivate && res.embedHtml && (
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-xs font-medium text-stone-600">
              Embed code
            </span>
            <button
              type="button"
              onClick={() => void handleCopyEmbed()}
              className="inline-flex items-center gap-1 rounded-md bg-stone-900 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-stone-800"
            >
              {copied ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
              {copied ? 'Copied' : 'Copy code'}
            </button>
          </div>
          <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap break-all rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-2 font-mono text-[10px] leading-relaxed text-stone-700">
            {res.embedHtml}
          </pre>
        </div>
      )}

      {/* Warnings (e.g. closed form, file upload sign-in caveat, large file) */}
      {res.warnings.length > 0 && (
        <div className="space-y-1">
          {res.warnings.map((w, i) => (
            <div
              key={i}
              className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900"
            >
              {w}
            </div>
          ))}
        </div>
      )}

      {/* Plain-English tip */}
      {!isPrivate && (
        <div className="rounded-lg border-l-2 border-amber-500 bg-amber-50/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-stone-700">
          {res.instructions}{' '}
          {res.visibility === 'public' && (
            <span className="text-stone-600">
              Or {variant === 'mobile' ? 'tap' : 'click'}{' '}
              <strong className="text-stone-900">Send</strong> to place it on{' '}
              <span className="font-medium text-stone-900">
                {currentRoute === '/' ? 'the home page' : currentRoute}
              </span>
              .
            </span>
          )}
        </div>
      )}

      {/* Non-private re-check for not_found / error / closed */}
      {!isPrivate && res.visibility !== 'public' && (
        <div className="flex justify-end">
          <button
            type="button"
            disabled={chip.rechecking}
            onClick={() => onRecheck(chip.canonicalKey)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${chip.rechecking ? 'animate-spin' : ''}`} />
            {chip.rechecking ? 'Rechecking…' : 'Recheck access'}
          </button>
        </div>
      )}
    </div>
  );

  if (variant === 'mobile') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={res.title}
        className="fixed inset-0 z-50 flex flex-col justify-end bg-stone-900/40"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="flex max-h-[84%] flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl">
          <div className="flex justify-center pt-2.5 pb-1">
            <div className="h-1 w-10 rounded-full bg-stone-300" />
          </div>
          <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-4 pb-3 pt-1">
            <div className="flex items-center gap-2.5 min-w-0">
              <GoogleKindBadge
                kind={res.kind}
                thumbnailDataUrl={res.stagedAttachment?.thumbnailDataUrl}
                size="md"
              />
              <div className="min-w-0">
                <div className="truncate text-sm font-bold text-stone-900">{res.title}</div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px]">
                  {statusPill}
                  <span className="truncate text-stone-500">
                    {res.visibility === 'private'
                      ? "Site visitors can't view this yet"
                      : res.downloadLabel || friendlyGoogleKind(res.kind)}
                  </span>
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close inspector"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-stone-100 text-stone-600"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4">{body}</div>
          <div
            className="flex items-center gap-2 border-t border-stone-200 bg-white p-4"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
          >
            {/* once is enough: with the steps above, "Open in Google" is already next to them */}
            {!hasFixSteps && (
              <a
                href={res.viewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-stone-300 text-xs font-semibold text-stone-700"
              >
                Open in Google
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="flex h-11 flex-1 items-center justify-center rounded-xl bg-stone-900 text-xs font-semibold text-white"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-label={`Inspect ${res.title}`}
      className={`absolute bottom-full left-0 right-0 z-20 mb-2 rounded-xl border bg-white p-3.5 shadow-[0_18px_38px_rgba(28,25,23,0.16)] ${
        isPrivate ? 'border-amber-300' : 'border-[#D8D3CA]'
      }`}
    >
      <div className="flex items-start justify-between gap-2 mb-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <GoogleKindBadge
            kind={res.kind}
            thumbnailDataUrl={res.stagedAttachment?.thumbnailDataUrl}
            size="md"
          />
          <div className="min-w-0">
            <div className="truncate text-xs font-bold text-stone-900">{res.title}</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[10px]">
              {statusPill}
              <span className="truncate text-stone-500">
                {res.visibility === 'private'
                  ? "Site visitors can't view this yet"
                  : res.downloadLabel || friendlyGoogleKind(res.kind)}
              </span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {!isPrivate && (
            <a
              href={res.viewUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-50"
            >
              Open in Google
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {body}

      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -bottom-1.5 left-12 h-3 w-3 rotate-45 border-b border-r bg-white ${
          isPrivate ? 'border-amber-300' : 'border-[#D8D3CA]'
        }`}
      />
    </div>
  );
}

export function AddGoogleLinkPopover({
  onSubmitUrl,
  onClose,
}: {
  onSubmitUrl: (url: string) => string | null;
  onClose: () => void;
}) {
  const [urlValue, setUrlValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const err = onSubmitUrl(urlValue.trim());
    if (err) {
      setError(err);
      return;
    }
    setUrlValue('');
    setError(null);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-label="Attach a Google link"
      className="absolute bottom-full left-0 right-0 z-20 mb-2 rounded-xl border border-[#D8D3CA] bg-white p-3.5 shadow-[0_18px_38px_rgba(28,25,23,0.16)]"
    >
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-stone-900">Attach a Google link</p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-stone-500">
        Halley checks if visitors can view it and prepares it for your page.
      </p>
      <form onSubmit={handleSubmit} className="mt-2.5 flex gap-1.5">
        <input
          ref={inputRef}
          type="url"
          value={urlValue}
          onChange={(e) => {
            setUrlValue(e.target.value);
            if (error) setError(null);
          }}
          placeholder="https://docs.google.com/…"
          className="flex-1 rounded-lg border border-stone-300 bg-[#FAF9F7] px-2.5 py-1.5 text-xs text-stone-900 outline-none focus:border-amber-600 focus:bg-white"
        />
        <button
          type="submit"
          disabled={!urlValue.trim()}
          className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-40"
        >
          Attach
        </button>
      </form>
      {error && (
        <p className="mt-1.5 rounded-md bg-red-50 px-2 py-1 text-[11px] font-medium text-red-700">
          {error}
        </p>
      )}
      <p className="mt-2 text-[10px] text-stone-400">
        Supports Google Docs, Sheets, Slides, Forms, and single Drive files (not folders). You can also paste links directly into chat.
      </p>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-1.5 left-36 h-3 w-3 rotate-45 border-b border-r border-[#D8D3CA] bg-white"
      />
    </div>
  );
}
