import { describe, expect, it } from 'vitest';
import { cleanEmailForDisplay, splitReplyMarks } from './email-text.js';

describe('cleanEmailForDisplay (emails stored before the clean-up)', () => {
  it('drops quote marks, rejoins wrapped lines and link brackets', () => {
    const stored = [
      '> Hi Church,',
      '> Thanksgiving is around the corner. That means that the church Thanksgiving',
      '> dinner is also coming up this Sat. We only have 21 people signed up so',
      '> far, so please sign up soon.',
      '> Please refer to link week of 10/27',
      '> <https://docs.google.com/presentation/d/abc/edit?usp=sharing>',
    ].join('\n');
    expect(cleanEmailForDisplay(stored)).toBe(
      'Hi Church,\nThanksgiving is around the corner. That means that the church Thanksgiving dinner is also coming up this Sat. We only have 21 people signed up so far, so please sign up soon.\nPlease refer to link week of 10/27\nhttps://docs.google.com/presentation/d/abc/edit?usp=sharing',
    );
  });

  it('leaves a short, unwrapped message as it is', () => {
    expect(cleanEmailForDisplay('Please add the picnic.\nThanks!')).toBe('Please add the picnic.\nThanks!');
  });
});

describe('splitReplyMarks', () => {
  const split = (t: string) => {
    const r = splitReplyMarks(t);
    return [r.text, [...r.marks].sort()];
  };
  it('takes known marks off the end only', () => {
    expect(split('Already done.\n\n[[nothing-to-do]]\n')).toEqual(['Already done.', ['nothingToDo']]);
    expect(split('Here it is.\n[[show-draft]]\n`[[nothing-to-do]]`')).toEqual(['Here it is.', ['nothingToDo', 'showDraft']]);
    expect(split('Here it is.\n[[show-draft]] [[nothing-to-do]]')).toEqual(['Here it is.', ['nothingToDo', 'showDraft']]);
    expect(split('[[no-reply]]')).toEqual(['', ['noReply']]);
    for (const t of ['I did not write [[changed]]', '[[changed]]\nWhich page?', 'x\n[[other]]']) expect(split(t)).toEqual([t, []]);
  });
});
