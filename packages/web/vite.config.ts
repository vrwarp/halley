import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  preview: { headers: { 'X-Halley': '1' } },
  server: {
    port: 5173,
    // Halley's mark on the dev server's own answers (the Service Worker treats a page without it as down)
    headers: { 'X-Halley': '1' },
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/halley-preview-sw.js': 'http://127.0.0.1:3000',
      '/help-lite/config.json': 'http://127.0.0.1:3000',
      '^/help(\?.*)?$': 'http://127.0.0.1:3000',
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
