// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { parseUserMessageDisplay } from './ChatMessageContent.js';
import { UserMessageBadges } from './UserMessageBadges.js';
import { thread } from './emailThreadFixture.js';

afterEach(cleanup);

describe('UserMessageBadges', () => {
  it('opens the forwarded email from either email tag', () => {
    const parsed = parseUserMessageDisplay(thread);
    render(<UserMessageBadges badges={parsed.badges} email={parsed.email} />);
    expect(screen.queryByText(/Footprints youth counselors/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /1 earlier message/ }));
    expect(screen.getByText(/Footprints youth counselors/)).toBeTruthy();
    expect(screen.getByText('Sherri (s@x.org)')).toBeTruthy();
    expect(screen.getByText(/No message of their own/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Email from Benson Tsai/ }));
    expect(screen.queryByText(/Footprints youth counselors/)).toBeNull();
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
