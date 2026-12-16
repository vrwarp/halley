/**
 * The case form on the broken-day page at `/help` (decision 58: one form; the office log merged in).
 * The same fields as a case, for everyone: what happened, what they were trying to do, a code if
 * Halley showed one, and their own words; all optional for the person themselves.
 *
 * The office log is the same form for Joy on the office computer (`/help#office-log`), with who it
 * is, how they reached her and when, saved for that person. Each entry is kept on this computer in
 * the waiting tray and sent as a case when Halley is back (signed in as staff), readable and
 * changeable until it goes. Next to it: the printable call sheet, with the same fields on paper.
 */
import { HELP_SITUATIONS, normalizeReferenceCode, type HelpLiteConfig, type HelpSituationId } from '@halley/shared';
import { callSheetHtml, printHtml } from './office.js';
import { getRecorder } from '../instance.js';
import { addToTray, expectedSendLine, flushTray, onTrayChange, trayItems, trayStore } from '../tray.js';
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

/** What the form holds (an office-log entry keeps it on this computer, to read back and change). */
export interface CaseFormValues {
  who: string;
  how: string;
  doing: string;
  what: HelpSituationId;
  notes: string;
  code: string;
}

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

/** The case's words: everything the form holds that has no field of its own on a case. */
export function caseWords(v: CaseFormValues, office: boolean): string {
  const doing = v.doing.trim();
  return [
    office ? `How they reached the office: ${v.how}` : v.who.trim() ? `Name given: ${v.who.trim()}` : '',
    doing ? `What they were trying to do: ${doing}` : '',
    v.notes.trim(),
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 5000);
}

/**
 * The form, made once and kept while the page draws itself again (what was typed stays). The office
 * adds who, how and when; the person's own details are folded under "Add details (optional)".
 */
export function caseForm(o: { office: boolean; what: HelpSituationId; onSubmit: (v: CaseFormValues, at: number) => void }) {
  const who = h('input', { style: S.input, name: 'who', 'data-testid': 'case-form-who', maxlength: 120, autocomplete: o.office ? 'off' : 'name', ...(o.office ? { required: true } : {}) });
  const how = h('select', { style: S.input, name: 'how', 'data-testid': 'case-form-how' }, ...HOW.map((x) => h('option', { value: x }, x)));
  const now = Date.now();
  const when = h('select', { style: S.input, name: 'when', 'data-testid': 'case-form-when' }, ...WHEN_CHOICES.map(([label, min]) => h('option', { value: String(min) }, `${label} (${localClock(now - min * 60_000)})`)));
  const doing = h('input', { style: S.input, name: 'doing', maxlength: 200, 'data-testid': 'case-form-doing', placeholder: 'For example: posting the announcement' });
  const what = h('select', { style: S.input, name: 'what', 'data-testid': 'case-form-what' }, ...WHAT.map(([id, l]) => h('option', { value: id }, l)));
  const code = h('input', { style: S.input, name: 'code', maxlength: 20, 'data-testid': 'case-form-code', placeholder: 'HLP-…', autocapitalize: 'characters' });
  const notes = h('textarea', { style: `${S.input};min-height:72px;`, name: 'notes', maxlength: 3000, 'data-testid': 'case-form-notes' });
  const submit = h('button', { type: 'submit', style: `${S.big};min-height:64px;font-size:19px;` });
  const fill = (v: Partial<CaseFormValues>) => {
    who.value = v.who ?? '';
    how.value = v.how ?? HOW[0];
    doing.value = v.doing ?? '';
    what.value = v.what ?? o.what;
    code.value = v.code ?? '';
    notes.value = v.notes ?? '';
  };
  fill({});
  const shared = [
    field(o.office ? 'What they were trying to do' : 'What were you trying to do?', doing),
    field('What happened', what),
    field(o.office ? 'Their code, if they had one' : 'A code, if Halley showed you one', code),
    field(o.office ? 'Notes' : 'In your own words', notes),
  ];
  const form = h(
    'form',
    {
      'data-testid': 'case-form',
      onsubmit: (e: Event) => {
        e.preventDefault();
        if (o.office && !who.value.trim()) {
          who.focus();
          return;
        }
        const situation = WHAT.find(([id]) => id === what.value)?.[0] ?? 'general';
        o.onSubmit({ who: who.value.trim(), how: how.value, doing: doing.value, what: situation, notes: notes.value, code: normalizeReferenceCode(code.value) ?? '' }, Date.now() - (o.office ? Number(when.value) || 0 : 0) * 60_000);
      },
    },
    ...(o.office
      ? [field('Who', who), field('How they reached you', how), field('When it happened', when), ...shared]
      : [h('details', { 'data-testid': 'case-form-details', style: 'margin-top:12px;font-size:15px;' }, h('summary', { style: `cursor:pointer;color:${C.ink};font-weight:600;` }, 'Add details (optional)'), field('Your name, so I can tell you when it is fixed', who), ...shared)]),
    submit,
  );
  return { form, submit, fill };
}

/** Joy's office log: the case form for someone who rang, emailed or came in, and what waits to go. */
export async function officeLog(root: HTMLElement, cfg: HelpLiteConfig): Promise<void> {
  let saved: string | null = null;
  const { form, submit, fill } = caseForm({ office: true, what: 'server_unreachable', onSubmit: (v, at) => void save(v, at) });
  submit.textContent = 'Save to the log';
  submit.setAttribute('data-testid', 'office-log-save');
  const save = async (v: CaseFormValues, at: number) => {
    const caseCode = v.code || getRecorder().newReferenceCode();
    await addToTray({
      kind: 'file',
      code: caseCode,
      at,
      label: `Office log: ${v.who}`,
      // Kept with the waiting item (never sent): what Joy wrote, to read back and change before it goes
      officeLog: { who: v.who, how: v.how, doing: v.doing.trim(), what: v.what, notes: v.notes.trim(), code: v.code },
      body: {
        code: caseCode,
        moment: HELP_SITUATIONS[v.what].moment,
        source: 'office_log',
        situation: v.what,
        evidence: {},
        answers: [],
        onBehalfOf: v.who,
        words: caseWords(v, true),
        sentByPerson: true,
        queued: { at, sentAt: at, clockOffsetMs: 0 },
      },
    });
    fill({});
    await render('Saved to the log.');
    void flushTray().catch((err) => console.warn('[halley] help: the office log waits for Halley', err));
  };
  const render = async (note?: string) => {
    if (note) saved = note;
    const sheet = h('section', { 'aria-label': 'Office log', 'data-testid': 'help-lite-office-log', style: S.sheet + 'border-radius:24px;margin-top:16px;' });
    sheet.append(h('p', { style: S.brand }, 'Halley Help · Office log'));
    sheet.append(h('p', { style: S.status }, 'Write down each call or message here. It stays on this computer and goes into Halley as a case for that person when Halley is back.'));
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
                fill({ ...entry, what: (WHAT.find(([id]) => id === entry.what)?.[0] ?? 'general') });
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
    sheet.append(h('a', { href: '/help', style: `${S.quiet};display:inline-block;`, onclick: () => setTimeout(() => location.reload(), 0) }, 'Back to the help page'));
    clear(root);
    root.append(sheet);
  };
  onTrayChange(() => void render());
  window.addEventListener('online', () => void flushTray().catch((err) => console.warn('[halley] help: the office log waits for Halley', err)));
  await render();
  void flushTray().catch((err) => console.warn('[halley] help: the office log waits for Halley', err));
}
