/**
 * The case form on the broken-day page at `/help` (decisions 58 and 68: one form; the office log is
 * its office version). The same fields as a case, for everyone: what happened, what they were trying
 * to do, a code if Halley showed one, and their own words; all optional for the person themselves.
 *
 * The office log (`/help#office-log`) is the only way Joy files for someone who rang or emailed
 * (decision 68): the same form with who it is (picked from Halley's people when Halley answers, or
 * typed), how they reached her and when, and the same **Leave it with Halley** and waiting tray as
 * the page.
 */
import { HELP_FORM_LINES, HELP_OFFICE_HOW, HELP_SITUATIONS, normalizeReferenceCode, type HelpLiteConfig, type HelpSituationId } from '@halley/shared';
import { getRecorder } from '../instance.js';
import { addToTray, flushTray, onTrayChange, trayItems } from '../tray.js';
import { tracedFetch } from '../traced-fetch.js';
import { trayPanel } from './parts.js';
import { C, S, clear, h } from './dom.js';

const HOW = Object.keys(HELP_OFFICE_HOW);
const WHAT: Array<[HelpSituationId, string]> = [
  ['server_unreachable', "Halley wouldn't open"],
  ['cannot_sign_in', "Couldn't sign in"],
  ['publish_failed', "Publishing didn't finish"],
  ['preview_not_loading', "The preview didn't load"],
  ['upload_failed', "A picture didn't upload"],
  ['assistant_not_answering', "The assistant didn't answer"],
  ['general', 'Something else'],
];

/** What the form holds (an office-log entry waits in this computer's tray until Halley takes it). */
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
    office ? `${HELP_FORM_LINES.how}: ${v.how}` : v.who.trim() ? `${HELP_FORM_LINES.name}: ${v.who.trim()}` : '',
    doing ? `${HELP_FORM_LINES.doing}: ${doing}` : '',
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
export function caseForm(o: { office: boolean; what: HelpSituationId; people?: ReadonlyArray<{ name: string; email: string }>; onSubmit: (v: CaseFormValues, at: number) => void }) {
  // Decision 68: the office picks a person from Halley's list (or types a name)
  const people = o.people ?? [];
  const who = h('input', { style: S.input, name: 'who', 'data-testid': 'case-form-who', maxlength: 120, autocomplete: o.office ? 'off' : 'name', ...(o.office ? { required: true } : {}), ...(people.length > 0 ? { list: 'case-form-people' } : {}) });
  const peopleList = h('datalist', { id: 'case-form-people', 'data-testid': 'case-form-people' }, ...people.map((p) => h('option', { value: p.name })));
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
    how.value = v.how ?? HOW[0]!;
    doing.value = v.doing ?? '';
    what.value = v.what ?? o.what;
    code.value = v.code ?? '';
    notes.value = v.notes ?? '';
    // The next caller starts at "Just now", never the last one's time (fix round 5)
    when.value = '0';
  };
  fill({});
  const shared = [
    field(o.office ? HELP_FORM_LINES.doing : 'What were you trying to do?', doing),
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
      ? [field(people.length > 0 ? 'Who (pick a person or type a name)' : 'Who', who), peopleList, field('How they reached you', how), field('When it happened', when), ...shared]
      : [h('details', { 'data-testid': 'case-form-details', style: 'margin-top:12px;font-size:15px;' }, h('summary', { style: `cursor:pointer;color:${C.ink};font-weight:600;` }, 'Add details (optional)'), field('Your name, so I can tell you what happened', who), ...shared)]),
    submit,
  );
  return { form, submit, fill };
}

/** Halley's people, for the office log's "pick a person" (empty when Halley doesn't answer or isn't signed in). */
async function peopleList(): Promise<Array<{ name: string; email: string }>> {
  try {
    const res = await tracedFetch('/api/help/board/people', { credentials: 'same-origin', headers: { Accept: 'application/json' } }, { intent: 'help.config', expectFailures: true });
    if (!res.ok) return [];
    const body = (await res.json()) as { people?: Array<{ name?: unknown; email?: unknown }> };
    return (body.people ?? []).flatMap((p) => (typeof p.name === 'string' && typeof p.email === 'string' ? [{ name: p.name, email: p.email }] : []));
  } catch (err) {
    console.warn('[halley] help: the people list waits for Halley', err);
    return [];
  }
}

/** The help page's one rhythm: how often it checks Halley again, and the open office log retries what waits. */
export const HELP_PAGE_RHYTHM_MS = 30_000;

/** Joy's office log: the case form for someone who rang, emailed or came in (decision 68: the only way). */
export async function officeLog(root: HTMLElement, cfg: HelpLiteConfig): Promise<void> {
  let saved: string | null = null;
  // What waits for someone, by code, as the tray holds it, so the log can say when each went (fix round
  // 10: the name comes from the tray item, so an entry that goes at load is told too)
  const waiting = new Map<string, string>();
  const people = await peopleList();
  const { form, submit, fill } = caseForm({ office: true, what: 'server_unreachable', people, onSubmit: (v, at) => void save(v, at) });
  // The same button as the page's (decision 68: no "Save to the log")
  submit.textContent = 'Leave it with Halley';
  submit.setAttribute('data-testid', 'office-log-save');
  const send = () => void flushTray().catch((err) => console.warn('[halley] help: the office log waits for Halley', err));
  const save = async (v: CaseFormValues, at: number) => {
    const caseCode = v.code || getRecorder().newReferenceCode();
    const picked = people.find((p) => p.name === v.who || p.email.toLowerCase() === v.who.toLowerCase());
    await addToTray({
      kind: 'file',
      code: caseCode,
      at,
      label: `For ${v.who}`,
      body: {
        code: caseCode,
        moment: HELP_SITUATIONS[v.what].moment,
        source: 'office_log',
        situation: v.what,
        evidence: {},
        answers: [],
        onBehalfOf: v.who,
        ...(picked ? { forPerson: picked.email } : {}),
        words: caseWords(v, true),
        sentByPerson: true,
        queued: { at, sentAt: at, clockOffsetMs: 0 },
      },
    });
    fill({});
    await render(`Left with Halley. Their code is ${caseCode}.`);
    send();
  };
  const render = async (note?: string) => {
    if (note) saved = note;
    // The office's "Sent: Bea Lindqvist's report (HLP-…) is in Halley." for each entry that left the tray
    const items = (await trayItems()).flatMap((i) => (i.kind === 'file' && typeof i.body.onBehalfOf === 'string' && i.body.onBehalfOf ? [{ code: i.code, who: i.body.onBehalfOf }] : []));
    const went = [...waiting].filter(([code]) => !items.some((i) => i.code === code));
    if (went.length > 0) saved = went.map(([code, who]) => `Sent: ${who}'s report (${code}) is in Halley.`).join(' ');
    waiting.clear();
    for (const i of items) waiting.set(i.code, i.who);
    const sheet = h('section', { 'aria-label': 'Office log', 'data-testid': 'help-lite-office-log', style: S.sheet + 'border-radius:24px;margin-top:16px;' });
    sheet.append(h('p', { style: S.brand }, 'Halley Help · Office log'));
    sheet.append(h('p', { style: S.status }, 'For someone who rang, emailed or came in. It goes into Halley as a case for them; when Halley is down it waits on this computer.'));
    sheet.append(form);
    if (saved) sheet.append(h('p', { style: `color:${C.accent};font-weight:600;margin:8px 0 0;`, 'data-testid': 'office-log-saved' }, saved));
    // The page's own waiting tray (decision 68: no separate list)
    const tray = await trayPanel(cfg, null);
    if (tray) sheet.append(tray);
    // A plain link: leaving the hash is a whole page load already. A reload after it raced the load, and
    // Safari reloaded the office log instead
    sheet.append(h('a', { href: '/help', style: `${S.quiet};display:inline-block;`, 'data-testid': 'office-log-back' }, 'Back to the help page'));
    clear(root);
    root.append(sheet);
  };
  onTrayChange(() => void render());
  window.addEventListener('online', send);
  // An office computer stays online while Halley's server is away: while anything waits, try again on
  // the help page's rhythm, so "while this page is open" is true (fix round 10)
  setInterval(() => {
    if (waiting.size > 0) send();
  }, HELP_PAGE_RHYTHM_MS);
  await render();
  send();
}
