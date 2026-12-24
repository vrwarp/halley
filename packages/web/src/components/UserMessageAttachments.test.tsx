// @vitest-environment happy-dom
import type { DebugTraceDto } from '@halley/shared';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseStagedImagesFromToolOutput, parseUserMessageDisplay } from './ChatMessageContent.js';
import { DebugTraceDrawer } from './DebugTraceDrawer.js';
import { ImageLightbox } from './ImageLightbox.js';
import { UserMessageAttachments, sessionUploadUrl } from './UserMessageAttachments.js';

const mockGetDebugTrace = vi.fn<() => Promise<DebugTraceDto>>();
const mockDownloadDebugTrace = vi.fn<(id: string) => Promise<Blob>>();

vi.mock('../api.js', () => ({
  api: {
    getDebugTrace: () => mockGetDebugTrace(),
    downloadDebugTrace: (id: string) => mockDownloadDebugTrace(id),
  },
}));

describe('image parsing & attachment display', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    container?.remove();
    container = null;
    mockGetDebugTrace.mockReset();
    mockDownloadDebugTrace.mockReset();
    vi.restoreAllMocks();
  });

  it('extracts stagedId and filename from user messages and screenshot_page tool output', () => {
    const id1 = '11111111-1111-4111-8111-111111111111';
    const id2 = '22222222-2222-4222-8222-222222222222';
    const rawUser = [
      `[Uploaded Image] stagedId=${id1} filename="screenshot-mobile-home.jpg" mime=image/jpeg`,
      '[Selected Element 1] file=HomeHero.astro loc=10:2 route=/ tag=<h1> text="Crossing"',
      '[Current Preview] route=/ viewport=mobile mode=edit',
      '',
      'make it tighter',
    ].join('\n');

    const parsed = parseUserMessageDisplay(rawUser);
    expect(parsed.images).toEqual([{ stagedId: id1, filename: 'screenshot-mobile-home.jpg' }]);
    expect(parsed.badges).toEqual(['Heading: Crossing']);
    expect(parsed.body).toBe('make it tighter');

    const toolOut = [
      `Captured desktop (1280x800) screenshot of / [stagedId=${id1} filename="agent-desktop-home.jpg"]`,
      '[image attachment omitted]',
      `Captured mobile (390x844) screenshot of / [stagedId=${id2} filename="agent-mobile-home.jpg"]`,
    ].join('\n');
    expect(parseStagedImagesFromToolOutput(toolOut)).toEqual([
      { stagedId: id1, filename: 'agent-desktop-home.jpg' },
      { stagedId: id2, filename: 'agent-mobile-home.jpg' },
    ]);
  });

  it('shows PDFs and Word documents as file tags, hiding the agent-only preview lines', () => {
    const raw = [
      '[Uploaded File] stagedId=11111111-1111-4111-8111-111111111111 filename="bulletin.docx" mime=application/vnd.openxmlformats-officedocument.wordprocessingml.document converted to HTML (structure and text only): stagedId=22222222-2222-4222-8222-222222222222 path="/x.html" sizeBytes=900',
      '[Uploaded File Detail] contentPreview="<h1>Weekly Bulletin</h1>"',
      '[Uploaded File Detail] image stagedId=33333333-3333-4333-8333-333333333333 filename="bulletin-img1.png"',
      '[Uploaded File] stagedId=44444444-4444-4444-8444-444444444444 filename="flyer.pdf" mime=application/pdf (3 pages; pages 1-3 shown below)',
      '',
      'Please add this to the events page',
    ].join('\n');
    const parsed = parseUserMessageDisplay(raw);
    expect(parsed.badges).toEqual(['File: bulletin.docx', 'File: flyer.pdf']);
    expect(parsed.body).toBe('Please add this to the events page');
  });

  it('renders clickable thumbnails and download links in UserMessageAttachments & ImageLightbox', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const id = '11111111-1111-4111-8111-111111111111';
    const onOpen = vi.fn();

    act(() => {
      root!.render(
        <UserMessageAttachments
          sessionId="sess-1"
          images={[{ stagedId: id, filename: 'shot.jpg' }]}
          showDownloadLink
          onOpenImage={onOpen}
        />,
      );
    });

    const img = container.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(sessionUploadUrl('sess-1', id));
    const dl = container.querySelector('a[download="shot.jpg"]') as HTMLAnchorElement;
    expect(dl.getAttribute('href')).toBe(sessionUploadUrl('sess-1', id, { download: true, filename: 'shot.jpg' }));

    act(() => {
      (container!.querySelector('button') as HTMLButtonElement).click();
    });
    expect(onOpen).toHaveBeenCalledWith({
      src: sessionUploadUrl('sess-1', id),
      downloadUrl: sessionUploadUrl('sess-1', id, { download: true, filename: 'shot.jpg' }),
      filename: 'shot.jpg',
    });

    // Verify ImageLightbox renders Download button
    act(() => {
      root!.render(
        <ImageLightbox
          src={sessionUploadUrl('sess-1', id)}
          alt="shot.jpg"
          title="shot.jpg"
          downloadUrl={sessionUploadUrl('sess-1', id, { download: true, filename: 'shot.jpg' })}
          downloadFilename="shot.jpg"
          onClose={() => undefined}
        />,
      );
    });
    expect(container.querySelector('a[download="shot.jpg"]')).not.toBeNull();
  });

  it('removes .md / Copy MD from DebugTraceDrawer and renders user + tool screenshot thumbnails', async () => {
    const userImgId = '33333333-3333-4333-8333-333333333333';
    const toolImgId = '44444444-4444-4444-8444-444444444444';
    mockGetDebugTrace.mockResolvedValue({
      exportedAt: '2026-11-29T00:00:00Z',
      sessionId: 'sess-dbg',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'high',
      persona: 'non-technical',
      previewBase: '/p/sess-dbg/site',
      systemPrompt: { halleyRole: 'You are Halley.', agentsMd: null },
      usageUsd: 0.01,
      usageByModel: {},
      live: { busy: false, activeTools: [], queuedCount: 0, queuedMessages: [] },
      entries: [
        {
          id: 'u1',
          kind: 'pi.user',
          role: 'user',
          text: `[Uploaded Image] stagedId=${userImgId} filename="user-shot.jpg" mime=image/jpeg\n\ncheck this`,
          imagesCount: 1,
        },
        {
          id: 't1',
          kind: 'pi.tool-result',
          role: 'tool',
          toolName: 'screenshot_page',
          toolOutput: `Captured mobile (390x844) screenshot of / [stagedId=${toolImgId} filename="agent-mobile-home.jpg"]`,
        },
      ],
      recentLogs: [],
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        <DebugTraceDrawer
          sessionId="sess-dbg"
          sessionTitle="Test"
          currentRoute="/"
          wsConnected
          onClose={() => undefined}
        />,
      );
      await Promise.resolve();
    });

    const text = container.textContent ?? '';
    expect(text).not.toContain('Copy MD');
    expect(text).not.toContain('.md');
    expect(text).toContain('.zip');

    const imgs = Array.from(container.querySelectorAll('img')).map((el) => el.getAttribute('src'));
    expect(imgs).toContain(sessionUploadUrl('sess-dbg', userImgId));
    expect(imgs).toContain(sessionUploadUrl('sess-dbg', toolImgId));

    const button = container.querySelector<HTMLButtonElement>('button[title^="Download the full trace"]')!;
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });

    mockDownloadDebugTrace.mockRejectedValueOnce(new Error('Workspace is asleep'));
    await act(async () => button.click());
    expect(container.textContent).toContain("Couldn't download debug trace");
    expect(container.textContent).toContain('Workspace is asleep');
    expect(saved).toEqual([]);

    mockDownloadDebugTrace.mockResolvedValueOnce(new Blob(['zip']));
    await act(async () => button.click());
    expect(mockDownloadDebugTrace).toHaveBeenLastCalledWith('sess-dbg');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatch(/^halley-trace-test-.*\.zip$/);
    expect(container.textContent).not.toContain("Couldn't download debug trace");
  });
});
