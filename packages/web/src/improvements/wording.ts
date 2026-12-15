/**
 * The plain words for every state a report can show. This is the one place they are written;
 * `wording.test.ts` checks that every value of the shared schemas has wording and that none of it
 * uses the words people should not have to read.
 */
import type { ImprovementReport, ReportKind, ReportStatus } from '@halley/shared';

export const REPORT_KIND_WORDS: Record<ReportKind, string> = {
  bug: 'Problem',
  feature: 'Idea',
};

export const REPORT_STATUS_WORDS: Record<ReportStatus, string> = {
  filed: 'Received',
  closed: 'Closed',
};

export type StatusTone = 'neutral' | 'done';

const STATUS_TONE: Record<ReportStatus, StatusTone> = {
  filed: 'neutral',
  closed: 'done',
};

export const TONE_CLASS: Record<StatusTone, string> = {
  neutral: 'border-stone-200 bg-stone-100 text-stone-700',
  done: 'border-stone-200 bg-white text-stone-700',
};

/** The few words shown as a report's status. */
export function reportStatusWords(report: Pick<ImprovementReport, 'status'>): string {
  return REPORT_STATUS_WORDS[report.status];
}

export function reportStatusTone(report: Pick<ImprovementReport, 'status'>): StatusTone {
  return STATUS_TONE[report.status];
}

/** Words that must not appear in anything shown to people who are not admins. */
export const WORDS_TO_AVOID = ['budget', 'canary', 'build', 'branch', 'pull request'] as const;

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
