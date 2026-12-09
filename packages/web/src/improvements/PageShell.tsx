import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { ImprovedLabel, ImprovedVersionNotice } from './ImprovedLabel.js';

interface Props {
  title: string;
  onBack: () => void;
  backLabel?: string;
  /** Right side of the top bar. */
  actions?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}

/** The frame of the improvement pages: Halley's usual top bar with a way back. */
export function PageShell({ title, onBack, backLabel = 'Back', actions, wide = false, children }: Props) {
  const width = wide ? 'max-w-5xl' : 'max-w-3xl';
  return (
    <div className="min-h-dvh bg-[#FAF9F7] text-[#1C1917]">
      <header className="sticky top-0 z-20 border-b border-[#E7E5E4] bg-white/92 backdrop-blur" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className={`mx-auto flex min-h-14 ${width} items-center gap-2 px-3 py-2 sm:px-6`}>
          <button
            type="button"
            onClick={onBack}
            aria-label={backLabel}
            title={backLabel}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-900"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold text-stone-900">{title}</h1>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      </header>
      <ImprovedLabel variant="bar" />
      <ImprovedVersionNotice />
      <main className={`mx-auto ${width} px-4 py-6 sm:px-6 sm:py-8`}>{children}</main>
    </div>
  );
}

export function StatusPill({ children, tone }: { children: ReactNode; tone: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${tone}`}>{children}</span>
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-[#E7E5E4] bg-white p-4 sm:p-6 ${className}`}>{children}</section>;
}
