import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { VisualDiffPageDto } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { ControlPlaneDb } from '../src/db.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { PublishSnapshotService } from '../src/publish-snapshots.js';
import type { ScreenshotService } from '../src/screenshot-service.js';

const PNG = `data:image/png;base64,${Buffer.from('fake-png').toString('base64')}`;
const JPG = `data:image/jpeg;base64,${Buffer.from('fake-jpg').toString('base64')}`;

describe('PublishSnapshotService', () => {
  it('records before/after screenshots to disk and serves them back by URL', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-snap-'));
    try {
      const captured: Array<{ viewport?: string; routes: string[]; draftBaseUrl: string }> = [];
      const svc = new PublishSnapshotService({
        config: { ...loadConfig(), dataDir: tmp },
        db: {
          getSession: (id: string) =>
            id === 'sess_1' ? { id, base_branch: 'main', base_sha: 'abc1234' } : null,
        } as unknown as ControlPlaneDb,
        driver: {
          ensureRunning: async () => ({
            runnerUrl: 'http://runner',
            astroUrl: 'http://astro:4321',
            astroBase: '/site/',
            baseSha: 'abc1234',
          }),
        } as unknown as WorkspaceDriver,
        screenshotService: {
          captureLiveVsDraftPages: async (opts: { viewport?: string; routes: string[]; draftBaseUrl: string }) => {
            captured.push(opts);
            const page: VisualDiffPageDto = {
              route: '/about',
              title: 'About',
              highlights: [],
              liveTimestamp: 'now',
              shots: {
                [opts.viewport ?? 'desktop']: {
                  liveScreenshotDataUrl: PNG,
                  draftScreenshotDataUrl: JPG,
                  highlights: [],
                  hunks: [{ id: 'h1', draftScreenshotDataUrl: JPG, highlights: [], width: 1, height: 1, draftCropY: 0, draftCropHeight: 1, cropX: 0, cropWidth: 1, unchangedBeforePx: 0 }],
                },
              },
            };
            return [page];
          },
        } as unknown as ScreenshotService,
        runnerFetch: async (url: string) => {
          expect(url).toBe('http://runner/internal/review?baseRef=origin%2Fmain');
          return new Response(JSON.stringify({ targetRoutes: ['/about'], astroReady: true }), { status: 200 });
        },
      });

      expect(await svc.load('sess_1')).toBeNull();
      svc.start('sess_1');
      expect(svc.isCapturing('sess_1')).toBe(true);
      await svc.waitFor('sess_1', 5_000);
      expect(svc.isCapturing('sess_1')).toBe(false);

      expect(captured.map((c) => c.viewport)).toEqual(['desktop', 'mobile']);
      expect(captured[0]!.routes).toEqual(['/about']);
      expect(captured[0]!.draftBaseUrl).toBe('http://astro:4321/p/sess_1/site');

      const snap = await svc.load('sess_1');
      expect(snap?.routes).toEqual(['/about']);
      const shot = snap!.pages.desktop[0]!.shots!.desktop!;
      // No base64 left in the manifest: every image is a served URL
      expect(shot.liveScreenshotDataUrl).toMatch(/^\/api\/sessions\/sess_1\/publish-snapshot\/files\/\d+\.png$/);
      expect(shot.hunks![0]!.draftScreenshotDataUrl).toMatch(/\.jpg$/);
      const raw = await fs.readFile(path.join(tmp, 'publish-snapshots', 'sess_1', 'manifest.json'), 'utf8');
      expect(raw).not.toContain('base64');

      const name = shot.liveScreenshotDataUrl!.split('/').pop()!;
      const file = await svc.readFile('sess_1', name);
      expect(file?.contentType).toBe('image/png');
      expect(file?.bytes.toString()).toBe('fake-png');

      // Path traversal / junk names are rejected
      expect(await svc.readFile('sess_1', '../manifest.json')).toBeNull();
      expect(await svc.readFile('../etc', '0.png')).toBeNull();

      await svc.remove('sess_1');
      expect(await svc.load('sess_1')).toBeNull();
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
