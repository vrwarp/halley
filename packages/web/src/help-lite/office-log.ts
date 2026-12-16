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
import { addToTray, expectedSendLine, flushTray, onTrayChange, trayItems, trayStore } from '../help/tray.js';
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

/** Times read the way this browser writes them (fix round 1: never US order on a UK computer). */
function localClock(ms: number): string {
  return new Date(ms).toLocaleString(typeof navigator !== 'undefined' ? navigator.language : undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** When it happened, as choices (guided, and in this browser's own way of writing times). */
const WHEN_CHOICES: Array<[string, number]> = [
  ['Just now', 0],
  ['About 15 minutes ago', 15],
  ['About 30 minutes ago', 30],
  ['About an hour ago', 60],
  ['About 2 hours ago', 120],
  ['About 4 hours ago', 240],
  ['Yesterday', 24 * 60],
];

export async function officeLog(root: HTMLElement, cfg: HelpLiteConfig): Promise<void> {
  let saved: string | null = null;
  /** An entry taken back out of the waiting list to fix a typo before it goes. */
  let editing: { who: string; notes: string; doing: string; how: string; what: string; code: string } | null = null;
  const render = async (note?: string) => {
    if (note) saved = note;
    const sheet = h('section', { 'aria-label': 'Office log', 'data-testid': 'help-lite-office-log', style: S.sheet + 'border-radius:24px;margin-top:16px;' });
    const e = editing;
    editing = null;
    sheet.append(h('p', { style: S.brand }, 'Halley Help · Office log'));
    sheet.append(h('p', { style: S.status }, 'Write down each call or message here. It stays on this computer and goes into Halley as a case for that person when Halley is back.'));
    const who = h('input', { style: S.input, name: 'who', 'data-testid': 'office-log-who', maxlength: 120, required: true });
    const how = h('select', { style: S.input, name: 'how', 'data-testid': 'office-log-how' }, ...HOW.map((x) => h('option', { value: x }, x)));
    const now = Date.now();
    const when = h('select', { style: S.input, name: 'when', 'data-testid': 'office-log-when' }, ...WHEN_CHOICES.map(([label, min]) => h('option', { value: String(min) }, `${label} (${localClock(now - min * 60_000)})`)));
    const doing = h('input', { style: S.input, name: 'doing', maxlength: 200, 'data-testid': 'office-log-doing', placeholder: 'For example: posting the announcement' });
    const what = h('select', { style: S.input, name: 'what', 'data-testid': 'office-log-what' }, ...WHAT.map(([id, l]) => h('option', { value: id }, l)));
    const code = h('input', { style: S.input, name: 'code', maxlength: 20, 'data-testid': 'office-log-code', placeholder: 'HLP-…' });
    const notes = h('textarea', { style: `${S.input};min-height:72px;`, name: 'notes', maxlength: 3000, 'data-testid': 'office-log-notes' });
    if (e) {
      (who as HTMLInputElement).value = e.who;
      (notes as HTMLTextAreaElement).value = e.notes;
      (doing as HTMLInputElement).value = e.doing;
      (how as HTMLSelectElement).value = e.how;
      (what as HTMLSelectElement).value = e.what;
      (code as HTMLInputElement).value = e.code;
    }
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
      const at = Date.now() - (Number(when.value) || 0) * 60_000;
      const given = normalizeReferenceCode(code.value);
      const caseCode = given ?? getRecorder().newReferenceCode();
      await addToTray({
        kind: 'file',
        code: caseCode,
        at,
        label: `Office log: ${name}`,
        // Kept with the waiting item (never sent): what Joy wrote, to read back and change before it goes
        officeLog: { who: name, how: how.value, doing: doing.value.trim(), what: situation, notes: notes.value.trim(), code: given ?? '' },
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
    for (const it of items) {
      // What was written, readable before it goes, with "Change it" to fix a typo (fix round 1)
      const entry = it.officeLog;
      const row = h('div', { style: 'margin:6px 0 0;', 'data-testid': 'office-log-entry' });
      row.append(h('p', { style: `margin:0;color:${C.soft};` }, `${it.label ?? 'Office log'} · ${localClock(it.at)}${it.lastError === 'signin' ? ' · sign in to Halley to send it' : ''}`));
      if (entry?.notes || entry?.doing) row.append(h('p', { style: 'margin:2px 0 0;white-space:pre-wrap;', 'data-testid': 'office-log-entry-words' }, [entry.doing, entry.notes].filter(Boolean).join('\n')));
      if (entry)
        row.append(
          h(
            'button',
            {
              type: 'button',
              style: `${S.quiet};font-size:14px;`,
              'data-testid': 'office-log-change',
              onclick: async () => {
                // Taken back out of the waiting list: it goes again when saved
                await trayStore().remove(it.id);
                editing = entry;
                await render('Change it, then save it again.');
              },
            },
            'Change it',
          ),
        );
      list.append(row);
    }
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
