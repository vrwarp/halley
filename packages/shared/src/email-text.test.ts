import { describe, expect, it } from 'vitest';
import { cleanEmailForDisplay, splitNothingToDo } from './email-text.js';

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

describe('splitNothingToDo', () => {
  it('takes the mark off only when it is the last line', () => {
    expect(splitNothingToDo('Already done.\n\n[[nothing-to-do]]\n')).toEqual({ text: 'Already done.', nothingToDo: true });
    expect(splitNothingToDo('Already done.\n`[[nothing-to-do]]`')).toEqual({ text: 'Already done.', nothingToDo: true });
    expect(splitNothingToDo('I did not write [[nothing-to-do]]').nothingToDo).toBe(false);
    expect(splitNothingToDo('[[nothing-to-do]]\nWhich page?').nothingToDo).toBe(false);
  });
});
