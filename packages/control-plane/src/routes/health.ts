import fs from 'node:fs/promises';
import path from 'node:path';
import { ignore } from '../log.js';
import { renderHalleyServiceWorker } from '../proxy/preview-proxy.js';
import { type App, type ControlPlaneContext } from '../control-plane-context.js';

/** The built files the page at `/help` loads (its script, the chunks it imports, their styles), from Vite's manifest. */
export async function helpPageAssets(webDistDir: string): Promise<string[]> {
  type Entry = { file: string; css?: string[]; imports?: string[] };
  const manifest = JSON.parse(await fs.readFile(path.join(webDistDir, '.vite', 'manifest.json'), 'utf8')) as Record<string, Entry>;
  const files = new Set<string>();
  const add = (key: string) => {
    const e = manifest[key];
    if (!e || files.has(`/${e.file}`)) return;
    files.add(`/${e.file}`);
    for (const css of e.css ?? []) files.add(`/${css}`);
    for (const next of e.imports ?? []) add(next);
  };
  add('help.html');
  return [...files];
}

/** Registers the health/readiness routes and the preview Service Worker script. */
export function register(app: App, ctx: ControlPlaneContext) {
  const { config, db, driver } = ctx;
  // Unified preview-isolation + PWA app-shell Service Worker. The version is derived from the SW
  // source and the built index.html so every web deploy rolls the app-shell cache.
  app.get('/halley-preview-sw.js', async () => {
    let indexHtml = '';
    try {
      indexHtml = await fs.readFile(path.join(config.webDistDir, 'index.html'), 'utf8');
    } catch (err) {
      ignore(err, 'service worker: web dist index.html not found (dev mode)', { webDistDir: config.webDistDir }, 'debug');
    }
    // Halley Help's broken-day page and the built files it needs (decision 58: one build; the
    // build's manifest names them): the Service Worker keeps them for when Halley is down
    const helpPage = await fs.readFile(path.join(config.webDistDir, 'help.html'), 'utf8').catch((err: unknown) => {
      ignore(err, 'service worker: the help page is not built (dev mode)', {}, 'debug');
      return '';
    });
    const helpAssets = await helpPageAssets(config.webDistDir).catch((err: unknown) => {
      ignore(err, 'service worker: no build manifest for the help page (dev mode)', {}, 'debug');
      return [];
    });
    return new Response(renderHalleyServiceWorker(indexHtml, helpPage, helpAssets), {
      status: 200,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Service-Worker-Allowed': '/',
      },
    });
  });

  // Liveness: cheap (one cached `SELECT 1`), no network. Use for restart decisions.
  app.get('/api/health', (c) => {
    const dbOk = db.ping();
    const buildSha = (process.env.HALLEY_BUILD_SHA || '').trim() || null;
    return c.json(
      { ok: dbOk, db: dbOk ? 'ok' : 'unavailable', repo: config.repo, baseBranch: config.baseBranch, buildSha },
      dbOk ? 200 : 503,
    );
  });

  // Readiness: db + workspaces supervisor (cached health sample, single-flight). Use for routing.
  app.get('/api/health/ready', async (c) => {
    const dbOk = db.ping();
    const supervisor = driver.getSupervisorReadiness
      ? await driver.getSupervisorReadiness()
      : { ok: true, skipped: true as const };
    const ok = dbOk && supervisor.ok;
    return c.json(
      { ok, db: dbOk ? 'ok' : 'unavailable', supervisor, schemaVersion: dbOk ? db.schemaVersion() : null },
      ok ? 200 : 503,
    );
  });

  /** Email section: handoff facts + live values. Email problems are warnings, never errors. */
  const emailSection = async () => {
    if (!ctx.email) return null;
    const st = await ctx.email.status();
    return {
      handoff: {
        tenantId: st.settings.tenantId || null,
        appId: st.settings.clientId || null,
        mailbox: st.settings.mailbox || null,
        credential: st.cert.active ? `certificate ${st.cert.active.thumbprint} (expires ${st.cert.active.notAfter.slice(0, 10)})` : null,
        renew: 'Admin → Email → Rotate certificate',
        afterTenantChanges: 'Run setup-mail.ps1 again',
        alertRecipients: st.alertRecipients.map((a) => a.email),
        staffEditors: st.staffEditors.map((u) => u.email),
      },
      mode: st.mode,
      connected: st.configured,
      lastHealthyPoll: st.lastPollOkAt,
      oldestUnprocessedMinutes: st.oldestUnprocessedMinutes,
      held: st.heldCount,
      pendingReview: st.pendingReviewCount,
      junk: st.junkCount,
      webhook: st.webhook,
      warnings: st.warnings,
    };
  };

  /**
   * The optional narrow Actions token behind Retry deploy / Try publishing again. Checked without
   * starting anything, at most every 10 minutes. Unset is fine (Halley then reopens its PR to
   * restart CI, and failed deploys are re-run from GitHub's Actions tab).
   */
  let actionsTokenCache: { at: number; value: { configured: boolean; ok: boolean; detail: string } } | null = null;
  const githubActionsSection = async () => {
    if (!config.actionsGithubToken) {
      return { configured: false, ok: true, detail: 'HALLEY_ACTIONS_GITHUB_TOKEN is not set: Retry deploy only re-checks; failed deploys are re-run from GitHub.' };
    }
    if (actionsTokenCache && Date.now() - actionsTokenCache.at < 10 * 60_000) return actionsTokenCache.value;
    const t = await ctx.github.testActionsToken();
    const value = { configured: true, ok: t.ok, detail: t.detail };
    actionsTokenCache = { at: Date.now(), value };
    return value;
  };

  app.get('/api/health/doctor', async (c) => {
    const email = await emailSection();
    const githubActions = await githubActionsSection().catch((err) => {
      ignore(err, 'doctor: checking the Actions token failed');
      return { configured: true, ok: false, detail: 'Could not check HALLEY_ACTIONS_GITHUB_TOKEN.' };
    });
    const actionsWarnings = githubActions.ok ? [] : [`GitHub Actions token: ${githubActions.detail}`];
    if (driver.runDoctorChecks) {
      const report = await driver.runDoctorChecks();
      const withEmail = {
        ...report,
        warnings: [...report.warnings, ...(email ? email.warnings.map((w) => `Email: ${w}`) : []), ...actionsWarnings],
        ...(email ? { email } : {}),
        githubActions,
      };
      return c.json(withEmail, report.ok ? 200 : 503);
    }
    return c.json({
      ok: true,
      warnings: [...(email ? email.warnings.map((w) => `Email: ${w}`) : []), ...actionsWarnings],
      errors: [],
      email,
      githubActions,
      details: {
        workspaceHostUrl: config.workspaceHostUrl || '(local)',
        dataDir: config.dataDir,
        buildSha: (process.env.HALLEY_BUILD_SHA || '').trim() || null,
      },
    });
  });
}
