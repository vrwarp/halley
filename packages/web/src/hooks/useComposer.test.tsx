// @vitest-environment happy-dom
import type { GoogleResourceAttachment, StagedAttachment } from '@halley/shared';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api.js';
import { defaultPromptFor, useComposer } from './useComposer.js';

const FOLDER = 'https://drive.google.com/drive/folders/1OWMBYUc4jfj2ZtECoo0Jb3zj3Q7j3mL-';
const DOC = 'https://docs.google.com/document/d/1VMozLPSrsQoYX1cotzysdbYWA7NFHdv8BTGhSyDweCE/edit';
const OPEN_LINK = 'https://drive.google.com/open?id=1vX9enFWXOe46n8V03EWoQazhdkg5QBLu';

const pdf: StagedAttachment = { stagedId: 'a1', filename: 'bulletin.pdf', mimeType: 'application/pdf', sizeBytes: 1 };
const photo: StagedAttachment = { stagedId: 'a2', filename: 'choir.jpg', mimeType: 'image/jpeg', sizeBytes: 1 };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function setup() {
  const dispatch = vi.fn(async (_payload: Record<string, unknown>) => true);
  let composer: ReturnType<typeof useComposer> | null = null;
  function Harness() {
    composer = useComposer({
      sessionId: 's1',
      canEdit: true,
      editorContext: { currentRoute: '/', viewport: 'desktop', mode: 'browse' },
      dispatch,
    });
    return null;
  }
  render(<Harness />);
  return { composer: () => composer!, dispatch };
}

describe('defaultPromptFor (what is sent when nothing is typed)', () => {
  it('calls an attachment a photo only when every one is', () => {
    expect(defaultPromptFor({ chipCount: 0, attachments: [photo], googleTitles: [] })).toBe('Please use the attached photo.');
    expect(defaultPromptFor({ chipCount: 0, attachments: [pdf], googleTitles: [] })).toBe('Please use the attached file.');
    expect(defaultPromptFor({ chipCount: 0, attachments: [photo, pdf], googleTitles: [] })).toBe('Please use the attached file.');
    // Word files and fonts often arrive without a type
    expect(defaultPromptFor({ chipCount: 0, attachments: [{ mimeType: '' }], googleTitles: [] })).toBe('Please use the attached file.');
  });

  it('asks about the selected sections, or to add the Google links', () => {
    expect(defaultPromptFor({ chipCount: 1, attachments: [], googleTitles: [] })).toBe(
      'What is this section on the page and how could I update or improve it?',
    );
    expect(defaultPromptFor({ chipCount: 2, attachments: [photo], googleTitles: ['Sign-Up'] })).toBe(
      'How could I update or improve these selected sections?',
    );
    expect(defaultPromptFor({ chipCount: 0, attachments: [], googleTitles: ['Sign-Up'] })).toBe(
      'Please add "Sign-Up" to this page using my selected mode.',
    );
    expect(defaultPromptFor({ chipCount: 0, attachments: [], googleTitles: ['A', 'B'] })).toBe(
      'Please add these attached Google resources to this page.',
    );
  });
});

describe('useComposer', () => {
  it('sends "Please use the attached file." for a PDF sent with no text', async () => {
    const t = setup();
    act(() => t.composer().setAttachments([pdf]));
    await act(async () => {
      await t.composer().sendPrompt();
    });
    expect(t.dispatch).toHaveBeenCalledTimes(1);
    expect(t.dispatch.mock.calls[0]![0]).toMatchObject({ type: 'submit_input', text: 'Please use the attached file.' });
  });

  it('a folder link typed into "Attach a Google link" is reported there only, not also above the message box', () => {
    const t = setup();
    let error: string | null = null;
    act(() => {
      error = t.composer().attachGoogleUrl(FOLDER);
    });
    expect(error).toBe("Google Drive folders aren't supported — please paste a link to a single file instead.");
    expect(t.composer().folderNotice).toBeNull();
    expect(t.composer().googleChips).toHaveLength(0);
  });

  it('a pasted folder link has no field of its own, so the notice above the message box reports it', () => {
    const t = setup();
    let handled = false;
    act(() => {
      handled = t.composer().handlePasteText(FOLDER);
    });
    expect(handled).toBe(true); // the link itself is kept out of the message
    // the heading of the notice names the problem; this is its body
    expect(t.composer().folderNotice).toBe('Paste a link to a single file instead.');
  });

  it('keeps that notice when the same paste also had a link that can be attached', () => {
    vi.spyOn(api, 'inspectGoogleUrl').mockReturnValue(new Promise<GoogleResourceAttachment>(() => {}));
    const t = setup();
    act(() => {
      t.composer().handlePasteText(`${DOC} ${FOLDER}`);
    });
    expect(t.composer().googleChips).toHaveLength(1);
    expect(t.composer().folderNotice).toBe('Paste a link to a single file instead.');
  });

  it('reports a link that only the server could tell was a folder in the notice, since its field has closed', async () => {
    vi.spyOn(api, 'inspectGoogleUrl').mockRejectedValue(
      new Error("Google Drive folders aren't supported — please paste a link to a single file instead."),
    );
    const t = setup();
    let error: string | null = 'unset';
    await act(async () => {
      error = t.composer().attachGoogleUrl(OPEN_LINK);
    });
    expect(error).toBeNull();
    expect(t.composer().folderNotice).toBe('Paste a link to a single file instead.');
    expect(t.composer().googleChips).toHaveLength(0);
  });
});
