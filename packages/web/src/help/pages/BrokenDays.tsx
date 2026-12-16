/**
 * Broken days, for admins and Joy (slice 5):
 *
 * - **The practice switch** (admins; decision 11): break Halley on purpose for a few minutes to
 *   rehearse Help in each broken state. Never on by default, labelled on every screen while on, off
 *   by itself.
 * - **The office card** (admins): who to call, what to try and the QR to the help page, printed in one
 *   tap, and offered again when the contacts change.
 * - **Joy's broken-day kit** (on her board): the office log (works with Halley away), the printable
 *   call sheet, what to do with a Copy report or QR digest someone sends her, and the one outage
 *   message drafted for her.
 */
import { HELP_PRACTICE_LABELS, HELP_PRACTICE_MINUTES, HELP_PRACTICE_DEFAULT_MINUTES, HELP_PRACTICE_SWITCH_STATES, HELP_REAL_STOP_DEFAULT_MINUTES, HELP_REAL_STOP_MINUTES, clockTime, type HelpRealStopStatus, outageSpan, type HelpOfficeCard, type HelpOutage, type HelpPractice, type HelpPracticeState } from '@halley/shared';
import { useEffect, useState } from 'react';
import { helpApi, plainHelpError } from '../api.js';
import { cachedConfig, refreshConfig } from '../broken/config.js';
import { callSheetHtml, officeCardHtml, printHtml } from '../broken/office.js';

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
    <div className="mt-5 rounded-2xl border p-4" style={{ borderColor: C.border }} data-testid="help-practice-switch">
      <p className="text-sm font-semibold text-stone-900">Practice: break it on purpose</p>
      <p className="mt-1 text-xs leading-relaxed text-stone-600">
        Rehearse Help on a broken day. Pick what breaks and for how long; every screen says it is practice, and it turns itself off. Halley's health checks keep
        working, so nothing restarts.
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
  const [stopping, setStopping] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    helpApi
      .realStop()
      .then(setStatus)
      .catch((err) => setNotice(plainHelpError(err)));
  }, []);
  const stop = async () => {
    try {
      const r = await helpApi.realStopNow(minutes);
      setStopping(r.until);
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
        For a real rehearsal: Halley's server stops, so nothing answers, as on a real broken day. It starts again by itself after the minutes you choose. Phones keep what people
        leave with Halley and send it when it is back; nothing is lost.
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
          Halley is stopping now. It will be back by about {clockTime(stopping)}.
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

/** Admins: the office card, printed in one tap, and offered again when the contacts change. */
export function OfficeCard({ refreshKey }: { refreshKey: number }) {
  const [card, setCard] = useState<HelpOfficeCard | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    helpApi
      .officeCard()
      .then(setCard)
      .catch((err) => setNotice(plainHelpError(err)));
  }, [refreshKey]);
  const print = async () => {
    try {
      const cfg = await refreshConfig();
      printHtml(officeCardHtml(cfg));
      setCard(await helpApi.officeCardPrinted());
    } catch (err) {
      setNotice(plainHelpError(err));
    }
  };
  return (
    <div className="mt-5 rounded-2xl border p-4" style={{ borderColor: C.border }} data-testid="help-office-card">
      <p className="text-sm font-semibold text-stone-900">The office card</p>
      <p className="mt-1 text-xs leading-relaxed text-stone-600">
        A card for the office wall: who to call, what to try, and a QR code to the help page ({card?.helpPageUrl ?? '/help'}), which works when the Halley app won't load on a phone (if Halley's server itself is down, the card's numbers are the way).
      </p>
      {card?.stale && (
        <p data-testid="help-office-card-stale" className="mt-2 text-sm font-semibold" style={{ color: '#6B4A10' }}>
          {card.printed ? 'The contacts changed since the card was printed. Print it again.' : 'Not printed yet.'}
        </p>
      )}
      <button type="button" onClick={() => void print()} data-testid="help-office-card-print" className="mt-2 min-h-[38px] rounded-xl border border-stone-300 px-4 text-sm font-semibold text-stone-800">
        Print the office card
      </button>
      {notice && <p className="mt-2 text-xs text-stone-600">{notice}</p>}
    </div>
  );
}

/** Joy's board: the broken-day kit and outages (with the one message drafted for her). */
export function BrokenDayKit() {
  const [outages, setOutages] = useState<HelpOutage[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    helpApi
      .outages()
      .then(setOutages)
      .catch((err) => console.warn('[halley] help: outages could not be read', err));
  }, []);
  const copy = async (o: HelpOutage) => {
    try {
      await navigator.clipboard.writeText(o.message);
      setCopied(o.id);
    } catch (err) {
      console.warn('[halley] help: the message could not be copied', err);
    }
  };
  return (
    <section data-testid="help-broken-kit" className="rounded-2xl border bg-white p-5 text-sm" style={{ borderColor: C.border, color: C.ink }}>
      <h2 className="text-sm font-semibold">For days when Halley is down</h2>
      <div className="mt-2 flex flex-wrap gap-2">
        <a href="/help#office-log" data-testid="help-office-log-link" className="inline-flex min-h-10 items-center rounded-2xl border px-3 font-semibold" style={{ borderColor: C.border, color: C.accent }}>
          Open the office log
        </a>
        <button type="button" onClick={() => printHtml(callSheetHtml(cachedConfig()))} data-testid="help-call-sheet-print" className="min-h-10 rounded-2xl border px-3 font-semibold" style={{ borderColor: C.border, color: C.accent }}>
          Print a call sheet
        </button>
      </div>
      <p className="mt-2" style={{ color: C.soft }}>
        The office log works on this computer even when Halley is down. What you write there goes into Halley as a case for that person when it's back.
      </p>
      <p className="mt-3 font-semibold">Someone sent you a report?</p>
      <p data-testid="help-digest-note" className="mt-1" style={{ color: C.soft }}>
        A Copy report (it starts "Halley help report HLP-…" and ends with a line starting HLPD1) holds their code and what Help found, nothing personal.
        Forward the email to Halley's email address, or type the code into "Someone rang or emailed you?" on the Help board: it joins their case, and the full case arrives by itself when their phone is back
        online. If Halley is down, write it in the office log.
      </p>
      {outages.length > 0 && (
        <div className="mt-4" data-testid="help-outages">
          <p className="font-semibold">Outages people reported</p>
          {outages.slice(0, 3).map((o) => (
            <div key={o.id} className="mt-2 rounded-2xl border p-3" style={{ borderColor: C.border }} data-testid="help-outage">
              {o.practice && (
                <p data-testid="help-outage-practice" className="mb-1 font-semibold" style={{ color: '#6B4A10' }}>
                  Practice: a rehearsal. Nothing was really down.
                </p>
              )}
              <p>
                {o.to ? `Down ${outageSpan(o.from, o.to)}` : `Down since ${clockTime(o.from)}`} · {o.cases} {o.cases === 1 ? 'report' : 'reports'} from {o.people} {o.people === 1 ? 'person' : 'people'}
              </p>
              <p className="mt-1" style={{ color: C.soft }}>
                {/* Fix round 4: a rehearsal's cases left with it (decision 46): nobody needs telling */}
                {o.practice ? 'Practice cases were cleared; nobody needs telling.' : o.toldAt ? 'Everyone who reported it was told in Halley. The same words, for the ones you speak to:' : 'Drafted for you, for when it settles:'}
              </p>
              {!o.practice && o.who.length > 0 && (
                <p data-testid="help-outage-who" className="mt-1">
                  It goes to: {o.who.join(', ')}
                </p>
              )}
              {!o.practice && (
                <>
                  <p data-testid="help-outage-message" className="mt-1 rounded-xl bg-[#F3F8F5] px-3 py-2">
                    {o.message}
                  </p>
                  <button type="button" onClick={() => void copy(o)} className="mt-1 text-xs font-semibold underline" style={{ color: C.accent }}>
                    {copied === o.id ? 'Copied' : 'Copy the message'}
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
