/**
 * Text going into and coming out of the models: the prompts built from a job, and the parsing of
 * the agent's final message and of the triage answer. Pure.
 */
import {
  TRIAGE_OUTCOMES,
  type DeveloperJobReport,
  type DeveloperJobRequest,
  type DeveloperJobThreadMessage,
  type DeveloperOpenItem,
  type TriageOutcome,
} from '@halley/shared';

/** Words people must not be shown (plan section 4), with plain replacements. */
const PLAIN_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/\bfailed checks\b/gi, 'problems found while testing'],
  [/\bbudgets?\b/gi, 'daily allowance'],
  [/\bwithdrawn\b/gi, 'taken back'],
];

/** Makes sure a message for people avoids the words the plan rules out. */
export function plainLanguage(text: string): string {
  let out = text;
  for (const [re, replacement] of PLAIN_REPLACEMENTS) out = out.replace(re, replacement);
  return out.trim();
}

function authorLabel(author: string): string {
  if (author === 'developer') return 'Developer';
  if (author === 'system') return 'Halley';
  return 'Person';
}

export function formatThread(thread: readonly DeveloperJobThreadMessage[]): string {
  if (thread.length === 0) return '(no messages yet)';
  return thread
    .map((m) => `${authorLabel(m.author)}${m.kind !== 'message' ? ` (${m.kind})` : ''}: ${m.body.trim()}`)
    .join('\n\n');
}

export function formatReport(report: DeveloperJobReport): string {
  return [
    `Report ${report.number} (${report.kind === 'bug' ? 'a problem' : 'a feature request'})`,
    `Title: ${report.title.trim()}`,
    '',
    report.body.trim(),
  ].join('\n');
}

export function buildTriagePrompt(
  report: DeveloperJobReport,
  thread: readonly DeveloperJobThreadMessage[],
  openItems: readonly DeveloperOpenItem[],
): string {
  const items = openItems.filter((i) => i.number !== report.number);
  const list =
    items.length === 0
      ? '(none)'
      : items
          .map(
            (i) =>
              `- Report ${i.number} [${i.state === 'change' ? 'live change' : 'open report'}]: ${i.title.trim()}${
                i.summary.trim() ? ` -- ${i.summary.trim()}` : ''
              }`,
          )
          .join('\n');
  return [
    'The report to sort:',
    '',
    formatReport(report),
    '',
    'Conversation on this report so far:',
    '',
    formatThread(thread),
    '',
    'Open reports and live changes:',
    '',
    list,
  ].join('\n');
}

export interface TriageAnswer {
  outcome: TriageOutcome | 'question';
  message: string;
  /** Report number named by the model. */
  duplicateOfNumber?: number;
}

/** Extracts the JSON object from the model's answer (tolerating code fences and stray prose). */
export function parseTriageAnswer(text: string): TriageAnswer | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  let json: unknown;
  try {
    json = JSON.parse(text.slice(start, end + 1)) as unknown;
  } catch (err) {
    void err; // not JSON: the caller asks the model again
    return null;
  }
  if (!json || typeof json !== 'object') return null;
  const o = json as Record<string, unknown>;
  const outcome = String(o.outcome ?? '').trim().toLowerCase();
  const message = typeof o.message === 'string' ? o.message.trim() : '';
  if (!message) return null;
  if (outcome !== 'question' && !(TRIAGE_OUTCOMES as readonly string[]).includes(outcome)) return null;
  const dup = Number(o.duplicateOf);
  return {
    outcome: outcome as TriageAnswer['outcome'],
    message,
    duplicateOfNumber: Number.isInteger(dup) && dup > 0 ? dup : undefined,
  };
}

export function buildWorkMessage(job: Pick<DeveloperJobRequest, 'thread'> & { report: DeveloperJobReport }): string {
  return [
    'Please resolve this report.',
    '',
    formatReport(job.report),
    '',
    'Conversation on this report so far:',
    '',
    formatThread(job.thread),
    '',
    'Work in the current directory. When you are finished, end with the final message in the required form.',
  ].join('\n');
}

const REPAIR_INTRO: Record<NonNullable<DeveloperJobRequest['repair']>['reason'], string> = {
  checks: 'The full checks found problems with your change. Their output is below. Fix the cause, not the check.',
  reviewer: 'A reviewer read your change and has these concerns. Address each one, or explain plainly why it does not apply.',
  maintainer: 'The person who looks after Halley asked for these changes to your work.',
  conflict:
    'Your change no longer combines cleanly with the current version of Halley or with another change. Adjust it so it does.',
};

export function buildRepairMessage(
  job: Pick<DeveloperJobRequest, 'thread' | 'repair'> & { report: DeveloperJobReport },
): string {
  const repair = job.repair ?? { reason: 'maintainer' as const, detail: '' };
  const recent = job.thread.slice(-6);
  return [
    `More work is needed on Report ${job.report.number}. You are on the same branch, with your earlier change in place.`,
    '',
    REPAIR_INTRO[repair.reason],
    '',
    repair.detail.trim() || '(no details were given)',
    ...(recent.length > 0 ? ['', 'Latest messages on the report:', '', formatThread(recent)] : []),
    '',
    'When you are finished, end with the final message in the required form, describing the whole change as it now stands.',
  ].join('\n');
}

export type AgentStatus = 'done' | 'question' | 'needs_maintainer' | 'cannot_reproduce';

export interface FinalMessage {
  status: AgentStatus | null;
  /** One line for the commit subject (never text from the report). */
  commit: string;
  problem: string;
  summary: string;
}

const FIELD_RE = /^\s*(?:[*_`#>-]+\s*)?(STATUS|COMMIT|PROBLEM|SUMMARY)\s*[*_`]*\s*:\s*[*_`]*\s*(.*)$/i;

/** Parses the `STATUS / COMMIT / PROBLEM / SUMMARY` form of the agent's final message. */
export function parseFinalMessage(text: string): FinalMessage {
  const fields: Record<string, string[]> = {};
  let current: string | null = null;
  for (const line of text.replace(/```/g, '').split(/\r?\n/)) {
    const m = FIELD_RE.exec(line);
    if (m) {
      current = m[1]!.toUpperCase();
      fields[current] = [m[2] ?? ''];
    } else if (current) {
      fields[current]!.push(line);
    }
  }
  const get = (k: string) => (fields[k] ?? []).join('\n').trim();
  const rawStatus = get('STATUS').toLowerCase().replace(/[^a-z_]/g, '');
  const status = (['done', 'question', 'needs_maintainer', 'cannot_reproduce'] as const).find((s) => s === rawStatus) ?? null;
  const summary = get('SUMMARY') || (Object.keys(fields).length === 0 ? text.trim() : '');
  return {
    status,
    commit: (get('COMMIT').split('\n')[0] ?? '').trim(),
    problem: get('PROBLEM'),
    summary,
  };
}

/** Commit subject and body for a change: refers to the report by number, never to a person. */
export function buildCommitMessage(reportNumber: number, final: FinalMessage, kind: 'work' | 'repair'): string {
  let subject = final.commit.replace(/\s+/g, ' ').replace(/[.\s]+$/, '').slice(0, 100);
  if (!subject) subject = kind === 'repair' ? 'Follow-up change' : 'Change';
  return `${subject} (Report ${reportNumber})\n\nReport ${reportNumber}\n`;
}

/** Branch of a report's change. The slug is the report kind: nothing a person wrote reaches a branch name. */
export function fixBranchName(report: Pick<DeveloperJobReport, 'number' | 'kind'>): string {
  return `halley-fix/${report.number}-${report.kind}`;
}
