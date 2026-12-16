/**
 * Joy's broken-day kit, printed: the **office card** (who to call, what to try, the QR to the help
 * page), generated from Halley and printed in one tap from admin; and the **printable call sheet**
 * with the same fields as a case. Both are plain HTML documents (no app needed to print them).
 */
import { HELP_PAGE_PATH, phoneOf, type HelpContact, type HelpLiteConfig } from '@halley/shared';
import { renderSVG } from 'uqr';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A QR code as an SVG string (black on white). */
export function qrSvg(text: string): string {
  return renderSVG(text, { ecc: 'M', pixelSize: 6 });
}

/** The help page's address: Halley's own address plus `/help` (or this page's origin). */
export function helpPageUrl(cfg: Pick<HelpLiteConfig, 'publicUrl'>, origin = typeof location !== 'undefined' ? location.origin : ''): string {
  const base = (cfg.publicUrl || origin).replace(/\/$/, '');
  return `${base}${HELP_PAGE_PATH}`;
}

function contactLines(contacts: HelpContact[]): string {
  if (contacts.length === 0) return '<li>The person who looks after Halley at your church.</li>';
  return contacts
    .map((c) => {
      const phone = phoneOf(c);
      return `<li><strong>${esc(c.name)}</strong>${phone ? ` · ${esc(c.phone || phone)}` : ''}${c.how && !c.phone ? ` · ${esc(c.how)}` : ''}${c.hours ? ` <span class="soft">(${esc(c.hours)})</span>` : ''}</li>`;
    })
    .join('');
}

const PRINT_STYLE = `
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1F3A2E; }
  .soft { color: #4B6B5C; }
  .card { width: 148mm; min-height: 105mm; margin: 10mm auto; border: 2px solid #2F5D4A; border-radius: 6mm; padding: 8mm; display: flex; gap: 6mm; }
  .card h1 { font-size: 18pt; margin: 0 0 3mm; }
  .card ol { margin: 0; padding-left: 5mm; font-size: 11.5pt; line-height: 1.45; }
  .card ul { margin: 1mm 0 0; padding-left: 5mm; }
  .qr { width: 38mm; text-align: center; font-size: 8pt; }
  .stub { display: inline-flex; margin-top: 4mm; border: 1.5px solid #2F5D4A; border-radius: 3mm; overflow: hidden; font-size: 9pt; }
  .stub-label { background: #E3EEE7; color: #2F5D4A; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; font-size: 7pt; padding: 2mm 3mm; border-right: 1.5px dashed #9FB8AB; display: flex; align-items: center; }
  .stub-code { padding: 2mm 4mm; line-height: 1.35; }
  .stub-code strong { font-family: ui-monospace, Menlo, monospace; font-size: 12pt; letter-spacing: 0.06em; }
  .qr svg { width: 38mm; height: 38mm; }
  .sheet { padding: 10mm; }
  .sheet h1 { font-size: 16pt; margin: 0 0 2mm; }
  .entry { border: 1px solid #CFE0D5; border-radius: 3mm; padding: 4mm; margin: 4mm 0; page-break-inside: avoid; }
  .row { display: flex; gap: 4mm; margin: 2.5mm 0; font-size: 10.5pt; }
  .row b { width: 48mm; flex: none; }
  .line { flex: 1; border-bottom: 1px solid #9FB8AB; min-height: 6mm; }
  .boxes span { margin-right: 4mm; white-space: nowrap; }
  @media print { .noprint { display: none; } }
`;

/** The office card: who to call, what to try, the QR to the help page. */
/**
 * Decision 41: Help's ticket stub on the printed card, as people will see it on their phone, so the
 * code is easy to recognise and read out.
 */
const OFFICE_CARD_STUB = `<div class="stub" data-testid="office-card-stub" role="group" aria-label="Help's ticket with your code">
      <div class="stub-label">Halley<br>Help</div>
      <div class="stub-code"><span class="soft">Your code looks like</span><br><strong>HLP-7K2Q-M4XA</strong><br><span class="soft">Read it out when you call.</span></div>
    </div>`;

export function officeCardHtml(cfg: Pick<HelpLiteConfig, 'contacts' | 'publicUrl'>, origin?: string): string {
  const url = helpPageUrl(cfg, origin);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Halley office card</title><style>${PRINT_STYLE}</style></head><body>
<div class="card" data-testid="office-card">
  <div style="flex:1">
    <h1>Halley isn't working?</h1>
    <ol>
      <li>You didn't break anything. Wait a minute and try again.</li>
      <li>Open <strong>${esc(url)}</strong> on your phone (or scan the code) and tell us what happened. It works when the Halley app won't load on your phone.</li>
      <li>If that page doesn't load either, Halley's server is down: call or text a person.</li>
      <li>Need a person? Call or text:
        <ul>${contactLines(cfg.contacts)}</ul>
      </li>
    </ol>
    ${OFFICE_CARD_STUB}
  </div>
  <div class="qr">${qrSvg(url)}<div>${esc(url)}</div></div>
</div>
</body></html>`;
}

/** What a call sheet entry asks (the same fields as a case, on paper). */
export const CALL_SHEET_FIELDS = [
  'Who called',
  'How they reached you',
  'When it happened',
  'What they were trying to do',
  'What happened',
  'Their code (HLP-…), if they had one',
  'Their phone or computer',
  'What you told them',
] as const;

/** The printable call sheet: three entries a page, the contacts and the help page on top. */
export function callSheetHtml(cfg: Pick<HelpLiteConfig, 'contacts' | 'publicUrl'>, origin?: string): string {
  const entry = `<div class="entry">${CALL_SHEET_FIELDS.map((f) => `<div class="row"><b>${esc(f)}</b><span class="line"></span></div>`).join('')}</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Halley call sheet</title><style>${PRINT_STYLE}</style></head><body>
<div class="sheet" data-testid="call-sheet">
  <h1>Halley call sheet</h1>
  <p class="soft">For days when Halley is down. Type these into the office log (or Halley) when it's back. Help page: ${esc(helpPageUrl(cfg, origin))}</p>
  ${entry}${entry}${entry}
</div>
</body></html>`;
}

/** Prints a document in one tap, from a hidden frame (no new window). */
export function printHtml(html: string, doc: Document = document): void {
  const frame = doc.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  frame.srcdoc = html;
  frame.onload = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch (err) {
      console.warn('[halley] help: printing did not start', err);
    }
    setTimeout(() => frame.remove(), 60_000);
  };
  doc.body.appendChild(frame);
}
