/** What the control plane reads from the canary launcher's state file. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CanaryControl } from '../src/improvements/canary.js';
import type { ImprovementsStore } from '../src/improvements/store.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function control(flags: Record<string, string> = {}) {
  const buildsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-canary-control-'));
  cleanups.push(() => fs.rm(buildsDir, { recursive: true, force: true }));
  const canary = new CanaryControl({
    buildsDir,
    store: { getFrozen: () => null, getFlag: (name: string) => flags[name] ?? null } as unknown as ImprovementsStore,
    reachability: null,
    canaryDriver: null,
    randomUUID: () => 'nonce-1',
  });
  const write = (state: Record<string, unknown>) =>
    fs.writeFile(path.join(buildsDir, 'canary-state.json'), JSON.stringify({ since: '2026-12-01T00:00:00Z', ...state }));
  return { canary, write, buildsDir };
}

describe('CanaryControl.buildState', () => {
  it('is pending until the launcher has started the build and called it good', async () => {
    const { canary, write } = await control();
    expect(await canary.buildState('b2')).toBe('pending'); // no state file yet
    await write({ running: 'b1', lastGood: 'b1', failed: [], phase: 'healthy', goodHistory: ['b1'] });
    expect(await canary.buildState('b2')).toBe('pending'); // still on the build before
    await write({ running: 'b2', lastGood: 'b1', failed: [], phase: 'starting', goodHistory: ['b1'] });
    expect(await canary.buildState('b2')).toBe('pending');
    // Healthy, but not yet through the settle time: a supervisor that exits right after would be called live
    await write({ running: 'b2', lastGood: 'b1', failed: [], phase: 'healthy', goodHistory: ['b1'] });
    expect(await canary.buildState('b2')).toBe('pending');
    await write({ running: 'b2', lastGood: 'b2', failed: [], phase: 'healthy', goodHistory: ['b2', 'b1'] });
    expect(await canary.buildState('b2')).toBe('running');
  });

  it('is failed once the launcher gave up on the build', async () => {
    const { canary, write } = await control();
    await write({ running: 'b1', lastGood: 'b1', failed: ['b2'], phase: 'healthy', goodHistory: ['b1'] });
    expect(await canary.buildState('b2')).toBe('failed');
    expect(await canary.buildState('b1')).toBe('running');
  });

  it('treats a state file it cannot read as "not yet"', async () => {
    const { canary, buildsDir } = await control();
    await fs.writeFile(path.join(buildsDir, 'canary-state.json'), '{ not json');
    expect(await canary.buildState('b1')).toBe('pending');
  });
});

describe('CanaryControl.status', () => {
  it('says when invitations are held back after a failed test move', async () => {
    const plain = await control();
    await plain.write({ running: 'b1', lastGood: 'b1', failed: [], phase: 'healthy' });
    expect(await plain.canary.status()).toEqual({ state: 'ok', buildId: 'b1', frozenReason: null, since: '2026-12-01T00:00:00Z' });
    const held = await control({ drill_failed_build: 'b1', invitations_held: '["c1"]' });
    await held.write({ running: 'b1', lastGood: 'b1', failed: [], phase: 'healthy' });
    expect(await held.canary.status()).toMatchObject({ state: 'ok', invitationsHeld: true });
  });
});
