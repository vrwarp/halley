// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnswerLinkPage } from './AnswerLinkPage.js';
import { serveApi } from './test-helpers.js';

let server: ReturnType<typeof serveApi>;
afterEach(() => {
  cleanup();
  server.restore();
});

const info = { reportNumber: 12, reportTitle: 'The photo I added does not show up', question: 'Which page was it on?', open: true };

describe('answering from the emailed link (signed out)', () => {
  it('shows the question and sends the answer, without any signed-in call', async () => {
    server = serveApi({
      'GET /api/improvements/answer/tok-1': { body: info },
      'POST /api/improvements/answer/tok-1': { body: { ok: true } },
    });
    render(<AnswerLinkPage token="tok-1" onOpenHalley={() => {}} />);
    expect(await screen.findByRole('heading', { name: 'A question about your report' })).toBeTruthy();
    expect(screen.getByText('Which page was it on?')).toBeTruthy();
    expect(screen.getByText(/Report 12/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'The Easter page.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    });
    expect(server.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/improvements/answer/tok-1', 'POST /api/improvements/answer/tok-1']);
    expect(server.calls[1]!.body).toEqual({ body: 'The Easter page.' });
    expect(screen.getByRole('heading', { name: 'Thank you, your answer was sent' })).toBeTruthy();
  });

  it('is kind about a link that was already used', async () => {
    server = serveApi({ 'GET /api/improvements/answer/tok-1': { body: { ...info, open: false } } });
    const onOpenHalley = vi.fn();
    render(<AnswerLinkPage token="tok-1" onOpenHalley={onOpenHalley} />);
    expect(await screen.findByRole('heading', { name: 'This question is already taken care of' })).toBeTruthy();
    expect(screen.queryByLabelText('Your answer')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Halley' }));
    expect(onOpenHalley).toHaveBeenCalledTimes(1);
  });

  it('is kind when the question was answered while the page was open (410)', async () => {
    server = serveApi({
      'GET /api/improvements/answer/tok-1': { body: info },
      'POST /api/improvements/answer/tok-1': { status: 410, body: { error: 'This link has already been used.' } },
    });
    render(<AnswerLinkPage token="tok-1" onOpenHalley={() => {}} />);
    fireEvent.change(await screen.findByLabelText('Your answer'), { target: { value: 'x' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    });
    expect(screen.getByRole('heading', { name: 'This question is already taken care of' })).toBeTruthy();
  });

  it('says so when the link is not valid (or the feature is off: 404)', async () => {
    server = serveApi({});
    render(<AnswerLinkPage token="nope" onOpenHalley={() => {}} />);
    expect(await screen.findByRole('heading', { name: 'This link does not work any more' })).toBeTruthy();
  });

  it('offers to try again when Halley cannot be reached', async () => {
    server = serveApi({ 'GET /api/improvements/answer/tok-1': { status: 500, body: {} } });
    render(<AnswerLinkPage token="tok-1" onOpenHalley={() => {}} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    server.set('GET /api/improvements/answer/tok-1', { body: info });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(await screen.findByText('Which page was it on?')).toBeTruthy();
  });
});
