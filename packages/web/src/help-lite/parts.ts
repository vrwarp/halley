/**
 * The pieces every layer of the help bundle shows: the honest status line, the practice label, the
 * waiting tray, and the ways to tell someone (Text, Call, Copy report, the QR digest, the contacts,
 * and for admins and the developer a pre-filled GitHub issue).
 */
import { encodeHelpDigest, phoneOf, practiceLine, type HelpLiteConfig, type HelpPractice } from '@halley/shared';
import { contactWord } from '../help/broken/config.js';
import { qrSvg } from '../help/broken/office.js';
import { digestOf, githubIssueHref, reportText, smsHref, telHref, whenLine, type ReportFacts } from '../help/broken/report.js';
import { expectedSendLine, hasBackgroundSync, lastIdentityInfo, trayItems, waitingLine } from '../help/tray.js';
import { C, S, copyText, h } from './dom.js';

/** "Practice: … It turns itself off at 10:42. This is a rehearsal." (or plain words when only the Service Worker knew). */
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

/** The ways to tell someone, with the contacts (names, numbers, hours) or neutral words if none are set. */
export function tellPanel(facts: ReportFacts, cfg: HelpLiteConfig, opts: { compact?: boolean } = {}): HTMLElement {
  const box = h('div', { 'data-testid': 'help-lite-tell' });
  const first = cfg.contacts[0] ?? null;
  const sms = first ? smsHref(first, facts) : null;
  const tel = first ? telHref(first) : null;
  const copied = h('span', { 'data-testid': 'help-lite-copied', style: `color:${C.accent};font-size:14px;` });
  const shown = h('pre', { 'data-testid': 'help-lite-copied-text', style: `display:none;white-space:pre-wrap;word-break:break-word;font-size:12px;border:1px solid ${C.border};border-radius:12px;padding:8px;margin:6px 0 0;background:#fff;max-height:160px;overflow:auto;` });
  const row = h('div', { style: S.grid2 });
  if (sms) row.append(h('a', { href: sms, style: S.button, 'data-testid': 'help-lite-text' }, `Text ${contactWord(first)}`));
  if (tel) row.append(h('a', { href: tel, style: S.button, 'data-testid': 'help-lite-call' }, `Call ${contactWord(first)}`));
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
          copied.textContent = ok ? 'Copied. Paste it into a text or an email.' : 'Copying did not work here. Read out your code instead.';
          // What was copied, so the person can see it holds their code (fix round 1)
          shown.textContent = text;
          shown.style.display = 'block';
        },
      },
      'Copy report',
    ),
  );
  const qr = h('div', { 'data-testid': 'help-lite-qr-box', style: 'display:none;margin-top:10px;text-align:center;' });
  row.append(
    h(
      'button',
      {
        type: 'button',
        style: S.button,
        'data-testid': 'help-lite-qr',
        onclick: () => {
          if (!qr.firstChild) {
            const holder = h('div', { style: 'width:200px;height:200px;margin:0 auto;background:#fff;padding:8px;border-radius:12px;' });
            holder.innerHTML = qrSvg(encodeHelpDigest(digestOf(facts)));
            qr.append(holder, h('p', { style: S.soft }, "Show this to someone who can help. It holds your code and what Help found; nothing personal."));
          }
          qr.style.display = qr.style.display === 'none' ? 'block' : 'none';
        },
      },
      'Show QR code',
    ),
  );
  box.append(row, copied, shown, qr);
  // Who to contact: the admin's contacts (decision 8), or neutral words
  const people = h('div', { style: S.box, 'data-testid': 'help-lite-contacts' });
  if (cfg.contacts.length === 0) {
    people.append(h('p', { style: 'margin:0;' }, 'You can also tell the person who looks after Halley at your church.'));
  } else {
    people.append(h('p', { style: 'margin:0 0 4px;font-weight:600;' }, 'Who to contact'));
    for (const c of cfg.contacts) {
      const phone = phoneOf(c);
      people.append(
        h(
          'p',
          { style: 'margin:2px 0;' },
          h('strong', {}, c.name),
          c.how ? ` · ${c.how}` : phone ? ` · ${c.phone || phone}` : '',
          c.hours ? h('span', { style: `color:${C.soft};` }, ` (${c.hours})`) : null,
        ),
      );
    }
  }
  if (!opts.compact) box.append(people);
  // Admins and the developer: a pre-filled GitHub issue carrying only the digest
  const me = lastIdentityInfo();
  if (me?.role === 'admin' && cfg.repo) {
    const href = githubIssueHref(cfg.repo, facts);
    if (href) box.append(h('a', { href, target: '_blank', rel: 'noopener', style: `${S.quiet};display:inline-block;`, 'data-testid': 'help-lite-github' }, 'Open a GitHub issue with the digest (admins)'));
  }
  return box;
}

/** The waiting tray: what is waiting, when it goes (honestly), and Text … now on phones without Background Sync. */
export async function trayPanel(cfg: HelpLiteConfig, facts: ReportFacts | null): Promise<HTMLElement | null> {
  const all = await trayItems();
  // One line per report, not one per step that waits with it
  const items = all.filter((i, n) => all.findIndex((j) => j.code === i.code) === n);
  if (items.length === 0) return null;
  const bg = hasBackgroundSync();
  const box = h('div', { style: S.box, 'data-testid': 'help-lite-tray', 'data-waiting': String(items.length) });
  box.append(h('p', { style: 'margin:0;font-weight:600;' }, waitingLine(items.length)));
  for (const it of items.slice(0, 5)) {
    box.append(h('p', { style: `margin:4px 0 0;color:${C.soft};` }, `${it.label ?? (it.kind === 'file' ? 'A report' : 'More for a report')} · ${it.code} · ${whenLine(it.at)}`));
  }
  box.append(h('p', { style: 'margin:6px 0 0;', 'data-testid': 'help-lite-tray-when' }, expectedSendLine({ background: bg, jitterMs: cfg.jitterMs })));
  const first = cfg.contacts[0];
  if (!bg && first && facts) {
    const sms = smsHref(first, facts);
    if (sms) box.append(h('a', { href: sms, style: S.button, 'data-testid': 'help-lite-text-now' }, `Text ${first.name} now`));
  }
  return box;
}

export function codeLine(code: string): HTMLElement {
  return h('p', { style: S.soft }, 'Your code: ', h('span', { style: S.code, 'data-testid': 'help-lite-code' }, code));
}
