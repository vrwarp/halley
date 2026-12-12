// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detailOf, serveApi } from './test-helpers.js';

const { ReportDialog } = await import('./ReportDialog.js');

let server: ReturnType<typeof serveApi>;
const png = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'screen.png', { type: 'image/png' });

beforeEach(() => {
  server = serveApi({
    'POST /api/improvements/uploads': { status: 201, body: { uploadId: 'up-1' } },
    'POST /api/improvements/reports': { status: 201, body: { report: detailOf({ number: 12 }) } },
  });
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  server.restore();
});

const open = (role: 'contributor' | 'editor' | 'admin' = 'contributor', prefill = {}) => {
  const onFollow = vi.fn();
  const onClose = vi.fn();
  render(
    <ReportDialog
      role={role}
      prefill={prefill}
      drafts={[{ id: 'd1', title: 'Easter page', kind: 'edit' } as never]}
      onClose={onClose}
      onFollow={onFollow}
    />,
  );
  return { onFollow, onClose };
};

const fill = () => {
  fireEvent.change(screen.getByLabelText('In a few words'), { target: { value: 'The photo does not show' } });
  fireEvent.change(screen.getByLabelText('What happened?'), { target: { value: 'It stays grey.' } });
};

const attach = async () => {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Choose a picture to attach'), { target: { files: [png()] } });
  });
  await screen.findByRole('checkbox', { name: /Attach this picture/ });
};

const send = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
  });
};

describe('report dialog', () => {
  it('is a labelled dialog that says the report stays on this Halley, and closes on Escape', () => {
    const { onClose } = open();
    const dialog = screen.getByRole('dialog', { name: 'Report a problem or suggest an improvement' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.textContent).toContain('Your report stays on this church’s Halley');
    // Focus starts in the title field
    expect(document.activeElement).toBe(screen.getByLabelText('In a few words'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('sends kind, title, text and the draft it was opened from, then shows the report number', async () => {
    const { onFollow } = open('contributor', { sessionId: 'd1', sessionTitle: 'Easter page' });
    expect((screen.getByLabelText('Which draft is this about?') as HTMLSelectElement).value).toBe('d1');
    fireEvent.click(screen.getByRole('radio', { name: /An idea/ }));
    fireEvent.change(screen.getByLabelText('In a few words'), { target: { value: 'Copy a page from last year' } });
    fireEvent.change(screen.getByLabelText('What would you like?'), { target: { value: 'So I do not start from nothing.' } });
    await send();

    const filed = server.calls.find((c) => c.path === '/api/improvements/reports')!;
    expect(filed.body).toEqual({ kind: 'feature', title: 'Copy a page from last year', body: 'So I do not start from nothing.', sessionId: 'd1' });
    expect(server.calls.some((c) => c.path === '/api/improvements/uploads')).toBe(false);

    const done = await screen.findByRole('dialog', { name: 'Thank you, we have your report' });
    expect(done.textContent).toContain('Report 12');
    expect(done.textContent).toContain('My reports');
    fireEvent.click(screen.getByRole('button', { name: 'Follow this report' }));
    expect(onFollow).toHaveBeenCalledWith('r1');
  });

  it('shows the picture before sending and uploads it only while its box is ticked', async () => {
    open();
    fill();
    await attach();
    expect(screen.getByAltText('The picture that will be attached to your report').getAttribute('src')).toBe('blob:preview');
    // Nothing has left the browser yet
    expect(server.calls).toHaveLength(0);
    await send();
    const upload = server.calls.find((c) => c.path === '/api/improvements/uploads')!;
    expect(upload.method).toBe('POST');
    expect(upload.contentType).toBe('image/png');
    const filed = server.calls.find((c) => c.path === '/api/improvements/reports')!.body as {
      screenCaptureId?: string;
      screenCaptureSource?: string;
      body: string;
    };
    expect(filed.screenCaptureId).toBe('up-1');
    // A picture from the person's files is said to be that, as data and not as words added to their text
    expect(filed.screenCaptureSource).toBe('file');
    expect(filed.body).toBe('It stays grey.');
  });

  it('with the box unticked nothing is uploaded and the report carries no picture', async () => {
    open();
    fill();
    await attach();
    fireEvent.click(screen.getByRole('checkbox', { name: /Attach this picture/ }));
    expect(screen.getByText('The picture will not be sent.')).toBeTruthy();
    await send();
    await screen.findByRole('dialog', { name: 'Thank you, we have your report' });
    expect(server.calls.filter((c) => c.path === '/api/improvements/uploads')).toHaveLength(0);
    const filed = server.calls.find((c) => c.path === '/api/improvements/reports')!.body as Record<string, unknown>;
    expect('screenCaptureId' in filed).toBe(false);
    expect(filed.body).toBe('It stays grey.');
  });

  it('asks for a title and a description before sending anything', async () => {
    open();
    await send();
    expect(screen.getByRole('alert').textContent).toContain('short title');
    expect(server.calls).toHaveLength(0);
  });

  it('keeps what was written and says so in plain words when sending fails', async () => {
    server.set('POST /api/improvements/reports', { status: 400, body: { error: 'That draft was not found.' } });
    open();
    fill();
    await send();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('That draft was not found.'));
    expect((screen.getByLabelText('In a few words') as HTMLInputElement).value).toBe('The photo does not show');
  });

  it('only editors and admins can file on behalf of someone', async () => {
    open('contributor');
    expect(screen.queryByLabelText(/On behalf of/)).toBeNull();
    cleanup();
    open('editor');
    fill();
    fireEvent.change(screen.getByLabelText(/On behalf of/), { target: { value: 'Mrs Chen' } });
    await send();
    const filed = server.calls.find((c) => c.path === '/api/improvements/reports')!.body as Record<string, unknown>;
    expect(filed.onBehalfOf).toBe('Mrs Chen');
  });

  it('lets an editor pick the email a request came in with', async () => {
    server.set('GET /api/improvements/inbound-emails', {
      body: { emails: [{ id: 'mail-7', from: 'Pastor Ruth', subject: 'Re: Sunday page', receivedAt: '2026-12-01T09:00:00.000Z' }] },
    });
    open('editor');
    fill();
    const pick = (await screen.findByLabelText(/The email it came in with/)) as HTMLSelectElement;
    expect(pick.textContent).toContain('Pastor Ruth: Re: Sunday page');
    fireEvent.change(pick, { target: { value: 'mail-7' } });
    await send();
    const filed = server.calls.find((c) => c.path === '/api/improvements/reports')!.body as Record<string, unknown>;
    expect(filed.inboundEmailId).toBe('mail-7');
  });

  it('does not ask for the emails for someone who cannot file for others', async () => {
    open('contributor');
    await act(async () => {});
    expect(server.calls.some((c) => c.path === '/api/improvements/inbound-emails')).toBe(false);
  });
});
