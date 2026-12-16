/**
 * The fingerprint of a problem, precisely and versioned (concept §6): `code` (the server's error
 * code, or the error's name, or the HTTP status) + the top 3 normalised Halley stack frames (no line
 * numbers, paths hashed) + the route template + the failing step. Version `HELP_FINGERPRINT_VERSION`;
 * the hash is shown on every issue. Cases with the same fingerprint fold into one issue (+1
 * comments); different-looking cases that share one server error code group by **root cause**.
 */
import crypto from 'node:crypto';
import { HELP_FINGERPRINT_VERSION, isHelpOwnEvent, type FrozenCaseTriggerInfo, type HelpEvent, type HelpStackFrame } from '@halley/shared';
import { exportableFrame } from './gate.js';

export interface FingerprintParts {
  code: string;
  /** `<hash of the file path, bundler hash removed>:<function>`, top 3. */
  frames: string[];
  route: string;
  step: string;
}

export interface Fingerprint {
  v: number;
  /** `v1|code|frames|route|step`. */
  key: string;
  /** 12 hex characters of SHA-256 over the key: what issues show and fold by. */
  hash: string;
  parts: FingerprintParts;
  /** `root:<SERVER_CODE>` when a Halley server error code explains it (grouping by root cause). */
  rootKey: string | null;
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** `assets/index-Ab12Cd.js` → `assets/index.js`: the same code across builds hashes the same. */
export function stableFile(file: string): string {
  return file.replace(/-[A-Za-z0-9_]{6,12}(\.m?js)$/, '$1').replace(/\/(dist|src)\//, '/');
}

/** True for the web app's minified bundle, whose function names change with every build. */
export function isMinifiedFile(file: string): boolean {
  return /^assets\/[A-Za-z0-9_.-]+\.js$/.test(file);
}

export function frameKey(f: HelpStackFrame): string | null {
  const ok = exportableFrame(f);
  if (!ok) return null;
  // Minified names (`Te`) change with every build: the file alone, so a deploy doesn't split one bug
  return `${sha(stableFile(ok.file)).slice(0, 8)}:${isMinifiedFile(ok.file) ? '' : (ok.fn ?? '?')}`;
}

export interface FingerprintInput {
  trigger?: FrozenCaseTriggerInfo | null;
  events: readonly HelpEvent[];
  /** Error codes from the server's matching lines, in order. */
  serverErrorCodes: readonly string[];
  /** Halley frames from the server's error lines (when the device has none). */
  serverFrames?: readonly HelpStackFrame[];
  situation: string | null;
  route: string | null;
}

export function caseFingerprint(input: FingerprintInput): Fingerprint {
  const t = input.trigger ?? null;
  const serverCode = input.serverErrorCodes.find((c) => /^[A-Z][A-Z0-9_]{2,60}$/.test(c)) ?? null;
  const error = [...input.events].reverse().find((e): e is Extract<HelpEvent, { kind: 'error' }> => e.kind === 'error');
  // Help's own calls and steps never make the fingerprint (the same 502 with or without Help opened first)
  const failed = [...input.events]
    .reverse()
    .find((e): e is Extract<HelpEvent, { kind: 'request' }> => e.kind === 'request' && e.outcome !== 'ok' && e.outcome !== 'aborted' && !isHelpOwnEvent(e));
  const status = t?.status ?? failed?.status;
  // A failed HTTP status beats the client error that wraps it (`ApiError` is only the fetch wrapper)
  const code =
    serverCode ??
    (status !== undefined && status >= 400 ? `HTTP_${status}` : null) ??
    t?.name ??
    error?.code ??
    error?.name ??
    (failed ? failed.outcome : null) ??
    t?.kind ??
    `situation:${input.situation ?? 'general'}`;
  const frames = [...(error?.frames ?? []), ...(input.serverFrames ?? [])]
    .map(frameKey)
    .filter((k): k is string => k !== null)
    .slice(0, 3);
  const route = t?.route ?? failed?.route ?? input.route ?? '';
  const intent = [...input.events].reverse().find((e): e is Extract<HelpEvent, { kind: 'intent' }> => e.kind === 'intent' && !isHelpOwnEvent(e));
  const step = t?.action ?? intent?.action ?? '';
  const parts: FingerprintParts = { code, frames, route, step };
  const key = `v${HELP_FINGERPRINT_VERSION}|${code}|${frames.join(',')}|${route}|${step}`;
  return { v: HELP_FINGERPRINT_VERSION, key, hash: sha(key).slice(0, 12), parts, rootKey: serverCode ? `root:${serverCode}` : null };
}
