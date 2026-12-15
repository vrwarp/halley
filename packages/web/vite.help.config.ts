/**
 * Halley Help's own bundle (`dist/help-lite/help.js`): built on its own, after the main app, as one
 * file with no chunks shared with the main app (no React, no app styles), so it still opens when the
 * main app's scripts fail to load. The Service Worker precaches it as its own versioned entry.
 */
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist/help-lite',
    emptyOutDir: true,
    target: 'es2019',
    sourcemap: false,
    rollupOptions: {
      input: fileURLToPath(new URL('./src/help-lite/main.ts', import.meta.url)),
      output: {
        format: 'iife',
        entryFileNames: 'help.js',
        inlineDynamicImports: true,
      },
    },
  },
});
