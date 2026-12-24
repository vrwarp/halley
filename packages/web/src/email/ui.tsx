import { AlertTriangle, Check, ChevronRight } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/retry.js';

const base = 'inline-flex min-h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] px-3.5 text-sm font-semibold disabled:opacity-50';
export const btn = `${base} border border-stone-300 bg-white text-stone-900 hover:bg-stone-50`;
export const btnDark = `${base} border border-stone-900 bg-stone-900 text-white hover:bg-stone-800`;
export const btnQuiet = `${base} px-2.5 text-stone-600 hover:bg-stone-100 hover:text-stone-900`;
const btnDanger = `${base} border border-red-800 bg-red-800 text-white hover:bg-red-900`;
export const field = 'min-h-10 rounded-[10px] border border-stone-300 bg-white px-3 text-sm text-stone-900 focus:border-amber-600 focus:outline-2 focus:outline-amber-600/40';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-[#E7E5E4] bg-white ${className}`}>{children}</section>;
}

export function H2({ children }: { children: ReactNode }) {
  return <h2 className="text-[17px] font-semibold leading-snug text-stone-900">{children}</h2>;
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-[10px] border border-red-200 bg-red-50 px-3 py-2 text-sm leading-relaxed text-red-800">
      <AlertTriangle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

export function SavedNote({ children = 'Saved' }: { children?: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-1.5 text-sm font-medium text-emerald-700">
      <Check className="h-4 w-4 shrink-0" aria-hidden="true" /> {children}
    </p>
  );
}

/** A labelled form control. The label wraps the control, so no ids are needed. */
export function Labelled({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label className="block text-sm font-medium text-stone-900">
        {label}
        <span className="mt-1.5 block font-normal">{children}</span>
      </label>
      {hint && <p className="mt-1.5 text-[13px] leading-relaxed text-stone-600">{hint}</p>}
    </div>
  );
}

/** Runs one thing at a time and keeps what went wrong next to the button that started it. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** True when it worked. */
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      if (mounted.current) setError(errorMessage(err));
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

/** A button that asks once more, in place, before doing something that can't be undone. */
export function ConfirmButton({
  label,
  question,
  confirmLabel,
  keepLabel = 'Keep',
  className = btn,
  busy,
  onConfirm,
  children,
}: {
  label: ReactNode;
  question: string;
  confirmLabel: string;
  keepLabel?: string;
  className?: string;
  busy?: boolean;
  onConfirm: () => void;
  /** The other buttons of the row, before this one; hidden while it asks. */
  children?: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <button type="button" className={className} disabled={busy} onClick={() => setAsking(true)}>
          {label}
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={question}>
      <span className="text-sm text-stone-900">{question}</span>
      <button type="button" autoFocus className={btnDanger} disabled={busy} onClick={onConfirm}>
        {confirmLabel}
      </button>
      <button type="button" className={btn} disabled={busy} onClick={() => setAsking(false)}>
        {keepLabel}
      </button>
    </div>
  );
}

export function Disclosure({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="group text-sm text-stone-600">
      <summary className="inline-flex min-h-10 cursor-pointer list-none items-center gap-1 rounded-lg font-medium hover:text-stone-900 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-4 w-4 transition-transform group-open:rotate-90" aria-hidden="true" /> {summary}
      </summary>
      <div className="space-y-3 pb-1 pt-1 leading-relaxed">{children}</div>
    </details>
  );
}

const DAY = 86_400_000;
const time = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export function dateText(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) });
}

/** For a list: "9:40 PM" today, then "Yesterday", then "Dec 22". */
export function whenText(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(new Date(now)) - startOfDay(d)) / DAY);
  return days <= 0 ? time(d) : days === 1 ? 'Yesterday' : dateText(iso, now);
}

/** Inside a sentence: "just now", "5 minutes ago", "3 hours ago", "yesterday", "4 days ago", "on Nov 3". */
export function agoText(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  const many = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (minutes < 1) return 'just now';
  if (minutes < 60) return many(minutes, 'minute');
  if (minutes < 24 * 60) return many(Math.floor(minutes / 60), 'hour');
  const days = Math.floor(minutes / (24 * 60));
  return days === 1 ? 'yesterday' : days < 14 ? many(days, 'day') : `on ${dateText(iso, now)}`;
}

export const fullTime = (iso: string) => new Date(iso).toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' });
