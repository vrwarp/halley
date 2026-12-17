/**
 * The pieces the broken-day page at `/help` shows: the honest status line, the practice label, the
 * waiting tray, and the ways to tell someone (Email, Copy report, the contacts' emails,
 * and for admins and the developer a pre-filled GitHub issue).
 */
import { practiceLine, spokenCode, type HelpLiteConfig, type HelpPractice, type HelpVerdict } from '@halley/shared';
import { contactWord } from './config.js';
import { mailtoHref, reportText, whenLine, type ReportFacts } from './report.js';
import { expectedSendLine, lastIdentityInfo, trayItems, waitingLine } from '../tray.js';
import { C, S, copyText, h } from './dom.js';

/** "Practice: … The practice ends at 10:42. This is a rehearsal." (or plain words when only the Service Worker knew). */
export function practiceLabel(p: HelpPractice | string | null, testId = 'help-lite-practice'): HTMLElement | null {
  if (!p) return null;
  return h('p', { style: S.practice, 'data-testid': testId, role: 'note' }, `${typeof p === 'string' ? p : practiceLine(p)} This is a rehearsal.`);
}

/** "Simple mode: …" — what this layer can do, and who knows. */
export function statusLine(text: string): HTMLElement {
  return h('p', { style: S.status, 'data-testid': 'help-lite-status' }, text);
}

/** "Joy and the developer know once this is sent." / "The developer knows." */
export function whoKnowsLine(cfg: HelpLiteConfig, sent: boolean): string {
  const first = cfg.contacts[0]?.name;
  const who = first ? `${first} and ${cfg.developerName}` : cfg.developerName.charAt(0).toUpperCase() + cfg.developerName.slice(1);
  return sent ? `${who} know. Try again in a little while.` : `${who} will know as soon as this is sent.`;
}

/** "Sent. Joy and the developer have it." — once what was left really went. */
export function sentLine(cfg: HelpLiteConfig): string {
  const first = cfg.contacts[0]?.name;
  return first ? `Sent. ${first} and ${cfg.developerName} have it.` : `Sent. ${cfg.developerName.charAt(0).toUpperCase()}${cfg.developerName.slice(1)} has it.`;
}

/** The ways to tell someone, with the contacts (names and emails, in the admin's order) or neutral words if none are set. */
export function tellPanel(facts: ReportFacts, cfg: HelpLiteConfig, opts: { compact?: boolean } = {}): HTMLElement {
  const box = h('div', { 'data-testid': 'help-lite-tell' });
  const first = cfg.contacts[0] ?? null;
  const mail = first ? mailtoHref(first, facts) : null;
  const copied = h('span', { 'data-testid': 'help-lite-copied', style: `color:${C.accent};font-size:14px;` });
  const shown = h('pre', { 'data-testid': 'help-lite-copied-text', style: `display:none;white-space:pre-wrap;word-break:break-word;font-size:12px;border:1px solid ${C.border};border-radius:12px;padding:8px;margin:6px 0 0;background:#fff;max-height:160px;overflow:auto;` });
  const row = h('div', { style: S.grid2 });
  if (mail) row.append(h('a', { href: mail, style: S.button, 'data-testid': 'help-lite-email' }, `Email ${contactWord(first)}`));
  row.append(
    h(
      'button',
      {
        type: 'button',
        style: S.button,
        'data-testid': 'help-lite-copy',
        onclick: async () => {
          const text = reportText(facts);
          const ok = await copyText(text);
          copied.textContent = ok ? 'Copied. Paste it into an email.' : 'Copying did not work here. Read out your code instead.';
          // What was copied, so the person can see it holds their code (fix round 1)
          shown.textContent = text;
          shown.style.display = 'block';
        },
      },
      'Copy report',
    ),
  );
  box.append(row, copied, shown);
  // Who to contact: the admin's contacts (decision 8), or neutral words
  const people = h('div', { style: S.box, 'data-testid': 'help-lite-contacts' });
  if (cfg.contacts.length === 0) {
    people.append(h('p', { style: 'margin:0;' }, 'You can also tell the person who looks after Halley at your church.'));
  } else {
    people.append(h('p', { style: 'margin:0 0 4px;font-weight:600;' }, 'Who to contact'));
    for (const c of cfg.contacts) {
      people.append(h('p', { style: 'margin:2px 0;' }, h('strong', {}, c.name), c.how ? ` · ${c.how}` : '', c.email ? ` · ${c.email}` : ''));
    }
  }
  if (!opts.compact) box.append(people);
  return box;
}

/** The waiting tray: what is waiting, when it goes (honestly), and Email … now. */
export async function trayPanel(cfg: HelpLiteConfig, facts: ReportFacts | null, verdict: HelpVerdict | null = null, shownCode: string | null = null, whenShown = false): Promise<HTMLElement | null> {
  const all = await trayItems();
  // One line per report, not one per step that waits with it
  const items = all.filter((i, n) => all.findIndex((j) => j.code === i.code) === n);
  if (items.length === 0) return null;
  const box = h('div', { style: S.box, 'data-testid': 'help-lite-tray', 'data-waiting': String(items.length) });
  box.append(h('p', { style: 'margin:0;font-weight:600;' }, waitingLine(items.length)));
  for (const it of items.slice(0, 5)) {
    // The code the page already shows on its stub is not said again (fix round 5)
    // While the phone is still offline the card above already says so: only the time (fix round 9)
    const offlineNow = it.label === 'Your phone was offline' && typeof navigator !== 'undefined' && navigator.onLine === false;
    box.append(h('p', { style: `margin:4px 0 0;color:${C.soft};` }, [offlineNow ? null : (it.label ?? (it.kind === 'file' ? 'A report' : 'More for a report')), it.code === shownCode ? null : it.code, whenLine(it.at)].filter(Boolean).join(' · ')));
  }
  // Said once: not again when the page already says it under its button (fix round 6)
  if (!whenShown) box.append(h('p', { style: 'margin:6px 0 0;', 'data-testid': 'help-lite-tray-when' }, expectedSendLine(verdict)));
  const first = cfg.contacts[0];
  if (first && facts) {
    const mail = mailtoHref(first, facts);
    if (mail) box.append(h('a', { href: mail, style: S.button, 'data-testid': 'help-lite-email-now' }, `Email ${first.name} now`));
  }
  return box;
}

/**
 * Decision 79: the code as Help's ticket stub (decision 41), drawn in plain DOM with the same look as
 * the app's (Help's green, a dashed tear line, the code easy to read out).
 */
export function ticketStub(code: string, testId: string): HTMLElement {
  return h(
    'span',
    { role: 'group', 'aria-label': `Your reference code: ${spokenCode(code)}`, 'data-help-stub': 'small', style: `display:inline-flex;align-items:stretch;border:1px solid ${C.accent};border-radius:12px;overflow:hidden;background:#fff;vertical-align:middle;` },
    h('span', { style: `display:flex;flex-direction:column;justify-content:center;padding:2px 8px;background:#E3EEE7;color:${C.accent};font-size:9px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;line-height:1.2;border-right:2px dashed #CFE0D5;` }, 'Halley', h('br', {}), 'Help'),
    h('span', { style: `${S.code};padding:4px 10px;`, 'data-testid': testId }, code),
  );
}

export function codeLine(code: string): HTMLElement {
  return h('p', { style: S.soft }, 'Your code: ', ticketStub(code, 'help-lite-code'));
}
