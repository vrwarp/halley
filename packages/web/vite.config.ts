import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Halley Help (decision 25): the build makes source maps for the server only. They are "hidden"
 * (no `sourceMappingURL` in the built files) and moved out of `dist/` into `sourcemaps/`, which is
 * never served; the control plane reads them to give Help real file and function names.
 */
export function keepSourceMapsOnServer(outDir = path.join(here, 'dist'), mapsDir = path.join(here, 'sourcemaps')): Plugin {
  return {
    name: 'halley-keep-source-maps-on-server',
    apply: 'build',
    closeBundle() {
      const assets = path.join(outDir, 'assets');
      if (!fs.existsSync(assets)) return;
      fs.mkdirSync(path.join(mapsDir, 'assets'), { recursive: true });
      for (const name of fs.readdirSync(assets)) {
        if (!name.endsWith('.map')) continue;
        fs.copyFileSync(path.join(assets, name), path.join(mapsDir, 'assets', name));
        fs.rmSync(path.join(assets, name));
      }
    },
  };
}

/** In development, `/help` is the broken-day page's own entry (the server serves the built one). */
function helpPageInDev(): Plugin {
  return {
    name: 'halley-help-page-dev',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url && /^\/help(?:\?|$)/.test(req.url)) req.url = `/help.html${req.url.slice('/help'.length)}`;
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), keepSourceMapsOnServer(), helpPageInDev()],
  build: {
    sourcemap: 'hidden',
    // Decision 58, one build only: the broken-day page at `/help` is a second entry of this build. The
    // manifest tells the Service Worker which built files `/help` needs, to keep them for broken days.
    manifest: true,
    rollupOptions: { input: { index: path.join(here, 'index.html'), help: path.join(here, 'help.html') } },
  },
  preview: { headers: { 'X-Halley': '1' } },
  server: {
    port: 5173,
    // Halley's mark on the dev server's own answers (the Service Worker treats a page without it as down)
    headers: { 'X-Halley': '1' },
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/halley-preview-sw.js': 'http://127.0.0.1:3000',
      '/help-lite/config.json': 'http://127.0.0.1:3000',
      '/p': {
        target: 'http://127.0.0.1:3000',
        ws: true,
      },
      '/ws': {
        target: 'http://127.0.0.1:3000',
        ws: true,
      },
    },
  },
});
