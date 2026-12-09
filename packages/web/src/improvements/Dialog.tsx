import { Loader2, X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface DialogProps {
  title: string;
  /** One or two plain sentences under the title. */
  description?: ReactNode;
  children?: ReactNode;
  /** Buttons, right-aligned (stacked on a phone). */
  footer?: ReactNode;
  onClose: () => void;
  /** While true the dialog cannot be closed (something is being sent). */
  busy?: boolean;
  size?: 'sm' | 'md' | 'lg';
  /** Hides the dialog without unmounting it (while a picture of the screen is taken). */
  hidden?: boolean;
  testId?: string;
}

/**
 * The modal used by the improvement screens. Same look as Halley's other dialogs; Escape and a
 * click outside close it, focus moves in when it opens, stays inside while it is open and goes
 * back to where it was when it closes.
 */
export function Dialog({ title, description, children, footer, onClose, busy = false, size = 'md', hidden = false, testId }: DialogProps) {
  const titleId = useId();
  const descId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    if (panel) {
      const preferred = panel.querySelector<HTMLElement>('[data-autofocus]');
      const first = preferred ?? panel.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? panel).focus();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!busyRef.current) {
          e.stopPropagation();
          onCloseRef.current();
        }
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;
      const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (!panelRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, []);

  const width = size === 'sm' ? 'max-w-sm' : size === 'lg' ? 'max-w-2xl' : 'max-w-lg';

  return (
    <div
      className={`fixed inset-0 z-[80] flex items-end justify-center bg-stone-950/35 p-0 backdrop-blur-[2px] sm:items-center sm:p-4 ${hidden ? 'invisible' : ''}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        data-testid={testId}
        className={`flex max-h-[calc(100dvh-1rem)] w-full ${width} flex-col rounded-t-2xl border border-stone-200 bg-white shadow-xl outline-none sm:max-h-[calc(100dvh-2rem)] sm:rounded-2xl`}
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-5 sm:px-6">
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-semibold text-stone-900">
              {title}
            </h2>
            {description && (
              <div id={descId} className="mt-1 text-xs leading-relaxed text-stone-600">
                {description}
              </div>
            )}
          </div>
          <button
            type="button"
            aria-label="Close"
            disabled={busy}
            onClick={onClose}
            className="-mr-1.5 -mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-900 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children && <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">{children}</div>}
        {footer && (
          <div className="flex flex-col-reverse gap-2 border-t border-stone-100 px-5 py-3.5 sm:flex-row sm:justify-end sm:px-6">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

const BTN = 'inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition disabled:opacity-40';

export function PrimaryButton({
  children,
  busy,
  danger,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; danger?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      className={`${BTN} ${danger ? 'bg-red-600 text-white hover:bg-red-700' : 'bg-stone-900 text-white hover:bg-stone-800'} ${rest.className ?? ''}`}
    >
      {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {children}
    </button>
  );
}

export function SecondaryButton({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={`${BTN} border border-stone-200 bg-white text-stone-800 hover:bg-stone-50 ${rest.className ?? ''}`}
    >
      {children}
    </button>
  );
}

export function QuietButton({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...rest} className={`${BTN} font-medium text-stone-600 hover:bg-stone-100 ${rest.className ?? ''}`}>
      {children}
    </button>
  );
}

interface ConfirmProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/** A yes/no question before something that affects other people or cannot be undone quietly. */
export function ConfirmDialog({ title, children, confirmLabel, cancelLabel = 'Cancel', danger, busy, error, onConfirm, onCancel }: ConfirmProps) {
  return (
    <Dialog
      title={title}
      size="sm"
      busy={busy}
      onClose={onCancel}
      footer={
        <>
          <QuietButton disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </QuietButton>
          <PrimaryButton data-autofocus busy={busy} danger={danger} onClick={onConfirm}>
            {confirmLabel}
          </PrimaryButton>
        </>
      }
    >
      <div className="space-y-2 text-sm leading-relaxed text-stone-700">{children}</div>
      {error && <ErrorNote className="mt-3">{error}</ErrorNote>}
    </Dialog>
  );
}

export function ErrorNote({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <p role="alert" className={`rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 ${className}`}>
      {children}
    </p>
  );
}

/** Loading, error (with a way to try again) and empty states of a list or page. */
export function LoadState({
  loading,
  error,
  onRetry,
  empty,
  emptyText,
  children,
}: {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  empty?: boolean;
  emptyText?: ReactNode;
  children: ReactNode;
}) {
  if (loading) {
    return (
      <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-stone-500">
        <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
        Loading…
      </div>
    );
  }
  if (error) {
    return (
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-800">
        <p>{error}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
        >
          Try again
        </button>
      </div>
    );
  }
  if (empty) {
    return (
      <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50/60 px-6 py-8 text-center text-sm text-stone-600">
        {emptyText}
      </div>
    );
  }
  return <>{children}</>;
}
