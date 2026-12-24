import { useEffect, useState } from 'react';

export interface ListDraft {
  /** The address of the list being edited, or null for a new one. */
  editing: string | null;
  address: string;
  ownerUserId: string;
  instructions: string;
}

export interface Unsaved {
  instructions: string | null;
  list: ListDraft | null;
}

/** Text typed in the email settings and not saved yet: kept while the person looks elsewhere in the app. */
const kept: Unsaved = { instructions: null, list: null };

export function clearUnsaved(): void {
  kept.instructions = null;
  kept.list = null;
}

/** Like useState, but the value outlives the screen. */
export function useUnsaved<K extends keyof Unsaved>(key: K): [Unsaved[K], (next: Unsaved[K]) => void] {
  const [value, setValue] = useState<Unsaved[K]>(kept[key]);
  return [
    value,
    (next) => {
      kept[key] = next;
      setValue(next);
    },
  ];
}

/** Closing or reloading the tab would lose it: the browser asks first. */
export function useWarnBeforeUnload(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
}
