import { describe, expect, it } from 'vitest';
import { notedSentences } from './noted.js';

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
    expect(notedSentences([a('office.reason', 'office_reason', 'Why the office sent it', 'Third person this month')], { helper: true })).toEqual(['The office added: “Third person this month”.']);
  });

  it("fix round 5 (decision 73): the office's remark is for the helpers only, never on the person's own case", () => {
    expect(notedSentences([a('office.reason', 'office_reason', 'Why the office sent it', 'Third person this month')])).toEqual([]);
  });

  it("fix round 5: the help page's check is noted as what the page said, never as the person's choice", () => {
    expect(notedSentences([a('help_page.verdict', 'halley_answering', 'Halley is answering.')])).toEqual(['The help page said: “Halley is answering”.']);
  });
});
