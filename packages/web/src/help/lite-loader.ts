/**
 * Help falls to the layer below when it fails itself: the main app opens Help's own small bundle
 * (`/help-lite/help.js`, precached by the Service Worker) when the full Help can't run (Help's own
 * error boundary caught a failure, or Help isn't there at all). The bundle shows the same sheet with
 * Copy report and Text …, and logs "help failed at step X" into the case.
 */
import { HELP_LITE_SCRIPT, type HelpDeviceEvidence, type HelpSituationId } from '@halley/shared';

export interface LiteHelpRequest {
  mode: 'app_failed' | 'help_failed';
  code?: string | null;
  helpFailedAt?: string | null;
  /** The case with this code is already filed (Help failed after filing): the failure is added to it. */
  filed?: boolean;
  evidence?: HelpDeviceEvidence | null;
  situation?: HelpSituationId;
  signedIn?: boolean;
  what?: string | null;
}

type LiteGlobal = { HalleyHelpLite?: { open: (o: LiteHelpRequest) => Promise<void> } };

let loading: Promise<void> | null = null;

function loadScript(doc: Document): Promise<void> {
  loading ??= new Promise<void>((resolve, reject) => {
    const s = doc.createElement('script');
    s.src = HELP_LITE_SCRIPT;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loading = null;
      reject(new Error('the help bundle could not be loaded'));
    };
    doc.head.appendChild(s);
  });
  return loading;
}

/** Opens the help bundle's sheet. Resolves false when even that could not load (the caller shows its plainest words). */
export async function openLiteHelp(req: LiteHelpRequest, win: Window & LiteGlobal = window as Window & LiteGlobal): Promise<boolean> {
  try {
    if (!win.HalleyHelpLite) await loadScript(win.document);
    if (!win.HalleyHelpLite) return false;
    await win.HalleyHelpLite.open(req);
    return true;
  } catch (err) {
    console.error('[halley] help: the help bundle did not open', err);
    return false;
  }
}

let step: { id: string; code: string | null; filed: boolean } | null = null;
/** The card Help is on, its case's code and whether it is filed (so a failure can say "help failed at step X"). */
export function setHelpStep(next: { id: string; code: string | null; filed: boolean } | null): void {
  step = next;
}
export function helpStep(): { id: string; code: string | null; filed: boolean } | null {
  return step;
}
