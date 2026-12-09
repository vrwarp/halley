/**
 * The improved UI at its own address (docs/self-improvement-plan.md, sections 3 and 16).
 *
 * `/next/` serves the web bundle of the developer's current build from the builds volume, as
 * static files only: nothing from a build ever runs in the control plane. The root address keeps
 * serving the control plane's own bundle (static.ts).
 *
 * Which address a person lands on is decided here for document requests, where the session cookie
 * is available: **the side belongs to the draft**, so a link that names a draft goes to the
 * draft's side; otherwise the person's own setting decides.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BUILD_META_FILE,
  BUILD_WEB_DIST,
  CANARY_STATE_FILE,
  CanaryStateSchema,
  CURRENT_BUILD_FILE,
  CurrentBuildSchema,
  IMPROVED_WEB_BASE,
  type CanaryState,
  type CurrentBuild,
} from '@halley/shared';
import type { Context } from 'hono';
import { type App, type ControlPlaneContext, type Env } from './control-plane-context.js';
import { normalizeSide } from './db.js';
import { ignore, logger } from './log.js';

const PREFIX = IMPROVED_WEB_BASE; // '/next/'
const PREFIX_BARE = PREFIX.replace(/\/$/, ''); // '/next'

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

/** A request for one of these that finds no file is a 404, never the app's index page. */
const ASSET_EXT_RE = /\.(?:js|mjs|ts|css|map|wasm|webp|png|jpg|jpeg|svg|ico|woff2?|webmanifest|json|txt)$/i;

export interface NextBundleInfo {
  buildId: string;
  /** Absolute directory of the bundle (`<builds dir>/<build path>/packages/web/dist`). */
  webRoot: string;
  indexHtml: string;
}

/**
 * The web bundle of the build the improved version runs: the one `current.json` names, unless the
 * canary launcher marked that build as failed and returned to an earlier one (`canary-state.json`);
 * then the earlier build's bundle is served, so the UI and the host behind it stay the same build.
 * Both files are re-read whenever they change on disk (checked per request with a `stat` each), so
 * a new build is served without a restart.
 */
export class NextBundle {
  private cached: { stamp: string; info: NextBundleInfo | null } | null = null;

  constructor(private readonly buildsDir: string) {}

  async current(): Promise<NextBundleInfo | null> {
    const currentFile = path.join(this.buildsDir, CURRENT_BUILD_FILE);
    let stamp: string;
    try {
      const st = await fs.stat(currentFile);
      stamp = `${st.mtimeMs}:${st.size}:${st.ino}|${await this.stateStamp()}`;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        ignore(err, 'next: reading current.json failed', { currentFile });
      }
      this.cached = null;
      return null;
    }
    if (this.cached?.stamp === stamp) return this.cached.info;
    const info = await this.load(currentFile);
    this.cached = { stamp, info };
    return info;
  }

  private async stateStamp(): Promise<string> {
    try {
      const st = await fs.stat(path.join(this.buildsDir, CANARY_STATE_FILE));
      return `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') ignore(err, 'next: reading canary-state.json failed');
      return '';
    }
  }

  private async canaryState(): Promise<CanaryState | null> {
    try {
      const parsed = CanaryStateSchema.safeParse(JSON.parse(await fs.readFile(path.join(this.buildsDir, CANARY_STATE_FILE), 'utf8')));
      return parsed.success ? parsed.data : null;
    } catch (err) {
      // No launcher yet, or the file is being replaced: current.json alone decides
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') ignore(err, 'next: canary-state.json could not be read', {}, 'debug');
      return null;
    }
  }

  /**
   * The build to serve instead of one the launcher refused: the build it runs now, when that is a
   * build of the developer (not the image's own code, which is the normal bundle).
   */
  private async fallbackBuild(state: CanaryState): Promise<CurrentBuild | null> {
    if (!/^[A-Za-z0-9._-]+$/.test(state.running) || state.running.startsWith('.')) return null;
    try {
      const meta = CurrentBuildSchema.safeParse(
        JSON.parse(await fs.readFile(path.join(this.buildsDir, state.running, BUILD_META_FILE), 'utf8')),
      );
      return meta.success && meta.data.buildId === state.running ? meta.data : null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') ignore(err, 'next: the running build has no readable meta file', { buildId: state.running });
      return null;
    }
  }

  private async load(currentFile: string): Promise<NextBundleInfo | null> {
    let build: CurrentBuild;
    try {
      const parsed = CurrentBuildSchema.safeParse(JSON.parse(await fs.readFile(currentFile, 'utf8')));
      if (!parsed.success) {
        logger.warn('next: current.json is not a valid build entry; serving no improved UI', {
          issue: parsed.error.issues[0]?.message,
        });
        return null;
      }
      build = parsed.data;
    } catch (err) {
      ignore(err, 'next: current.json could not be read; serving no improved UI', { currentFile });
      return null;
    }
    const state = await this.canaryState();
    if (state?.failed.includes(build.buildId)) {
      const earlier = await this.fallbackBuild(state);
      logger.warn('next: the launcher refused the current build; serving the UI of the build it runs instead', {
        refused: build.buildId,
        running: state.running,
        served: earlier?.buildId ?? null,
      });
      if (!earlier) return null;
      build = earlier;
    }
    // The build path is relative to the builds directory and must stay inside it
    const root = path.resolve(this.buildsDir);
    const webRoot = path.resolve(root, build.path, BUILD_WEB_DIST);
    if (path.isAbsolute(build.path) || !webRoot.startsWith(root + path.sep)) {
      logger.warn('next: current.json names a build outside the builds directory; ignoring it', { path: build.path });
      return null;
    }
    try {
      const indexHtml = await fs.readFile(path.join(webRoot, 'index.html'), 'utf8');
      logger.info('next: serving the improved UI of a new build', { buildId: build.buildId });
      return { buildId: build.buildId, webRoot, indexHtml };
    } catch (err) {
      ignore(err, 'next: the current build has no web bundle; serving no improved UI', { webRoot });
      return null;
    }
  }

  /** `index.html` of the current improved bundle ('' when there is none): part of the SW version. */
  async indexHtml(): Promise<string> {
    return (await this.current())?.indexHtml ?? '';
  }
}

/** The manifest of the improved bundle, installed as its own app under `/next/`. */
export function rewriteManifestForNext(raw: string): string {
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(raw) as Record<string, unknown>;
  } catch (err) {
    ignore(err, 'next: the improved bundle manifest is not valid JSON; serving it as built');
    return raw;
  }
  const underPrefix = (v: unknown) =>
    typeof v === 'string' && v.startsWith('/') && !v.startsWith(PREFIX) ? `${PREFIX}${v.slice(1)}` : v;
  manifest.id = PREFIX;
  manifest.start_url = PREFIX;
  manifest.scope = PREFIX;
  if (Array.isArray(manifest.icons)) {
    manifest.icons = manifest.icons.map((icon) =>
      icon && typeof icon === 'object' ? { ...icon, src: underPrefix((icon as { src?: unknown }).src) } : icon,
    );
  }
  return JSON.stringify(manifest, null, 2);
}

/**
 * Resolves a request path under `/next/` to a file inside `webRoot`, or null when it would leave
 * it (or cannot be decoded).
 */
export function resolveNextFile(webRoot: string, requestPath: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(requestPath.slice(PREFIX.length));
  } catch (err) {
    if (!(err instanceof URIError)) throw err;
    return null;
  }
  if (rel.includes('\0') || rel.includes('\\')) return null;
  const root = path.resolve(webRoot);
  const file = path.resolve(root, rel);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  return file;
}

function cacheControlFor(rel: string): string {
  if (rel.startsWith('assets/')) return 'public, max-age=31536000, immutable';
  if (rel.startsWith('icons/') || /^(favicon\.(ico|svg)|apple-touch-icon\.png)$/.test(rel)) return 'public, max-age=86400';
  return 'no-cache';
}

const isPreviewReferer = (c: Context) => /\/(?:p|__halley_p)\/[^/?#]+/.test(c.req.header('referer') || '');

/** Registers `/next/` and the landing redirects. Must be registered before the root static files. */
export function register(app: App, ctx: ControlPlaneContext) {
  const { config, db, auth, routingDriver } = ctx;
  const bundle = new NextBundle(config.buildsDir);
  ctx.nextBundle = bundle;
  const enabled = config.improvementsLevel === 'full';

  const query = (c: Context) => {
    const i = c.req.url.indexOf('?');
    return i === -1 ? '' : c.req.url.slice(i).replace(/#.*$/, '');
  };
  const toRoot = (c: Context) => c.redirect(`/${query(c)}`, 302);
  const toNext = (c: Context) => c.redirect(`${PREFIX}${query(c)}`, 302);

  /** Side of the draft a link names (`?session=<id>`), when the person may see that draft. */
  const linkedDraftSide = (c: Context<Env>, user: { id: string }) => {
    const sessionId = c.req.query('session');
    if (!sessionId) return null;
    const session = db.getVisibleSession(sessionId, user);
    return session ? normalizeSide(session.side) : null;
  };

  /** The canary answers, asked with a short deadline: a landing page never waits for a dead host. */
  const canaryReachable = async (): Promise<boolean> => {
    if (!routingDriver) return false;
    const settled = new AbortController();
    let reachable = false;
    const asked = routingDriver
      .getCanaryReachability()
      .then((r) => {
        reachable = r === 'ok';
      })
      .finally(() => settled.abort());
    await Promise.race([asked, ctx.clock.sleep(1_500, settled.signal)]);
    return reachable;
  };

  // Landing on the root address: a link to an improved draft, or a person who switched, goes to /next/
  app.get('/', async (c, next) => {
    if (!enabled || isPreviewReferer(c)) return next();
    const user = auth.getUserFromContext(c);
    if (!user) return next();
    if (!(await bundle.current())) return next();
    const draftSide = linkedDraftSide(c, user);
    if (draftSide === 'improved') return toNext(c);
    if (draftSide === 'normal') return next();
    if (db.getUserSide(user.id) !== 'improved') return next();
    return (await canaryReachable()) ? toNext(c) : next();
  });

  app.get(PREFIX_BARE, (c, next) => {
    if (isPreviewReferer(c)) return next();
    return enabled ? toNext(c) : toRoot(c);
  });

  app.get(`${PREFIX}*`, async (c, next) => {
    // A preview page whose own site has a /next/ address keeps going to the preview
    if (isPreviewReferer(c)) return next();
    if (!enabled) return toRoot(c);
    const current = await bundle.current();
    if (!current) return toRoot(c);

    const reqPath = c.req.path;
    const file = resolveNextFile(current.webRoot, reqPath);
    if (!file) return c.notFound();
    const rel = path.relative(current.webRoot, file).split(path.sep).join('/');

    const serveIndex = async () => {
      // A document request: decide which address this person and this link belong to
      const user = auth.getUserFromContext(c);
      if (!user) return toRoot(c);
      const draftSide = linkedDraftSide(c, user);
      if (draftSide === 'normal') return toRoot(c);
      if (draftSide === null && db.getUserSide(user.id) !== 'improved') return toRoot(c);
      return new Response(current.indexHtml, {
        status: 200,
        headers: { 'Content-Type': CONTENT_TYPES['.html']!, 'Cache-Control': 'no-cache' },
      });
    };

    if (rel === '' || rel === 'index.html') return serveIndex();
    try {
      const st = await fs.stat(file);
      // A link inside the bundle must not lead out of it
      const real = st.isFile() ? await fs.realpath(file) : file;
      const realRoot = await fs.realpath(current.webRoot);
      if (st.isFile() && real !== realRoot && !real.startsWith(realRoot + path.sep)) return c.notFound();
      if (st.isFile()) {
        const ext = path.extname(file).toLowerCase();
        const body =
          rel === 'manifest.webmanifest'
            ? rewriteManifestForNext(await fs.readFile(file, 'utf8'))
            : new Uint8Array(await fs.readFile(file));
        return new Response(body, {
          status: 200,
          headers: {
            'Content-Type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
            'Cache-Control': cacheControlFor(rel),
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        ignore(err, 'next: reading a bundle file failed', { rel });
        return c.notFound();
      }
    }
    // Never the index page (text/html) for a missing asset
    if (ASSET_EXT_RE.test(reqPath)) return c.notFound();
    return serveIndex();
  });

  return { nextBundle: bundle };
}
