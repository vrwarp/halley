// @vitest-environment happy-dom
import type { SiteChecksStateDto } from '@halley/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CheckRepairLine, SiteChecksNotice } from './SiteChecksNotice.js';

afterEach(cleanup);

function show(checks: SiteChecksStateDto | null, autoFixAt: number | null = null) {
  const onFixNow = vi.fn();
  const onHold = vi.fn();
  const view = render(<SiteChecksNotice checks={checks} autoFixAt={autoFixAt} onFixNow={onFixNow} onHold={onHold} />);
  return { onFixNow, onHold, view };
}

describe('SiteChecksNotice', () => {
  it('shows nothing when there is nothing to say (no checks, idle, passed)', () => {
    for (const checks of [null, { status: 'idle', attempts: 0 }, { status: 'passed', attempts: 0 }] as const) {
      const { view } = show(checks);
      expect(view.container.firstChild).toBeNull();
      cleanup();
    }
  });

  it('running: a quiet line and no buttons', () => {
    show({ status: 'running', attempts: 0 });
    expect(screen.getByRole('status').textContent).toContain('Checking the site');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('repairing: no row, because the chat already has the line that says so', () => {
    const { view } = show({ status: 'repairing', attempts: 1 });
    expect(view.container.firstChild).toBeNull();
    cleanup();
    // the line in the chat is the record of it
    const line = render(<CheckRepairLine failedChecks={[]} />);
    expect(line.container.textContent).toBe('Halley found a problem with the last change and is fixing it.');
  });

  it('failed with a countdown: says when the fix starts and offers Fix it / Not now', () => {
    const { onFixNow, onHold } = show({ status: 'awaiting_user', attempts: 0, autoFixInMs: 20_000 }, Date.now() + 20_000);
    expect(screen.getByRole('status').textContent).toMatch(/fix it in (20|19)s/);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onHold).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Fix it' }));
    expect(onFixNow).toHaveBeenCalledTimes(1);
  });

  it('failed and held: no countdown, only Fix it', () => {
    show({ status: 'awaiting_user', attempts: 0 });
    expect(screen.getByRole('status').textContent).not.toMatch(/\ds\./);
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Fix it' })).toBeTruthy();
  });

  it('failed while Halley is busy: explains it waits, no buttons', () => {
    show({ status: 'failed_pending', attempts: 0 });
    expect(screen.getByRole('status').textContent).toContain('after this');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('gave up: offers Try again', () => {
    const { onFixNow } = show({ status: 'gave_up', attempts: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onFixNow).toHaveBeenCalledTimes(1);
  });

  it('the transcript line names the failed checks only when asked', () => {
    const { container, rerender } = render(<CheckRepairLine failedChecks={['astro build']} />);
    expect(container.textContent).not.toContain('astro build');
    rerender(<CheckRepairLine failedChecks={['astro build']} showDetail />);
    expect(container.textContent).toContain('astro build');
  });
});
