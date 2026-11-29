import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { registerUploadsRoutes } from '../src/routes/uploads.js';
import type { RunnerContext } from '../src/runner-context.js';
import { UploadManager } from '../src/uploads.js';

describe('GET /internal/uploads/:stagedId', () => {
  let tmpDir: string | null = null;

  afterEach(async () => {
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  async function setupApp() {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-uploads-route-'));
    const uploadManager = new UploadManager(tmpDir);
    const app = new Hono();
    registerUploadsRoutes(app, {
      config: { maxUploadBytes: 5 * 1024 * 1024 },
      readOnly: false,
      uploadManager,
    } as unknown as RunnerContext);
    return { app, uploadManager };
  }

  it('serves a staged image inline with safe headers and supports ?download=1', async () => {
    const { app, uploadManager } = await setupApp();
    // Minimal 1x1 PNG bytes
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
      'base64',
    );
    const staged = await uploadManager.stageImage('hero shot.png', 'image/png', pngBytes);

    const inlineRes = await app.request(`/internal/uploads/${staged.stagedId}`);
    expect(inlineRes.status).toBe(200);
    expect(inlineRes.headers.get('content-type')).toMatch(/^image\/(webp|png)$/);
    expect(inlineRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(inlineRes.headers.get('content-disposition')).toBeNull();
    expect((await inlineRes.arrayBuffer()).byteLength).toBeGreaterThan(0);

    const dlRes = await app.request(
      `/internal/uploads/${staged.stagedId}?download=1&filename=${encodeURIComponent('my hero shot.png')}`,
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-disposition')).toBe('attachment; filename="my_hero_shot.png"');
  });

  it('returns 404 for unknown or invalid stagedId', async () => {
    const { app } = await setupApp();
    expect((await app.request('/internal/uploads/not-a-uuid')).status).toBe(404);
    expect((await app.request('/internal/uploads/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });
});
