// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditableSessionTitle, normalizeSessionTitle } from './EditableSessionTitle.js';

afterEach(() => {
  cleanup();
});

const startEditing = () => {
  fireEvent.click(screen.getByRole('button', { name: /Rename thread/ }));
  return screen.getByRole('textbox', { name: 'Thread title' }) as HTMLInputElement;
};

describe('normalizeSessionTitle', () => {
  it('trims, collapses whitespace and caps the length', () => {
    expect(normalizeSessionTitle('  Sunday   Worship \n 12/6 ')).toBe('Sunday Worship 12/6');
    expect(normalizeSessionTitle('x'.repeat(250))).toHaveLength(200);
  });
});

describe('EditableSessionTitle', () => {
  it('renders plain text when not editable', () => {
    render(<EditableSessionTitle title="Read only" editable={false} onRename={vi.fn()} />);
    expect(screen.getByText('Read only')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('saves on Enter with the normalized title and shows it optimistically', async () => {
    const onRename = vi.fn(async () => {});
    render(<EditableSessionTitle title="Website update" editable onRename={onRename} />);
    const input = startEditing();
    expect(input.value).toBe('Website update');
    fireEvent.change(input, { target: { value: '  Sunday  Worship 12/6 ' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith('Sunday Worship 12/6');
    expect(screen.getByText('Sunday Worship 12/6')).toBeTruthy();
  });

  it('saves on blur', async () => {
    const onRename = vi.fn(async () => {});
    render(<EditableSessionTitle title="Old" editable onRename={onRename} />);
    const input = startEditing();
    fireEvent.change(input, { target: { value: 'New' } });
    await act(async () => {
      fireEvent.blur(input);
    });
    expect(onRename).toHaveBeenCalledWith('New');
  });

  it('cancels on Escape without saving, even when blur follows', async () => {
    const onRename = vi.fn(async () => {});
    render(<EditableSessionTitle title="Old" editable onRename={onRename} />);
    const input = startEditing();
    fireEvent.change(input, { target: { value: 'New' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Escape' });
      fireEvent.blur(input);
    });
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByText('Old')).toBeTruthy();
  });

  it('does not save an empty or unchanged title', async () => {
    const onRename = vi.fn(async () => {});
    render(<EditableSessionTitle title="Same" editable onRename={onRename} />);
    let input = startEditing();
    fireEvent.change(input, { target: { value: '   ' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    input = startEditing();
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByText('Same')).toBeTruthy();
  });

  it('rolls back and reports the error when saving fails', async () => {
    const err = new Error('nope');
    const onRename = vi.fn(async () => {
      throw err;
    });
    const onError = vi.fn();
    render(<EditableSessionTitle title="Old" editable onRename={onRename} onError={onError} />);
    const input = startEditing();
    fireEvent.change(input, { target: { value: 'New' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onError).toHaveBeenCalledWith(err);
    expect(screen.getByText('Old')).toBeTruthy();
    expect(screen.queryByText('New')).toBeNull();
  });

  it('shows a title changed elsewhere (e.g. by the agent)', () => {
    const { rerender } = render(<EditableSessionTitle title="Old" editable onRename={vi.fn()} />);
    rerender(<EditableSessionTitle title="Renamed by agent" editable onRename={vi.fn()} />);
    expect(screen.getByText('Renamed by agent')).toBeTruthy();
  });
});
