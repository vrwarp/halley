import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The improved version's bundle is served under a prefix (`/next/`); its build sets HALLEY_WEB_BASE.
const base = process.env.HALLEY_WEB_BASE?.trim() || '/';

export default defineConfig({
  base,
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/halley-preview-sw.js': 'http://127.0.0.1:3000',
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
