// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { parseUserMessageDisplay } from './ChatMessageContent.js';
import { UserMessageBadges } from './UserMessageBadges.js';
import { thread } from './emailThreadFixture.js';

afterEach(cleanup);

describe('UserMessageBadges', () => {
  it('"Email from" opens the email itself; "earlier messages" opens the thread history', () => {
    const parsed = parseUserMessageDisplay(thread);
    render(<UserMessageBadges badges={parsed.badges} email={parsed.email} />);
    expect(screen.queryByText(/Footprints youth counselors/)).toBeNull();

    const earlier = screen.getByRole('button', { name: /1 earlier message/ });
    const from = screen.getByRole('button', { name: /Email from Benson Tsai/ });
    fireEvent.click(earlier);
    expect(screen.getByText(/Footprints youth counselors/)).toBeTruthy();
    expect(screen.getByText('Sherri (s@x.org)')).toBeTruthy();
    expect(screen.queryByText(/No message of their own/)).toBeNull(); // the email itself is not in this panel
    expect(earlier.getAttribute('aria-expanded')).toBe('true');
    expect(from.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(from); // switches to the email itself
    expect(screen.queryByText(/Footprints youth counselors/)).toBeNull();
    expect(screen.getByText(/No message of their own/)).toBeTruthy();
    expect(from.getAttribute('aria-expanded')).toBe('true');
    expect(earlier.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(from); // and closes
    expect(screen.queryByText(/No message of their own/)).toBeNull();
  });

  it('makes links in the email clickable', () => {
    const parsed = parseUserMessageDisplay(
      '<email_thread ref="r">\n<request from="Jen (j@x.org)" role="editor">\nSlides: https://docs.google.com/presentation/d/abc/edit?usp=sharing.\n</request>\n</email_thread>',
    );
    render(<UserMessageBadges badges={parsed.badges} email={parsed.email} />);
    fireEvent.click(screen.getByRole('button', { name: /Email from Jen/ }));
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://docs.google.com/presentation/d/abc/edit?usp=sharing');
  });

  it('keeps ordinary tags as plain labels', () => {
    render(<UserMessageBadges badges={['Heading: Welcome']} />);
    expect(screen.getByText('Heading: Welcome')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
