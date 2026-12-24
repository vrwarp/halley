import fs from 'node:fs/promises';
import path from 'node:path';
import type { PublishSnapshotDto, VisualDiffPageDto } from '@halley/shared';
import { realClock, type Clock, type TimerHandle } from './clock.js';
import { resolveLiveSiteUrl, type HalleyConfig } from './config.js';
import type { ControlPlaneDb } from './db.js';
import type { WorkspaceDriver } from './drivers/workspace-driver.js';
import { ignore, logger } from './log.js';
import type { ScreenshotService, ScreenshotViewport } from './screenshot-service.js';

/**
 * Durable "before vs after" screenshots of a publication.
 *
 * Captured while a publish is in flight (after the pre-push checks pass, before the live site
 * changes), so the archive view can show exactly what the publication changed long after the
 * workspace is gone. The regular Live-vs-Draft review cannot do this for an archive: once
 * published, the live site already contains the change.
 *
 * Layout: `<dataDir>/publish-snapshots/<sessionId>/manifest.json` plus one image file per
 * screenshot. In the manifest every `*DataUrl` field holds `snapshot-file:<name>`; `load()`
 * rewrites those to the URL the image is served from.
 */
export type PublishSnapshotManifest = PublishSnapshotDto & {
  /** Ready snapshots only: the draft content the pictures show (see `draftContentKey`). */
  contentKey?: string;
};

/** Names a draft's exact content and the live version it is based on; null when it can't be pinned down. */
export function draftContentKey(meta: { treeSha?: string | null; baseSha?: string | null }): string | null {
  return meta.treeSha ? `${meta.treeSha}:${meta.baseSha ?? ''}` : null;
}

/** Saved "ready" pictures are not used after this long (the live site may have moved on). */
export const READY_SNAPSHOT_MAX_AGE_MS = 7 * 86_400_000;

const FILE_REF_PREFIX = 'snapshot-file:';
const DATA_URL_RE = /^data:(image\/[a-z0-9.+-]+);base64,/i;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_FILE_RE = /^\d{1,5}\.(png|jpg|webp)$/;
const EXT_BY_TYPE: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const TYPE_BY_EXT: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const VIEWPORTS: ScreenshotViewport[] = ['desktop', 'mobile'];

/** Walks every `*DataUrl` string field (at any depth) and replaces it with `map(value)`. */
function mapDataUrlFields(value: unknown, map: (v: string) => string | undefined): void {
  if (Array.isArray(value)) {
    for (const item of value) mapDataUrlFields(item, map);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    const field = obj[key];
    if (typeof field === 'string') {
      if (!key.endsWith('DataUrl')) continue;
      const next = map(field);
      if (next === undefined) delete obj[key];
      else obj[key] = next;
    } else if (field && typeof field === 'object') {
      mapDataUrlFields(field, map);
    }
  }
}

export interface PublishSnapshotDeps {
  config: HalleyConfig;
  db: ControlPlaneDb;
  driver: WorkspaceDriver;
  screenshotService: ScreenshotService;
  runnerFetch: (url: string, init?: RequestInit) => Promise<Response>;
  clock?: Clock;
  /**
   * 'publish' (default): what a publication changed, for the archive. 'ready': the publish window's
   * pictures, taken as soon as an emailed request is done, and shown for as long as the draft stays
   * exactly the same.
   */
  purpose?: 'publish' | 'ready';
}

interface SnapshotMeta {
  cards?: Array<{ route?: string; status?: string }>;
  targetRoutes?: string[];
  draftFiles?: string[];
  mergedFromLiveFiles?: string[];
  astroReady?: boolean;
  previewBase?: string;
  liveSiteUrl?: string | null;
  baseSha?: string;
  treeSha?: string | null;
}

export class PublishSnapshotService {
  private readonly root: string;
  private readonly clock: Clock;
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(private readonly deps: PublishSnapshotDeps) {
    this.root = path.join(deps.config.dataDir, `${this.purpose}-snapshots`);
    this.clock = deps.clock ?? realClock;
  }

  private get purpose(): 'publish' | 'ready' {
    return this.deps.purpose ?? 'publish';
  }

  private fileUrl(sessionId: string, name: string, capturedAt: string): string {
    // File names repeat between captures: the capture time keeps a cached older picture from showing
    const version = this.purpose === 'ready' ? `?v=${Date.parse(capturedAt)}` : '';
    return `/api/sessions/${encodeURIComponent(sessionId)}/${this.purpose}-snapshot/files/${name}${version}`;
  }

  private dirFor(sessionId: string): string | null {
    return SAFE_ID_RE.test(sessionId) ? path.join(this.root, sessionId) : null;
  }

  isCapturing(sessionId: string): boolean {
    return this.inflight.has(sessionId);
  }

  /** Starts a best-effort capture in the background (never throws; a newer call replaces older output). */
  start(sessionId: string): void {
    if (this.inflight.has(sessionId)) return;
    const p = this.capture(sessionId)
      .catch((err) => ignore(err, 'publish snapshot: capture failed', { sessionId }))
      .finally(() => {
        if (this.inflight.get(sessionId) === p) this.inflight.delete(sessionId);
      });
    this.inflight.set(sessionId, p);
  }

  /** Waits (bounded) for an in-flight capture, e.g. before the workspace it renders is stopped. */
  async waitFor(sessionId: string, timeoutMs: number): Promise<void> {
    const p = this.inflight.get(sessionId);
    if (!p) return;
    let timer: TimerHandle | null = null;
    await Promise.race([
      p,
      new Promise<void>((resolve) => {
        timer = this.clock.setTimeout(resolve, timeoutMs);
      }),
    ]);
    this.clock.clearTimeout(timer);
  }

  private async capture(sessionId: string): Promise<void> {
    const dir = this.dirFor(sessionId);
    const session = this.deps.db.getSession(sessionId);
    if (!dir || !session) return;
    const ep = await this.deps.driver.ensureRunning(session);

    const readMeta = async (): Promise<SnapshotMeta> => {
      const qs = new URLSearchParams({ baseRef: `origin/${session.base_branch}` });
      const metaRes = await this.deps.runnerFetch(`${ep.runnerUrl}/internal/review?${qs.toString()}`, {
        signal: this.clock.timeoutSignal(20_000),
      });
      if (!metaRes.ok) throw new Error(`runner review metadata failed (HTTP ${metaRes.status})`);
      return (await metaRes.json()) as SnapshotMeta;
    };
    let meta = await readMeta();
    const ready = this.purpose === 'ready';
    if (ready) {
      if (meta.treeSha === undefined) return; // an older workspace, which can't name its content
      // Right after the agent's turn: the checkpoint may still be on its way, or the preview starting
      for (let i = 0; i < 15 && (meta.treeSha === null || meta.astroReady === false); i++) {
        await this.clock.sleep(2_000);
        meta = await readMeta();
      }
      if (!draftContentKey(meta)) throw new Error('the draft has edits that are not in a checkpoint');
    }
    if (meta.astroReady === false || !ep.astroUrl) throw new Error('preview server is not ready');

    const cards = meta.cards ?? [];
    const routes =
      Array.isArray(meta.targetRoutes) && meta.targetRoutes.length > 0
        ? meta.targetRoutes.slice(0, 4)
        : [...new Set([...cards.map((c) => c.route || '/'), ...(cards.length === 0 ? ['/'] : [])])].slice(0, 4);
    const baseSuffix = ep.astroBase === '/' ? '' : ep.astroBase.replace(/\/$/, '');
    const previewBase = meta.previewBase || `/p/${session.id}${baseSuffix}`;
    const draftBaseUrl = `${ep.astroUrl.replace(/\/$/, '')}${previewBase}`;
    const liveBaseUrl = resolveLiveSiteUrl(this.deps.config, meta.liveSiteUrl);
    const baseSha = meta.baseSha ?? session.base_sha ?? null;
    const liveTimestamp = new Date(this.clock.now()).toLocaleString();

    const pages = {} as Record<ScreenshotViewport, VisualDiffPageDto[]>;
    // Sequential viewports: the screenshot service is shared with interactive reviews
    for (const viewport of VIEWPORTS) {
      this.deps.driver.deferSpeculativeBuilds?.(30_000);
      pages[viewport] = await this.deps.screenshotService.captureLiveVsDraftPages({
        routes,
        draftFiles: meta.draftFiles ?? [],
        mergedFromLiveFiles: meta.mergedFromLiveFiles ?? [],
        draftBaseUrl,
        liveBaseUrl,
        baseSha,
        viewport,
        liveTimestamp,
      });
    }

    let contentKey: string | undefined;
    if (ready) {
      contentKey = draftContentKey(meta)!;
      if (draftContentKey(await readMeta()) !== contentKey) throw new Error('the draft changed while its pictures were taken');
      // Keep only complete pictures; the publish window takes the others itself. A new page has no live one.
      const isNew = new Set(cards.filter((c) => c.status === 'added' || c.status === 'untracked').map((c) => c.route));
      for (const viewport of VIEWPORTS) {
        pages[viewport] = pages[viewport].filter((p) => {
          const shot = p.shots?.[viewport];
          return shot?.draftScreenshotDataUrl && (shot.liveScreenshotDataUrl || !liveBaseUrl || isNew.has(p.route));
        });
      }
    }

    // Write images + manifest to a temp dir, then swap it in atomically
    await fs.mkdir(this.root, { recursive: true });
    const tmp = await fs.mkdtemp(path.join(this.root, `.tmp-${sessionId}-`));
    try {
      let n = 0;
      const writes: Promise<void>[] = [];
      mapDataUrlFields(pages, (value) => {
        const m = DATA_URL_RE.exec(value);
        const ext = m ? EXT_BY_TYPE[m[1]!.toLowerCase()] : undefined;
        if (!m || !ext) return undefined;
        const name = `${n++}.${ext}`;
        writes.push(fs.writeFile(path.join(tmp, name), Buffer.from(value.slice(m[0].length), 'base64')));
        return `${FILE_REF_PREFIX}${name}`;
      });
      await Promise.all(writes);
      const manifest: PublishSnapshotManifest = {
        version: 1,
        capturedAt: new Date(this.clock.now()).toISOString(),
        routes,
        baseSha,
        pages,
        contentKey,
      };
      await fs.writeFile(path.join(tmp, 'manifest.json'), JSON.stringify(manifest));
      await fs.rm(dir, { recursive: true, force: true });
      await fs.rename(tmp, dir);
      logger.info(`${this.purpose} snapshot: captured`, { sessionId, routes: routes.length, images: n });
    } catch (err) {
      await fs.rm(tmp, { recursive: true, force: true }).catch((rmErr) =>
        ignore(rmErr, 'publish snapshot: removing temp dir failed', { sessionId }, 'debug'),
      );
      throw err;
    }
  }

  /** The stored snapshot with image fields rewritten to served URLs, or null when none exists. */
  async load(sessionId: string): Promise<PublishSnapshotManifest | null> {
    const dir = this.dirFor(sessionId);
    if (!dir) return null;
    let raw: string;
    try {
      raw = await fs.readFile(path.join(dir, 'manifest.json'), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    const manifest = JSON.parse(raw) as PublishSnapshotManifest;
    mapDataUrlFields(manifest.pages, (value) =>
      value.startsWith(FILE_REF_PREFIX)
        ? this.fileUrl(sessionId, value.slice(FILE_REF_PREFIX.length), manifest.capturedAt)
        : value,
    );
    return manifest;
  }

  /** A route's saved pictures, if they show exactly this draft content. */
  async loadPage(sessionId: string, contentKey: string, viewport: ScreenshotViewport, route: string): Promise<VisualDiffPageDto | null> {
    const manifest = await this.load(sessionId);
    if (!manifest || manifest.contentKey !== contentKey) return null;
    if (this.clock.now() - Date.parse(manifest.capturedAt) > READY_SNAPSHOT_MAX_AGE_MS) return null;
    return manifest.pages[viewport].find((p) => p.route === route) ?? null;
  }

  /**
   * One small picture of the change, for an email: from the first page (max 3 tried) that looks
   * different on a phone, where text stays readable, else on a computer.
   */
  async changePicture(sessionId: string, contentKey: string): Promise<Buffer | null> {
    const manifest = await this.load(sessionId);
    if (!manifest || manifest.contentKey !== contentKey) return null;
    const dataUrl = async (url: string | null | undefined): Promise<string | null> => {
      const file = url ? await this.readFile(sessionId, url.split('/').pop()!.split('?')[0]!) : null;
      return file ? `data:${file.contentType};base64,${file.bytes.toString('base64')}` : null;
    };
    for (const viewport of ['mobile', 'desktop'] as const) {
      for (const page of manifest.pages[viewport].slice(0, 3)) {
        const shot = page.shots?.[viewport];
        const draft = await dataUrl(shot?.draftScreenshotDataUrl);
        if (!draft) continue;
        const picture = await this.deps.screenshotService.renderChangePicture(await dataUrl(shot?.liveScreenshotDataUrl), draft);
        if (picture) return picture;
      }
    }
    return null;
  }

  /** Deletes snapshots captured longer ago than `maxAgeMs`. */
  async sweep(maxAgeMs: number): Promise<void> {
    let names: string[];
    try {
      names = await fs.readdir(this.root);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    for (const name of names) {
      if (this.inflight.size > 0 && name.startsWith('.tmp-')) continue;
      const dir = path.join(this.root, name);
      if (this.clock.now() - (await fs.stat(dir)).mtimeMs > maxAgeMs) await fs.rm(dir, { recursive: true, force: true });
    }
  }

  async readFile(sessionId: string, name: string): Promise<{ bytes: Buffer; contentType: string } | null> {
    const dir = this.dirFor(sessionId);
    if (!dir || !SAFE_FILE_RE.test(name)) return null;
    try {
      const bytes = await fs.readFile(path.join(dir, name));
      return { bytes, contentType: TYPE_BY_EXT[name.split('.').pop()!]! };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async remove(sessionId: string): Promise<void> {
    const dir = this.dirFor(sessionId);
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
}
