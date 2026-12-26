/**
 * What Halley did with an email, in plain words for the email screen. It reads the decision trail the
 * intake code writes (`trace`: "a → b → c"); the trail itself stays available for support.
 */
import type { InboundEmailRow, InboundStatus } from './store.js';

/** Which filter of the mail list an email belongs to. */
export type MailGroup = 'worked' | 'held' | 'ignored';

export interface EmailExplanation {
  group: MailGroup;
  /** One short phrase for the list. */
  did: string;
  /** What happened, one sentence each. */
  steps: string[];
}

type Row = Pick<
  InboundEmailRow,
  'status' | 'trace' | 'from_address' | 'spoof' | 'claimed_address' | 'authenticated' | 'held_reason' | 'user_id' | 'reviewed_by' | 'root_session_id' | 'list_address' | 'attempts'
>;
type NameOf = (userId: string | null) => string | null;

const GROUP: Record<InboundStatus, MailGroup> = {
  processing: 'worked',
  session_created: 'worked',
  queued: 'worked',
  delivered: 'worked',
  nothing_to_do: 'worked',
  no_reply: 'worked',
  added: 'worked',
  claimed: 'worked',
  help_reply: 'worked',
  help_case: 'worked',
  pending_review: 'held',
  held: 'held',
  failed: 'held',
  dry_run: 'worked',
  dismissed: 'ignored',
  dropped: 'ignored',
  left_in_junk: 'ignored',
  self_test: 'ignored',
};

const isInternalPath = (trace: string) => /(^| → )internal path: /.test(trace);

/** Why an email is held, for the person who decides what happens to it. */
export function explainHeld(row: Pick<Row, 'spoof' | 'claimed_address' | 'from_address' | 'trace' | 'authenticated' | 'held_reason'>): string {
  const reason = row.held_reason ?? '';
  if (row.spoof) {
    const address = row.claimed_address ?? row.from_address;
    const how = isInternalPath(row.trace) ? "it wasn't sent from your Microsoft 365" : "Halley couldn't confirm who sent it";
    return `This may be a fake. It uses ${address}, but ${how}. Ask that person before doing anything with it.`;
  }
  if (reason === 'Unknown sender') return row.authenticated ? "Halley doesn't know this address." : "Halley doesn't know this address and couldn't confirm who sent it.";
  if (reason.startsWith('Halley was only copied')) return "Halley was only in Cc, so it didn't start on this.";
  if (reason.startsWith('Not addressed to Halley')) return "Halley wasn't in To, so it didn't start on this. It may have come through a group.";
  if (reason === 'Over the daily limit') return 'The sender reached the daily limit for new drafts.';
  if (reason.startsWith('Over the daily limit for ')) return `${reason.slice('Over the daily limit for '.length)} reached its daily limit.`;
  if (reason === 'Matches more than one thread') return "It matches more than one draft's email thread, so Halley couldn't tell which one to use.";
  if (reason.startsWith('Could not start on it')) return "Halley couldn't start on this.";
  const failed = /^failed (\d+) times/.exec(reason);
  if (failed) {
    const n = Number(failed[1]);
    return `Halley tried ${n} ${n === 1 ? 'time' : 'times'} and couldn't read this email.`;
  }
  return reason ? `${reason}.` : 'Halley held this for a person to look at.';
}

function automatic(reason: string): string {
  if (reason === 'mailing-list message') return "It came from a mailing list or newsletter that Halley isn't set to read.";
  if (reason === 'sent by Halley itself') return 'Halley sent it itself.';
  if (reason === 'no From address') return 'It has no sender.';
  if (/bounce|delivery report/.test(reason)) return "It's a notice about an email that couldn't be delivered.";
  if (/auto-reply|auto-replied/i.test(reason)) return "It's an automatic reply.";
  return "It's an automatic message.";
}

/** One part of the trail as a sentence, or null when the other sentences already say it. */
function sentence(part: string, row: Row, sender: string | null, dry: boolean): string | null {
  let m: RegExpExecArray | null;
  if ((m = /^dropped: (.*)$/.exec(part))) return automatic(m[1]!);
  if (part.startsWith('internal path: ')) return part.includes('✗') ? "It uses a church address, but it wasn't sent from your Microsoft 365." : 'It was sent from inside your Microsoft 365.';
  if (part.startsWith('external path: ')) return part.includes('✗') ? "Halley couldn't confirm who sent it." : "The sender's email service confirms the address.";
  if (part.startsWith('spoof: ')) return `It claims to be from ${row.claimed_address ?? row.from_address}, so it may be a fake.`;
  if (part.startsWith('unknown')) return `Halley doesn't know ${row.from_address || 'the sender'}.`;
  if (part.startsWith('user via primary')) return `The address belongs to ${sender ?? 'someone who uses Halley'}.`;
  if (part.startsWith('user via alias')) return `It's another email address for ${sender ?? 'someone who uses Halley'}.`;
  if ((m = /^post to the watched list (.+)$/.exec(part))) return `It was posted to ${m[1]}, which Halley reads.`;
  if (/^sender .* not verified/.test(part)) return "Halley couldn't confirm who posted it.";
  if (/^thread \w+ expired/.test(part)) return 'It answers an older conversation that had been quiet for more than 30 days.';
  if (/^thread \w+ is published/.test(part)) return 'The draft from this conversation was already published.';
  if (part === 'thread muted: dismissed') return 'Someone chose to ignore the rest of this conversation.';
  if (part.startsWith('Halley was only copied')) return 'Halley was only in Cc.';
  if (part.startsWith('not addressed to Halley directly')) return "Halley wasn't in To.";
  if ((m = /^already (\d+) answers/.exec(part))) {
    const n = Number(m[1]);
    return `Halley had already answered ${n} ${n === 1 ? 'time' : 'times'} in this conversation that day.`;
  }
  if (/^(the conversation continues on draft|pending review on thread|added to thread)/.test(part)) return 'It belongs to a conversation that already has a draft.';
  if ((m = /^new session for ([^\s,]+)/.exec(part))) return `Halley ${dry ? 'would start' : 'started'} a draft for ${m[1]}.`;
  if ((m = /^follow-up session for (\S+)/.exec(part))) return `Halley ${dry ? 'would start' : 'started'} a new draft from the live website for ${m[1]}.`;
  if ((m = /^held: over the daily limit of (\d+)/.exec(part))) {
    const n = Number(m[1]);
    return `The sender had already started ${n} ${n === 1 ? 'draft' : 'drafts'} by email that day.`;
  }
  if (part.startsWith('duplicate of an earlier copy')) return 'Halley already had a copy of it.';
  if ((m = /^the copy that came through (.+) is used instead$/.exec(part))) return `Halley used the copy that came through ${m[1]}.`;
  if (part.startsWith('could not run: ')) return "Halley couldn't start on it.";
  if (part.startsWith('the workspace did not start')) return "The draft didn't open, so Halley couldn't start on it.";
  if (part.startsWith('dismissed after 30 days')) return 'Nobody looked at it for 30 days, so Halley deleted it.';
  if (part.startsWith('nothing needed an answer')) return "It didn't need an answer, so Halley didn't send one.";
  if (part.startsWith('nothing to change on the website')) {
    return `There was nothing to change on the website. ${part.includes('told the sender') ? 'Halley told the sender.' : 'Halley sent no email.'}${part.includes('removed the empty draft') ? ' The empty draft was removed.' : ''}`;
  }
  if ((m = /^self-test ✓ \((\d+) s\)/.exec(part))) {
    const n = Number(m[1]);
    return `Halley's test email arrived after ${n} ${n === 1 ? 'second' : 'seconds'}.`;
  }
  if (part.startsWith('help case')) return 'It reports a problem with Halley itself.';
  return null;
}

export function explainEmail(row: Row, nameOf: NameOf = () => null): EmailExplanation {
  const { status, trace } = row;
  const dry = status === 'dry_run';
  const has = (text: string) => trace.includes(text);
  const reviewer = nameOf(row.reviewed_by);
  const steps: string[] = [];
  for (const part of trace.split(' → ')) {
    const s = sentence(part.trim(), row, nameOf(row.user_id), dry);
    if (s && !steps.includes(s)) steps.push(s);
  }
  const say = (group: MailGroup, did: string, last?: string | null): EmailExplanation => ({ group, did, steps: last ? [...steps, last] : steps });
  const group = GROUP[status] ?? 'worked';

  switch (status) {
    case 'processing':
      return row.attempts > 0 ? say(group, 'Trying again', "Reading it didn't work. Halley will try again.") : say(group, 'Reading it');
    case 'session_created':
      return say(group, 'Starting on it', 'Halley is about to work on it.');
    case 'queued':
      return say(group, 'Waiting its turn', 'Halley will work on it after the earlier emails finish.');
    case 'delivered': {
      const started = /(^| → )(new|follow-up) session for /.test(trace);
      return say(group, started ? 'Started a draft' : 'Worked on the draft', started ? null : 'Halley worked on it in that draft.');
    }
    case 'nothing_to_do':
      return say(group, 'Nothing to change');
    case 'no_reply':
      return say(group, 'Read it, no reply needed');
    case 'added':
      return say(group, 'Added to a draft', `${reviewer ?? 'Someone'} added it to the draft.`);
    case 'claimed':
      return say(group, 'Held, then started a draft', `Halley held it, and ${reviewer ?? 'someone'} started a draft from it.`);
    case 'help_case':
      return say(group, 'Opened a help case', 'Halley opened a help case.');
    case 'help_reply':
      return say(group, 'Reply about a help case', 'It answers an email about a help case.');
    case 'pending_review':
      return say(group, 'Waiting to be added', 'It is waiting in the draft until someone adds it.');
    case 'held': {
      const known = /^(Unknown sender|Claimed to be|Over the daily limit$|Halley was only copied|Not addressed)/.test(row.held_reason ?? '');
      return say(group, row.spoof ? 'Held, may be a fake' : 'Held for you', known ? 'Halley held it for a person to look at.' : explainHeld(row));
    }
    case 'failed':
      return say(group, "Couldn't read it", "Halley couldn't read it.");
    case 'dry_run': {
      const last = 'This was a dry run, so Halley did nothing.';
      if (/(^| → )(new|follow-up) session for /.test(trace)) return say('worked', 'Dry run: would start a draft', last);
      if (/the conversation continues|added to thread/.test(trace)) return say('worked', 'Dry run: would work on it', last);
      if (has('thread muted')) return say('ignored', 'Dry run: would ignore it', last);
      if (has('help case')) return say('worked', 'Dry run: would open a help case', last);
      return say('held', 'Dry run: would hold it', last);
    }
    case 'dismissed':
      if (has('dismissed after 30 days')) return say(group, 'Deleted after 30 days');
      if (has('thread muted')) return say(group, 'Ignored', 'Halley ignored it.');
      if (row.root_session_id) return say(group, 'Not added', `${reviewer ?? 'Someone'} chose not to add it to the draft.`);
      return say(group, 'Deleted', `Halley held it, and ${reviewer ?? 'someone'} deleted it.`);
    case 'dropped': {
      const reason = /dropped: ([^→]*)/.exec(trace)?.[1]?.trim();
      const did = has('duplicate of') || has('is used instead') ? 'Ignored, a second copy' : reason === 'mailing-list message' ? 'Ignored, mailing list' : reason ? 'Ignored, automatic mail' : 'Ignored';
      return say(group, did, 'Halley ignored it.');
    }
    case 'left_in_junk':
      return say(group, 'Left in Junk', 'It was in the Junk folder, so Halley left it there.');
    case 'self_test':
      return say(group, 'Self-test');
  }
}
