import { reportIgnored } from './retry.js';

export interface CoEditorNotice {
  sessionId: string;
  ownerName: string;
  title: string;
  overlappingFiles: string[];
}

export type DismissedCoEditorsMap = Record<string, string[]>;

const STORAGE_PREFIX = 'halley_coeditor_dismissed_v1:';

function storageKey(currentSessionId: string): string {
  return `${STORAGE_PREFIX}${currentSessionId}`;
}

export function readDismissedCoEditors(currentSessionId: string): DismissedCoEditorsMap {
  if (!currentSessionId || typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(storageKey(currentSessionId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: DismissedCoEditorsMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) {
        result[k] = v.filter((item): item is string => typeof item === 'string' && item.length > 0);
      }
    }
    return result;
  } catch (err) {
    reportIgnored(err, 'coeditor-notice-read-dismissed');
    return {};
  }
}

export function dismissCoEditorNotice(
  currentSessionId: string,
  coEditor: Pick<CoEditorNotice, 'sessionId' | 'overlappingFiles'>,
  prev?: DismissedCoEditorsMap,
): DismissedCoEditorsMap {
  const base = prev ?? readDismissedCoEditors(currentSessionId);
  const merged = new Set<string>(base[coEditor.sessionId] ?? []);
  for (const file of coEditor.overlappingFiles) {
    if (file) merged.add(file);
  }
  const next: DismissedCoEditorsMap = {
    ...base,
    [coEditor.sessionId]: Array.from(merged).sort(),
  };
  if (currentSessionId && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(storageKey(currentSessionId), JSON.stringify(next));
    } catch (err) {
      reportIgnored(err, 'coeditor-notice-write-dismissed');
    }
  }
  return next;
}

/**
 * Returns true if the user already dismissed every currently overlapping file for this co-editor.
 * If new overlapping files appear later, the notice resurfaces so they aren't blind to new conflicts.
 */
export function isCoEditorDismissed(
  dismissed: DismissedCoEditorsMap,
  coEditor: Pick<CoEditorNotice, 'sessionId' | 'overlappingFiles'>,
): boolean {
  const seen = dismissed[coEditor.sessionId];
  if (!seen) return false;
  if (coEditor.overlappingFiles.length === 0) return true;
  const seenSet = new Set(seen);
  return coEditor.overlappingFiles.every((file) => seenSet.has(file));
}

export function formatCoEditorNotice(
  coEditor: Pick<CoEditorNotice, 'ownerName' | 'title' | 'overlappingFiles'>,
  opts?: { prefix?: boolean },
): string {
  const count = coEditor.overlappingFiles.length;
  const lead = opts?.prefix ? 'Heads up: ' : '';
  const tail = opts?.prefix ? '.' : '';
  if (count === 1) {
    return `${lead}${coEditor.ownerName} also edited a file you’re changing (“${coEditor.title}”)${tail}`;
  }
  if (count > 1) {
    return `${lead}${coEditor.ownerName} also edited ${count} files you’re changing (“${coEditor.title}”)${tail}`;
  }
  return `${lead}${coEditor.ownerName} also has an unpublished draft (“${coEditor.title}”)${tail}`;
}
