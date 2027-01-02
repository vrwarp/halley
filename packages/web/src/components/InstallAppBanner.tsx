import { Download, X } from 'lucide-react';
import { useState } from 'react';
import { reportIgnored } from '../lib/retry.js';
import { INSTALL_GUIDE_FAILED, usePwaInstall } from '../pwa/usePwaInstall.js';

const DISMISS_STORAGE_KEY = 'halley_install_banner_dismissed_v1';

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_STORAGE_KEY) === '1';
  } catch (err) {
    reportIgnored(err, 'install-banner-read-dismissed');
    return false;
  }
}

/**
 * Calm, dismissible PWA install card positioned below primary Dashboard tasks
 * (Start a new edit & Active drafts) so it never crowds the top bar or competes
 * with the primary CTA. Automatically hidden when installed or dismissed.
 */
export function InstallAppBanner() {
  const { canInstall, guideFailed, triggerInstall } = usePwaInstall();
  const [dismissed, setDismissed] = useState(readDismissed);

  if (dismissed || !canInstall) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_STORAGE_KEY, '1');
    } catch (err) {
      reportIgnored(err, 'install-banner-write-dismissed');
    }
  };

  return (
    <section
      aria-label="Install Halley app"
      className="mt-8 rounded-2xl border border-[#E7E5E4] bg-white px-3.5 py-3"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F5F4F0] text-amber-700">
            <Download className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-stone-900">Install Halley</p>
            <p className="truncate text-xs text-stone-500">Open Halley from your home screen.</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void triggerInstall()}
            className="inline-flex h-10 items-center rounded-xl bg-[#F5F4F0] px-3.5 text-xs font-semibold text-stone-900 transition hover:bg-[#EAE7E1]"
          >
            Install
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Close install banner"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-stone-500 transition hover:bg-stone-100 hover:text-stone-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {guideFailed && (
        <p role="alert" className="mt-3 border-t border-[#F0EEEB] pt-3 text-xs text-red-800">
          {INSTALL_GUIDE_FAILED}
        </p>
      )}
    </section>
  );
}
