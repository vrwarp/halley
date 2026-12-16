import { describe, expect, it } from 'vitest';
import { whenTheyLook } from './HelpSheet.js';

const contact = (name: string, hours: string) => ({ name, how: '', email: null, phone: '', hours });

describe('the receipt says when the developer looks (fix round 3)', () => {
  it('from the hours an admin gave their contact; nothing when Halley does not know', () => {
    expect(whenTheyLook('Sam', [contact('Joy', 'Mon to Thu, 9 to 1'), contact('Sam', 'Evenings')])).toBe('Sam usually looks at these: Evenings. ');
    expect(whenTheyLook('the developer', [contact('Joy', 'Mon to Thu, 9 to 1')])).toBe('');
    expect(whenTheyLook('Sam', [contact('Sam', '')])).toBe('');
  });
});
