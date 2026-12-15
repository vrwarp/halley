import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PREVIEW_WAYS_IN } from '../../../tests/preview-ways-in.js';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';
import { PREVIEW_PROXY_ENTRY } from '../src/proxy/preview-proxy.js';

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

/**
 * J28's guard: every route that reaches the preview proxy has a row in its table
 * (`tests/preview-ways-in.ts`), and every row is a real route. A new way into the preview must be
 * added there, where J28 checks that it is sandboxed and keyed.
 */
describe('every way into the preview proxy is in J28', () => {
  it('matches the routes the control plane registers, both ways', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'halley-ways-in-'));
    const driver = {
      ensureRunning: async () => ({ runnerUrl: 'http://127.0.0.1:1', astroUrl: 'http://127.0.0.1:1', astroBase: '/', baseSha: 'x' }),
      stop: async () => {},
      destroy: async () => {},
      duplicateWorkspace: async () => {},
      pushSessionBranch: async () => {},
      fetchIntoSession: async () => {},
    } as unknown as WorkspaceDriver;
    const cp = createControlPlane({ ...loadConfig(), dataDir }, driver);
    try {
      const marked = cp.app.routes
        .filter((r) => (r.handler as unknown as Record<symbol, unknown>)[PREVIEW_PROXY_ENTRY])
        .map((r) => `${r.method} ${r.path}`);
      const unique = [...new Set(marked)].sort();
      expect(unique.length).toBeGreaterThanOrEqual(4);
      expect(unique).toEqual(PREVIEW_WAYS_IN.map((w) => w.route).sort());
      // Each row is probed by J28
      for (const way of PREVIEW_WAYS_IN) expect(way.probes.length, way.route).toBeGreaterThan(0);
    } finally {
      cp.db.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('reaches the proxy only through marked routes', () => {
    // The proxy's handlers are used in static.ts alone, each in a marked route; a handler called
    // from anywhere else would be a way in that the route walk above cannot see.
    const uses: string[] = [];
    const walk = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(abs);
        else if (ent.name.endsWith('.ts')) {
          const text = fs.readFileSync(abs, 'utf8');
          for (const m of text.matchAll(/\b(createPreviewProxy\(|previewProxy\.\w+|handleHttpForSession\()/g)) {
            uses.push(`${path.relative(srcDir, abs)}: ${m[1]}`);
          }
        }
      }
    };
    walk(srcDir);
    expect(uses.sort()).toEqual(
      [
        'proxy/preview-proxy.ts: createPreviewProxy(',
        'static.ts: createPreviewProxy(',
        'static.ts: previewProxy.handleHttp',
        'static.ts: previewProxy.handleHttp',
        'static.ts: previewProxy.handleHttpForSession',
        'static.ts: previewProxy.handleEditorWrite',
      ].sort(),
    );
  });
});
