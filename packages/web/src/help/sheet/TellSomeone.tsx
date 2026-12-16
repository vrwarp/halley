/**
 * In the full Help sheet, when something waits on this device (Halley's server didn't answer): what is
 * waiting and when it goes (honestly: "I'll send this next time you open Halley" where the phone has
 * no Background Sync), with **Text …** now, **Call …** and **Copy report**. The same pieces the help
 * bundle shows on the layer-2 page.
 */
import type { HelpVerdict } from '@halley/shared';
import { useEffect, useState } from 'react';
import { cachedConfig, contactWord } from '../broken/config.js';
import { deviceKind, reportText, smsHref, telHref, whenLine } from '../broken/report.js';
import { expectedSendLine, hasBackgroundSync, onTrayChange, trayItems, waitingLine, type TrayItem } from '../tray.js';

const C = { border: '#CFE0D5', ink: '#1F3A2E', soft: '#4B6B5C', accent: '#2F5D4A' };

export function useTray(): TrayItem[] {
  const [items, setItems] = useState<TrayItem[]>([]);
  useEffect(() => {
    let live = true;
    const load = () => void trayItems().then((i) => live && setItems(i));
    load();
    const off = onTrayChange(load);
    return () => {
      live = false;
      off();
    };
  }, []);
  return items;
}

export function TellSomeone({ code, at, verdict, situation, doing }: { code: string; at: number; verdict: HelpVerdict; situation: string; doing: string | null }) {
  const items = useTray();
  const cfg = cachedConfig();
  const [copied, setCopied] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  // One line per report, not one per step that waits with it (fix round 1: "3 waiting" for one report)
  const reports = items.filter((i, n) => items.findIndex((j) => j.code === i.code) === n);
  const first = cfg.contacts[0] ?? null;
  const facts = { code, at, verdict, situation, doing, route: null, device: deviceKind() };
  const sms = first ? smsHref(first, facts) : null;
  const tel = first ? telHref(first) : null;
  const bg = hasBackgroundSync();
  const button = 'flex min-h-12 items-center justify-center rounded-2xl border bg-white px-3 text-base font-medium';
  return (
    <div data-testid="help-tell-someone" className="mt-4 rounded-2xl border bg-white/70 p-3 text-sm" style={{ borderColor: C.border, color: C.ink }}>
      {reports.length > 0 && (
        <div data-testid="help-waiting-tray" data-waiting={reports.length}>
          <p className="font-semibold">{waitingLine(reports.length)}</p>
          {reports.slice(0, 4).map((i) => (
            <p key={i.id} className="mt-0.5" style={{ color: C.soft }}>
              {i.label ?? 'A report'} · {i.code} · {whenLine(i.at)}
            </p>
          ))}
          <p className="mt-1" data-testid="help-waiting-when">
            {expectedSendLine({ background: bg, jitterMs: cfg.jitterMs })}
          </p>
        </div>
      )}
      <p className="mt-2 font-semibold">Tell someone now</p>
      <div className="mt-1 grid grid-cols-2 gap-2">
        {sms && (
          <a href={sms} data-testid="help-text-contact" className={button} style={{ borderColor: C.border }}>
            {bg ? `Text ${contactWord(first)}` : `Text ${contactWord(first)} now`}
          </a>
        )}
        {tel && (
          <a href={tel} data-testid="help-call-contact" className={button} style={{ borderColor: C.border }}>
            Call {contactWord(first)}
          </a>
        )}
        <button
          type="button"
          data-testid="help-copy-report"
          className={button}
          style={{ borderColor: C.border }}
          onClick={async () => {
            const text = reportText(facts);
            // Show what was copied, so the person can see it holds their code (fix round 1)
            setCopiedText(text);
            try {
              await navigator.clipboard.writeText(text);
              setCopied('Copied. Paste it into a text or an email.');
            } catch (err) {
              console.warn('[halley] help: the report could not be copied', err);
              setCopied('Copying did not work here. Read out your code instead.');
            }
          }}
        >
          Copy report
        </button>
      </div>
      {copied && (
        <p className="mt-1" style={{ color: C.accent }}>
          {copied}
        </p>
      )}
      {copiedText && (
        <pre data-testid="help-copied-text" className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border bg-white p-2 text-xs" style={{ borderColor: C.border }}>
          {copiedText}
        </pre>
      )}
      {cfg.contacts.length === 0 ? (
        <p className="mt-2" style={{ color: C.soft }}>
          You can also tell the person who looks after Halley at your church.
        </p>
      ) : (
        <p className="mt-2" style={{ color: C.soft }} data-testid="help-contacts-line">
          {cfg.contacts.map((c) => `${c.name}${c.phone ? ` · ${c.phone}` : c.how ? ` · ${c.how}` : ''}${c.hours ? ` (${c.hours})` : ''}`).join('; ')}
        </p>
      )}
    </div>
  );
}
