/**
 * The handoff note a draft starts from on the normal version after it left the improved one
 * (docs/self-improvement-plan.md, section 6). The conversation store never travels that way, so
 * the control plane writes a note from the best source it has, in this order:
 *
 * 1. `capture`  the latest transcript saved at the end of an agent turn
 * 2. `export`   the transcript read from the draft's runner (only while the improved host is up)
 * 3. `salvage`  a summary a model reconstructs from damaged captures
 * 4. `git`      the checkpoint messages and changed files of the backed-up branch
 */
import type { HandoffReason, HandoffSource } from '@halley/shared';
import { parseChangedFilesJson, type ControlPlaneDb, type SessionRecord } from './db.js';
import type { BackedUpBranchSummary } from './drivers/workspace-driver.js';
import { extractTranscriptTurnDigest } from './handoff.js';
import { ignore } from './log.js';

export interface HandoffNote {
  note: string;
  source: HandoffSource;
  /** The earlier conversation when a usable transcript was found (kept as the readable old thread). */
  transcriptJson: string | null;
}

export interface HandoffSources {
  db: Pick<ControlPlaneDb, 'listTranscriptCaptures'>;
  /** Reads the transcript from the draft's runner; null when the improved host cannot be asked. */
  exportTranscript: (() => Promise<string | null>) | null;
  /** Has a model reconstruct a summary from fragments; null when no model call may be made. */
  salvage: ((fragments: string) => Promise<string | null>) | null;
  /** Checkpoint messages and changed files of the backed-up branch; null when there is no backup. */
  describeBranch: (() => Promise<BackedUpBranchSummary>) | null;
}

/** Fragments handed to the salvage model are capped (newest text kept). */
export const SALVAGE_FRAGMENT_CHARS = 24_000;

type TranscriptCheck = { usable: true; said: boolean } | { usable: false };

/** A transcript is usable when it parses and has an `entries` list; `said` when someone spoke. */
export function checkTranscript(transcriptJson: string): TranscriptCheck {
  let parsed: unknown;
  try {
    parsed = JSON.parse(transcriptJson);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return { usable: false };
  }
  const entries = (parsed as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries)) return { usable: false };
  return { usable: true, said: entries.length > 0 };
}

const SOURCE_LINES: Record<HandoffSource, string> = {
  capture: 'The summary below was taken from the conversation as it was saved after the last finished turn.',
  export: 'The summary below was read from the conversation on the improved version just now.',
  salvage:
    'The saved conversation was damaged. The summary below was reconstructed from what could still be read and may be incomplete or imprecise: check with the person before relying on a detail.',
  git: 'No part of the earlier conversation could be read. What follows is only the list of saved steps and changed files.',
};

function header(
  session: Pick<SessionRecord, 'title' | 'changed_files_json'>,
  opts: { reason: HandoffReason; headSha: string | null; source: HandoffSource },
): string[] {
  const lines: string[] = [];
  lines.push(
    opts.reason === 'canary_down'
      ? `HANDOFF NOTE: This draft continues "${session.title}", which was being edited on the improved version of Halley. The improved version could not be reached, so this draft was started on the normal version from the last saved state of the page. The original draft and its conversation are still on the improved version.`
      : opts.reason === 'switched_off'
        ? `HANDOFF NOTE: This draft ("${session.title}") was being edited on the improved version of Halley. An admin switched improvements off, so it has been moved back to the normal version.`
        : `HANDOFF NOTE: This draft ("${session.title}") was being edited on the improved version of Halley and has been moved back to the normal version.`,
  );
  lines.push(
    opts.headSha
      ? `The files are exactly as they were last saved (commit ${opts.headSha.slice(0, 7)}). The earlier conversation did not come along; this note stands in for it.`
      : 'Nothing had been saved yet, so this draft starts from the live site. The earlier conversation did not come along; this note stands in for it.',
  );
  lines.push(SOURCE_LINES[opts.source]);
  const files = parseChangedFilesJson(session.changed_files_json).slice(0, 20);
  if (files.length > 0) lines.push(`Files changed in the draft so far: ${files.join(', ')}.`);
  return lines;
}

/** First lines of the parts of a note that say what happened in the earlier conversation. */
const SUMMARY_MARKERS = [
  'Recent conversation from the earlier thread:',
  'Nothing had been said in the earlier thread yet.',
  'Reconstructed summary of the earlier conversation:',
  'Saved steps, newest first:',
  'Files that differ from the live site:',
  'Uploads mentioned earlier:',
];

/**
 * The part of a handoff note a person can read as "what was said and done before": everything
 * from the first summary paragraph on, without the note's opening lines (those are instructions
 * for the assistant and name a commit). Empty when the note holds nothing but its opening.
 */
export function handoffSummaryOf(note: string): string {
  const lines = note.split('\n');
  const start = lines.findIndex((line) => SUMMARY_MARKERS.some((m) => line.startsWith(m)));
  return start < 0 ? '' : lines.slice(start).join('\n').trim();
}

/**
 * Writes the handoff note from the first source that works. Never throws: the last source needs
 * nothing but the draft's row.
 */
export async function resolveHandoffNote(
  sources: HandoffSources,
  session: SessionRecord,
  opts: { reason: HandoffReason; headSha: string | null },
): Promise<HandoffNote> {
  const fromTranscript = (transcriptJson: string, source: 'capture' | 'export'): HandoffNote => {
    const digest = extractTranscriptTurnDigest(transcriptJson, { includeStagedUploads: true });
    const lines = header(session, { ...opts, source });
    if (digest.formatted) lines.push(`Recent conversation from the earlier thread:\n${digest.formatted}`);
    else lines.push('Nothing had been said in the earlier thread yet.');
    if (digest.stagedUploads.length > 0) lines.push(`Uploads mentioned earlier: ${digest.stagedUploads.join(', ')}.`);
    return { note: lines.join('\n'), source, transcriptJson };
  };

  // 1. The newest capture that can be read; damaged ones are kept as fragments for step 3
  const fragments: string[] = [];
  for (const capture of sources.db.listTranscriptCaptures(session.id)) {
    const check = checkTranscript(capture.transcriptJson);
    if (check.usable && check.said) return fromTranscript(capture.transcriptJson, 'capture');
    if (!check.usable) fragments.push(capture.transcriptJson);
  }

  // 2. Straight from the runner, read-only
  if (sources.exportTranscript) {
    try {
      const exported = await sources.exportTranscript();
      if (exported !== null && checkTranscript(exported).usable) return fromTranscript(exported, 'export');
    } catch (err) {
      ignore(err, 'handoff: reading the transcript from the improved version failed', { sessionId: session.id });
    }
  }

  // 3. A model reads what is left of the damaged captures
  if (fragments.length > 0 && sources.salvage) {
    try {
      const text = fragments.join('\n---\n').slice(-SALVAGE_FRAGMENT_CHARS);
      const summary = (await sources.salvage(text))?.trim();
      if (summary) {
        const lines = header(session, { ...opts, source: 'salvage' });
        lines.push(`Reconstructed summary of the earlier conversation:\n${summary}`);
        return { note: lines.join('\n'), source: 'salvage', transcriptJson: null };
      }
    } catch (err) {
      ignore(err, 'handoff: reconstructing the conversation from fragments failed', { sessionId: session.id });
    }
  }

  // 4. What git remembers
  const lines = header(session, { ...opts, source: 'git' });
  if (sources.describeBranch) {
    try {
      const branch = await sources.describeBranch();
      if (branch.checkpoints.length > 0) {
        lines.push(`Saved steps, newest first:\n${branch.checkpoints.slice(0, 30).map((c) => `- ${c}`).join('\n')}`);
      }
      if (branch.changedFiles.length > 0) {
        lines.push(`Files that differ from the live site:\n${branch.changedFiles.slice(0, 40).map((f) => `- ${f}`).join('\n')}`);
      }
    } catch (err) {
      ignore(err, 'handoff: reading the saved branch history failed', { sessionId: session.id });
    }
  }
  return { note: lines.join('\n'), source: 'git', transcriptJson: null };
}
