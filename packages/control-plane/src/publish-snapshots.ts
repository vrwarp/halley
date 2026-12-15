import fs from 'node:fs/promises';
import path from 'node:path';
import type { PublishSnapshotDto, VisualDiffPageDto } from '@halley/shared';
import { realClock, type Clock, type TimerHandle } from './clock.js';
import { resolveLiveSiteUrl, type HalleyConfig } from './config.js';
import type { ControlPlaneDb } from './db.js';
import type { WorkspaceDriver } from './drivers/workspace-driver.js';
import { ignore, logger } from './log.js';
import type { ScreenshotService, ScreenshotViewport } from './screenshot-service.js';
import { sessionPreviewBase } from './proxy/preview-proxy.js';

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
export type PublishSnapshotManifest = PublishSnapshotDto;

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
}

export class PublishSnapshotService {
  private readonly root: string;
  private readonly clock: Clock;
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(private readonly deps: PublishSnapshotDeps) {
    this.root = path.join(deps.config.dataDir, 'publish-snapshots');
    this.clock = deps.clock ?? realClock;
  }

  static fileUrl(sessionId: string, name: string): string {
    return `/api/sessions/${encodeURIComponent(sessionId)}/publish-snapshot/files/${name}`;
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

    const qs = new URLSearchParams({ baseRef: `origin/${session.base_branch}` });
    const metaRes = await this.deps.runnerFetch(`${ep.runnerUrl}/internal/review?${qs.toString()}`, {
      signal: this.clock.timeoutSignal(20_000),
    });
    if (!metaRes.ok) throw new Error(`runner review metadata failed (HTTP ${metaRes.status})`);
    const meta = (await metaRes.json()) as {
      cards?: Array<{ route?: string }>;
      targetRoutes?: string[];
      draftFiles?: string[];
      mergedFromLiveFiles?: string[];
      astroReady?: boolean;
      previewBase?: string;
      liveSiteUrl?: string | null;
      baseSha?: string;
    };
    if (meta.astroReady === false || !ep.astroUrl) throw new Error('preview server is not ready');

    const cards = meta.cards ?? [];
    const routes =
      Array.isArray(meta.targetRoutes) && meta.targetRoutes.length > 0
        ? meta.targetRoutes.slice(0, 4)
        : [...new Set([...cards.map((c) => c.route || '/'), ...(cards.length === 0 ? ['/'] : [])])].slice(0, 4);
    const baseSuffix = ep.astroBase === '/' ? '' : ep.astroBase.replace(/\/$/, '');
    const previewBase = meta.previewBase || `${sessionPreviewBase(session)}${baseSuffix}`;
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
      };
      await fs.writeFile(path.join(tmp, 'manifest.json'), JSON.stringify(manifest));
      await fs.rm(dir, { recursive: true, force: true });
      await fs.rename(tmp, dir);
      logger.info('publish snapshot: captured', { sessionId, routes: routes.length, images: n });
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
        ? PublishSnapshotService.fileUrl(sessionId, value.slice(FILE_REF_PREFIX.length))
        : value,
    );
    return manifest;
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
