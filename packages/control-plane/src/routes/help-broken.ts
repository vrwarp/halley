/**
 * Halley Help on broken days (slice 5): the help page's settings (`/help-lite/config.json`, cached
 * on every device with the page), the one broken-day page at `/help` (decision 58: the app's own
 * build serves it, `help.html`; no server-rendered copy and no second form), outages for the board,
 * and the office card's address (decision 69: no "printed" mark).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { HELP_API_BASE, HELP_LITE_CONFIG, HELP_PAGE_PATH, type HelpLiteConfig } from '@halley/shared';
import { type App, type ControlPlaneContext } from '../control-plane-context.js';
import { practiceNow } from '../help/practice.js';
import { isHelpEditorOrAdmin, type HelpService } from '../help/service.js';
import { ignore } from '../log.js';

export function registerBrokenDays(app: App, ctx: ControlPlaneContext, help: HelpService): void {
  const { auth } = ctx;
  const base = HELP_API_BASE;

  const config = (): HelpLiteConfig => {
    const s = help.settings();
    return {
      v: 1,
      at: new Date(ctx.clock.now()).toISOString(),
      contacts: s.contacts,
      developerName: help.developerName(),
      repo: s.repoInUse,
      publicUrl: ctx.config.publicUrl,
      practice: practiceNow(),
    };
  };

  // The help page's settings: cached on the device with the page (the Service Worker keeps a copy)
  app.get(HELP_LITE_CONFIG, (c) => {
    c.header('Cache-Control', 'no-cache');
    return c.json(config());
  });

  // The one broken-day page (decision 58): built with the app (`help.html`); its scripts are the
  // build's own. The Service Worker keeps a copy for when Halley is down.
  app.get(HELP_PAGE_PATH, async (c) => {
    c.header('Cache-Control', 'no-cache');
    try {
      return c.html(await fs.readFile(path.join(ctx.config.webDistDir, 'help.html'), 'utf8'));
    } catch (err) {
      ignore(err, 'help page: help.html is not built (dev mode)', { webDistDir: ctx.config.webDistDir }, 'debug');
      return c.text('Halley Help: build packages/web to serve the help page.', 200);
    }
  });

  // ---- outages, for the board (and the one message drafted for Joy) ----

  app.get(`${base}/outages`, auth.requireAuth, (c) => {
    const user = c.get('user');
    if (!isHelpEditorOrAdmin(user)) return c.json({ error: 'Only editors and admins can see outages.' }, 403);
    return c.json({ outages: help.outages.list(10).map((o) => help.outages.view(o)) });
  });

  // ---- the office card: where its QR points (decision 69: no "printed" mark) ----

  app.get(`${base}/office-card`, auth.requireAdmin, (c) => c.json({ helpPageUrl: `${ctx.config.publicUrl.replace(/\/$/, '')}${HELP_PAGE_PATH}` }));
}
