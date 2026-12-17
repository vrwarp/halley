import { AlertTriangle, Loader2, X } from 'lucide-react';
import { useState } from 'react';
import { ThatDidntWork } from '../help/ThatDidntWork.js';

/** 'connecting' until the first open; 'reconnecting' after a drop; 'offline' when halted (crash loop). */
export type WsStatus = 'connecting' | 'open' | 'reconnecting' | 'offline';

/** Top-of-editor error banner (server `error` frames, failed sends, meta load errors). */
export function ErrorNoticeBanner({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <div
      role="alert"
      data-testid="editor-error-notice"
      className="fixed left-1/2 top-3 z-[200] flex w-max max-w-[calc(100%-32px)] -translate-x-1/2 items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 shadow-lg"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
      <span className="min-w-0 break-words">{text}</span>
      {/* Halley saves as you go: when a save or send fails, it shows here, with a way into Help */}
      <ThatDidntWork action="save" />
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onDismiss}
        className="shrink-0 text-red-700 hover:text-red-950"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** Bottom-left editor connection indicator; renders nothing while connecting or connected. */
export function WsConnectionIndicator({ status, onRetry }: { status: WsStatus; onRetry: () => void }) {
  const [showNote, setShowNote] = useState(false);

  if (status !== 'reconnecting' && status !== 'offline') return null;

  return (
    <div
      role="status"
      data-testid="ws-connection-indicator"
      className="group fixed bottom-3 left-3 z-[150]"
      onMouseEnter={() => setShowNote(true)}
      onMouseLeave={() => setShowNote(false)}
      onFocus={() => setShowNote(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setShowNote(false);
        }
      }}
    >
      {showNote && (
        <div
          role="tooltip"
          className="mb-2 max-w-[260px] rounded-xl bg-stone-900 px-3 py-2 text-[11.5px] leading-snug text-stone-100 shadow-lg"
        >
          <strong className="font-semibold text-white">Your work is saved.</strong> Only your
          connection to the editor paused &mdash; your live site is unaffected.
        </div>
      )}

      <div className="inline-flex items-center gap-1.5 rounded-full border border-stone-300 bg-white/95 px-2.5 py-1 text-[11.5px] font-medium text-stone-700 shadow">
        {status === 'reconnecting' ? (
          <>
            <Loader2 className="h-3 w-3 animate-spin text-amber-600" />
            <button
              type="button"
              onClick={() => setShowNote((v) => !v)}
              className="text-left focus-visible:underline focus-visible:outline-none"
            >
              Reconnecting…
            </button>
            <button
              type="button"
              onClick={onRetry}
              className="ml-0.5 font-semibold text-stone-900 underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-stone-400 focus-visible:rounded"
            >
              Retry
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setShowNote((v) => !v)}
            className="inline-flex items-center gap-1.5 focus-visible:underline focus-visible:outline-none"
          >
            <span className="h-2 w-2 rounded-full bg-stone-500" />
            <span>Editor offline</span>
          </button>
        )}
      </div>
    </div>
  );
}
