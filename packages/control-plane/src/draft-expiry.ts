import type { Clock } from './clock.js';
import { realClock } from './clock.js';
import type { ControlPlaneDb } from './db.js';
import type { WorkspaceDriver } from './drivers/workspace-driver.js';
import { ignore, logger } from './log.js';
import type { SaveDraftChat } from './reaper.js';

/** After a try that did not end in a deletion, how long the draft is left alone (waking one is expensive). */
const RETRY_AFTER_MS = 6 * 60 * 60_000;

export interface DraftChatSaverDeps {
  db: ControlPlaneDb;
  driver: WorkspaceDriver;
  runnerFetch: (url: string, init?: RequestInit) => Promise<Response>;
  clock?: Pick<Clock, 'now' | 'timeoutSignal'>;
}

/**
 * Saves an unpublished draft's chat in the database, for the reaper to call before it deletes the
 * draft's files. The chat lives in the workspace, so the draft is woken for it. Resolves true only
 * when the chat is stored and nobody used the draft meanwhile; never rejects.
 */
export function createDraftChatSaver(deps: DraftChatSaverDeps): SaveDraftChat {
  const { db, driver, runnerFetch } = deps;
  const clock = deps.clock ?? realClock;
  const lastTryAt = new Map<string, number>();

  return async (session) => {
    const last = lastTryAt.get(session.id);
    if (last !== undefined && clock.now() - last < RETRY_AFTER_MS) return 'skipped';
    for (const [id, at] of lastTryAt) if (clock.now() - at >= RETRY_AFTER_MS) lastTryAt.delete(id);
    lastTryAt.set(session.id, clock.now());

    // Waking stamps last_active_at. That is not someone using the draft, so the old value is put
    // back afterwards, unless it moved again after the wake.
    let wokenAt: string | undefined;
    const usedMeanwhile = () => wokenAt !== undefined && db.getSession(session.id)?.last_active_at !== wokenAt;
    const restoreActivity = () => db.updateSession(session.id, { last_active_at: session.last_active_at });
    try {
      const { runnerUrl } = await driver.ensureRunning(session);
      wokenAt = db.getSession(session.id)?.last_active_at;
      const res = await runnerFetch(`${runnerUrl}/internal/transcript`, { signal: clock.timeoutSignal(15_000) });
      if (!res.ok) throw new Error(`Reading the chat failed (HTTP ${res.status})`);
      const transcriptJson = await res.text();
      const parsed = JSON.parse(transcriptJson) as { entries?: unknown };
      if (!Array.isArray(parsed?.entries)) throw new Error('Reading the chat failed (no entries)');
      if (usedMeanwhile()) return false;
      db.upsertSessionArchive({ sessionId: session.id, transcriptJson });
      restoreActivity();
      return true;
    } catch (err) {
      logger.warn('draft expiry: saving the chat failed; keeping the files', { sessionId: session.id, err });
      if (!usedMeanwhile() && db.getSession(session.id)) {
        await driver
          .stop(session)
          .catch((stopErr) => ignore(stopErr, 'draft expiry: stopping the draft failed', { sessionId: session.id }));
        restoreActivity();
      }
      return false;
    }
  };
}
