/**
 * Joy's office log: on her computer, working with Halley away. Each call or message she takes is
 * written down with the same fields as a case (who, how they reached her, when, what they were
 * trying to do, what happened, their code), kept on this computer in the waiting tray, and sent as a
 * case for that person when Halley is back (signed in as staff). Next to it: the printable call
 * sheet, with the same fields on paper.
 */
import { HELP_SITUATIONS, type HelpLiteConfig, type HelpSituationId } from '@halley/shared';
import { normalizeReferenceCode } from '@halley/shared';
import { callSheetHtml, printHtml } from '../help/broken/office.js';
import { getRecorder } from '../help/instance.js';
import { addToTray, expectedSendLine, flushTray, onTrayChange, trayItems } from '../help/tray.js';
import { C, S, clear, h } from './dom.js';

const HOW = ['Phone call', 'Text message', 'Email', 'In person'] as const;
const WHAT: Array<[HelpSituationId, string]> = [
  ['server_unreachable', "Halley wouldn't open"],
  ['cannot_sign_in', "Couldn't sign in"],
  ['publish_failed', "Publishing didn't finish"],
  ['preview_not_loading', "The preview didn't load"],
  ['upload_failed', "A picture didn't upload"],
  ['assistant_not_answering', "The assistant didn't answer"],
  ['general', 'Something else'],
];

function field(label: string, input: HTMLElement): HTMLElement {
  return h('label', { style: 'display:block;margin-top:10px;font-size:14px;font-weight:600;' }, label, h('div', { style: 'margin-top:4px;font-weight:400;' }, input));
}

function localDateTime(ms: number): string {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

export async function officeLog(root: HTMLElement, cfg: HelpLiteConfig): Promise<void> {
  let saved: string | null = null;
  const render = async (note?: string) => {
    if (note) saved = note;
    const sheet = h('section', { 'aria-label': 'Office log', 'data-testid': 'help-lite-office-log', style: S.sheet + 'border-radius:24px;margin-top:16px;' });
    sheet.append(h('p', { style: S.brand }, 'Halley Help · Office log'));
    sheet.append(h('p', { style: S.status }, 'Write down each call or message here. It stays on this computer and goes into Halley as a case for that person when Halley is back.'));
    const who = h('input', { style: S.input, name: 'who', 'data-testid': 'office-log-who', maxlength: 120, required: true });
    const how = h('select', { style: S.input, name: 'how', 'data-testid': 'office-log-how' }, ...HOW.map((x) => h('option', { value: x }, x)));
    const when = h('input', { style: S.input, type: 'datetime-local', name: 'when', value: localDateTime(Date.now()), 'data-testid': 'office-log-when' });
    const doing = h('input', { style: S.input, name: 'doing', maxlength: 200, 'data-testid': 'office-log-doing', placeholder: 'For example: posting the announcement' });
    const what = h('select', { style: S.input, name: 'what', 'data-testid': 'office-log-what' }, ...WHAT.map(([id, l]) => h('option', { value: id }, l)));
    const code = h('input', { style: S.input, name: 'code', maxlength: 20, 'data-testid': 'office-log-code', placeholder: 'HLP-…' });
    const notes = h('textarea', { style: `${S.input};min-height:72px;`, name: 'notes', maxlength: 3000, 'data-testid': 'office-log-notes' });
    const form = h(
      'form',
      {
        'data-testid': 'office-log-form',
        onsubmit: (e: Event) => {
          e.preventDefault();
          void save();
        },
      },
      field('Who', who),
      field('How they reached you', how),
      field('When it happened', when),
      field('What they were trying to do', doing),
      field('What happened', what),
      field('Their code, if they had one', code),
      field('Notes', notes),
      h('button', { type: 'submit', style: S.big, 'data-testid': 'office-log-save' }, 'Save to the log'),
    );
    const save = async () => {
      const name = who.value.trim();
      if (!name) {
        who.focus();
        return;
      }
      const situation = (WHAT.find(([id]) => id === what.value)?.[0] ?? 'general') as HelpSituationId;
      const at = Number.isFinite(Date.parse(when.value)) ? Date.parse(when.value) : Date.now();
      const given = normalizeReferenceCode(code.value);
      const caseCode = given ?? getRecorder().newReferenceCode();
      await addToTray({
        kind: 'file',
        code: caseCode,
        at,
        label: `Office log: ${name}`,
        body: {
          code: caseCode,
          moment: HELP_SITUATIONS[situation].moment,
          source: 'office_log',
          situation,
          evidence: {},
          answers: [],
          onBehalfOf: name,
          words: [`How they reached the office: ${how.value}`, doing.value.trim() ? `What they were trying to do: ${doing.value.trim()}` : '', notes.value.trim()].filter(Boolean).join('\n').slice(0, 5000),
          sentByPerson: true,
          queued: { trayId: 'pending', at, sentAt: at, clockOffsetMs: 0 },
        },
      });
      await render('Saved to the log.');
      void flushTray().catch((err) => console.warn('[halley] help: the office log waits for Halley', err));
    };
    sheet.append(form);
    if (saved) sheet.append(h('p', { style: `color:${C.accent};font-weight:600;margin:8px 0 0;`, 'data-testid': 'office-log-saved' }, saved));
    const items = (await trayItems()).filter((i) => i.body && (i.body as { source?: string }).source === 'office_log');
    const list = h('div', { style: S.box, 'data-testid': 'office-log-list', 'data-waiting': String(items.length) });
    list.append(h('p', { style: 'margin:0;font-weight:600;' }, items.length === 0 ? 'Nothing waiting: everything in the log has gone into Halley.' : `${items.length} waiting to go into Halley`));
    for (const it of items) list.append(h('p', { style: `margin:4px 0 0;color:${C.soft};` }, `${it.label ?? 'Office log'} · ${new Date(it.at).toLocaleString('en-GB', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}${it.lastError === 'signin' ? ' · sign in to Halley to send it' : ''}`));
    if (items.length > 0) list.append(h('p', { style: 'margin:6px 0 0;' }, expectedSendLine()));
    sheet.append(list);
    sheet.append(h('button', { type: 'button', style: S.button, 'data-testid': 'office-log-print', onclick: () => printHtml(callSheetHtml(cfg)) }, 'Print a call sheet'));
    sheet.append(h('a', { href: '/offline.html', style: `${S.quiet};display:inline-block;`, onclick: () => setTimeout(() => location.reload(), 0) }, 'Back to the help page'));
    clear(root);
    root.append(sheet);
  };
  onTrayChange(() => void render());
  window.addEventListener('online', () => void flushTray().catch((err) => console.warn('[halley] help: the office log waits for Halley', err)));
  await render();
  void flushTray().catch((err) => console.warn('[halley] help: the office log waits for Halley', err));
}
