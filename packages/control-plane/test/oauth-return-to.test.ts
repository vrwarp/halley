import { describe, expect, it } from 'vitest';
import { sanitizeReturnTo } from '../src/auth/google.js';

describe('sanitizeReturnTo (post-sign-in landing path)', () => {
  it('keeps same-origin app deep links', () => {
    expect(sanitizeReturnTo('/?session=s1&page=/about')).toBe('/?session=s1&page=/about');
    expect(sanitizeReturnTo('/?tab=history')).toBe('/?tab=history');
  });

  it('drops one-shot sign-in notices', () => {
    expect(sanitizeReturnTo('/?session=s1&authError=x&email=a%40b')).toBe('/?session=s1');
  });

  it.each([
    [undefined],
    [null],
    [''],
    ['https://evil.example/'],
    ['//evil.example/'],
    ['/\\evil.example'],
    ['javascript:alert(1)'],
    ['/api/auth/logout'],
    ['/p/s1/'],
    ['/internal/x'],
    ['/\n/evil'],
    [`/${'a'.repeat(3000)}`],
  ])('rejects %j', (raw) => {
    expect(sanitizeReturnTo(raw as string | null | undefined)).toBe('/');
  });
});
