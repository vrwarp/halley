import path from 'node:path';
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { FONT_FILE_RE } from '../fonts.js';
import { DOCX_MIME, UNSUPPORTED_DOC_EXT, isDocx } from '../docx-html.js';
import type { RunnerContext } from '../runner-context.js';

const MIME_BY_EXT: Record<string, string> = {
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.docx': DOCX_MIME,
};

function safeDownloadFilename(raw: string | undefined, fallbackPath: string): string {
  const base = path.basename((raw || '').trim() || path.basename(fallbackPath));
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '');
  return cleaned || path.basename(fallbackPath);
}

/** Image upload staging & serving. Registered by createRunner (see RunnerContext). */
export function registerUploadsRoutes(app: Hono, ctx: RunnerContext): void {
  const { config, uploadManager } = ctx;
  const MAX_UPLOAD_BYTES = config.maxUploadBytes;
  // Enforced on the raw stream (Content-Length or chunked) before the multipart body is buffered
  const uploadLimit = bodyLimit({
    maxSize: MAX_UPLOAD_BYTES,
    onError: (c) =>
      c.json({ error: `File is too large (max ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB)` }, 413),
  });

  app.post('/internal/uploads', uploadLimit, async (c) => {
    if (ctx.readOnly) return c.json({ error: 'Read-only' }, 403);
    const form = await c.req.formData();
    const file = form.get('file');
    if (!file || typeof file === 'string') {
      return c.json({ error: 'Missing file' }, 400);
    }
    const buf = Buffer.from(await file.arrayBuffer());
    // Photos, PDFs, Word documents and fonts from the chat (stageFile sends images through stageImage)
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (UNSUPPORTED_DOC_EXT.test(file.name)) {
      return c.json({ error: `${file.name}: this kind of document can't be read. Save it as .docx or PDF and attach it again.` }, 415);
    }
    const staged = isPdf
      ? await uploadManager.stageFile(file.name, 'application/pdf', buf)
      : isDocx(file.name, file.type)
        ? await uploadManager.stageFile(file.name, DOCX_MIME, buf)
        : FONT_FILE_RE.test(file.name)
          ? await uploadManager.stageFile(file.name, `font/${path.extname(file.name).slice(1).toLowerCase()}`, buf)
          : await uploadManager.stageImage(file.name, file.type || 'image/png', buf);
    return c.json({ attachment: staged });
  });

  app.get('/internal/uploads/:stagedId', async (c) => {
    const stagedId = c.req.param('stagedId') || '';
    const resolved = await uploadManager.resolveStagedFile(stagedId);
    if (!resolved) {
      return c.json({ error: 'Image not found' }, 404);
    }
    const ext = path.extname(resolved.path).toLowerCase();
    const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream';
    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    };
    // Only images display inline; anything else (PDFs) is always a download
    if (c.req.query('download') === '1' || !contentType.startsWith('image/')) {
      const dlName = safeDownloadFilename(c.req.query('filename'), resolved.path);
      headers['Content-Disposition'] = `attachment; filename="${dlName}"`;
    }
    return new Response(new Uint8Array(resolved.bytes), { status: 200, headers });
  });

  app.post('/internal/uploads/file', uploadLimit, async (c) => {
    if (ctx.readOnly) return c.json({ error: 'Read-only' }, 403);
    const form = await c.req.formData();
    const file = form.get('file');
    if (!file || typeof file === 'string') {
      return c.json({ error: 'Missing file' }, 400);
    }
    const buf = Buffer.from(await file.arrayBuffer());
    const staged = await uploadManager.stageFile(
      file.name,
      file.type || 'application/octet-stream',
      buf,
    );
    return c.json({ attachment: staged });
  });
}
