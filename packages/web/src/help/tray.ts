/**
 * Help's waiting tray on this device: intake steps that could not reach Halley (the server was
 * away) wait here and are sent, in order, the next time Halley answers. A later slice turns this
 * into the full offline tray; this keeps nothing from being lost in the meantime.
 */
import type { CreateHelpCaseRequest, EnrichHelpCaseRequest } from '@halley/shared';
import { HelpApiError, helpApi } from './api.js';

const KEY = 'halley.help.tray';
/** At most this many steps wait (the oldest go first when it is full). */
const MAX_ITEMS = 40;

export type TrayItem =
  | { kind: 'file'; code: string; at: number; body: CreateHelpCaseRequest }
  | { kind: 'enrich'; code: string; at: number; body: EnrichHelpCaseRequest };

function read(storage: Pick<Storage, 'getItem'> | null): TrayItem[] {
  try {
    const raw = storage?.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as TrayItem[]) : [];
  } catch (err) {
    console.warn('[halley] help: the waiting tray could not be read', err);
    return [];
  }
}

function write(storage: Pick<Storage, 'setItem'> | null, items: TrayItem[]): boolean {
  try {
    storage?.setItem(KEY, JSON.stringify(items.slice(-MAX_ITEMS)));
    return Boolean(storage);
  } catch (err) {
    console.warn('[halley] help: the waiting tray could not be saved', err);
    return false;
  }
}

function local(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch (err) {
    console.warn('[halley] help: no local storage for the waiting tray', err);
    return null;
  }
}

export function trayItems(storage = local()): TrayItem[] {
  return read(storage);
}

/** Keeps a step to send later. Returns false when this device can't keep it. */
export function addToTray(item: TrayItem, storage = local()): boolean {
  return write(storage, [...read(storage), item]);
}

let flushing: Promise<number> | null = null;

/** Sends what is waiting, in order; stops at the first step Halley still can't take. */
export function flushTray(storage = local(), api: Pick<typeof helpApi, 'fileCase' | 'enrichCase'> = helpApi): Promise<number> {
  flushing ??= (async () => {
    let sent = 0;
    try {
      for (;;) {
        const [first, ...rest] = read(storage);
        if (!first) break;
        try {
          if (first.kind === 'file') await api.fileCase(first.body);
          else await api.enrichCase(first.code, first.body);
        } catch (err) {
          // Halley still away: keep it. Refused for good (4xx): drop it, it will never go.
          if (err instanceof HelpApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
            console.warn('[halley] help: a waiting step was refused', err.message);
          } else {
            break;
          }
        }
        write(storage, rest);
        sent++;
      }
    } finally {
      flushing = null;
    }
    return sent;
  })();
  return flushing;
}
