import { describe, expect, it } from 'vitest';
import { notedSentences, officeTimeNoted, repairNoted } from './noted.js';
import { verdictLine } from '@halley/shared';

const a = (card: string, answer: string, label: string, typed?: string) => ({ card, answer, label, ...(typed ? { typed } : {}) });

describe('"What Help noted" in sentences (fix round 3)', () => {
  it('says what happened, never a list of button labels, and counts repeats', () => {
    expect(
      notedSentences([
        a('short', 'walk', 'Walk me through it'),
        a('happened.publish', 'try', "Let's try something"),
        a('publish.try', 'publish_later', 'Publish later.'),
        a('hoping', 'not_sure', "I'm not sure"),
        a('hoping', 'not_sure', "I'm not sure"),
        a('goal_grid', 'goal.new_draft', 'Start a new draft'),
        a('send', 'send_it', 'Send it'),
      ]),
    ).toEqual([
      'Asked to be walked through it.',
      'Chose “Let\'s try something”.',
      'Tried from Help: publish later.',
      // Fix round 4: once, without a count
      "Wasn't sure.",
      'Picked: Start a new draft.',
      'Sent it.',
    ]);
  });

  it('keeps what was typed, word for word', () => {
    expect(notedSentences([a('typed', 'typed', 'Typed', 'The notice is missing')])).toEqual(['Typed: “The notice is missing”.']);
  });

  it("fix round 4: the office's reason for sending it on is the office's, never the person's typing", () => {
    expect(notedSentences([a('office.reason', 'office_reason', 'Why the office sent it', 'Third person this month')])).toEqual(['The office added: “Third person this month”.']);
  });

  // Changed by design (decision 84): the office's remark is shown to the person too (fix round 5 had
  // kept it for the helpers); one list for every view, so nothing else about the pass-on is said
  it("decision 84: the office's remark is the same sentence on the person's own case as on the helpers' view", () => {
    const answers = [a('office.reason', 'office_reason', 'Why the office sent it', 'Third person this month')];
    expect(notedSentences(answers)).toEqual(['The office added: “Third person this month”.']);
    expect(notedSentences(answers).join(' ')).not.toMatch(/passed|GitHub|sent it to/i);
  });

  it("fix round 5: the help page's check is noted as what the page said, never as the person's choice", () => {
    // Changed by design (fix round 7): the page's words are quoted whole, full stop inside the quote
    expect(notedSentences([a('help_page.verdict', 'halley_answering', 'Halley is answering.')])).toEqual(['The help page said: “Halley is answering.”']);
    // ...and as the page showed them (its reassurance has its own line there, so no "That isn't your fault")
    expect(notedSentences([a('help_page.verdict', 'halley_not_answering', verdictLine('halley_not_answering', { reassured: true }))])).toEqual(["The help page said: “Your internet is fine. Halley's server isn't answering.”"]);
  });

  it('fix round 6: a stuck case kept in Halley never reads "Sent it."; a quote that ends a sentence takes no second full stop; a yes to the guess says what it was', () => {
    // Changed by design (fix round 8): her choice, said as a choice (it may go to the developer later)
    expect(notedSentences([a('stuck.ask', 'send_it', 'Send it')], { stuck: true })).toEqual(['Chose to keep it in Halley.']);
    expect(notedSentences([a('office.reason', 'office_reason', 'Why', 'Bea is the third person this month.')])).toEqual(['The office added: “Bea is the third person this month.”']);
    expect(notedSentences([a('guess_goal', 'yes', 'Yes')])).toEqual(['Said the guess was right.']);
  });
});

describe('"Already tried" in What Help noted (decision 95, fix round 11)', () => {
  it("a repair that worked says I'll let Sam know anyway, never told anyway", () => {
    const line = repairNoted({ repair: 'restart_preview', outcome: 'fixed', before: { state: 'degraded', code: 'preview_starting', ms: 0 }, after: { state: 'ok', code: 'preview_ready', ms: 1000 }, reportQuietly: true }, 'Sam');
    expect(line).toBe("Already tried: Restart my draft's preview: fixed it, ready in 1.0 s (it was not ready). (it worked; I'll let Sam know anyway)");
    expect(line).not.toMatch(/told anyway/);
  });
});

describe("an office-log case's time (fix round 11)", () => {
  it("gives the office's time, marked as an estimate; nothing for other cases", () => {
    const at = (iso: string) => iso.slice(11, 16);
    expect(officeTimeNoted({ source: 'office_log', queued: { happenedAt: '2026-12-17T02:40:20Z' } }, at)).toBe('The office gave the time as about 02:40 (an estimate).');
    expect(officeTimeNoted({ source: 'button', queued: { happenedAt: '2026-12-17T02:40:20Z' } }, at)).toBeNull();
    expect(officeTimeNoted({ source: 'office_log', queued: null }, at)).toBeNull();
  });
});
