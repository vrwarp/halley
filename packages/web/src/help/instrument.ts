/**
 * Starts the page's flight recorder and connects it to the browser: errors, unhandled
 * rejections, `console.error`, freezes (long tasks over 2 s), taps, network changes, device facts.
 * Called once from `main.tsx`. Each listener is wrapped so a fault in the recorder never reaches
 * the page.
 */
import { normalizeStack, type FrozenCase, type HelpEventInput } from '@halley/shared';
import { getRecorder, setRecorder } from './instance.js';
import { FlightRecorder, type FlightRecorderOptions } from './recorder.js';
import { installReplayCapture } from './replay/capture.js';

let installed = false;

/** Creates, starts and wires the page's recorder. Safe to call more than once. */
export function installHelpRecorder(opts: FlightRecorderOptions = {}): FlightRecorder {
  if (installed) return getRecorder();
  installed = true;
  const recorder = new FlightRecorder(opts);
  setRecorder(recorder);
  void recorder.start().then(() => recordDeviceFacts(recorder));
  if (typeof window === 'undefined') return recorder;

  window.addEventListener('error', (e) => {
    if (e.error === undefined && e.message === undefined) return; // resource load errors
    recordError(e.error ?? new Error(String(e.message)), 'window_error');
  });
  window.addEventListener('unhandledrejection', (e) => {
    recordError(e.reason, 'unhandled_rejection');
  });
  patchConsoleError(recorder);
  // Replay's medium layers (B rebuilt screens, A masked frames), shed first under pressure
  installReplayCapture(recorder);
  watchFreezes(recorder);
  watchTaps(recorder);
  watchNetwork(recorder);
  window.addEventListener('pagehide', () => void recorder.flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void recorder.flush();
  });
  return recorder;
}

/**
 * Records an error and, unless it was caught and handled, freezes a case. Returns the case (or
 * the one the same failure froze a moment ago), so an error card can show its reference code.
 */
export function recordError(err: unknown, source: 'boundary' | 'unhandled_rejection' | 'window_error' | 'caught'): FrozenCase | null {
  const recorder = getRecorder();
  const e = err instanceof Error ? err : null;
  const rawName = e?.name ?? (typeof err === 'object' && err !== null ? 'NonError' : typeof err);
  const name = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(rawName) ? rawName : 'Error';
  const code = (err as { code?: unknown } | null)?.code;
  recorder.record({
    kind: 'error',
    source,
    name,
    ...(typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(code) ? { code } : {}),
    frames: normalizeStack(e?.stack),
    inside: {
      message: (e?.message ?? String(err)).slice(0, 2000),
      ...(e?.stack ? { stack: e.stack.slice(0, 8000) } : {}),
    },
  });
  // Handled errors and cancelled requests are evidence, not failures of their own
  if (source === 'caught' || name === 'AbortError') return null;
  return (
    recorder.freezeCase({
      kind: source === 'boundary' ? 'error_boundary' : source === 'unhandled_rejection' ? 'unhandled_rejection' : 'window_error',
      name,
    }) ?? recorder.latestFrozenCase()
  );
}

/** The screen the person is on (`editor`, `dashboard`), as a route template. */
export function recordScreen(screen: string, route: string): void {
  getRecorder().record({ kind: 'screen', screen, route });
}

function patchConsoleError(recorder: FlightRecorder): void {
  const original = console.error.bind(console);
  let inside = false;
  console.error = (...args: unknown[]) => {
    if (!inside) {
      inside = true;
      try {
        const firstError = args.find((a): a is Error => a instanceof Error);
        const text = args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : safeJson(a))).join(' ');
        recorder.record({
          kind: 'console_error',
          ...(firstError && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(firstError.name) ? { name: firstError.name } : {}),
          inside: { message: text.slice(0, 2000) },
        });
      } finally {
        inside = false;
      }
    }
    original(...args);
  };
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch (err) {
    return `${String(v)} [${err instanceof Error ? err.name : 'unserialisable'}]`;
  }
}

/** Freezes: long tasks over 2 s where the browser reports them, else a heartbeat that stalls. */
function watchFreezes(recorder: FlightRecorder): void {
  const threshold = recorder.limits.freezeMs;
  const supportsLongTask =
    typeof PerformanceObserver !== 'undefined' && (PerformanceObserver.supportedEntryTypes ?? []).includes('longtask');
  if (supportsLongTask) {
    const obs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration >= threshold) recorder.record({ kind: 'freeze', ms: Math.round(entry.duration) });
      }
    });
    obs.observe({ type: 'longtask', buffered: false });
    return;
  }
  const beat = 1_000;
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const late = now - last - beat;
    last = now;
    // Hidden tabs are throttled on purpose; only a visible page that stalls is a freeze
    if (late >= threshold && document.visibilityState === 'visible') recorder.record({ kind: 'freeze', ms: Math.round(late) });
  }, beat);
}

const ROLE_BY_TAG: Record<string, string> = {
  BUTTON: 'button',
  A: 'link',
  INPUT: 'textbox',
  TEXTAREA: 'textbox',
  SELECT: 'listbox',
  SUMMARY: 'button',
  LABEL: 'label',
};

/**
 * Taps by element role and Halley's own fixed label (`data-help-id`, else `data-testid`), never
 * the text on the control or anything typed.
 */
function watchTaps(recorder: FlightRecorder): void {
  const describe = (target: EventTarget | null): { ev: HelpEventInput; disabled: boolean } | null => {
    let el = target instanceof Element ? target.closest('button, a, input, textarea, select, summary, label, [role]') : null;
    // High detail (try it while I watch, or an admin listening closer): taps on anything count
    if (!el && recorder.highDetail() && target instanceof Element) el = target.closest('[data-help-id], [data-testid]') ?? target;
    if (!el) return null;
    const explicitRole = el.getAttribute('role');
    let role = explicitRole && /^[a-z]{1,24}$/.test(explicitRole) ? explicitRole : (ROLE_BY_TAG[el.tagName] ?? 'other');
    if (el.tagName === 'INPUT') {
      const type = (el as HTMLInputElement).type;
      if (type === 'checkbox' || type === 'radio') role = type;
      else if (type === 'button' || type === 'submit') role = 'button';
      else if (type === 'file') role = 'filepicker';
    }
    const labelled = el.closest('[data-help-id], [data-testid]');
    const raw = labelled?.getAttribute('data-help-id') ?? labelled?.getAttribute('data-testid') ?? '';
    const label = /^[a-z0-9][a-z0-9_.:-]{0,79}$/.test(raw) ? raw : undefined;
    const disabled = (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
    return { ev: { kind: 'tap', role, ...(label ? { label } : {}), ...(disabled ? { disabled } : {}) }, disabled };
  };
  document.addEventListener(
    'click',
    (e) => {
      const d = describe(e.target);
      if (d) recorder.record(d.ev);
    },
    { capture: true, passive: true },
  );
  // Browsers send no click for a disabled control; a press on one is still worth knowing about
  document.addEventListener(
    'pointerdown',
    (e) => {
      const d = describe(e.target);
      if (d?.disabled) recorder.record(d.ev);
    },
    { capture: true, passive: true },
  );
}

type NetworkInformationLike = EventTarget & { effectiveType?: string; rtt?: number; downlink?: number; saveData?: boolean };

function watchNetwork(recorder: FlightRecorder): void {
  const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  const snapshot = (): HelpEventInput => {
    const eff = conn?.effectiveType;
    return {
      kind: 'network',
      online: navigator.onLine,
      ...(eff === 'slow-2g' || eff === '2g' || eff === '3g' || eff === '4g' ? { effectiveType: eff } : {}),
      ...(typeof conn?.rtt === 'number' ? { rttMs: conn.rtt } : {}),
      ...(typeof conn?.downlink === 'number' ? { downlinkMbps: conn.downlink } : {}),
      ...(typeof conn?.saveData === 'boolean' ? { saveData: conn.saveData } : {}),
    };
  };
  recorder.record(snapshot());
  window.addEventListener('online', () => recorder.record(snapshot()));
  window.addEventListener('offline', () => recorder.record(snapshot()));
  conn?.addEventListener?.('change', () => recorder.record(snapshot()));
}

/** Device class, OS and browser from the user agent: coarse enums, never the raw string. */
export function deviceFactsFromUserAgent(ua: string, maxTouchPoints = 0): {
  os: 'ios' | 'ipados' | 'android' | 'macos' | 'windows' | 'linux' | 'chromeos' | 'other';
  browser: 'safari' | 'chrome' | 'firefox' | 'edge' | 'samsung' | 'other';
  browserMajor?: number;
  deviceClass: 'phone' | 'tablet' | 'desktop';
} {
  const isIpad = /iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  const os = /iPhone|iPod/.test(ua)
    ? 'ios'
    : isIpad
      ? 'ipados'
      : /Android/.test(ua)
        ? 'android'
        : /CrOS/.test(ua)
          ? 'chromeos'
          : /Mac OS X|Macintosh/.test(ua)
            ? 'macos'
            : /Windows/.test(ua)
              ? 'windows'
              : /Linux/.test(ua)
                ? 'linux'
                : 'other';
  const m =
    /Edg\/(\d+)/.exec(ua) ??
    /SamsungBrowser\/(\d+)/.exec(ua) ??
    /Firefox\/(\d+)|FxiOS\/(\d+)/.exec(ua) ??
    /Chrome\/(\d+)|CriOS\/(\d+)/.exec(ua) ??
    /Version\/(\d+).*Safari/.exec(ua);
  const browser = /Edg\//.test(ua)
    ? 'edge'
    : /SamsungBrowser/.test(ua)
      ? 'samsung'
      : /Firefox\/|FxiOS/.test(ua)
        ? 'firefox'
        : /Chrome\/|CriOS/.test(ua)
          ? 'chrome'
          : /Safari\//.test(ua)
            ? 'safari'
            : 'other';
  const major = m ? Number(m[1] ?? m[2]) : Number.NaN;
  const deviceClass = os === 'ios' || (os === 'android' && /Mobile/.test(ua)) ? 'phone' : isIpad || os === 'android' ? 'tablet' : 'desktop';
  return { os, browser, ...(Number.isFinite(major) ? { browserMajor: major } : {}), deviceClass };
}

function recordDeviceFacts(recorder: FlightRecorder): void {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return;
  const facts = deviceFactsFromUserAgent(navigator.userAgent, navigator.maxTouchPoints ?? 0);
  const nav = navigator as Navigator & { deviceMemory?: number };
  recorder.record({
    kind: 'device',
    ...facts,
    screenW: Math.round(window.screen?.width ?? 0),
    screenH: Math.round(window.screen?.height ?? 0),
    dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
    ...(typeof nav.deviceMemory === 'number' ? { memoryGb: nav.deviceMemory } : {}),
    ...(typeof navigator.hardwareConcurrency === 'number' ? { cores: navigator.hardwareConcurrency } : {}),
    standalone: window.matchMedia?.('(display-mode: standalone)').matches === true,
    deviceId: recorder.deviceId,
    ...(recorder.status().persisted !== null ? { storagePersisted: recorder.status().persisted === true } : {}),
    ...(appBuild() ? { appBuild: appBuild()! } : {}),
  });
}

/**
 * The app build this page runs (fix round 1: the issue said "app build: unknown"): the main bundle's
 * own name (`index-Ab12Cd34`), which changes with every build and maps the minified frames.
 */
export function appBuild(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): string | null {
  const src = doc?.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute('src') ?? '';
  const m = /\/assets\/([A-Za-z0-9_-]{1,60})\.js/.exec(src);
  return m ? m[1]! : null;
}
