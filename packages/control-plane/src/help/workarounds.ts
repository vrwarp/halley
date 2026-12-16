/** The ways round Help offers, in Halley's own words (fixed text: it may leave through the export gate). */
export const WORKAROUND_WORDS: Record<string, string> = {
  publish_failed: 'publish again in a few minutes; your changes are kept',
  preview_not_loading: 'carry on editing; the preview catches up',
  upload_failed: 'post now and add the picture later',
  assistant_not_answering: 'try a shorter request, or try again later',
  save_failed: 'keep the page open; Halley saves again when it can',
};

export function workaroundWords(id: string): string {
  // The device sends `<situation>.<answer>` (`upload_failed.workaround.post_now`)
  return WORKAROUND_WORDS[id] ?? WORKAROUND_WORDS[id.split('.')[0] ?? ''] ?? 'the way round Help showed';
}

