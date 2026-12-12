/**
 * The plain words for every state the self-improvement feature can show. This is the one place
 * they are written; `wording.test.ts` checks that every value of the shared schemas has wording
 * and that none of it uses the words people should not have to read.
 */
import type {
  ChangeState,
  DeveloperStatus,
  HandoffSource,
  ImprovementChange,
  ImprovementReport,
  ReportKind,
  ReportStatus,
  TriageOutcome,
} from '@halley/shared';

export const REPORT_KIND_WORDS: Record<ReportKind, string> = {
  bug: 'Problem',
  feature: 'Idea',
};

export const REPORT_STATUS_WORDS: Record<ReportStatus, string> = {
  filed: 'Received',
  triage: 'Looking into it',
  question: 'We have a question for you',
  queued: 'Waiting its turn',
  working: 'Being worked on',
  live: 'Ready to try on the improved version',
  checking: 'Being checked',
  ready: 'Waiting for the maintainer',
  reworking: 'Being reworked',
  released: 'Part of Halley now',
  withdrawn: 'Taken back off',
  closed: 'Closed',
  needs_maintainer: 'Waiting for the maintainer',
};

/** What looking into a report found, as a sentence for the person who reported it. */
export const TRIAGE_OUTCOME_WORDS: Record<TriageOutcome, string> = {
  site_content: 'This is about the website itself, not about Halley. The site assistant in your draft can help with it.',
  duplicate: 'Someone already reported the same thing, so this was joined to that report.',
  cannot_reproduce: 'We could not make this happen ourselves, so we asked for more detail.',
  needs_control_plane: 'This cannot be fixed straight away. It needs the person who maintains Halley, and they have been told.',
  contradicts: 'This asks for the opposite of something that was already changed, so the editors were asked to choose.',
  ready: 'This is clear and can be worked on.',
};

export type StatusTone = 'neutral' | 'active' | 'attention' | 'good' | 'done';

const STATUS_TONE: Record<ReportStatus, StatusTone> = {
  filed: 'neutral',
  triage: 'active',
  question: 'attention',
  queued: 'neutral',
  working: 'active',
  live: 'good',
  checking: 'good',
  ready: 'good',
  reworking: 'active',
  released: 'done',
  withdrawn: 'neutral',
  closed: 'neutral',
  needs_maintainer: 'neutral',
};

export const TONE_CLASS: Record<StatusTone, string> = {
  neutral: 'border-stone-200 bg-stone-100 text-stone-700',
  active: 'border-sky-200 bg-sky-50 text-sky-800',
  attention: 'border-amber-200 bg-amber-50 text-amber-900',
  good: 'border-emerald-200/70 bg-emerald-50 text-emerald-800',
  done: 'border-stone-200 bg-white text-stone-700',
};

type ReportForWords = Pick<ImprovementReport, 'status' | 'triageOutcome' | 'waitingForAnswer' | 'mine'>;

/** The few words shown as a report's status. */
export function reportStatusWords(report: ReportForWords): string {
  if (report.status === 'question') {
    if (report.triageOutcome === 'contradicts') return 'Waiting for the editors to choose';
    return report.mine ? REPORT_STATUS_WORDS.question : 'Waiting for an answer';
  }
  if (report.status === 'closed' && report.triageOutcome === 'duplicate') return 'Joined to another report';
  if (report.status === 'closed' && report.triageOutcome === 'site_content') return 'A matter for the website itself';
  return REPORT_STATUS_WORDS[report.status];
}

export function reportStatusTone(report: Pick<ImprovementReport, 'status'>): StatusTone {
  return STATUS_TONE[report.status];
}

export const CHANGE_STATE_WORDS: Record<ChangeState, string> = {
  building: 'Being prepared',
  live: 'On the improved version',
  checking: 'On the improved version, being checked',
  ready: 'On the improved version, waiting for the maintainer',
  reworking: 'Being reworked',
  withdrawn: 'Taken back off',
  released: 'Part of Halley now',
  blocked: 'Waiting for the maintainer',
};

export function changeStateWords(change: Pick<ImprovementChange, 'state' | 'enabled'>): string {
  if (!change.enabled && change.state !== 'released') return 'Turned off';
  return CHANGE_STATE_WORDS[change.state];
}

export const DEVELOPER_STATE_WORDS: Record<DeveloperStatus['state'], string> = {
  idle: 'Nothing to do right now',
  working: 'Working',
  paused: 'Paused',
  held: 'Waiting until later',
  unavailable: 'Not answering',
};

/** One sentence about what the developer is doing (editors and admins). */
export function developerSentence(developer: DeveloperStatus): string {
  if (developer.state === 'working') {
    return developer.currentReportNumber ? `Working on Report ${developer.currentReportNumber}` : 'Working';
  }
  if ((developer.state === 'paused' || developer.state === 'held') && developer.message) return developer.message;
  return DEVELOPER_STATE_WORDS[developer.state];
}

/** Said under the summary of the earlier conversation, by where the summary came from. */
export const HANDOFF_SOURCE_NOTE: Record<HandoffSource, string | null> = {
  capture: null,
  export: null,
  salvage: 'This summary was pieced together from what could be recovered, so parts of it may be imprecise.',
  git: 'The earlier conversation could not be read, so this summary was written from the saved changes to the page.',
};

/** Words that must not appear in anything shown to people who are not admins. */
export const WORDS_TO_AVOID = ['budget', 'withdrawn', 'failed checks', 'canary', 'build', 'branch', 'pull request'] as const;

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

export function formatUsd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}
