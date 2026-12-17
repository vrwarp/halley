import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';

interface Props {
  reason?: string;
}

export function PreviewVerifyingOverlay({ reason }: Props) {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      className="absolute inset-0 z-20 flex items-center justify-center bg-[#FAF9F7]/92 px-4 backdrop-blur-[3px] transition-opacity duration-300 sm:px-6"
    >
      <div className="w-full max-w-sm rounded-2xl border border-[#E7E5E4] bg-white/95 p-5 text-center shadow-sm sm:p-7">
        <div className="relative mx-auto flex h-12 w-12 items-center justify-center sm:h-14 sm:w-14">
          <div className="absolute inset-0 rounded-full border-2 border-stone-200" />
          <div className="absolute inset-0 animate-spin rounded-full border-2 border-transparent border-t-amber-600" />
          <ShieldCheck className="h-5 w-5 text-amber-700" />
        </div>

        <h2 className="mt-4 text-base font-semibold tracking-tight text-stone-900 sm:mt-5 sm:text-lg">
          <span className="sm:hidden">{reason || 'Checking pages…'}</span>
          <span className="hidden sm:inline">{reason || 'Checking your pages…'}</span>
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-stone-500">
          Your preview is paused for a moment while Halley checks your pages. It will come right back.
        </p>

        <p className="mt-4 text-[11px] text-stone-400 tabular-nums">
          {elapsedSec}s
        </p>
      </div>
    </div>
  );
}
