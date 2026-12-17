/**
 * The lights on a card: one sentence first, the chain behind **Show me** (with real timings),
 * and the device lenses underneath.
 */
import { useState } from 'react';
import { CHAIN_LABELS, STATE_LABELS, deviceLines, failedNoun, type LightsReport } from '../lights/lights.js';

const DOT: Record<string, string> = {
  ok: '#3C8A5E',
  degraded: '#C08A2B',
  down: '#B5473A',
  no_answer: '#57534E',
  not_applicable: '#B8C4BD',
  unknown: '#B8C4BD',
};

export function LightsView({ lights, checking, onCheckAgain }: { lights: LightsReport | null; checking: boolean; onCheckAgain: () => void }) {
  const [show, setShow] = useState(false);
  if (!lights) {
    return (
      <p data-testid="help-lights-checking" className="text-base" style={{ color: '#4B6B5C' }}>
        Let me check…
      </p>
    );
  }
  return (
    <div data-testid="help-lights">
      <p data-testid="help-lights-sentence" className="text-base leading-relaxed">
        {lights.sentence}
      </p>
      <div className="mt-1.5 flex gap-4 text-sm">
        <button type="button" className="font-semibold underline underline-offset-4" onClick={() => setShow((v) => !v)}>
          {show ? 'Hide' : 'Show me'}
        </button>
        <button type="button" className="underline underline-offset-4" disabled={checking} onClick={onCheckAgain}>
          {checking ? 'Checking…' : 'Check again'}
        </button>
      </div>
      {show && (
        <div data-testid="help-lights-chain" className="mt-3 rounded-2xl border bg-white p-3" style={{ borderColor: '#CFE0D5' }}>
          <ol className="flex flex-col gap-1.5">
            {lights.failed && (
              <li data-lens="failed" data-state="down" className="flex flex-wrap items-center gap-2 text-sm">
                <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: DOT.down }} />
                <span className="font-medium">{failedNoun(lights.failed)}</span>
                <span style={{ color: '#4B6B5C' }}>
                  {lights.failed.status === 0 ? 'no answer came back' : "didn't go through"} at {clockOf(lights.failed.at)}
                </span>
              </li>
            )}
            {lights.lights.map((l) => (
              <li key={l.lens} data-lens={l.lens} data-state={l.state} className="flex items-center gap-2 text-sm">
                <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: DOT[l.state] }} />
                <span className="font-medium">{CHAIN_LABELS[l.lens]}</span>
                <span style={{ color: '#4B6B5C' }}>{STATE_LABELS[l.state]}</span>
                {l.ms !== null && l.state !== 'not_applicable' && <span className="ml-auto font-mono text-xs" style={{ color: '#4B6B5C' }}>{Math.round(l.ms)} ms</span>}
              </li>
            ))}
          </ol>
          <ul className="mt-3 border-t pt-2 text-sm" style={{ borderColor: '#E3EEE7', color: '#4B6B5C' }}>
            {deviceLines(lights.device).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function clockOf(t: number): string {
  return new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
