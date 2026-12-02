import { SESSION_TITLE_MAX_LENGTH } from '@halley/shared';
import { Pencil } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

export interface EditableSessionTitleProps {
  title: string;
  /** False renders plain text (read-only viewers, frozen sessions). */
  editable: boolean;
  /** Persists the new title; rejects to restore the previous one. */
  onRename: (title: string) => Promise<void>;
  /** Reports a failed rename (the title is already restored). */
  onError?: (err: unknown) => void;
  className?: string;
  /** Classes for the input (defaults match the desktop header). */
  inputClassName?: string;
}

const DEFAULT_TEXT_CLASS = 'truncate text-sm font-semibold text-stone-900';

/** Normalizes user input the way the server stores it (trimmed, single-spaced). */
export function normalizeSessionTitle(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, SESSION_TITLE_MAX_LENGTH);
}

/**
 * The thread title in the editor header: click (or Enter/F2 when focused) to rename. Enter or blur
 * saves, Escape cancels. Optimistic: the new title shows at once and rolls back if saving fails.
 */
export function EditableSessionTitle({
  title,
  editable,
  onRename,
  onError,
  className = DEFAULT_TEXT_CLASS,
  inputClassName,
}: EditableSessionTitleProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  /** Title shown while a save is in flight (null: show the prop). */
  const [pending, setPending] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  /** Escape and Enter both blur the input; this keeps the blur from saving twice or after cancel. */
  const settledRef = useRef(false);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  // A server-side change (e.g. the agent renamed the thread) replaces a stale optimistic value.
  useEffect(() => {
    setPending((p) => (p !== null && p === title ? null : p));
  }, [title]);

  const shown = pending ?? title;

  if (!editable) {
    return (
      <span className={className} title={shown}>
        {shown}
      </span>
    );
  }

  const startEditing = () => {
    settledRef.current = false;
    setDraft(shown);
    setEditing(true);
  };

  const finish = async (save: boolean) => {
    if (settledRef.current) return;
    settledRef.current = true;
    setEditing(false);
    // Return focus to the title so keyboard users stay in place.
    queueMicrotask(() => buttonRef.current?.focus());
    const next = normalizeSessionTitle(draft);
    if (!save || !next || next === shown) return;
    setPending(next);
    try {
      await onRename(next);
    } catch (err) {
      setPending(null);
      onError?.(err);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      void finish(false);
    }
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="text"
        aria-label="Thread title"
        value={draft}
        maxLength={SESSION_TITLE_MAX_LENGTH}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => void finish(true)}
        className={
          inputClassName ??
          'min-w-0 w-[min(28rem,50vw)] rounded-md border border-stone-300 bg-white px-2 py-0.5 text-sm font-semibold text-stone-900 outline-none focus:border-stone-500 focus:ring-2 focus:ring-stone-200'
        }
      />
    );
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={startEditing}
      onKeyDown={(e) => {
        if (e.key === 'F2') {
          e.preventDefault();
          startEditing();
        }
      }}
      title="Rename thread"
      aria-label={`Rename thread: ${shown}`}
      className="group flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-left hover:bg-stone-100"
    >
      <span className={className}>{shown}</span>
      <Pencil
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0 text-stone-400 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
      />
    </button>
  );
}
