/**
 * The help bundle over a broken app: when Halley's own scripts didn't load (`app_failed`: from the
 * boot check in `index.html` or the error boundary), or when Help itself failed (`help_failed`: Help's
 * own boundary falls to this layer). Same sheet, same cards (the scripted brain), same voice. What it
 * files goes to Halley at once, or waits in the waiting tray. Help's own failure is logged into the
 * case ("help failed at step X").
 */
import { HELP_SITUATIONS, type CreateHelpCaseRequest, type EnrichHelpCaseRequest, type HelpDeviceEvidence, type HelpLiteConfig, type HelpSituationId } from '@halley/shared';
import { scriptedBrain } from '../help/brain/cards.js';
import { cachedConfig, refreshConfig } from '../help/broken/config.js';
import { deviceKind, type ReportFacts } from '../help/broken/report.js';
import { deviceEvidence } from '../help/case-payload.js';
import { answersOf, currentCard, footerOf, startEngine, step, type EngineAction, type EngineEffect, type EngineState } from '../help/engine/engine.js';
import type { HelpCtx } from '../help/engine/types.js';
import { ERROR_CARD_WORDS } from '../help/error-card/words.js';
import { getRecorder } from '../help/instance.js';
import { installHelpRecorder } from '../help/instrument.js';
import { addToTray, fetchSender, lastIdentityInfo, type TrayItem } from '../help/tray.js';
import { C, S, clear, h } from './dom.js';
import { codeLine, practiceLabel, statusLine, tellPanel, trayPanel, whoKnowsLine } from './parts.js';

export interface LiteOpenOptions {
  mode: 'app_failed' | 'help_failed';
  code?: string | null;
  /** Help failed: the card (or step) it was on. */
  helpFailedAt?: string | null;
  /** The case is already filed: Help's failure is added to it. */
  filed?: boolean;
  /** The device's evidence, when the app could still give it. */
  evidence?: HelpDeviceEvidence | null;
  situation?: HelpSituationId;
  signedIn?: boolean;
  /** "Halley didn't open." — an extra plain line. */
  what?: string | null;
}

const ROOT_ID = 'halley-help-lite-overlay';

/** Sends one intake step now, or keeps it in the waiting tray. Returns where it went. */
async function deliver(kind: 'file' | 'enrich', code: string, body: CreateHelpCaseRequest | EnrichHelpCaseRequest, label: string): Promise<'sent' | 'waiting'> {
  const probe = { id: 'now', order: 0, kind, code, at: Date.now(), body, label } as TrayItem;
  const r = await fetchSender(probe);
  if (r === 'sent' || r === 'refused') return 'sent';
  await addToTray(kind === 'file' ? { kind, code, at: Date.now(), label, body: body as CreateHelpCaseRequest } : { kind, code, at: Date.now(), label, body: body as EnrichHelpCaseRequest });
  return 'waiting';
}

export function closeOverlay(): void {
  document.getElementById(ROOT_ID)?.remove();
}

export async function openOverlay(opts: LiteOpenOptions): Promise<void> {
  if (!(window as unknown as { __halleyApp?: boolean }).__halleyApp) installHelpRecorder();
  closeOverlay();
  const root = h('div', { id: ROOT_ID, 'data-help-ui': '', style: 'position:fixed;inset:0;z-index:2147483000;display:flex;flex-direction:column;justify-content:flex-end;' });
  root.append(h('div', { style: 'position:absolute;inset:0;background:rgba(31,58,46,.25);', 'aria-hidden': 'true' }));
  const host = h('div', { style: 'position:relative;' });
  root.append(host);
  document.body.appendChild(root);

  let cfg: HelpLiteConfig = cachedConfig();
  const code = opts.code || getRecorder().newReferenceCode();
  const at = Date.now();
  const situation: HelpSituationId = opts.situation ?? (opts.mode === 'help_failed' ? 'general' : 'app_crashed');
  const evidence = (): HelpDeviceEvidence => opts.evidence ?? deviceEvidence(getRecorder(), null);
  const signedIn = opts.signedIn ?? Boolean(lastIdentityInfo());
  let filed = false;
  let delivery: 'none' | 'sent' | 'waiting' = 'none';
  let engine: EngineState | null = null;

  const facts = (): ReportFacts => ({
    code,
    at,
    verdict: opts.mode === 'help_failed' ? 'help_failed' : 'app_failed',
    situation,
    doing: null,
    route: null,
    device: deviceKind(),
  });

  const ctx: HelpCtx = {
    code,
    source: 'error_card',
    signedIn,
    developer: cfg.developerName,
    screen: null,
    route: null,
    sessionId: null,
    frozen: null,
    recent: [],
    subject: null,
    disabled: null,
    matched: { situation, known: true, fix: null },
    situation,
    lights: null,
    allowance: null,
    workSaved: null,
    canRetry: true,
    action: null,
    contact: cfg.contacts[0]?.name ?? null,
    goalGuesses: [],
    goal: null,
    known: null,
    repairs: [],
    rescue: null,
    clarify: { asked: [], standing: [], says: [] },
    watchLater: false,
  };

  const caseBody = (sentByPerson: boolean): CreateHelpCaseRequest => ({
    code,
    moment: engine?.moment ?? HELP_SITUATIONS[situation].moment,
    source: 'error_card',
    situation: engine?.situation ?? situation,
    evidence: evidence(),
    answers: engine?.answers ?? [],
    sentByPerson,
    ...(cfg.practice ? { practice: { state: cfg.practice.state, since: cfg.practice.since, until: cfg.practice.until } } : {}),
  });

  const run = async (effects: EngineEffect[]) => {
    for (const e of effects) {
      if (e.type === 'file') {
        filed = true;
        delivery = await deliver('file', code, caseBody(e.sentByPerson), HELP_SITUATIONS[situation].title);
      } else if (e.type === 'enrich') {
        if (!filed) continue;
        delivery = await deliver('enrich', code, { answers: e.answers, ...(e.situation ? { situation: e.situation } : {}), ...(e.moment ? { moment: e.moment } : {}), ...(e.sentByPerson ? { sentByPerson: true } : {}) }, 'More for a report');
      } else if (e.type === 'close') {
        closeOverlay();
        return;
      } else if (e.type === 'act' && (e.act === 'reload' || e.act === 'retry')) {
        location.reload();
      }
    }
    await render();
  };

  const dispatch = (a: EngineAction) => {
    if (!engine) return;
    const r = step(scriptedBrain, ctx, engine, a);
    engine = r.state;
    void run(r.effects);
  };

  const getHelp = () => {
    const r = startEngine(scriptedBrain, ctx);
    engine = r.state;
    void run(r.effects);
  };

  const render = async () => {
    const sheet = h('section', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Halley Help', 'data-testid': 'help-lite-sheet', 'data-mode': opts.mode, style: S.sheet });
    sheet.append(
      h(
        'div',
        { style: 'display:flex;align-items:center;justify-content:space-between;' },
        h('p', { style: S.brand }, 'Halley Help'),
        h('button', { type: 'button', 'aria-label': 'Close Help', style: S.quiet, onclick: () => closeOverlay(), 'data-testid': 'help-lite-close' }, 'Close'),
      ),
    );
    const practice = practiceLabel(cfg.practice);
    if (practice) sheet.append(practice);
    // Who knows only once it was really sent (the person pressed Send it), never before (fix round 1)
    sheet.append(statusLine(delivery === 'waiting' ? `Saved on this phone. ${whoKnowsLine(cfg, false)}` : delivery === 'sent' && engine?.sent ? `Simple mode: I can still help and send this. ${whoKnowsLine(cfg, true)}` : 'Simple mode: I can still help and send this.'));

    if (opts.mode === 'help_failed') {
      sheet.append(h('p', { style: S.reassure }, ERROR_CARD_WORDS.notYou));
      sheet.append(h('p', { style: S.line, 'data-testid': 'help-lite-verdict' }, 'Help stopped on this screen.'));
      sheet.append(h('p', { style: S.soft }, delivery === 'waiting' ? "Halley's server didn't answer. I'll send this when it's back." : delivery === 'sent' ? 'I told Halley that Help stopped here.' : 'Telling Halley…'));
      sheet.append(h('button', { type: 'button', style: S.big, onclick: () => location.reload(), 'data-testid': 'help-lite-reload' }, 'Reload the page'));
    } else if (!engine) {
      // The error card, in the bundle's own drawing
      const card = h('div', { role: 'alert', 'data-testid': 'help-lite-error-card', style: `background:${C.errorBg};border:1px solid ${C.border};border-radius:24px;padding:20px;margin-top:12px;` });
      card.append(
        h('p', { style: S.line, 'data-testid': 'help-lite-verdict' }, ERROR_CARD_WORDS.title),
        h('p', { style: 'margin:6px 0 0;font-size:16px;' }, ERROR_CARD_WORDS.notYou),
        h('p', { style: 'margin:2px 0 0;font-size:16px;' }, ERROR_CARD_WORDS.safe.unknown),
        h('p', { style: S.soft }, opts.what ?? ''),
        h('button', { type: 'button', style: S.big, 'data-testid': 'help-lite-get-help', onclick: getHelp }, ERROR_CARD_WORDS.getHelp),
        h('button', { type: 'button', style: S.button, onclick: () => location.reload(), 'data-testid': 'help-lite-try-again' }, ERROR_CARD_WORDS.tryAgain),
      );
      sheet.append(card);
    } else {
      const card = currentCard(scriptedBrain, ctx, engine);
      const cctx = { ...ctx, situation: engine.situation };
      const answers = answersOf(card, cctx).filter((a) => !a.footer);
      const reassure = card.reassure?.(cctx) ?? null;
      const wrap = h('div', { 'data-testid': 'help-lite-card', 'data-card': engine.cardId });
      if (reassure) wrap.append(h('p', { style: S.reassure }, reassure));
      wrap.append(h('p', { style: S.line, 'data-testid': 'help-lite-card-line' }, card.line(cctx)));
      if (card.special === 'sent') {
        wrap.append(h('p', { style: S.soft, 'data-testid': 'help-lite-delivery' }, delivery === 'waiting' ? "Halley's server didn't answer. I'll send this when it's back." : `Sent to ${cfg.developerName}.`));
      }
      for (const a of answers) {
        wrap.append(h('button', { type: 'button', style: a.id === 'not_sure' ? `${S.button};border-style:dashed;` : S.button, 'data-testid': `help-lite-answer-${a.id}`, onclick: () => dispatch({ type: 'answer', answerId: a.id, at: Date.now() }) }, a.label));
      }
      // The bottom of the card fits the moment, as in the main sheet (one name: Send it)
      const footer = footerOf(card, { ...cctx, told: delivery === 'sent' && engine.sent }, engine);
      if (footer.send) {
        wrap.append(
          h(
            'div',
            { style: `${S.grid2};margin-top:12px;` },
            h('button', { type: 'button', style: S.big, 'data-testid': 'help-lite-send-now', onclick: () => dispatch({ type: 'send_now', at: Date.now() }) }, 'Send it'),
            ...(footer.send === 'pair' ? [h('button', { type: 'button', style: S.button, onclick: () => dispatch({ type: 'tell_more', at: Date.now() }) }, 'Walk me through it')] : []),
          ),
        );
      }
      sheet.append(wrap);
    }

    sheet.append(h('p', { style: `${S.soft};margin-top:16px;font-weight:600;color:${C.ink};` }, 'Tell someone now'));
    sheet.append(tellPanel(facts(), cfg, { compact: opts.mode === 'app_failed' && !engine }));
    const tray = await trayPanel(cfg, facts());
    if (tray) sheet.append(tray);
    sheet.append(codeLine(code));
    clear(host);
    host.append(sheet);
  };

  await render();
  if (opts.mode === 'help_failed') {
    // Logged into the case: "help failed at step X" (or a new case when Help failed before filing)
    const step = (opts.helpFailedAt || 'open').replace(/[^a-z0-9_.-]/gi, '_').slice(0, 80) || 'open';
    const r = opts.filed
      ? await deliver('enrich', code, { helpFailedAt: step, events: evidence().snapshot?.events.slice(-2000) ?? [] }, 'Help stopped')
      : await deliver('file', code, { ...caseBody(false), moment: 'broken', situation: 'app_crashed' }, 'Help stopped');
    if (!opts.filed) await deliver('enrich', code, { helpFailedAt: step }, 'Help stopped');
    delivery = r;
    await render();
  }
  refreshConfig()
    .then((c) => {
      cfg = c;
      ctx.developer = c.developerName;
      ctx.contact = c.contacts[0]?.name ?? null;
      return render();
    })
    .catch((err) => console.warn('[halley] help: the help settings could not be refreshed', err));
}
