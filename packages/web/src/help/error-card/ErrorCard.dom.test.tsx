// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCard } from './ErrorCard.js';

afterEach(cleanup);

describe('the error card', () => {
  it('says "Your work is saved." only when it is true; otherwise what is safe', () => {
    const { rerender } = render(<ErrorCard code="HLP-7K2Q-M4XA" safety="saved" />);
    expect(screen.getByRole('alert').textContent).toContain('Your work is saved.');
    rerender(<ErrorCard code="HLP-7K2Q-M4XA" safety="unknown" />);
    expect(screen.getByRole('alert').textContent).not.toContain('Your work is saved.');
    expect(screen.getByRole('alert').textContent).toContain('Anything Halley had already saved is safe.');
  });

  it('has Try again, Get help, Carry on and the reference code', () => {
    render(<ErrorCard code="HLP-7K2Q-M4XA" safety="server_kept" onTryAgain={() => {}} onGetHelp={() => {}} onCarryOn={() => {}} />);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Get help' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep working' })).toBeTruthy();
    expect(screen.getByTestId('help-reference-code').textContent).toBe('HLP-7K2Q-M4XA');
    // Decision 79: the code on Help's ticket stub
    expect(screen.getByTestId('help-error-card-stub').getAttribute('data-help-stub')).toBe('small');
  });

  it('after a second failed Try again, Get help becomes the big button', async () => {
    const retry = vi.fn();
    render(<ErrorCard code="HLP-7K2Q-M4XA" safety="server_kept" onTryAgain={retry} onGetHelp={() => {}} />);
    const first = () => screen.getByTestId('help-error-card').querySelector('button')!.textContent;
    expect(first()).toBe('Try again');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('button', { name: 'Try again' });
    expect(first()).toBe('Try again');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('It still didn’t work. Help can look into it with you.');
    expect(first()).toBe('Get help');
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it('imports nothing but React and its own words (it must render when the rest of the app is broken)', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(path.resolve(__dirname, 'ErrorCard.tsx'), 'utf8');
    const imports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
    expect(imports).toEqual(['react', './words.js']);
    // The words import nothing at all (the help bundle draws the same card without React)
    const words = fs.readFileSync(path.resolve(__dirname, 'words.ts'), 'utf8');
    expect([...words.matchAll(/^import /gm)]).toHaveLength(0);
  });
});
