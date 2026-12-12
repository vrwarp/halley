/**
 * What the control plane knows and may ask of the canary workspaces (the improved version):
 * its status for `/api/improvements/status`, restart and rollback through
 * `canary-control.json`, and conversation snapshots through the canary supervisor.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CANARY_CONTROL_FILE,
  CANARY_STATE_FILE,
  CanaryStateSchema,
  type CanaryState,
  type CanaryStatus,
} from '@halley/shared';
import type { WorkspaceDriver } from '../drivers/workspace-driver.js';
import { ignore } from '../log.js';
import type { ImprovementsStore } from './store.js';

export class CanaryControl {
  constructor(
    private readonly deps: {
      buildsDir: string;
      store: ImprovementsStore;
      /** Whether the canary host answers; null when there is no canary driver (tests with a custom driver). */
      reachability: (() => Promise<'ok' | 'down'>) | null;
      /** The canary's own driver, for snapshots. */
      canaryDriver: (() => WorkspaceDriver | null) | null;
      randomUUID: () => string;
    },
  ) {}

  /** `canary-state.json` as the launcher last wrote it, or null. */
  async readState(): Promise<CanaryState | null> {
    let raw: string;
    try {
      raw = await fs.readFile(path.join(this.deps.buildsDir, CANARY_STATE_FILE), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      ignore(err, 'canary: reading the state file failed');
      return null;
    }
    try {
      const parsed = CanaryStateSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch (err) {
      // The launcher replaces the file atomically; unreadable JSON means something else wrote it
      ignore(err, 'canary: the state file is not valid JSON');
      return null;
    }
  }

  /**
   * What the launcher made of `buildId`: `running` once it runs the build and has called it good
   * (the supervisor answered and stayed up for the launcher's settle time), `failed` when it gave
   * up on it and returned to an earlier build, `pending` until then. A supervisor that answers its
   * first health check is not enough: one that exits a moment later would be called live.
   */
  async buildState(buildId: string): Promise<'running' | 'failed' | 'pending'> {
    const state = await this.readState();
    if (!state) return 'pending';
    if (state.failed.includes(buildId)) return 'failed';
    const good = state.lastGood === buildId || (state.goodHistory ?? []).includes(buildId);
    return state.running === buildId && state.phase === 'healthy' && good ? 'running' : 'pending';
  }

  /** `down` when the host does not answer; else `frozen` while a freeze is recorded; else `ok`. */
  async status(): Promise<CanaryStatus> {
    const [state, reach] = await Promise.all([
      this.readState(),
      this.deps.reachability ? this.deps.reachability() : Promise.resolve(null),
    ]);
    const frozen = this.deps.store.getFrozen();
    // Without a driver to ask, the launcher's own word is the best there is
    const reachable = reach ?? (state?.phase === 'healthy' ? 'ok' : 'down');
    return {
      state: reachable === 'down' ? 'down' : frozen ? 'frozen' : 'ok',
      buildId: state?.running ?? null,
      frozenReason: frozen?.reason ?? null,
      since: state?.since ?? null,
      // Written by the orchestrator when a move drill fails (see `onDrillResult`)
      ...(this.deps.store.getFlag('drill_failed_build') && this.deps.store.getFlag('invitations_held') ? { invitationsHeld: true } : {}),
    };
  }

  /** Asks the launcher to restart the supervisor or to return to the last good build (acted on once). */
  async request(action: 'restart' | 'rollback'): Promise<string> {
    const nonce = this.deps.randomUUID();
    const file = path.join(this.deps.buildsDir, CANARY_CONTROL_FILE);
    const tmp = `${file}.${nonce}.tmp`;
    await fs.mkdir(this.deps.buildsDir, { recursive: true });
    await fs.writeFile(tmp, `${JSON.stringify({ action, nonce })}\n`);
    await fs.rename(tmp, file);
    return nonce;
  }

  async listSnapshots(): Promise<Array<{ id: string; createdAt: string; sessions: string[] }>> {
    const driver = this.deps.canaryDriver?.();
    if (!driver?.listConversationSnapshots) return [];
    return driver.listConversationSnapshots();
  }

  async restoreSnapshot(snapshotId: string, sessionId: string): Promise<{ restoredFiles: string[]; keptAs: string | null }> {
    const driver = this.deps.canaryDriver?.();
    if (!driver?.restoreConversationSnapshot) throw new Error('The improved version cannot restore snapshots on this install.');
    return driver.restoreConversationSnapshot(snapshotId, sessionId);
  }
}
