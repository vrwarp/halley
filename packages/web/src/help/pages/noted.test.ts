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
      "Wasn't sure (2 times).",
      'Picked: Start a new draft.',
      'Sent it.',
    ]);
  });

  it('keeps what was typed, word for word', () => {
    expect(notedSentences([a('typed', 'typed', 'Typed', 'The notice is missing')])).toEqual(['Typed: “The notice is missing”.']);
  });
});
