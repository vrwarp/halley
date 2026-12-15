/**
 * The last outcome of calls Halley makes to services outside it (the AI provider, GitHub), kept in
 * memory for Halley Help's lights. Codes and numbers only. Recording never throws.
 */
export type OutsideService = 'ai' | 'github';

export interface ServiceOutcome {
  ok: boolean;
  /** HTTP status, or 0 for a network error or timeout. */
  status: number;
  at: number;
}

export interface ServiceOutcomes {
  lastOk: ServiceOutcome | null;
  lastFailure: ServiceOutcome | null;
  /** Failures since the last success. */
  failuresInARow: number;
}

const empty = (): ServiceOutcomes => ({ lastOk: null, lastFailure: null, failuresInARow: 0 });
const outcomes: Record<OutsideService, ServiceOutcomes> = { ai: empty(), github: empty() };

/** Records one call's outcome. `status` 0 means it never got an answer. */
export function noteServiceOutcome(service: OutsideService, status: number, at = Date.now()): void {
  const o = outcomes[service];
  const ok = status >= 200 && status < 400;
  const entry = { ok, status, at };
  if (ok) {
    o.lastOk = entry;
    o.failuresInARow = 0;
  } else {
    o.lastFailure = entry;
    o.failuresInARow += 1;
  }
}

export function serviceOutcomes(service: OutsideService): ServiceOutcomes {
  const o = outcomes[service];
  return { lastOk: o.lastOk, lastFailure: o.lastFailure, failuresInARow: o.failuresInARow };
}

/** Tests only. */
export function resetServiceOutcomes(): void {
  outcomes.ai = empty();
  outcomes.github = empty();
}
