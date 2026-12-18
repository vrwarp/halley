/**
 * The broken-day page at `/help` (decision 58: one page; the Service Worker serves it when Halley is
 * down, or answered wrong, and anyone can open it). It checks one link at a time and says plainly
 * what it found ("Your internet is fine. Halley's server isn't answering. That isn't your fault."),
 * then offers the case form with **Leave it with Halley** (saved on this phone and sent later),
 * **Email …**, **Copy report** and the contacts. The office's broken-day kit lives here too
 * (`#office-log`, the same case form; `#office-card`), so it works on Joy's computer
 * with Halley away. Every request it makes to Halley carries the phone's request id.
 */
import { HELP_PRACTICE_STATES, HELP_SITUATIONS, normalizeReferenceCode, verdictIsOutage, verdictLine, type HelpLiteConfig, type HelpPractice, type HelpPracticeState, type HelpVerdict } from '@halley/shared';
import { deviceEvidence } from '../case-payload.js';
import { runChecks, CHECK_LINK_WORDS, type CheckStep } from './checks.js';
import { cachedConfig, refreshConfig, rememberedPractice, rememberPractice } from './config.js';
import { officeCardHtml, printHtml } from './office.js';
import { deviceKind, type ReportFacts } from './report.js';
import { getRecorder } from '../instance.js';
import { tracedFetch } from '../traced-fetch.js';
import { installHelpRecorder } from '../instrument.js';
import { addToTray, expectedSendLine, flushTray, onTrayChange, trayItems, type TrayItem } from '../tray.js';
import { clearAppCache } from '../cache.js';
import { C, S, clear, h } from './dom.js';
import { HELP_PAGE_RHYTHM_MS, caseForm, caseWords, officeLog, type CaseFormValues } from './case-form.js';
import { codeLine, practiceLabel, sentLine, statusLine, tellPanel, ticketStub, trayPanel, whoKnowsLine } from './parts.js';

/** What the Service Worker said when it served this page instead of Halley's. */
export function pageReason(doc: Document = document): { reason: string; where: 'app' | 'preview'; practice: string | null; session: string | null } {
  const meta = (n: string) => doc.querySelector<HTMLMetaElement>(`meta[name="${n}"]`)?.content ?? '';
  const hash = /^#preview(?:=([^&]+))?$/.exec(location.hash);
  const where = meta('halley-where') === 'preview' || hash ? 'preview' : 'app';
  const session = meta('halley-session') || (hash?.[1] ? decodeURIComponent(hash[1]) : '') || null;
  return { reason: meta('halley-reason') || 'direct', where, practice: meta('halley-practice') || null, session: session && /^[A-Za-z0-9_.-]{1,120}$/.test(session) ? session : null };
}

/**
 * The page load the Service Worker stood in for (`halley-nav`: its request id, status, ms): recorded on
 * this phone as the failed request it was, so the outage case holds it and joins the server's line by
 * id (fix round 3). Status 0 is no answer in time; -1 no answer at all.
 */
export function recordFailedPageLoad(doc: Document = document): void {
  const raw = doc.querySelector<HTMLMetaElement>('meta[name="halley-nav"]')?.content ?? '';
  const m = /^(b-[A-Za-z0-9]{1,20}-\d{1,9})\|(-?\d{1,3})\|(\d{1,9})$/.exec(raw);
  if (!m) return;
  const status = Number(m[2]);
  try {
    getRecorder().record({
      kind: 'request',
      requestId: m[1]!,
      method: 'GET',
      route: '/',
      outcome: status === 0 ? 'timeout' : status < 0 ? 'network_error' : status >= 400 ? 'http_error' : 'ok',
      ...(status > 0 ? { status } : {}),
      ms: Number(m[3]),
    });
  } catch (err) {
    console.warn('[halley] help page: the failed page load could not be noted', err);
  }
}

/** Halley answers: is this draft's preview answering too? */
async function previewAnswers(session: string): Promise<boolean> {
  try {
    const res = await halleyFetch('help.check')(`/p/${encodeURIComponent(session)}/__editor/health`, { headers: { Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) return false;
    const body = (await res.json()) as { astroReady?: boolean; astroState?: string };
    return body.astroReady !== false && body.astroState !== 'crashed';
  } catch (err) {
    console.warn('[halley] help: the preview did not answer', err);
    return false;
  }
}

/**
 * Halley's own address from this page: with the phone's request id, recorded in the flight recorder
 * (expected failures: it freezes no case of its own), so the outage case holds its failed checks and
 * the server's lines join them by id (fix round 3).
 */
function halleyFetch(intent: string): typeof fetch {
  return (input, init) => tracedFetch(input, init ?? {}, { intent, expectFailures: true });
}

const CODE_KEY = 'halley.help.page.code';

/**
 * Halley's own page failed on this phone and sent the person here: the boot check (`?from=boot`) or
 * an error card (`?code=…`). Then the checks passing means the server answers but the app didn't
 * start here (fix round 4): never "Halley is answering again".
 */
export function arrivedFromFailedApp(search = location.search): boolean {
  const q = new URLSearchParams(search);
  return q.get('from') === 'boot' || Boolean(normalizeReferenceCode(q.get('code') ?? ''));
}

/** This visit's code; the app's own (`/help?code=…`, from its error card) when it sent the person here (decision 44: one code). */
function codeForThisVisit(): string {
  try {
    const given = normalizeReferenceCode(new URLSearchParams(location.search).get('code') ?? '');
    if (given) sessionStorage.setItem(CODE_KEY, given);
    const kept = sessionStorage.getItem(CODE_KEY);
    if (kept) return kept;
    const made = getRecorder().newReferenceCode();
    sessionStorage.setItem(CODE_KEY, made);
    return made;
  } catch (err) {
    console.warn('[halley] help: this visit has a fresh code', err);
    return getRecorder().newReferenceCode();
  }
}

function stepRow(s: CheckStep): HTMLElement {
  // A check that got no answer in time is finished, and a no (fix round 7: "…" read as still checking)
  const mark = s.state === 'ok' ? '✓' : s.state === 'down' || s.state === 'slow' ? '✗' : s.state === 'skipped' ? '–' : '·';
  const words = s.state === 'checking' ? 'checking…' : s.state === 'ok' ? 'fine' : s.state === 'down' ? 'no' : s.state === 'slow' ? (s.ms !== null ? `no answer in ${Math.max(1, Math.round(s.ms / 1000))} s` : 'no answer in time') : 'not checked';
  return h('li', { 'data-link': s.link, 'data-state': s.state, style: 'display:flex;gap:8px;margin:2px 0;' }, h('span', { style: `width:1.2em;color:${s.state === 'ok' ? C.accent : C.ink};font-weight:700;` }, mark), `${CHECK_LINK_WORDS[s.link]}: ${words}`);
}

export interface PageState {
  verdict: HelpVerdict | null;
  steps: CheckStep[];
  left: TrayItem | null;
  doing: string | null;
  code: string;
  at: number;
}

/** Whether a rehearsal is on, from the address the practice switch never breaks; null when not known. */
async function practiceNow(): Promise<HelpPractice | null> {
  try {
    const res = await halleyFetch('help.check')('/api/help/practice/now', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { practice?: HelpPractice | null };
    return body.practice ?? null;
  } catch (err) {
    console.warn('[halley] help page: could not ask whether a rehearsal is on', err);
    return null;
  }
}

/**
 * Reload, and "Clear this phone's copy of Halley" (the existing repair: Help's own store and the
 * waiting tray are kept), for a phone where Halley's page didn't start.
 */
function appFailedRepairs(sent: boolean): HTMLElement {
  const said = h('p', { style: S.soft, 'data-testid': 'help-lite-cleared' }, 'Your drafts are safe on Halley.');
  // Once the report went, Reload is the one thing left to do (fix round 5)
  if (sent) return h('div', { 'data-testid': 'help-lite-app-repairs' }, h('a', { href: '/', style: S.button, 'data-testid': 'help-lite-reload' }, 'Reload'));
  return h(
    'div',
    { style: S.grid2, 'data-testid': 'help-lite-app-repairs' },
    h('a', { href: '/', style: S.button, 'data-testid': 'help-lite-reload' }, 'Reload'),
    h(
      'button',
      {
        type: 'button',
        style: S.button,
        'data-testid': 'help-lite-clear-copy',
        onclick: async () => {
          said.textContent = 'Clearing…';
          await clearAppCache().catch((err) => console.warn('[halley] help page: the copy could not be cleared', err));
          location.replace('/');
        },
      },
      "Clear this phone's copy of Halley",
    ),
    said,
  );
}

/** Draws and runs the layer-2 help page in `root`. */
export async function startHelpPage(root: HTMLElement): Promise<void> {
  installHelpRecorder();
  const hash = location.hash.replace(/^#/, '');
  let cfg: HelpLiteConfig = cachedConfig();
  if (hash === 'office-log') return officeLog(root, cfg);
  if (hash === 'office-card') {
    cfg = await refreshConfig(halleyFetch('help.config'));
    const html = officeCardHtml(cfg);
    clear(root);
    root.append(h('div', { style: 'padding:16px;text-align:center;' }, h('button', { type: 'button', style: `${S.big};max-width:20rem;margin:0 auto 12px;`, onclick: () => printHtml(html), 'data-testid': 'help-lite-print' }, 'Print the office card')));
    const frame = h('iframe', { title: hash, style: 'width:100%;height:80vh;border:0;background:#fff;' });
    frame.srcdoc = html;
    root.append(frame);
    return;
  }
  const why = pageReason();
  recordFailedPageLoad();
  // A rehearsal switched on after this phone last heard from Halley (the hang rehearsal): ask the one
  // address the practice switch never breaks, so the page says it is practice (fix round 1)
  if (!cfg.practice) {
    void practiceNow().then((p) => {
      if (!p) return;
      cfg = { ...cfg, practice: p };
      return render();
    });
  }
  /** Halley answered a check on this page: the Service Worker's practice mark is history. */
  let heardBack = false;
  /** This page itself saw Halley not answering: only then is it "again", and "Halley is back" (fix round 4). */
  let sawDown = false;
  /** This page saw the phone offline: it was the phone that came back, not Halley (fix round 5). */
  let sawOffline = false;
  const appFailed = why.where === 'app' && arrivedFromFailedApp();
  const state: PageState = { verdict: null, steps: [], left: null, doing: null, code: codeForThisVisit(), at: Date.now() };
  // The case form: made once, so what was typed stays while the page checks again
  const situation = why.where === 'preview' ? 'preview_not_loading' : 'server_unreachable';
  const { form, submit } = caseForm({ office: false, what: situation, onSubmit: (v) => void leave(v) });
  submit.setAttribute('data-testid', 'help-lite-leave');
  const facts = (): ReportFacts => ({
    code: state.code,
    at: state.at,
    verdict: state.verdict ?? 'halley_not_answering',
    situation: why.where === 'preview' ? 'preview_not_loading' : 'server_unreachable',
    doing: state.doing,
    route: why.where === 'preview' ? '/p/:x/*' : null,
    device: deviceKind(),
  });

  // One drawing at a time; a change while drawing draws again afterwards (never dropped)
  let rendering: Promise<void> | null = null;
  let again = false;
  const render = async (): Promise<void> => {
    if (rendering) {
      again = true;
      return rendering;
    }
    rendering = draw().finally(() => {
      rendering = null;
    });
    await rendering;
    if (again) {
      again = false;
      await render();
    }
  };
  const draw = async () => {
    {
      const sheet = h('section', { role: 'dialog', 'aria-label': 'Halley Help', 'data-testid': 'help-lite-page', 'data-verdict': state.verdict ?? 'checking', style: S.sheet });
      sheet.append(h('p', { style: S.brand }, 'Halley Help'));
      // Once Halley answers, it alone says whether a rehearsal is still on (fix round 3: the banner goes when it ends)
      // Decision 47: a real stop announced before Halley went is remembered on this phone
      const practice = practiceLabel(cfg.practice ?? (!heardBack ? (rememberedPractice() ?? (why.practice ? 'Practice: an admin is breaking Halley on purpose.' : null)) : null));
      if (practice) sheet.append(practice);
      const outage = state.verdict ? verdictIsOutage(state.verdict) || state.verdict === 'preview_stopped' : true;
      // Once what was left has gone, say so (fix round 1: "Sent", not "Saved … as soon as this is sent")
      const waitingNow = state.left ? (await trayItems()).some((i) => i.code === state.code) : false;
      const sent = Boolean(state.left && !waitingNow);
      // Once it has gone and Halley answers, there is nobody left to tell (fix round 3)
      const settled = sent && state.verdict === 'halley_answering';
      // Each line once (fix round 4): the verdict says "answering"; the ending card says "sent"
      const status = state.left
        ? waitingNow
          ? `Saved on this phone. ${whoKnowsLine(cfg, false)}`
          : settled
            ? null
            : sentLine(cfg)
        : // Nothing until the checks have said it (fix round 6: "server is away" over "checking…")
          !state.verdict || state.verdict === 'halley_answering' || state.verdict === 'app_failed'
          ? null
          : state.verdict === 'preview_stopped'
            ? "Simple mode: your draft's preview is away. I can still help and send this."
            : state.verdict === 'phone_offline'
              ? 'Simple mode: this phone is offline. I can still help.'
              : // When it goes is said once, under the button (fix round 6)
                "Simple mode: Halley's server is away. I can still help.";
      if (status) sheet.append(statusLine(status));
      if (outage && state.verdict) sheet.append(h('p', { style: S.reassure, 'data-testid': 'help-lite-reassure' }, "You didn't break anything. Anything Halley had already saved is safe."));
      if (!settled) {
        sheet.append(
          h('p', { style: S.line, 'data-testid': 'help-lite-verdict' }, state.verdict ? verdictLine(state.verdict, { again: sawDown, reassured: outage }) : why.where === 'preview' ? "Your draft's preview didn't open. Let me check why…" : 'Halley didn\'t open. Let me check why…'),
        );
        sheet.append(h('ul', { style: `list-style:none;padding:0;margin:10px 0 0;font-size:15px;`, 'data-testid': 'help-lite-checks' }, ...state.steps.map(stepRow)));
      }

      // Halley itself answers (only the preview stopped): what is left goes now, and the words say so
      const answering = state.verdict === 'preview_stopped';
      // Halley answers but its page didn't start on this phone: Reload, or clear this phone's copy of
      // Halley (one of Help's own repairs); never one big "Open Halley" back into the same failure (fix round 4)
      if (state.verdict === 'app_failed') sheet.append(appFailedRepairs(sent));
      // Only one big button on the page: the form's own (fix round 4); opening Halley again is a quiet link
      if (state.verdict === 'halley_answering' && !state.left) {
        sheet.append(h('a', { href: why.where === 'preview' ? location.href.replace(/[?#].*$/, '') : '/', style: `${S.quiet};display:inline-block;margin-top:10px;`, 'data-testid': 'help-lite-open-halley' }, why.where === 'preview' ? 'Open the preview again' : 'Open Halley'));
      }
      if (!state.left) {
        // The one case form (decision 58): a borrowed phone or a working Halley sends it straight away
        const now = answering || state.verdict === 'halley_answering' || state.verdict === 'app_failed';
        submit.textContent = now ? 'Send it to Halley' : 'Leave it with Halley';
        sheet.append(form);
        // The tray's own sentence (decision 62); offline, it waits for the phone, not for Halley (fix round 4)
        sheet.append(
          h(
            'p',
            { style: S.soft, 'data-testid': 'help-lite-when' },
            now ? 'Halley is answering, so it goes straight away.' : state.verdict === 'phone_offline' ? "I'll send it when your phone is back online. What you typed is kept on this phone." : expectedSendLine(),
          ),
        );
      } else {
        // "Sent" is said once, in the status line (fix round 3: it said "Sent" twice); the code once (fix round 4)
        // Decision 79: the code as Help's ticket stub
        // "Saved" once, in the status line above (fix round 7)
        sheet.append(h('p', { style: `${S.line};font-size:18px;margin-top:14px;`, 'data-testid': 'help-lite-left' }, 'Your code: ', ticketStub(state.code, 'help-lite-left-code')));
      }

      // Decision 50: an ending card with Back to Halley (never an automatic return). "Halley is back"
      // only when this page saw it away; the phone's own coming back says so (fix round 5)
      if (settled) {
        sheet.append(
          h(
            'div',
            { 'data-testid': 'help-lite-ending', style: `margin-top:14px;padding:14px;border-radius:16px;background:#fff;border:1px solid ${C.border};` },
            h('p', { style: `${S.line};font-size:18px;margin:0 0 10px;` }, sawDown ? 'Halley is back, your report went.' : sawOffline ? 'Your phone is back online. Your report went.' : sentLine(cfg)),
            h('a', { href: why.where === 'preview' ? location.href.replace(/[?#].*$/, '') : '/', style: S.big, 'data-testid': 'help-lite-back' }, 'Back to Halley'),
          ),
        );
      }
      // "Tell someone now" and "Check again" are for before it has gone (decision 50)
      if (!sent) {
        // Tell someone stays right under the verdict; the optional question comes after it
        sheet.append(h('p', { style: `${S.soft};margin-top:16px;font-weight:600;color:${C.ink};` }, 'Tell someone now'));
        sheet.append(tellPanel(facts(), cfg));
      }
      // One Email … on the page: the tell panel's, when it shows (fix round 4)
      const tray = await trayPanel(cfg, sent ? facts() : null, state.verdict, state.left ? state.code : null, !state.left && !(answering || state.verdict === 'halley_answering' || state.verdict === 'app_failed'));
      if (tray) sheet.append(tray);
      if (!sent) sheet.append(h('button', { type: 'button', style: S.button, 'data-testid': 'help-lite-try-again', onclick: () => void check() }, 'Check again'));
      if (!state.left) sheet.append(codeLine(state.code));
      // The office's own tool, for everyone (decision 80): during an outage the page can't know who you are
      sheet.append(
        h(
          'p',
          { style: S.soft, 'data-testid': 'help-lite-office' },
          'For the office: ',
          h('a', {
            href: '/help#office-log',
            style: `color:${C.accent};font-weight:600;`,
            'data-testid': 'help-lite-office-log-link',
            // Only the hash changes, which loads nothing: set it, then load the page for it (in that order, not raced)
            onclick: (e: Event) => {
              e.preventDefault();
              location.hash = 'office-log';
              location.reload();
            },
          }, 'office log'),
        ),
      );
      clear(root);
      root.append(sheet);
    }
  };

  const leave = async (v: CaseFormValues) => {
    const evidence = deviceEvidence(getRecorder(), null);
    // A code Halley showed them is the case's code (one code, decision 44)
    if (v.code) state.code = v.code;
    state.doing = v.doing.trim() || null;
    const words = caseWords(v, false);
    // Halley's page didn't start on this phone while its server answered: an app failure, not an outage (fix round 4)
    const what = state.verdict === 'app_failed' && v.what === situation ? 'app_crashed' : v.what;
    const item = await addToTray({
      kind: 'file',
      code: state.code,
      at: state.at,
      // The phone itself was offline: say that, not "Halley wasn't answering" (fix round 3, as in the app's sheet)
      label: state.verdict === 'phone_offline' ? 'Your phone was offline' : state.verdict === 'app_failed' && what === 'app_crashed' ? "Halley didn't open on this phone" : HELP_SITUATIONS[what].title,
      body: {
        code: state.code,
        // What the checks found decides how broken it was, unless the person said it was something else
        moment: what !== situation ? HELP_SITUATIONS[what].moment : state.verdict === 'preview_stopped' ? 'broken' : 'most_broken',
        source: 'help_page',
        situation: what,
        evidence,
        answers: [{ card: 'help_page.verdict', answer: state.verdict ?? 'unknown', label: state.verdict ? verdictLine(state.verdict, { again: sawDown, reassured: true }) : 'Not checked', at: Date.now() }],
        ...(words ? { words } : {}),
        // What they typed they were trying to do is the goal, in their words (fix round 5: "Goal: Not known")
        ...(state.doing ? { goal: { words: state.doing.slice(0, 500), confirmed: true } } : {}),
        sentByPerson: true,
        queued: { at: state.at, sentAt: state.at, clockOffsetMs: 0, ...(state.verdict ? { verdict: state.verdict } : {}) },
        // A rehearsal (the banner showed it): marked as practice everywhere
        ...(cfg.practice
          ? { practice: { state: cfg.practice.state, since: cfg.practice.since, until: cfg.practice.until } }
          : why.practice && (HELP_PRACTICE_STATES as readonly string[]).includes(why.practice)
            ? { practice: { state: why.practice as HelpPracticeState } }
            : {}),
      },
    });
    state.left = item;
    await render();
    // Halley itself answers (only the preview stopped): it goes now
    if (state.verdict === 'preview_stopped' || state.verdict === 'halley_answering' || state.verdict === 'app_failed') void flushTray().then(() => render());
  };

  const check = async () => {
    state.steps = [];
    state.verdict = null;
    await render();
    const r = await runChecks({ fetch: (...a) => fetch(...a), halleyFetch: halleyFetch('help.check'), onLine: () => navigator.onLine }, (steps) => {
      state.steps = steps;
      void render();
    });
    state.verdict = r.verdict;
    state.steps = r.steps;
    // Halley away (not the phone, not Halley answering): only then "again" and "Halley is back" (fix round 5)
    if (verdictIsOutage(r.verdict)) sawDown = true;
    if (r.verdict === 'phone_offline') sawOffline = true;
    // Sent here by Halley's own page failing, and this page never saw Halley away: the app didn't start here
    else if (appFailed && !sawDown) state.verdict = 'app_failed';
    // Halley answers, but this page stands in for a draft's preview: is the preview answering?
    if (r.verdict === 'halley_answering' && why.where === 'preview' && why.session && !(await previewAnswers(why.session))) state.verdict = 'preview_stopped';
    if (r.verdict === 'halley_answering') {
      cfg = await refreshConfig(halleyFetch('help.config'));
      // Is the rehearsal still on? Halley answers now, so ask it (the address practice never breaks)
      cfg = { ...cfg, practice: await practiceNow() };
      rememberPractice(cfg.practice ?? null);
      heardBack = true;
      // Halley is back: what waited goes now (decision 62: the page sends it)
      void flushTray()
        .then(() => render())
        .catch((err) => console.warn('[halley] help: the waiting tray could not be sent yet', err));
    }
    await render();
  };

  onTrayChange(() => void render());
  window.addEventListener('online', () => void check());
  // Keep checking quietly while the page is open
  setInterval(() => {
    if (state.verdict !== 'halley_answering' && state.verdict !== 'app_failed') void check();
  }, HELP_PAGE_RHYTHM_MS);
  await render();
  await check();
  // The settings may be fresher in the Service Worker's copy
  refreshConfig(halleyFetch('help.config'))
    .then((c) => {
      cfg = c;
      return render();
    })
    .catch((err) => console.warn('[halley] help: the help settings could not be refreshed', err));
}
