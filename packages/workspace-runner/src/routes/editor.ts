import fs from 'node:fs/promises';
import path from 'node:path';
import {
  inlineEditingDisabledReason,
  inspectAstroElement,
  listSiteImages,
  mutateAstroElement,
  patchStaticSpan,
  resolveEditorRelFile,
  resolveRepoStylePresets,
  sha256,
  writeSiteImage,
  type ElementMutation,
} from '@halley/astro-dev-edit';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import sharp from 'sharp';
import { ignore, ignoreExpected, logger } from '../log.js';
import type { RunnerContext } from '../runner-context.js';

/** Max accepted `/__editor/upload-image` body; enforced on the raw stream before buffering. */
export const EDITOR_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const MAX_URL_LENGTH = 4096;
const MAX_ALT_LENGTH = 1000;

const isProtectedRelFile = (relFile: string) =>
  relFile.startsWith('..') || relFile === '.github' || relFile.startsWith('.github/');

const optionalString = (v: unknown, max: number): v is string | undefined =>
  v === undefined || (typeof v === 'string' && v.length <= max);
const optionalPresetId = (v: unknown): v is string | null | undefined =>
  v === undefined || v === null || (typeof v === 'string' && v.length >= 1 && v.length <= 40);
const optionalEnum = <T extends string>(v: unknown, values: readonly T[]): v is T | null | undefined =>
  v === undefined || v === null || (typeof v === 'string' && (values as readonly string[]).includes(v));

/**
 * Explicit validation of the `/__editor/mutate` payload (the type alone is not a runtime check).
 * Returns the mutation or an error message.
 */
export function parseElementMutation(raw: unknown): ElementMutation | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'Missing mutation payload';
  const m = raw as Record<string, unknown>;
  switch (m.kind) {
    case 'set-link':
      if (typeof m.href !== 'string' || m.href.length > MAX_URL_LENGTH) return 'set-link requires a string href';
      if (m.openInNewTab !== undefined && typeof m.openInNewTab !== 'boolean') return 'openInNewTab must be a boolean';
      return { kind: 'set-link', href: m.href, openInNewTab: m.openInNewTab as boolean | undefined };
    case 'set-image':
      if (!optionalString(m.src, MAX_URL_LENGTH)) return 'set-image src must be a string';
      if (!optionalString(m.alt, MAX_ALT_LENGTH)) return 'set-image alt must be a string';
      if (m.src === undefined && m.alt === undefined) return 'set-image requires src or alt';
      return { kind: 'set-image', src: m.src, alt: m.alt };
    case 'set-style':
      if (!optionalEnum(m.align, ['left', 'center', 'right'] as const)) return 'Invalid align';
      if (!optionalEnum(m.objectPosition, ['top', 'center', 'bottom', 'left', 'right'] as const)) {
        return 'Invalid objectPosition';
      }
      if (!optionalEnum(m.spacing, ['tight', 'normal', 'spacious'] as const)) return 'Invalid spacing';
      if (!optionalPresetId(m.font)) return 'Invalid font preset';
      if (!optionalPresetId(m.textSize)) return 'Invalid textSize preset';
      if (!optionalPresetId(m.textColor)) return 'Invalid textColor preset';
      return {
        kind: 'set-style',
        align: m.align,
        objectPosition: m.objectPosition,
        spacing: m.spacing,
        font: m.font,
        textSize: m.textSize,
        textColor: m.textColor,
      };
    case 'duplicate':
      return { kind: 'duplicate' };
    case 'delete':
      return { kind: 'delete' };
    case 'move':
      if (m.direction !== 'up' && m.direction !== 'down') return 'move requires direction up|down';
      return { kind: 'move', direction: m.direction };
    case 'add-block':
      if (!optionalEnum(m.blockKind, ['paragraph', 'heading', 'list-item', 'image'] as const) || !m.blockKind) {
        return 'Invalid blockKind';
      }
      if (!optionalString(m.imageSrc, MAX_URL_LENGTH)) return 'imageSrc must be a string';
      if (!optionalString(m.imageAlt, MAX_ALT_LENGTH)) return 'imageAlt must be a string';
      return { kind: 'add-block', blockKind: m.blockKind, imageSrc: m.imageSrc, imageAlt: m.imageAlt };
    default:
      return 'Unknown mutation kind';
  }
}

/** Re-encodes raster uploads to WebP (EXIF-oriented, metadata stripped, capped width); null keeps the original. */
async function convertUploadedImage(bytes: Buffer): Promise<{ bytes: Buffer; ext: string } | null> {
  try {
    const meta = await sharp(bytes).metadata();
    if (!meta.format || meta.format === 'svg' || meta.format === 'gif') return null;
    const webpBytes = await sharp(bytes)
      .rotate()
      .resize({ width: 2400, withoutEnlargement: true })
      .webp({ quality: 84 })
      .toBuffer();
    return { bytes: webpBytes, ext: '.webp' };
  } catch (err) {
    ignore(err, 'editor: image conversion failed; keeping original bytes');
    return null;
  }
}

/**
 * Single-writer inline editor endpoints (`/__editor/*`, also under the preview base). Registered
 * by createRunner (see RunnerContext).
 */
export function registerEditorRoutes(app: Hono, ctx: RunnerContext): void {
  const { REPO_ROOT, fileLock, editUndoStack, scheduleInlineCheckpoint, astroManager, loadRoutesDedup } = ctx;
  const bases = () => {
    const astroStatus = astroManager.getStatus();
    return {
      previewBase: astroStatus.previewBase || ctx.previewBase,
      originalBase: astroStatus.originalBase || ctx.originalBase,
    };
  };
  // Previews report when live refresh stops working for them, and keep asking every few seconds while
  // it does. Several people can have the same draft open: one log line per reason, and "works again"
  // only once nobody reports a problem any more.
  const LIVE_REFRESH_RELOG_MS = 10 * 60_000;
  const LIVE_REFRESH_QUIET_MS = 30_000;
  const liveRefreshLogged = new Map<string, number>();
  let liveRefreshDegradedAt = 0;
  let liveRefreshRecovery: NodeJS.Timeout | null = null;
  const noteLiveRefreshState = (state: string | null, rawReason: string | null): void => {
    const now = Date.now();
    if (state === 'degraded') {
      const reason = rawReason && ['socket', 'silent', 'watcher', 'loop', 'client'].includes(rawReason) ? rawReason : 'unknown';
      liveRefreshDegradedAt = now;
      if (liveRefreshRecovery) clearTimeout(liveRefreshRecovery);
      liveRefreshRecovery = null;
      if (now - (liveRefreshLogged.get(reason) ?? -Infinity) < LIVE_REFRESH_RELOG_MS) return;
      liveRefreshLogged.set(reason, now);
      logger.warn('preview live refresh is not working; previews use the fallback', { code: 'PREVIEW_LIVE_REFRESH_DEGRADED', reason });
    } else if (state === 'live' && liveRefreshLogged.size > 0 && !liveRefreshRecovery) {
      // a preview says so once; another one may still be reporting a problem
      liveRefreshRecovery = setTimeout(() => {
        liveRefreshRecovery = null;
        liveRefreshLogged.clear();
        logger.info('preview live refresh works again', { code: 'PREVIEW_LIVE_REFRESH_RECOVERED' });
      }, Math.max(0, liveRefreshDegradedAt + LIVE_REFRESH_QUIET_MS - now));
      liveRefreshRecovery.unref();
    }
  };
  const uploadImageLimit = bodyLimit({
    maxSize: EDITOR_IMAGE_MAX_BYTES,
    onError: (c) => c.json({ error: `Image exceeds ${EDITOR_IMAGE_MAX_BYTES / 1024 / 1024} MB limit` }, 413),
  });

  const handleUploadImage = async (c: Context): Promise<Response> => {
    try {
      const form = await c.req.formData();
      const fileEntry = form.get('file');
      const existingSrcEntry = form.get('existingSrc');
      if (!fileEntry || typeof fileEntry === 'string') {
        return c.json({ error: 'Missing image file' }, 400);
      }
      const rawBytes = Buffer.from(await fileEntry.arrayBuffer());
      if (rawBytes.length === 0) {
        return c.json({ error: 'Empty image file' }, 400);
      }
      const { previewBase, originalBase } = bases();
      const saved = await writeSiteImage({
        repoRoot: REPO_ROOT,
        filename: fileEntry.name || 'image.webp',
        bytes: rawBytes,
        existingSrc:
          typeof existingSrcEntry === 'string' && existingSrcEntry.length <= MAX_URL_LENGTH ? existingSrcEntry : undefined,
        previewBase,
        originalBase,
        convertImage: convertUploadedImage,
      });
      scheduleInlineCheckpoint(`Uploaded image ${saved.publicPath}`);
      const cleanBase = previewBase === '/' ? '' : previewBase.replace(/\/$/, '');
      return c.json({
        ok: true,
        publicPath: saved.publicPath,
        diskRelPath: saved.diskRelPath,
        previewUrl: `${cleanBase}${saved.publicPath}`,
        sizeBytes: saved.sizeBytes,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Could not upload the image.' }, 500);
    }
  };
  // ==========================================================================
  // Single-Writer Inline Editor Endpoints (`/__editor/*` or `/p/:id/.../__editor/*`)
  // ==========================================================================
  app.use('*', async (c, next) => {
    const pathname = new URL(c.req.url).pathname;
    if (c.req.method === 'GET' && pathname.endsWith('/__editor/health')) {
      const st = astroManager.getStatus();
      return c.json({
        ok: true,
        astroReady: st.ready,
        astroState: st.state,
        ...(st.state === 'crashed' ? { logs: st.logs.slice(-15) } : {}),
      });
    }
    if (c.req.method === 'GET' && pathname.endsWith('/__editor/routes')) {
      const routes = await loadRoutesDedup();
      return c.json({ routes });
    }
    if (c.req.method === 'GET' && pathname.endsWith('/__editor/images')) {
      const images = await listSiteImages(REPO_ROOT);
      return c.json({ images });
    }
    if (c.req.method === 'GET' && pathname.endsWith('/__editor/hot')) {
      const url = new URL(c.req.url);
      noteLiveRefreshState(url.searchParams.get('state'), url.searchParams.get('reason'));
      const astroStatus = astroManager.getStatus();
      if (!astroStatus.ready || !astroStatus.port) {
        return c.json({ ok: false, astroState: astroStatus.state }, 503);
      }
      try {
        const cleanBase = bases().previewBase.replace(/\/$/, '');
        const since = url.searchParams.get('since');
        const upstream = await fetch(
          `http://127.0.0.1:${astroStatus.port}${cleanBase}/__editor/hot${since ? `?since=${encodeURIComponent(since)}` : ''}`,
          { signal: ctx.clock.timeoutSignal(6_000) },
        );
        if (!upstream.ok) return c.json({ ok: false }, 502);
        return c.json((await upstream.json()) as Record<string, unknown>);
      } catch (err) {
        ignoreExpected(err, 'editor: forward /__editor/hot to astro dev');
        return c.json({ ok: false }, 502);
      }
    }
    if (c.req.method === 'POST' && pathname.endsWith('/__editor/styles')) {
      const astroStatus = astroManager.getStatus();
      if (!astroStatus.ready || !astroStatus.port) {
        return c.json({ styles: [] });
      }
      try {
        const rawBody = await c.req.text();
        const previewBase = astroStatus.previewBase || ctx.previewBase;
        const cleanBase = previewBase === '/' ? '' : previewBase.replace(/\/$/, '');
        const upstream = await fetch(`http://127.0.0.1:${astroStatus.port}${cleanBase}/__editor/styles`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: rawBody || '{}',
          signal: ctx.clock.timeoutSignal(5_000),
        });
        if (!upstream.ok) {
          return c.json({ styles: [] });
        }
        const data = (await upstream.json()) as { styles?: Array<{ id: string; css: string }> };
        return c.json({ styles: Array.isArray(data.styles) ? data.styles : [] });
      } catch (err) {
        ignore(err, 'editor: forward /__editor/styles to astro dev');
        return c.json({ styles: [] });
      }
    }
    if (c.req.method === 'POST' && pathname.endsWith('/__editor/upload-image')) {
      if (ctx.readOnly || ctx.browseOnly) {
        return c.json({ error: 'This draft is read-only.' }, 403);
      }
      let handled: Response | undefined;
      const refused = await uploadImageLimit(c, async () => {
        handled = await handleUploadImage(c);
      });
      return refused ?? handled ?? c.json({ error: 'Could not upload the image.' }, 500);
    }
    if (c.req.method === 'POST' && pathname.endsWith('/__editor/inspect')) {
      try {
        const body = (await c.req.json()) as { file?: string; loc?: string };
        const relFile = resolveEditorRelFile(REPO_ROOT, String(body.file ?? ''));
        if (isProtectedRelFile(relFile)) {
          return c.json({ editability: 'dynamic', reason: 'Protected path' });
        }
        const abs = path.resolve(REPO_ROOT, relFile);
        const [source, stylePresets] = await Promise.all([
          fs.readFile(abs, 'utf8'),
          resolveRepoStylePresets(REPO_ROOT),
        ]);
        const inspected = await inspectAstroElement(source, String(body.loc ?? ''), {
          // binds the staleness hash to this file; unsupported Astro versions route edits to the agent
          file: relFile,
          disabledReason: await inlineEditingDisabledReason(REPO_ROOT),
          stylePresets,
        });
        if (!inspected) {
          return c.json({ editability: 'dynamic', reason: 'Unmapped AST node' });
        }
        return c.json({
          editability: inspected.editability,
          reason: inspected.reason,
          snapshotHash: inspected.snapshotHash,
          // let the patch relocate the element if the file changes between inspect and patch
          fileHash: inspected.fileHash,
          contentHash: inspected.contentHash,
          outerSnapshotHash: inspected.outerSnapshotHash,
          tagName: inspected.tagName,
          context: inspected.context,
          capabilities: inspected.capabilities,
        });
      } catch (err) {
        return c.json(
          {
            editability: 'dynamic',
            error: err instanceof Error ? err.message : 'Inspect failed',
          },
          400,
        );
      }
    }
    if (c.req.method === 'POST' && pathname.endsWith('/__editor/patch')) {
      if (ctx.readOnly || ctx.browseOnly) {
        return c.json({ error: 'This draft is read-only.' }, 403);
      }
      try {
        const body = (await c.req.json()) as {
          file?: string;
          loc?: string;
          expectedHash?: string;
          fileHash?: string;
          contentHash?: string;
          newHtml?: string;
        };
        const relFile = resolveEditorRelFile(REPO_ROOT, String(body.file ?? ''));
        const astroStatus = astroManager.getStatus();
        const result = await patchStaticSpan({
          repoRoot: REPO_ROOT,
          relFile,
          loc: String(body.loc ?? ''),
          expectedHash: String(body.expectedHash ?? ''),
          expectedFileHash: typeof body.fileHash === 'string' ? body.fileHash : undefined,
          expectedContentHash: typeof body.contentHash === 'string' ? body.contentHash : undefined,
          newHtml: String(body.newHtml ?? ''),
          previewBase: astroStatus.previewBase || ctx.previewBase,
          originalBase: astroStatus.originalBase || ctx.originalBase,
          fileLock,
        });
        if (!result.ok) {
          return c.json({ error: result.error }, result.code);
        }
        const undoId = editUndoStack.record({
          relFile,
          summary: `Inline edit in ${relFile}`,
          beforeSource: result.beforeSource,
          afterSource: result.afterSource,
        });
        scheduleInlineCheckpoint(`Inline edit in ${relFile}`);
        return c.json({
          ok: true,
          undoId,
          updatedSource: result.updatedSource,
          newHash: result.newHash,
          newOuterHash: result.newOuterHash,
          newLoc: result.newLoc,
          newFileHash: result.newFileHash,
          previousFileHash: sha256(result.beforeSource),
          relFile,
          newContentHash: result.newContentHash,
          relocated: result.relocated,
          subtreeLocs: result.subtreeLocs,
          topLineDelta: result.topLineDelta,
          afterLine: result.afterLine,
          afterLineDelta: result.afterLineDelta,
          sameLineEndCol: result.sameLineEndCol,
          sameLineByteDelta: result.sameLineByteDelta,
        });
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : 'Could not save the edit.' },
          500,
        );
      }
    }
    if (c.req.method === 'POST' && pathname.endsWith('/__editor/mutate')) {
      if (ctx.readOnly || ctx.browseOnly) {
        return c.json({ error: 'This draft is read-only.' }, 403);
      }
      try {
        let body: Record<string, unknown>;
        try {
          body = (await c.req.json()) as Record<string, unknown>;
        } catch (err) {
          ignore(err, 'editor: malformed /__editor/mutate body');
          return c.json({ error: 'Invalid JSON body' }, 400);
        }
        if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON body' }, 400);
        if (typeof body.file !== 'string' || typeof body.loc !== 'string' || typeof body.expectedOuterHash !== 'string') {
          return c.json({ error: 'file, loc and expectedOuterHash are required strings' }, 400);
        }
        if (body.fileHash !== undefined && typeof body.fileHash !== 'string') {
          return c.json({ error: 'fileHash must be a string' }, 400);
        }
        const mutation = parseElementMutation(body.mutation);
        if (typeof mutation === 'string') return c.json({ error: mutation }, 400);
        const relFile = resolveEditorRelFile(REPO_ROOT, body.file);
        if (isProtectedRelFile(relFile)) return c.json({ error: 'Protected path' }, 400);
        const result = await mutateAstroElement({
          repoRoot: REPO_ROOT,
          relFile,
          loc: body.loc,
          expectedOuterHash: body.expectedOuterHash,
          // relocate by the outer hash if the file changed between inspect and mutate
          expectedFileHash: body.fileHash,
          mutation,
          ...bases(),
          fileLock,
        });
        if (!result.ok) {
          return c.json({ error: result.error }, result.code);
        }
        const coalesceKey =
          typeof body.coalesceKey === 'string' && body.coalesceKey.length <= 160
            ? body.coalesceKey
            : undefined;
        const undoId = editUndoStack.record({
          relFile,
          summary: result.summary,
          beforeSource: result.beforeSource,
          afterSource: result.afterSource,
          ...(coalesceKey ? { coalesceKey } : {}),
        });
        scheduleInlineCheckpoint(result.summary);
        return c.json({
          ok: true,
          undoId,
          kind: result.kind,
          summary: result.summary,
          newLoc: result.newLoc,
          newHash: result.newHash,
          newOuterHash: result.newOuterHash,
          newFileHash: result.newFileHash,
          previousFileHash: sha256(result.beforeSource),
          relFile,
          relocated: result.relocated,
          topLineDelta: result.topLineDelta,
          afterLine: result.afterLine,
          afterLineDelta: result.afterLineDelta,
          sameLineEndCol: result.sameLineEndCol,
          sameLineByteDelta: result.sameLineByteDelta,
          prevSubtreeLocs: result.prevSubtreeLocs,
          subtreeLocs: result.subtreeLocs,
          prevSwappedSubtreeLocs: result.prevSwappedSubtreeLocs,
          swappedSubtreeLocs: result.swappedSubtreeLocs,
          appliedClass: result.appliedClass,
          insertedHtml: result.insertedHtml,
          resolvedHref: result.resolvedHref,
          resolvedSrc: result.resolvedSrc,
          appliedTarget: result.appliedTarget,
          appliedRel: result.appliedRel,
          appliedAlt: result.appliedAlt,
        });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Could not apply the change.' }, 500);
      }
    }
    if (c.req.method === 'POST' && (pathname.endsWith('/__editor/undo') || pathname.endsWith('/__editor/redo'))) {
      if (ctx.readOnly || ctx.browseOnly) {
        return c.json({ error: 'This draft is read-only.' }, 403);
      }
      const isUndo = pathname.endsWith('/__editor/undo');
      // Under the shared fileLock; refuses (409) if the file no longer matches the recorded edit
      const result = isUndo
        ? await editUndoStack.undo(REPO_ROOT, fileLock)
        : await editUndoStack.redo(REPO_ROOT, fileLock);
      if (!result.ok) {
        return c.json({ error: result.error, canUndo: result.canUndo, canRedo: result.canRedo }, result.code);
      }
      scheduleInlineCheckpoint(`${isUndo ? 'Undid' : 'Redid'}: ${result.summary}`);
      return c.json(result);
    }
    return next();
  });
}
