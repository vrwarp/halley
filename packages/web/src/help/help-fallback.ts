/**
 * When Help fails itself (or the app fails with Help gone), the person goes to the broken-day page at
 * `/help` (decision 58: no second copy of Help's cards), carrying the case's code (decision 44: one
 * code). Help's own failure is noted on that case: "help failed at step X".
 */
import type { HelpDeviceEvidence } from '@halley/shared';
import { addToTray, flushTray } from './tray.js';

/** The broken-day page, for this case's code. */
export function helpPageHref(code?: string | null): string {
  return code ? `/help?code=${encodeURIComponent(code)}` : '/help';
}

/**
 * Notes on the case that Help stopped at this step (a new case when Help failed before filing). It
 * waits in the waiting tray and goes now if Halley answers; the help page sends it otherwise.
 */
export async function noteHelpStopped(o: { code: string; filed: boolean; at: string; evidence: HelpDeviceEvidence }): Promise<void> {
  const step = o.at.replace(/[^a-z0-9_.-]/gi, '_').slice(0, 80) || 'open';
  try {
    if (!o.filed) {
      await addToTray({ kind: 'file', code: o.code, at: Date.now(), label: 'Help stopped', body: { code: o.code, moment: 'broken', source: 'error_card', situation: 'app_crashed', evidence: o.evidence, answers: [], sentByPerson: false } });
    }
    await addToTray({ kind: 'enrich', code: o.code, at: Date.now(), label: 'Help stopped', body: { helpFailedAt: step, ...(o.filed ? { events: o.evidence.snapshot?.events.slice(-2000) ?? [] } : {}) } });
  } catch (err) {
    console.error('[halley] help: where Help stopped could not be kept', err);
    return;
  }
  void flushTray().catch((err) => console.warn('[halley] help: where Help stopped waits for Halley', err));
}

let step: { id: string; code: string | null; filed: boolean } | null = null;
/** The card Help is on, its case's code and whether it is filed (so a failure can say "help failed at step X"). */
export function setHelpStep(next: { id: string; code: string | null; filed: boolean } | null): void {
  step = next;
}
export function helpStep(): { id: string; code: string | null; filed: boolean } | null {
  return step;
}
