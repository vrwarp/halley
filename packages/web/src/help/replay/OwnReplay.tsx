/**
 * The person's own replay, after "Here's what I found" (concept §5): an optional "Want to see what
 * happened?" that opens a short storyboard with a big arrow at the failure, built on this device from
 * its own notes (it works with Halley's server away), and the full replay a tap away on the case page.
 */
import { buildHelpReplay, type FrozenCase } from '@halley/shared';
import { useMemo, useState } from 'react';
import { getRecorder } from '../instance.js';
import { Storyboard } from './ReplayView.js';

const C = { border: '#CFE0D5', soft: '#4B6B5C', accent: '#2F5D4A' };

export function OwnReplay({ code, frozen, onOpenFull }: { code: string; frozen: FrozenCase | null; onOpenFull: (() => void) | null }) {
  const [open, setOpen] = useState(false);
  const replay = useMemo(() => (open ? buildHelpReplay({ code, events: [...(frozen?.events ?? []), ...getRecorder().snapshot().events] }) : null), [open, code, frozen]);
  // Nothing was kept (Help's notes are switched off): don't offer to show what happened (fix round 3)
  if (!frozen && getRecorder().status().state === 'off') return null;
  if (!open) {
    return (
      <button type="button" data-testid="help-own-replay" onClick={() => setOpen(true)} className="mt-3 text-sm font-medium underline underline-offset-4" style={{ color: C.soft }}>
        Want to see what happened?
      </button>
    );
  }
  return (
    <div data-testid="help-own-replay-open" className="mt-3 rounded-2xl border bg-white p-3" style={{ borderColor: C.border }}>
      {replay && replay.steps.length > 0 ? <Storyboard replay={replay} words max={5} bigArrow person /> : <p className="text-sm" style={{ color: C.soft }}>This device didn't keep the steps this time.</p>}
      <div className="mt-2 flex flex-wrap gap-3 text-sm">
        {onOpenFull && (
          <button type="button" data-testid="help-own-replay-full" onClick={onOpenFull} className="font-semibold underline underline-offset-4" style={{ color: C.accent }}>
            See the full replay
          </button>
        )}
        <button type="button" onClick={() => setOpen(false)} className="underline underline-offset-4" style={{ color: C.soft }}>
          Hide
        </button>
      </div>
    </div>
  );
}
