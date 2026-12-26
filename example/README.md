# Halley Starter Site

A minimal, neutral monochrome **Astro 5 + Tailwind CSS v4** starter project designed to be copied into a new GitHub repository and edited with **Halley**.

## What's included

- **Halley Edit Mode ready**: Curated font, size, and color presets in `.halley.json` (wired via `@source "../../.halley.json"` in `src/styles/global.css`) and `<slot />`-based components for instant click-to-edit copy.
- **Pi agent ready**: Concise `AGENTS.md`, modular `.astro` pages, and a typed Astro 5 Content Collection (`src/content/updates/*.json` + Zod schema in `src/content.config.ts`).
- **Reusable building blocks**: Multi-level dropdown navigation (`Header.astro`), Pagefind static site search (`SearchModal.astro`), zero-JS click-to-load `YouTubeEmbed.astro`, and responsive `EmbedFrame.astro`.
- **Single-source URL config**: Update `site` and `base` in `astro.config.mjs` once — `url()`, `src/pages/robots.txt.ts`, `@astrojs/sitemap`, canonicals, and `scripts/verify-seo.mjs` all stay in sync automatically.
- **Automated guardrails & GitHub Pages CI/CD**: `npm run check`, `npm run verify:seo`, and `npm run verify:links` run locally, in Halley pre-publish checks, and in `.github/workflows/ci.yml` (compatible with `HALLEY_PUBLISH_SKIP_CI=true`), alongside a single-job cached `.github/workflows/deploy.yml`.

## Quick start

1. **Copy this directory** into a new GitHub repository:
   ```bash
   cp -R example/. /path/to/my-site
   cd /path/to/my-site
   ```
2. **Customize your site details**:
   - `astro.config.mjs` — update `site` and `base` (set `base: '/'` for a custom domain or `<username>.github.io` root repo).
   - `src/data/site.ts` — update your organization name, tagline, contact details, and navigation links.
   - `public/images/hero.webp` — replace with your own hero/social preview image.
3. **Install dependencies and verify locally**:
   ```bash
   npm install
   npm run check
   npm run build
   npm run verify:seo
   npm run verify:links
   ```
   Commit the generated `package-lock.json` so GitHub Actions `npm ci` and caching work cleanly.
4. **Enable GitHub Pages**:
   - Push to `main`, then in GitHub go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
5. **Connect to Halley**:
   - Point `HALLEY_REPO` in Halley's `.env` at your new `owner/repo` and start editing.
