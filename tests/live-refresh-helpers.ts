/** Shared by the live refresh suites: looking into the preview page, and editing files like the app does. */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Frame } from './e2e-harness.js';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface HotInspect {
  status: { state: string; reason?: string };
  transport: string;
  seen: number;
  stale: string[];
}
export const inspect = (frame: Frame) =>
  frame.evaluate(() => (window as unknown as { __HALLEY_HOT__: { inspect: () => HotInspect } }).__HALLEY_HOT__.inspect());

/** A marker that only survives as long as the page is not reloaded. */
export const mark = (frame: Frame) => frame.evaluate(() => void ((window as unknown as { __mark?: boolean }).__mark = true));
export const marked = (frame: Frame) => frame.evaluate(() => Boolean((window as unknown as { __mark?: boolean }).__mark));

export async function edit(file: string, change: (src: string) => string): Promise<void> {
  // Temp file outside the site, renamed into place, like the editor's and the agent's own writes
  const before = await fs.readFile(file, 'utf8');
  const after = change(before);
  if (after === before) throw new Error(`edit of ${file} changed nothing`);
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.halley-tmp-${process.pid}-${Date.now()}`);
  await fs.writeFile(tmp, after);
  await fs.rename(tmp, file);
}
