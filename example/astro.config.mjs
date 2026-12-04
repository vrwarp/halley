// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';

// Update `site` and `base` to match your GitHub Pages URL (or custom domain).
// For a custom domain or `<username>.github.io` root repo, change base to '/'.
export default defineConfig({
  site: 'https://your-username.github.io',
  base: '/my-site',
  trailingSlash: 'ignore',
  integrations: [
    sitemap({
      filter: (page) => {
        const pathname = new URL(page).pathname.replace(/\/+$/, '');
        return !pathname.endsWith('/404');
      },
    }),
  ],
  vite: {
    // @ts-expect-error — @tailwindcss/vite uses Vite 7 types while Astro 5 bundles Vite 6 types
    plugins: [tailwindcss()],
  },
});
