// @vitest-environment happy-dom
import type { PageRequestMetadata } from '@halley/shared';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NewPageCard, pageStatusText } from './NewPageCard.js';

afterEach(cleanup);

const failed: PageRequestMetadata = {
  pageRequestId: 'pr-1',
  title: 'Easter Concert',
  route: '/easter-concert',
  file: 'src/pages/easter-concert.astro',
  section: 'pages',
  nav: { mode: 'none' },
  unlisted: false,
  status: 'failed',
};

function show(pageRequest: PageRequestMetadata = failed, overrides: { canEdit?: boolean; onDelete?: (route: string) => Promise<void> } = {}) {
  const onDelete = overrides.onDelete ?? vi.fn(async () => {});
  const onRetry = vi.fn(async () => {});
  const view = render(
    <NewPageCard
      pageRequest={pageRequest}
      persona="non-technical"
      canEdit={overrides.canEdit ?? true}
      spendCapped={false}
      onNavigateRoute={() => {}}
      onRetry={onRetry}
      onDelete={onDelete}
    />,
  );
  return { onDelete, onRetry, view };
}

describe('NewPageCard', () => {
  it('asks before deleting the page, in place of the buttons, and "Keep" changes nothing', () => {
    const { onDelete } = show();

    fireEvent.click(screen.getByRole('button', { name: 'Delete page' }));
    expect(onDelete).not.toHaveBeenCalled();
    const question = screen.getByRole('group', { name: 'Delete this page?' });
    expect(question.textContent).toContain('Delete this page?');
    // the question stands in for the buttons: nothing else to press by mistake
    expect(screen.queryByRole('button', { name: 'Try writing content again' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Delete this page?' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Try writing content again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete page' })).toBeTruthy();
  });

  it('deletes only on the second "Delete page"', async () => {
    let finish!: () => void;
    const onDelete = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    show({ ...failed, status: 'capped' }, { onDelete });

    fireEvent.click(screen.getByRole('button', { name: 'Delete page' }));
    const confirm = screen.getByRole('button', { name: 'Delete page' }) as HTMLButtonElement;
    fireEvent.click(confirm);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledWith('/easter-concert');
    // while it is being deleted neither answer can be pressed again
    expect(confirm.disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Keep' }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => finish());
    expect(screen.queryByRole('group', { name: 'Delete this page?' })).toBeNull();
  });

  it('drops the question when the page moves on, so it is not waiting if the page fails again', () => {
    const { view, onDelete, onRetry } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Delete page' }));
    const again = (pageRequest: PageRequestMetadata) =>
      view.rerender(
        <NewPageCard
          pageRequest={pageRequest}
          persona="non-technical"
          canEdit
          spendCapped={false}
          onNavigateRoute={() => {}}
          onRetry={onRetry}
          onDelete={onDelete}
        />,
      );
    again({ ...failed, status: 'writing' });
    again(failed);
    expect(screen.queryByRole('group', { name: 'Delete this page?' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Try writing content again' })).toBeTruthy();
  });

  it('offers no recovery buttons to someone who cannot edit', () => {
    show(failed, { canEdit: false });
    expect(screen.queryByRole('button', { name: 'Delete page' })).toBeNull();
  });

  it('says in plain sentences what a reached budget means for the new page', () => {
    expect(pageStatusText('capped')).toBe(
      'Daily AI budget reached. The page is created; Halley can write its content once there is budget again.',
    );
    show({ ...failed, status: 'capped' });
    expect(screen.getByText(/The page is created; Halley can write its content once there is budget again\./)).toBeTruthy();
  });
});
