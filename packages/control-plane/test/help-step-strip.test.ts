import type { HelpEvent } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { stepStrip } from '../src/help/brief.js';

type CaseFile = Parameters<typeof stepStrip>[0];

describe('the step strip', () => {
  it('folds reloads of the preview for the same reason, so that they do not push the steps out', () => {
    let seq = 0;
    const ev = (e: object) => ({ v: 1, t: 1_000 + seq, seq: seq++, ...e }) as HelpEvent;
    const reload = (cause: string) => ev({ kind: 'preview_load', cause, sinceMs: 4_000 + seq });
    const events = [
      ev({ kind: 'intent', action: 'assistant.send' }),
      ev({ kind: 'preview_load', cause: 'open' }),
      ...Array.from({ length: 30 }, () => reload('file_change')),
      reload('unexplained'),
      ev({ kind: 'network', online: false }),
      reload('unexplained'),
    ];
    expect(stepStrip({ events } as unknown as CaseFile)).toEqual([
      'intent `assistant.send`',
      'preview opened',
      'preview reloaded 30 times: file_change',
      expect.stringMatching(/^preview reloaded: unexplained \(/),
      'network offline',
      expect.stringMatching(/^preview reloaded: unexplained \(/),
    ]);
  });
});
