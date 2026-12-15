/**
 * Halley Help's case files: intake writes every case to a file **before** the database (owner
 * decision 19). Each case has a folder `<root>/<code>/`:
 *
 *   intake.jsonl          append-only, one line per intake step (`create`, `enrich`), synced to disk
 *   server-evidence.json  what the evidence collector found (written after; replaced when refreshed)
 *   replay-b.jsonl        replay B: Halley's state at each moment (`state` events), one per line
 *   replay-a.jsonl        replay A: the masked recording of the Halley page (`dom` events)
 *
 * Replay files are the medium layers (slice 6): retention and the disk cap evict them first, A before
 * B. The step strip is built from `intake.jsonl` and stays.
 *
 * If the process dies between the file and the database, `HelpService.recover()` applies the lines
 * the database never saw at the next start. Everything here stays inside the church.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

export const INTAKE_FILE = 'intake.jsonl';
export const SERVER_EVIDENCE_FILE = 'server-evidence.json';
export const REPLAY_FILES = { b: 'replay-b.jsonl', a: 'replay-a.jsonl' } as const;
export type ReplayLayerKey = keyof typeof REPLAY_FILES;

export interface IntakeLine {
  v: 1;
  /** 1, 2, 3 … within the case. */
  seq: number;
  op: 'create' | 'enrich';
  /** Server time, ISO. */
  at: string;
  /** The signed-in person who sent this step (null when signed out). */
  by: string | null;
  /** The validated request body. */
  body: Record<string, unknown>;
}

const CODE_RE = /^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/;

export class CaseFiles {
  /** One write at a time per case, so `seq` never repeats. */
  private chains = new Map<string, Promise<unknown>>();
  private tmpCounter = 0;

  constructor(readonly root: string) {}

  dir(code: string): string {
    if (!CODE_RE.test(code)) throw new Error('help: invalid case code');
    return path.join(this.root, code);
  }

  /** Appends one intake step and syncs it to disk. Resolves with the line as written. */
  append(code: string, step: Omit<IntakeLine, 'v' | 'seq'>): Promise<IntakeLine> {
    const prev = this.chains.get(code) ?? Promise.resolve();
    // A failed earlier write was already reported to its own caller; this one still runs
    const next = prev.then(
      () => this.writeLine(code, step),
      () => this.writeLine(code, step),
    );
    this.chains.set(code, next);
    const forget = () => {
      if (this.chains.get(code) === next) this.chains.delete(code);
    };
    next.then(forget, forget);
    return next;
  }

  private async writeLine(code: string, step: Omit<IntakeLine, 'v' | 'seq'>): Promise<IntakeLine> {
    const dir = this.dir(code);
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, INTAKE_FILE);
    const existing = await this.readIntake(code);
    const line: IntakeLine = { v: 1, seq: (existing.at(-1)?.seq ?? 0) + 1, ...step };
    // After a crash mid-write the file may end in a torn line: start on a fresh line
    const size = await fs.stat(file).then((st) => st.size, (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return 0;
      throw err;
    });
    let lead = '';
    if (size > 0) {
      const fh = await fs.open(file, 'r');
      try {
        const last = Buffer.alloc(1);
        await fh.read(last, 0, 1, size - 1);
        if (last.toString() !== '\n') lead = '\n';
      } finally {
        await fh.close();
      }
    }
    const handle = await fs.open(file, 'a', 0o600);
    try {
      await handle.appendFile(`${lead}${JSON.stringify(line)}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    return line;
  }

  /** The case's intake lines in order. A torn last line (a crash mid-write) is skipped. */
  async readIntake(code: string): Promise<IntakeLine[]> {
    let text: string;
    try {
      text = await fs.readFile(path.join(this.dir(code), INTAKE_FILE), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const out: IntakeLine[] = [];
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        // A line cut short by a crash: the step never reached the database either
        continue;
      }
      const l = parsed as IntakeLine;
      if (l && l.v === 1 && typeof l.seq === 'number' && (l.op === 'create' || l.op === 'enrich')) out.push(l);
    }
    return out;
  }

  /** Codes of every case that has a folder. */
  async listCodes(): Promise<string[]> {
    try {
      return (await fs.readdir(this.root)).filter((n) => CODE_RE.test(n)).sort();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }

  async writeServerEvidence(code: string, data: unknown): Promise<void> {
    const dir = this.dir(code);
    await fs.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `.${SERVER_EVIDENCE_FILE}.${process.pid}.${++this.tmpCounter}.tmp`);
    await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
    await fs.rename(tmp, path.join(dir, SERVER_EVIDENCE_FILE));
  }

  async readServerEvidence(code: string): Promise<unknown | null> {
    try {
      return JSON.parse(await fs.readFile(path.join(this.dir(code), SERVER_EVIDENCE_FILE), 'utf8')) as unknown;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  /** Appends a replay layer's events (one JSON line each). Returns the file's size after. */
  async appendReplay(code: string, layer: ReplayLayerKey, events: unknown[]): Promise<number> {
    const dir = this.dir(code);
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, REPLAY_FILES[layer]);
    if (events.length > 0) await fs.appendFile(file, events.map((e) => `${JSON.stringify(e)}\n`).join(''), { mode: 0o600 });
    return fs.stat(file).then(
      (st) => st.size,
      (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return 0;
        throw err;
      },
    );
  }

  /** A replay layer's events as written (unparseable lines skipped), or [] when there is none. */
  async readReplay(code: string, layer: ReplayLayerKey): Promise<unknown[]> {
    let text: string;
    try {
      text = await fs.readFile(path.join(this.dir(code), REPLAY_FILES[layer]), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const out: unknown[] = [];
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      try {
        out.push(JSON.parse(raw) as unknown);
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        // a line cut short by a crash: the rest of the layer still replays
      }
    }
    return out;
  }

  /** Replaces a replay layer (trimmed to fit), or removes it when `events` is empty. */
  async writeReplay(code: string, layer: ReplayLayerKey, events: unknown[]): Promise<void> {
    const file = path.join(this.dir(code), REPLAY_FILES[layer]);
    if (events.length === 0) {
      await fs.rm(file, { force: true });
      return;
    }
    const tmp = path.join(this.dir(code), `.${REPLAY_FILES[layer]}.${process.pid}.${++this.tmpCounter}.tmp`);
    await fs.writeFile(tmp, events.map((e) => `${JSON.stringify(e)}\n`).join(''), { mode: 0o600 });
    await fs.rename(tmp, file);
  }
}
