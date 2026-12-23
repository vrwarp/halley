/** `src/fonts/<slug>` of an installed font's file. */
export function fontFolderOf(relPath: string): string | null {
  return /^src\/fonts\/[^/]+(?=\/)/.exec(relPath)?.[0] ?? null;
}

/** How many changes a person sees: a font's many files count as one. */
export function countChanges(changes: ReadonlyArray<{ path: string }>): number {
  return new Set(changes.map((c) => fontFolderOf(c.path) ?? c.path)).size;
}
