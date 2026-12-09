import type { ImprovementsStatus } from '@halley/shared';
import { useEffect, useState } from 'react';
import { reportsUrl } from '../lib/app-route.js';
import { reportIgnored } from '../lib/retry.js';
import { improvementsApi } from './api.js';
import { useImprovements, type ReportPrefill } from './ImprovementsContext.js';
import { ReportDialog } from './ReportDialog.js';

const CLASS = 'rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50';

/** What an error screen puts into the report so the person does not have to retype it. */
export function errorReportPrefill(what: string, message: string, draft?: { id: string; title: string }): ReportPrefill {
  let where = '';
  try {
    where = `${window.location.pathname}${window.location.search}`;
  } catch (err) {
    reportIgnored(err, 'reading the address for a report failed');
  }
  return {
    kind: 'bug',
    title: what.slice(0, 190),
    body: `Halley showed: “${message}”\n${where ? `On the screen: ${where}\n` : ''}\nWhat I was doing just before:\n`,
    ...(draft ? { sessionId: draft.id, sessionTitle: draft.title } : {}),
  };
}

interface Props {
  prefill: ReportPrefill;
  className?: string;
  /** Wraps the button in a block with these classes (only when the button is there at all). */
  wrapperClassName?: string;
  /**
   * For screens outside the signed-in app (the top-level error screen): asks the server itself
   * whether reporting is on, and brings its own dialog.
   */
  standalone?: boolean;
}

/** "Report this" on an error screen. Renders nothing when reporting is off. */
export function ReportThisButton({ prefill, className = CLASS, wrapperClassName, standalone = false }: Props) {
  const shared = useImprovements();
  const [own, setOwn] = useState<ImprovementsStatus | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!standalone) return;
    let cancelled = false;
    improvementsApi
      .status()
      .then((s) => {
        if (!cancelled) setOwn(s);
      })
      // Signed out, off, or Halley unreachable: there is simply no button
      .catch((err) => reportIgnored(err, 'reporting is not available on this error screen'));
    return () => {
      cancelled = true;
    };
  }, [standalone]);

  if (!standalone) {
    if (!shared.status) return null;
    const button = (
      <button type="button" onClick={() => shared.openReportDialog(prefill)} className={className}>
        Report this
      </button>
    );
    return wrapperClassName ? <div className={wrapperClassName}>{button}</div> : button;
  }

  if (!own) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>
        Report this
      </button>
      {open && (
        <ReportDialog
          role={own.role}
          prefill={prefill}
          drafts={[]}
          onClose={() => setOpen(false)}
          onFollow={(reportId) => window.location.assign(reportsUrl(reportId))}
        />
      )}
    </>
  );
}
