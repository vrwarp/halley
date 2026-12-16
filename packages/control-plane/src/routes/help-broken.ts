/**
 * Halley Help on broken days (slice 5): the help bundle's settings (`/help-lite/config.json`, cached
 * on every device with the bundle), the tiny standalone help page at `/help` for a device that never
 * opened Halley (decision 19: served by the control plane, no app bundle, no script at all), outages
 * for the board, and the office card's "printed" mark (re-offered when the contacts change).
 */
import crypto from 'node:crypto';
import {
  HELP_API_BASE,
  HELP_LITE_CONFIG,
  HELP_PAGE_PATH,
  HELP_SITUATIONS,
  HELP_TRAY_JITTER_MS,
  makeReferenceCode,
  normalizeReferenceCode,
  phoneOf,
  type HelpContact,
  type HelpLiteConfig,
  type HelpSituationId,
} from '@halley/shared';
import type { Context } from 'hono';
import { type App, type ControlPlaneContext, type Env } from '../control-plane-context.js';
import { practiceNow } from '../help/practice.js';
import { HelpDiskFullError, isHelpEditorOrAdmin, type HelpService } from '../help/service.js';
import { ignore } from '../log.js';

/** Reports from the standalone page (nobody signed in): at most this many per 10 minutes, together. */
export const HELP_PAGE_LIMIT = 20;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The office card's contents, as a hash: when it changes, admins are offered a reprint. */
export function officeCardHash(contacts: HelpContact[], publicUrl: string): string {
  const shape = { contacts: contacts.map((c) => [c.name, c.how, c.phone, c.hours]), url: publicUrl };
  return crypto.createHash('sha256').update(JSON.stringify(shape)).digest('hex').slice(0, 16);
}

/** What the never-seen device can say it was doing, and what happened (plain words; no typing needed). */
const PAGE_DOING: Array<[string, string]> = [
  ['opening', 'Opening Halley'],
  ['signing_in', 'Signing in'],
  ['editing', 'Changing the website'],
  ['publishing', 'Publishing'],
  ['other', 'Something else'],
];
const PAGE_HAPPENED: Array<[string, HelpSituationId, string]> = [
  ['wont_open', 'server_unreachable', "Halley won't open"],
  ['cant_sign_in', 'cannot_sign_in', "I can't sign in"],
  ['stopped', 'app_crashed', 'It stopped on a screen'],
  ['slow', 'slow', "It's very slow"],
  ['other', 'general', 'Something else'],
];

function contactsHtml(contacts: HelpContact[]): string {
  if (contacts.length === 0) {
    return '<p class="soft">You can also tell the person who looks after Halley at your church.</p>';
  }
  return `<ul class="contacts">${contacts
    .map((c) => {
      const phone = phoneOf(c);
      const links = phone ? ` <a href="tel:${esc(phone)}">Call</a> · <a href="sms:${esc(phone)}">Text</a>` : '';
      return `<li><strong>${esc(c.name)}</strong>${c.how ? `: ${esc(c.how)}` : ''}${c.hours ? ` <span class="soft">(${esc(c.hours)})</span>` : ''}${links}</li>`;
    })
    .join('')}</ul>`;
}

const PAGE_STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #F3F8F5; color: #1F3A2E; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; line-height: 1.5; }
  main { max-width: 32rem; margin: 0 auto; padding: 1.5rem 1.25rem 3rem; }
  h1 { font-size: 1.35rem; margin: 0 0 .25rem; }
  .brand { color: #2F5D4A; font-weight: 600; font-size: .9rem; margin: 0 0 1rem; }
  .card { background: #fff; border: 1px solid #CFE0D5; border-radius: 1.25rem; padding: 1.25rem; margin-top: 1rem; }
  fieldset { border: 0; padding: 0; margin: 0 0 1rem; }
  legend { font-weight: 600; margin-bottom: .5rem; }
  label.choice { display: flex; align-items: center; gap: .6rem; min-height: 3rem; border: 1px solid #CFE0D5; border-radius: 1rem; padding: .5rem .9rem; margin: .4rem 0; background: #fff; font-size: 1rem; }
  input[type=text], textarea { width: 100%; font: inherit; font-size: 1rem; border: 1px solid #CFE0D5; border-radius: .9rem; padding: .7rem .9rem; background: #fff; }
  button { width: 100%; min-height: 3.25rem; border: 0; border-radius: 1rem; background: #2F5D4A; color: #fff; font: inherit; font-weight: 600; font-size: 1.05rem; margin-top: .5rem; }
  .soft { color: #4B6B5C; }
  .code { font-family: ui-monospace, Menlo, monospace; font-size: 1.6rem; font-weight: 700; letter-spacing: .05em; }
  .contacts { padding-left: 1.1rem; }
  .contacts a { color: #2F5D4A; font-weight: 600; }
  a.big { display: flex; align-items: center; min-height: 3.5rem; border: 1px solid #CFE0D5; border-radius: 1rem; padding: .6rem 1rem; margin: .5rem 0; background: #fff; color: #1F3A2E; font-size: 1.05rem; font-weight: 500; text-decoration: none; }
`;

function pageShell(body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>Halley Help</title>
<style>${PAGE_STYLE}</style>
</head>
<body><main>
<p class="brand">Halley Help</p>
${body}
</main></body>
</html>`;
}

/**
 * The standalone page: works on any phone, needs no app and no script. Like the Help sheet, it asks
 * one thing per screen with big answers, in Help's own "I" (fix round 1): what happened, then what
 * they were doing, then the optional name, code and words, and Send. Plain links and forms carry the
 * answers from screen to screen.
 */
export function standaloneHelpPage(contacts: HelpContact[], q: { happened?: string | null; doing?: string | null } = {}): string {
  const happened = PAGE_HAPPENED.find(([v]) => v === q.happened)?.[0] ?? null;
  const doing = PAGE_DOING.find(([v]) => v === q.doing)?.[0] ?? null;
  const person = `<div class="card">
  <p><strong>Need a person?</strong></p>
  ${contactsHtml(contacts)}
</div>`;
  const big = (href: string, label: string) => `<a class="big" href="${esc(href)}">${esc(label)}</a>`;
  if (!happened) {
    return pageShell(`
<p class="soft">This page works when the Halley app won't load on your phone. You didn't break anything. If this page doesn't load either, ring the person below.</p>
<div class="card" data-testid="help-page-step" data-step="happened">
  <h1>What happened?</h1>
  ${PAGE_HAPPENED.map(([v, , l]) => big(`${HELP_PAGE_PATH}?happened=${v}`, l)).join('\n  ')}
</div>
${person}`);
  }
  if (!doing) {
    return pageShell(`
<div class="card" data-testid="help-page-step" data-step="doing">
  <h1>What were you trying to do?</h1>
  ${PAGE_DOING.map(([v, l]) => big(`${HELP_PAGE_PATH}?happened=${happened}&doing=${v}`, l)).join('\n  ')}
  <p><a class="soft" href="${HELP_PAGE_PATH}">Back</a></p>
</div>
${person}`);
  }
  return pageShell(`
<form class="card" method="post" action="${HELP_PAGE_PATH}" data-testid="help-page-form">
  <h1>Anything else I should know?</h1>
  <p class="soft">All of this is optional. Send it as it is if you like.</p>
  <input type="hidden" name="happened" value="${esc(happened)}" />
  <input type="hidden" name="doing" value="${esc(doing)}" />
  <fieldset>
    <legend>Your name (so I can tell you when it's fixed)</legend>
    <input type="text" name="name" maxlength="80" autocomplete="name" />
  </fieldset>
  <fieldset>
    <legend>A reference code, if Halley showed you one</legend>
    <input type="text" name="code" maxlength="20" autocapitalize="characters" placeholder="HLP-…" />
  </fieldset>
  <fieldset>
    <legend>In your own words</legend>
    <textarea name="words" rows="3" maxlength="2000"></textarea>
  </fieldset>
  <button type="submit">Send to Halley</button>
  <p><a class="soft" href="${HELP_PAGE_PATH}?happened=${esc(happened)}">Back</a></p>
</form>
${person}`);
}

function sentPage(code: string, contacts: HelpContact[]): string {
  return pageShell(`
<div class="card" data-testid="help-page-sent">
  <h1>Thank you. That really helps.</h1>
  <p>Your code is</p>
  <p class="code" data-testid="help-page-code">${esc(code)}</p>
  <p class="soft">Read it out if you phone someone about this. You'll see what happens next in Halley, under My help, once Halley opens again.</p>
</div>
<div class="card">
  <p><strong>Need a person?</strong></p>
  ${contactsHtml(contacts)}
</div>`);
}

function notSentPage(contacts: HelpContact[], why: string): string {
  return pageShell(`
<div class="card" data-testid="help-page-not-sent">
  <h1>Halley couldn't keep this right now.</h1>
  <p>${esc(why)}</p>
  <p class="soft">Please tell someone instead:</p>
  ${contactsHtml(contacts)}
</div>`);
}

export function registerBrokenDays(app: App, ctx: ControlPlaneContext, help: HelpService): void {
  const { auth } = ctx;
  const base = HELP_API_BASE;
  type C = Context<Env>;
  const posts: number[] = [];

  const config = (): HelpLiteConfig => {
    const s = help.settings();
    const jitter = Number(process.env.HALLEY_HELP_TRAY_JITTER_MS);
    return {
      v: 1,
      at: new Date(ctx.clock.now()).toISOString(),
      contacts: s.contacts,
      developerName: help.developerName(),
      repo: s.repoInUse,
      publicUrl: ctx.config.publicUrl,
      jitterMs: Number.isFinite(jitter) && jitter >= 0 ? Math.min(jitter, 10 * 60_000) : HELP_TRAY_JITTER_MS,
      practice: practiceNow(),
    };
  };

  // The help bundle's settings: cached on the device with the bundle (the Service Worker precaches it)
  app.get(HELP_LITE_CONFIG, (c) => {
    c.header('Cache-Control', 'no-cache');
    return c.json(config());
  });

  // The help bundle itself is a fixed name: the Service Worker versions it by its content
  app.use('/help-lite/*', async (c, next) => {
    await next();
    if (c.req.path !== HELP_LITE_CONFIG) c.header('Cache-Control', 'no-cache');
  });

  app.get(HELP_PAGE_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    return c.html(standaloneHelpPage(help.contacts(), { happened: c.req.query('happened') ?? null, doing: c.req.query('doing') ?? null }));
  });

  app.post(HELP_PAGE_PATH, async (c: C) => {
    c.header('Cache-Control', 'no-store');
    const contacts = help.contacts();
    const now = ctx.clock.now();
    while (posts.length > 0 && posts[0]! < now - 10 * 60_000) posts.shift();
    if (posts.length >= HELP_PAGE_LIMIT) return c.html(notSentPage(contacts, 'Halley is taking a lot of reports right now.'), 429);
    posts.push(now);
    let form: Record<string, string | File>;
    try {
      form = (await c.req.parseBody()) as Record<string, string | File>;
    } catch (err) {
      ignore(err, 'help page: the form could not be read', {}, 'debug');
      return c.html(notSentPage(contacts, 'The form did not arrive in one piece.'), 400);
    }
    const text = (k: string, max: number) => (typeof form[k] === 'string' ? (form[k] as string).trim().slice(0, max) : '');
    const doing = PAGE_DOING.find(([v]) => v === text('doing', 20)) ?? PAGE_DOING[PAGE_DOING.length - 1]!;
    const happened = PAGE_HAPPENED.find(([v]) => v === text('happened', 20)) ?? PAGE_HAPPENED[PAGE_HAPPENED.length - 1]!;
    const given = normalizeReferenceCode(text('code', 20));
    const existing = given ? help.store.getCaseByCode(given) : null;
    let code = given && !existing ? given : '';
    for (let i = 0; !code && i < 20; i++) {
      const made = makeReferenceCode({ atMs: now, deviceId: 'WP' });
      if (!help.store.getCaseByCode(made)) code = made;
    }
    const user = auth.getUserFromContext(c);
    const name = text('name', 80);
    const words = [`What they were doing: ${doing[1]}`, `What happened: ${happened[2]}`, ...(name ? [`Name given: ${name}`] : []), ...(text('words', 2000) ? [text('words', 2000)] : [])].join('\n');
    try {
      if (existing) {
        // A code from Halley (the person read it off a screen): this adds to that case
        help.store.addMessage(existing.id, 'system', `From the help page:\n${words}`);
        return c.html(sentPage(existing.code, contacts), 201);
      }
      await help.createCase(
        {
          code,
          moment: HELP_SITUATIONS[happened[1]].moment,
          source: 'help_page',
          situation: happened[1],
          evidence: {},
          answers: [],
          words,
          sentByPerson: true,
        },
        user,
      );
    } catch (err) {
      if (err instanceof HelpDiskFullError) return c.html(notSentPage(contacts, err.message), 507);
      throw err;
    }
    return c.html(sentPage(code, contacts), 201);
  });

  // ---- outages, for the board (and the one message drafted for Joy) ----

  app.get(`${base}/outages`, auth.requireAuth, (c) => {
    const user = c.get('user');
    if (!isHelpEditorOrAdmin(user)) return c.json({ error: 'Only editors and admins can see outages.' }, 403);
    return c.json({ outages: help.outages.list(10).map((o) => help.outages.view(o)) });
  });

  // ---- the office card: printed for these contacts? (re-offered when they change) ----

  app.get(`${base}/office-card`, auth.requireAdmin, (c) => {
    const current = officeCardHash(help.contacts(), ctx.config.publicUrl);
    const printed = help.store.getSetting('office_card_hash');
    return c.json({ current, printed, stale: printed !== current, helpPageUrl: `${ctx.config.publicUrl.replace(/\/$/, '')}${HELP_PAGE_PATH}` });
  });
  app.post(`${base}/office-card/printed`, auth.requireAdmin, (c) => {
    const current = officeCardHash(help.contacts(), ctx.config.publicUrl);
    help.store.setSetting('office_card_hash', current);
    return c.json({ current, printed: current, stale: false, helpPageUrl: `${ctx.config.publicUrl.replace(/\/$/, '')}${HELP_PAGE_PATH}` });
  });
}
