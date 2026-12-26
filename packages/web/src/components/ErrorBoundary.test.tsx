// Changed by design with Halley Help: "Something went wrong" became the calm error card
// (That didn't work · You didn't break anything · Try again · Get help · Carry on · the code).
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ErrorBoundary, LoadErrorScreen } from './ErrorBoundary.js';

describe('LoadErrorScreen', () => {
  it('shows the calm card, what happened and the countdown to the next try', () => {
    const html = renderToStaticMarkup(<LoadErrorScreen message="Halley didn't load. HTTP 502" retryInMs={4000} onRetry={() => {}} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('That didn&#x27;t work.');
    expect(html).toContain('You didn&#x27;t break anything.');
    expect(html).toContain('HTTP 502');
    expect(html).toContain('Trying again automatically in 4 seconds');
    expect(html).toContain('Try again');
    expect(html).toContain('Get help');
  });

  it('omits the countdown when automatic retry is off and never shows 0 seconds', () => {
    expect(renderToStaticMarkup(<LoadErrorScreen message="m" retryInMs={null} onRetry={() => {}} />)).not.toContain('Trying again automatically');
    expect(renderToStaticMarkup(<LoadErrorScreen message="m" retryInMs={10} onRetry={() => {}} />)).toContain('in 1 second.');
  });

  it('offers Carry on only when there is somewhere to go', () => {
    expect(renderToStaticMarkup(<LoadErrorScreen message="m" retryInMs={null} onRetry={() => {}} />)).not.toContain('Back to dashboard');
    expect(renderToStaticMarkup(<LoadErrorScreen message="m" retryInMs={null} onRetry={() => {}} onCarryOn={() => {}} carryOnLabel="Back to dashboard" />)).toContain(
      'Back to dashboard',
    );
  });
});

describe('ErrorBoundary', () => {
  it('renders children while there is no error', () => {
    expect(renderToStaticMarkup(<ErrorBoundary>hello</ErrorBoundary>)).toBe('hello');
  });

  it('turns a thrown value into the error card, without the raw message', () => {
    const state = ErrorBoundary.getDerivedStateFromError('boom');
    expect(state.error).toBeInstanceOf(Error);
    const boundary = new ErrorBoundary({ children: 'child' });
    boundary.state = { error: state.error!, code: 'HLP-7K2Q-M4XA', failedTries: 0 };
    const html = renderToStaticMarkup(<>{boundary.render()}</>);
    expect(html).toContain('That didn&#x27;t work.');
    expect(html).toContain('Everything Halley had already saved is safe.');
    expect(html).toContain('HLP-7K2Q-M4XA');
    expect(html).not.toContain('boom');
    expect(html).not.toContain('Something went wrong');
  });

  it('logs caught render errors', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const b = new ErrorBoundary({ children: null });
    b.setState = vi.fn() as typeof b.setState;
    b.componentDidCatch(new Error('x'), { componentStack: '\n at Foo' });
    expect(err).toHaveBeenCalledWith('[halley] Unhandled render error', expect.any(Error), '\n at Foo');
    expect(b.setState).toHaveBeenCalledWith(expect.objectContaining({ code: expect.stringMatching(/^HLP-/) }));
    err.mockRestore();
  });
});
