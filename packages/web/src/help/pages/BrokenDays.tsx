/**
 * The practice switch (admins; decision 11): break Halley on purpose for a few minutes to rehearse
 * Help in each broken state. Never on by default, labelled on every screen while on, off by itself.
 */
import { HELP_PRACTICE_LABELS, HELP_PRACTICE_MINUTES, HELP_PRACTICE_DEFAULT_MINUTES, HELP_PRACTICE_SWITCH_STATES, HELP_REAL_STOP_DEFAULT_MINUTES, HELP_REAL_STOP_MINUTES, clockTime, practiceLine, type HelpRealStopStatus, type HelpPractice, type HelpPracticeState } from '@halley/shared';
import { useEffect, useState } from 'react';
import { helpApi, plainHelpError } from '../api.js';

const C = { border: '#CFE0D5', ink: '#1F3A2E', soft: '#4B6B5C', accent: '#2F5D4A' };

/** Admins: the practice switch. */
export function PracticeSwitch() {
  const [practice, setPractice] = useState<HelpPractice | null>(null);
  const [state, setState] = useState<HelpPracticeState>('server_502');
  const [minutes, setMinutes] = useState<number>(HELP_PRACTICE_DEFAULT_MINUTES);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    helpApi
      .practice()
      .then(setPractice)
      .catch((err) => setNotice(plainHelpError(err)));
  }, []);
  const on = async () => {
    try {
      setPractice(await helpApi.practiceOn(state, minutes));
      setNotice('Practice is on. Every screen says so until it is off.');
    } catch (err) {
      setNotice(plainHelpError(err));
    }
  };
  const off = async () => {
    try {
      await helpApi.practiceOff();
      setPractice(null);
      setNotice('Practice is off. Halley is back to normal.');
    } catch (err) {
      setNotice(plainHelpError(err));
    }
  };
  return (
    <div className="mt-5 border-t border-stone-200 pt-4" data-testid="help-practice-switch">
      <p className="text-sm font-semibold text-stone-900">Outage drill</p>
      <p className="mt-1 text-xs leading-relaxed text-stone-600">
        Test how Help behaves during an outage. Pick what fails and for how long; every screen marks it as a test, and it turns itself off automatically. Halley&apos;s health checks keep working, so nothing restarts.
      </p>
      {practice ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p data-testid="help-practice-on" className="text-sm font-semibold" style={{ color: '#6B4A10' }}>
            On: {practice.label}. Off by itself at {clockTime(practice.until)}.
          </p>
          <button type="button" onClick={() => void off()} data-testid="help-practice-turn-off" className="min-h-[38px] rounded-xl bg-stone-900 px-4 text-sm font-semibold text-white">
            Turn practice off
          </button>
        </div>
      ) : (
        <div className="mt-3 grid gap-2 sm:grid-cols-[2fr_1fr_auto]">
          <select aria-label="What breaks" value={state} onChange={(e) => setState(e.target.value as HelpPracticeState)} data-testid="help-practice-state" className="min-h-10 rounded-xl border border-stone-300 px-3 text-sm">
            {HELP_PRACTICE_SWITCH_STATES.map((s) => (
              <option key={s} value={s}>
                {HELP_PRACTICE_LABELS[s]}
              </option>
            ))}
          </select>
          <select aria-label="For how long" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className="min-h-10 rounded-xl border border-stone-300 px-3 text-sm">
            {HELP_PRACTICE_MINUTES.map((m) => (
              <option key={m} value={m}>
                for {m} minutes
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void on()} data-testid="help-practice-turn-on" className="min-h-10 rounded-xl border border-stone-300 px-4 text-sm font-semibold text-stone-800">
            Start practice
          </button>
        </div>
      )}
      {notice && <p className="mt-2 text-xs text-stone-600">{notice}</p>}
      <RealStop />
    </div>
  );
}

/**
 * Admins (decision 29): the real stop. Halley's server really stops, then starts again by itself after
 * the chosen minutes. One confirm card first: nobody can use Halley meanwhile.
 */
export function RealStop() {
  const [status, setStatus] = useState<HelpRealStopStatus | null>(null);
  const [minutes, setMinutes] = useState<number>(HELP_REAL_STOP_DEFAULT_MINUTES);
  const [confirming, setConfirming] = useState(false);
  const [stopping, setStopping] = useState<{ since: string; until: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The phones' rule: once the announced moment has passed, it has stopped (fix round 6)
  const [, tick] = useState(0);
  useEffect(() => {
    if (!stopping) return;
    const t = setInterval(() => tick((n) => n + 1), 2_000);
    return () => clearInterval(t);
  }, [stopping]);
  useEffect(() => {
    helpApi
      .realStop()
      .then(setStatus)
      .catch((err) => setNotice(plainHelpError(err)));
  }, []);
  const stop = async () => {
    try {
      const r = await helpApi.realStopNow(minutes);
      setStopping({ since: new Date().toISOString(), until: r.until });
      setConfirming(false);
    } catch (err) {
      setNotice(plainHelpError(err));
    }
  };
  if (!status) return notice ? <p className="mt-2 text-xs text-stone-600">{notice}</p> : null;
  return (
    <div className="mt-4 border-t pt-3" style={{ borderColor: C.border }} data-testid="help-real-stop">
      <p className="text-sm font-semibold text-stone-900">Really stop Halley</p>
      <p className="mt-1 text-xs leading-relaxed text-stone-600">
        For a real rehearsal: Halley's server stops, so nothing answers, as on a real broken day. It starts again by itself after the minutes you choose. What people leave with
        Halley waits on their phone and goes when Halley is back while that page is open, or next time they open Halley.
      </p>
      {status.last && (
        <p className="mt-1 text-xs text-stone-600" data-testid="help-real-stop-last">
          Last real stop: {clockTime(status.last.since)} to {clockTime(status.last.backAt ?? status.last.until)}.
        </p>
      )}
      {!status.available ? (
        <p className="mt-2 text-xs text-stone-600" data-testid="help-real-stop-unavailable">
          {status.why}
        </p>
      ) : stopping ? (
        <p className="mt-2 text-sm font-semibold" style={{ color: '#6B4A10' }} data-testid="help-real-stop-stopping">
          {practiceLine({ state: 'real_stop', since: stopping.since, until: stopping.until } as HelpPractice).replace(/^Practice: /, '')}
        </p>
      ) : confirming ? (
        <div className="mt-2 rounded-xl p-3" style={{ background: '#FDF6E3' }} data-testid="help-real-stop-confirm">
          <p className="text-sm font-semibold text-stone-900">Stop Halley for {minutes} minutes?</p>
          <p className="mt-1 text-xs text-stone-700">Nobody can use Halley until it is back, you included. Work already saved is safe.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={() => void stop()} data-testid="help-real-stop-go" className="min-h-10 rounded-xl bg-stone-900 px-4 text-sm font-semibold text-white">
              Stop Halley now
            </button>
            <button type="button" onClick={() => setConfirming(false)} className="min-h-10 rounded-xl border border-stone-300 px-4 text-sm font-semibold text-stone-800">
              Not now
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <select aria-label="For how long Halley stops" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className="min-h-10 rounded-xl border border-stone-300 px-3 text-sm">
            {HELP_REAL_STOP_MINUTES.map((m) => (
              <option key={m} value={m}>
                for {m} minutes
              </option>
            ))}
          </select>
          <button type="button" onClick={() => setConfirming(true)} data-testid="help-real-stop-start" className="min-h-10 rounded-xl border border-stone-300 px-4 text-sm font-semibold text-stone-800">
            Really stop Halley…
          </button>
        </div>
      )}
      {notice && <p className="mt-2 text-xs text-stone-600">{notice}</p>}
    </div>
  );
}
