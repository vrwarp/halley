import { resolvePageVisibility, type PageVisibility } from '@halley/shared';

export const PAGE_VISIBILITIES: readonly PageVisibility[] = ['public', 'unlisted', 'hidden'];

export const VISIBILITY_LABEL: Record<PageVisibility, string> = {
  public: 'Public',
  unlisted: 'Unlisted',
  hidden: 'Hidden',
};

export const VISIBILITY_DESCRIPTION: Record<PageVisibility, string> = {
  public: 'Anyone can find it, including through search engines.',
  unlisted: 'Hidden from search engines and the sitemap, but it can still be linked from menus.',
  hidden: 'Hidden from search engines and the sitemap, and kept out of every menu. Only people with the link can visit it.',
};

/** Visibility of a route or page request, including records that predate the three-state model. */
export function entryVisibility(
  entry: { visibility?: PageVisibility; unlisted?: boolean } | null | undefined,
): PageVisibility {
  return resolvePageVisibility(entry ?? {});
}
