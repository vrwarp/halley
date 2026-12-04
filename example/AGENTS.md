# AGENTS.md — Developer & Agent Guide

This repository is an **Astro 5 + Tailwind CSS v4** static website configured for **Halley** (live inline editing, Pi chat editing, and GitHub Pages deployment).

## 1. Core Technical Rules

1. **Always use `url()` for internal links and `public/` assets:**
   - Import `{ url } from '../lib/url'` (adjust relative depth).
   - Write `<a href={url('/about')}>` and `<img src={url('/images/hero.webp')} />`.
   - **Never** hardcode root-relative `/about` or `/images/...` in `.astro` templates (`npm run verify:links` checks this and fails if found), so the site works on both root domains (`base: '/'`) and GitHub Pages subpaths (`base: '/my-site'`).
2. **Keep static copy inline-editable for Halley Edit Mode:**
   - Pass static text into components via `<slot />` (for example, `<PageHeader>About Us</PageHeader>`) instead of string props when possible.
   - Write small static sections as direct Astro HTML rather than mapping over small frontmatter string arrays.
   - If an inline `<svg>` sits next to text inside a heading or paragraph, wrap the text in a `<span>...</span>`.
   - Keep typography styling in Tailwind utility classes (or inside `@layer base` / `@layer components`), never in unlayered `<style>` blocks.
3. **Prefer WebP images & reusable embed components:**
   - Store static images in `public/images/*.webp` (keep under 300 KB).
   - Use `src/components/YouTubeEmbed.astro` for YouTube videos (zero YouTube JS until clicked) and `src/components/EmbedFrame.astro` for Google Maps, Forms, Calendars, and PDFs.
   - Use native `<details>` accordions, native `<dialog>` modals, and CSS transitions rather than adding client-side JS frameworks.
4. **Curated Edit Mode presets live in `.halley.json`:**
   - `src/styles/global.css` includes `@source "../../.halley.json";` so Tailwind v4 generates every preset class exposed in Halley's Edit Mode.

## 2. Visual Design Language

- **Neutral monochrome wireframe baseline:** System fonts (`font-sans`, `font-serif`, `font-mono`) with a clean black/white/neutral palette (`neutral-950` dark chrome with seamless overscroll, `neutral-50` page body, white clickable cards) designed to be rebranded cleanly.
- **Clickable-card discipline:** Use bordered white cards (`rounded-xl border border-neutral-300 bg-white`) strictly for clickable `<a>` links. Use hairline-ruled splits (`divide-y divide-neutral-300 border-y border-neutral-300`) and left-accented callouts (`border-l-2 border-neutral-950 pl-6`) for non-clickable informational content.

## 3. SEO & Metadata

- Every indexable page must have a unique `<title>`, unique `<meta name="description">` (30–200 chars), a single `<h1>`, `alt` on every `<img>`, and valid canonical/Open Graph/JSON-LD via `BaseLayout.astro`.
- `src/pages/robots.txt.ts` generates `robots.txt` automatically from `astro.config.mjs` (`site` + `base`).
- Pass `indexable={false}` on non-indexable pages (such as `src/pages/404.astro`) and exclude them from `@astrojs/sitemap` in `astro.config.mjs` and `scripts/verify-seo.mjs`.

## 4. Directory Map

- `astro.config.mjs` — Astro config (`site`, `base`, `@astrojs/sitemap`, Tailwind v4 Vite plugin).
- `.halley.json` — Curated font, size, and color presets for Halley Edit Mode.
- `src/styles/global.css` — Tailwind v4 `@theme` tokens, `@source "../../.halley.json"`, dark overscroll, and `.parallax-media`.
- `src/layouts/BaseLayout.astro` — Root HTML shell, canonical URL, Open Graph/Twitter cards, JSON-LD, `<Header />`, `<Footer />`, and `<SearchModal />`.
- `src/data/site.ts` — Site name, tagline, contact info, and multi-level `NAV_ITEMS`.
- `src/lib/url.ts` — Subpath-safe `url()` and `absoluteUrl()` helpers.
- `src/lib/slot-text.ts` — Plain-text extractor for slot-based accessible labels/titles.
- `src/content.config.ts` — Zod schema for the `updates` Content Collection (`src/content/updates/*.json`).
- `src/components/` — Reusable `.astro` components (`Header`, `Footer`, `PageHeader`, `SearchModal`, `YouTubeEmbed`, `EmbedFrame`).
- `src/pages/` — File-based routes (`index`, `about`, `updates/`, `contact`, `404`, `robots.txt.ts`).
- `scripts/verify-seo.mjs` — Verifies `robots.txt`, sitemap, canonicals, OG tags, `<h1>`, JSON-LD, and `alt` attributes against `dist/`.
- `scripts/verify-links.mjs` — Verifies no hardcoded root-relative links in `.astro` files and that content `coverImage` files exist in `public/`.

## 5. Verification Commands

Run all checks before publishing:

```bash
npm run check         # Type-checks Astro templates & Zod content schemas
npm run build         # Builds static site to dist/ and generates Pagefind + sitemap
npm run verify:seo    # Audits dist/ for SEO, sitemap, canonicals & JSON-LD
npm run verify:links  # Audits subpath url() hygiene & content image paths
```
