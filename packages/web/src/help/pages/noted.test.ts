import { describe, expect, it } from 'vitest';
import { notedSentences, repairNoted } from './noted.js';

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

  // Changed by design (decision 84): the office's remark is shown to the person too (fix round 5 had
  // kept it for the helpers); one list for every view, so nothing else about the pass-on is said
  it('fix round 6: a quote that ends a sentence takes no second full stop; a yes to the guess says what it was', () => {
    expect(notedSentences([a('typed', 'typed', 'Typed', 'Bea is the third person this month.')])).toEqual(['Typed: “Bea is the third person this month.”']);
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
