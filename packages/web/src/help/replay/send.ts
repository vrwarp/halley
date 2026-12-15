/**
 * Sends a case's replay medium layers after the core case (concept §4: the small core case goes
 * first; the replay follows). Best effort: the step strip is already in the core case, so a replay
 * that can't be sent only says so in the console.
 */
import type { FrozenCase } from '@halley/shared';
import { helpApi } from '../api.js';
import { mediumEvidence } from '../case-payload.js';
import { getRecorder } from '../instance.js';

export async function sendReplay(code: string, frozen: FrozenCase | null): Promise<void> {
  const events = mediumEvidence(getRecorder(), frozen);
  if (events.length === 0) return;
  try {
    await helpApi.uploadReplay(code, events);
  } catch (err) {
    console.warn('[halley] help: the replay could not be sent; the steps went with the case', err);
  }
}
