/**
 * Decision 25: the web app's source maps stay on the server. The build writes them next to the
 * built app, never inside what is served (`packages/web/sourcemaps/assets/<file>.js.map`, see
 * `packages/web/vite.config.ts`), and the built files carry no `sourceMappingURL`. Help uses them
 * here, inside the church, to turn a minified frame (`assets/index-B6T4BFn2.js:1:23456 Te`) into
 * Halley's real file and function (`web/src/help/sheet/HelpSheet.tsx`, `sendNow`) for the brief,
 * the triage line and the fingerprint. The maps themselves never leave: only the real file path and
 * function name of Halley's own code do, through the export gate like any other frame.
 *
 * Function names come from the call site one frame up (the standard way: the caller's position maps
 * to the original name of the function it called). Line and column come from the frame itself.
 * Without a map (an older bundle still on a phone, a development build) a frame stays as it was.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { HelpEvent, HelpStackFrame } from '@halley/shared';
import { ignore } from '../log.js';

interface Segment {
  /** Generated column (0-based). */
  col: number;
  source: number | null;
  line: number | null;
  srcCol: number | null;
  name: number | null;
}

interface ParsedMap {
  sources: string[];
  names: string[];
  /** Segments per generated line (0-based), sorted by column. */
  lines: Segment[][];
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = new Map([...B64].map((ch, i) => [ch, i]));

/** Decodes one VLQ-encoded segment field list (`AAAA,SAAS`'s pieces). */
function decodeVlq(s: string): number[] {
  const out: number[] = [];
  let value = 0;
  let shift = 0;
  for (const ch of s) {
    const digit = B64_INDEX.get(ch);
    if (digit === undefined) throw new Error(`bad base64 digit ${ch}`);
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
      continue;
    }
    out.push(value & 1 ? -(value >>> 1) : value >>> 1);
    value = 0;
    shift = 0;
  }
  return out;
}

/** Encodes numbers as VLQ (tests build their own small maps with it). */
export function encodeVlq(values: number[]): string {
  let out = '';
  for (const v of values) {
    let n = v < 0 ? (-v << 1) | 1 : v << 1;
    do {
      let digit = n & 31;
      n >>>= 5;
      if (n > 0) digit |= 32;
      out += B64[digit];
    } while (n > 0);
  }
  return out;
}

export function parseSourceMap(raw: { sources?: unknown; names?: unknown; mappings?: unknown; sourceRoot?: unknown }): ParsedMap {
  const sources = Array.isArray(raw.sources) ? raw.sources.map((s) => `${typeof raw.sourceRoot === 'string' ? raw.sourceRoot : ''}${String(s)}`) : [];
  const names = Array.isArray(raw.names) ? raw.names.map(String) : [];
  const lines: Segment[][] = [];
  let source = 0;
  let line = 0;
  let srcCol = 0;
  let name = 0;
  for (const text of String(raw.mappings ?? '').split(';')) {
    const segs: Segment[] = [];
    let col = 0;
    for (const piece of text.split(',')) {
      if (!piece) continue;
      const f = decodeVlq(piece);
      col += f[0] ?? 0;
      if (f.length >= 4) {
        source += f[1]!;
        line += f[2]!;
        srcCol += f[3]!;
        if (f.length >= 5) name += f[4]!;
        segs.push({ col, source, line, srcCol, name: f.length >= 5 ? name : null });
      } else {
        segs.push({ col, source: null, line: null, srcCol: null, name: null });
      }
    }
    segs.sort((a, b) => a.col - b.col);
    lines.push(segs);
  }
  return { sources, names, lines };
}

/** The segment covering a generated position (1-based line and column, as stack traces give them). */
function lookup(map: ParsedMap, line1: number, col1: number): Segment | null {
  const segs = map.lines[line1 - 1];
  if (!segs || segs.length === 0) return null;
  const col = col1 - 1;
  let lo = 0;
  let hi = segs.length - 1;
  let found: Segment | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid]!.col <= col) {
      found = segs[mid]!;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found && found.source !== null ? found : null;
}

/**
 * A map's source path as Halley's own short path (`web/src/help/sheet/HelpSheet.tsx`), or null for
 * anything that isn't Halley's (React, other packages from node_modules).
 */
export function halleySourcePath(source: string): string | null {
  const s = source.replace(/^webpack:\/\/|^vite:\/\//, '').replace(/\\/g, '/');
  if (/node_modules|^\0|^\/@|^vite\//.test(s)) return null;
  const pkg = /(?:^|\/)packages\/((?:web|shared)\/(?:src|dist)\/[A-Za-z0-9_./-]+)$/.exec(s);
  if (pkg) return pkg[1]!;
  // Relative to the built file (`../../src/help/x.tsx` from `dist/assets/`): the web package's own source
  const rel = /^(?:\.\.\/)+(src\/[A-Za-z0-9_./-]+)$/.exec(s);
  if (rel) return `web/${rel[1]!}`;
  const shared = /^(?:\.\.\/)+shared\/(src|dist)\/([A-Za-z0-9_./-]+)$/.exec(s);
  if (shared) return `shared/${shared[1]!}/${shared[2]!}`;
  return null;
}

export class SourceMaps {
  private readonly cache = new Map<string, ParsedMap>();

  constructor(private readonly dir: string) {}

  /** The parsed map for a built file (`assets/index-B6T4BFn2.js`), or null when the server has none. */
  mapFor(file: string): ParsedMap | null {
    if (!/^assets\/[A-Za-z0-9_.-]+\.js$/.test(file)) return null;
    const cached = this.cache.get(file);
    if (cached) return cached;
    let parsed: ParsedMap | null = null;
    const abs = path.join(this.dir, `${file}.map`);
    try {
      if (fs.existsSync(abs)) parsed = parseSourceMap(JSON.parse(fs.readFileSync(abs, 'utf8')) as Record<string, unknown>);
    } catch (err) {
      ignore(err, 'help: a source map could not be read', { file }, 'warn');
      parsed = null;
    }
    // Only maps found are kept (a build may add a missing one later)
    if (parsed) this.cache.set(file, parsed);
    return parsed;
  }

  /**
   * Frames as Halley's real files and functions where a map knows them (frames in order, innermost
   * first). A frame no map covers is returned as it was.
   */
  symbolicate(frames: readonly HelpStackFrame[]): HelpStackFrame[] {
    const hits = frames.map((f) => {
      const map = f.line !== undefined && f.col !== undefined ? this.mapFor(f.file) : null;
      const seg = map ? lookup(map, f.line!, f.col!) : null;
      return { map, seg };
    });
    return frames.map((f, i) => {
      const { map, seg } = hits[i]!;
      if (!map || !seg) return f;
      const file = halleySourcePath(map.sources[seg.source!] ?? '');
      if (!file) return { file: '<external>' };
      const out: HelpStackFrame = { file, line: seg.line! + 1, col: seg.srcCol! + 1 };
      // The caller's call site names this function
      const caller = hits[i + 1];
      const nameIdx = caller?.seg && caller.map ? caller.seg.name : null;
      const fn = nameIdx !== null && caller?.map ? caller.map.names[nameIdx] : undefined;
      if (fn && /^[A-Za-z0-9_$.<>]{1,80}$/.test(fn)) out.fn = fn;
      return out;
    });
  }

  /** The device's error events with their frames mapped (everything else unchanged). */
  symbolicateEvents(events: readonly HelpEvent[]): HelpEvent[] {
    return events.map((e) => (e.kind === 'error' && e.frames.some((f) => f.file.startsWith('assets/')) ? { ...e, frames: collapseExternal(this.symbolicate(e.frames)) } : e));
  }
}

/** Neighbouring `<external>` frames as one, as `normalizeStack` keeps them. */
function collapseExternal(frames: HelpStackFrame[]): HelpStackFrame[] {
  return frames.filter((f, i) => !(f.file === '<external>' && frames[i - 1]?.file === '<external>'));
}

/** Where the web build put its maps: beside the served folder, never inside it. */
export function defaultSourceMapsDir(webDistDir: string): string {
  return path.resolve(process.env.HALLEY_WEB_SOURCEMAPS || path.join(webDistDir, '..', 'sourcemaps'));
}
