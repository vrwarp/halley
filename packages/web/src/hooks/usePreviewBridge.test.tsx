// @vitest-environment happy-dom
import type { EditorSessionDto } from '@halley/shared';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePreviewBridge } from './usePreviewBridge.js';

const baseSession: EditorSessionDto = {
  id: '28c6a76b-6ce5-4d44-98ef-321efdf7cc91',
  title: 'mobile',
  slug: 'mobile',
  kind: 'edit',
  parentSessionId: null,
  revertsSha: null,
  revertReason: null,
  status: 'running',
  ownerUserId: 'u1',
  ownerName: 'Editor',
  ownerEmail: 'editor@example.com',
  ownerPicture: null,
  isOwner: true,
  canEdit: true,
  repo: 'acme/site',
  baseBranch: 'main',
  workingBranch: 'halley/mobile-28c6a7',
  baseSha: 'abc1234',
  prevBaseSha: null,
  astroBase: '/thecrossing.website',
  astroReady: true,
  changedFilesCount: 0,
  publishState: 'idle',
  publishError: null,
  prNumber: null,
  prUrl: null,
  mergedSha: null,
  mergedAt: null,
  archivedAt: null,
  volumeExpired: false,
  createdAt: '2026-11-28T19:39:00.000Z',
  lastActiveAt: '2026-11-28T19:39:56.000Z',
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const PREVIEW_URL = `/p/${baseSession.id}/thecrossing.website/`;

/**
 * A stand-in for the preview iframe that the hook may post to and navigate (`location.replace`)
 * but never read: touching its document or reading its location throws.
 */
function fakeFrame() {
  const postSpy = vi.fn();
  const replaceSpy = vi.fn();
  const location = {
    replace: replaceSpy,
    get href(): string {
      throw new Error('the app read the preview frame location');
    },
    reload() {
      throw new Error('the app reloaded the preview frame directly');
    },
  };
  const win = { postMessage: postSpy, location };
  const frame = {
    src: '',
    contentWindow: win,
    get contentDocument(): Document {
      throw new Error('the app read the preview frame document');
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
  };
  return { frame, win, postSpy, replaceSpy };
}

function mount(opts: { onPatchSaved?: () => void } = {}) {
  let apiRef: ReturnType<typeof usePreviewBridge> | null = null;
  function Harness() {
    apiRef = usePreviewBridge({
      session: baseSession,
      mode: 'browse',
      persona: 'non-technical',
      isMobile: false,
      onElementContext: () => {},
      onPreviewPointerDown: () => {},
      onPatchSaved: opts.onPatchSaved ?? (() => {}),
    });
    return null;
  }
  render(<Harness />);
  const f = fakeFrame();
  (apiRef!.iframeRef as { current: unknown }).current = f.frame;
  return { api: () => apiRef!, ...f };
}

/** A message as the page in the frame (or anything else) would send it. */
function fromWindow(source: unknown, data: unknown, origin = window.location.origin) {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, origin, source: source as Window }));
  });
}

describe('usePreviewBridge: messages only', () => {
  it('reloads a bridged page by message, posted with target * (the preview origin is not relied on)', () => {
    const m = mount();
    fromWindow(m.win, { type: 'halley:ready', route: '/' });
    m.postSpy.mockClear();
    act(() => m.api().reloadPreview(true));
    expect(m.postSpy).toHaveBeenCalledWith({ type: 'halley:reload', force: true }, '*');
    expect(m.replaceSpy).not.toHaveBeenCalled();
  });

  it('reloads the starting and crash pages by message too (they report themselves)', () => {
    for (const state of ['starting', 'crashed'] as const) {
      const m = mount();
      fromWindow(m.win, { type: 'halley:status', state });
      act(() => m.api().reloadPreview(true));
      expect(m.postSpy).toHaveBeenCalledWith({ type: 'halley:reload', force: true }, '*');
      expect(m.replaceSpy).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('a forced reload during a navigation loads the target instead of reloading the page being left', () => {
    const m = mount();
    fromWindow(m.win, { type: 'halley:ready', route: '/' });
    act(() => {
      m.api().navigatePreview('/new-page');
    });
    const target = `${window.location.origin}/p/${baseSession.id}/thecrossing.website/new-page`;
    expect(m.replaceSpy).toHaveBeenLastCalledWith(target);
    act(() => m.api().reloadPreview(true));
    expect(m.postSpy).not.toHaveBeenCalledWith({ type: 'halley:reload', force: true }, '*');
    expect(m.replaceSpy).toHaveBeenCalledTimes(2);
    expect(m.replaceSpy).toHaveBeenLastCalledWith(target);
  });

  it('accepts messages only from the preview frame’s own window, whatever their origin', () => {
    const m = mount();
    const otherWin = { postMessage: vi.fn() };
    fromWindow(otherWin, { type: 'halley:route-changed', route: '/spoofed', fullPath: '/spoofed', title: '' });
    fromWindow(window, { type: 'halley:route-changed', route: '/spoofed', fullPath: '/spoofed', title: '' });
    fromWindow(null, { type: 'halley:route-changed', route: '/spoofed', fullPath: '/spoofed', title: '' });
    expect(m.api().currentRoute).toBe('/');
    // A sandboxed preview's origin is "null": still the frame, still accepted
    fromWindow(m.win, { type: 'halley:route-changed', route: '/about', fullPath: '/about', title: '' }, 'null');
    expect(m.api().currentRoute).toBe('/about');
  });

  it('says when the page has embeds, and forgets it on the next page', () => {
    const m = mount();
    fromWindow(m.win, { type: 'halley:ready', route: '/' });
    expect(m.api().previewHasEmbeds).toBe(false);
    fromWindow(m.win, { type: 'halley:embeds', present: true }, 'null');
    expect(m.api().previewHasEmbeds).toBe(true);
    // Only the frame may say so
    fromWindow(m.win, { type: 'halley:ready', route: '/about' });
    fromWindow({ postMessage: vi.fn() }, { type: 'halley:embeds', present: true });
    expect(m.api().previewHasEmbeds).toBe(false);
    fromWindow(m.win, { type: 'halley:embeds', present: true });
    act(() => {
      m.api().navigatePreview('/events');
    });
    expect(m.api().previewHasEmbeds).toBe(false);
  });

  it('makes the preview’s writes itself, for the draft it has open, and answers with the request id', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ok: true, undoId: 'u1' }), { status: 200 }));
    const m = mount();
    fromWindow(m.win, {
      type: 'halley:request',
      id: 'req-1',
      action: 'patch',
      body: { file: 'src/pages/index.astro', loc: '1:1', newHtml: 'Hi' },
      sessionId: 'another-draft',
      url: '/api/admin',
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]![0]).toBe(`/api/sessions/${baseSession.id}/editor/patch`);
    expect(m.postSpy).toHaveBeenCalledWith(
      { type: 'halley:response', id: 'req-1', ok: true, status: 200, data: { ok: true, undoId: 'u1' } },
      '*',
    );
  });

  it('ignores requests from other windows and requests outside the fixed list', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const m = mount();
    fromWindow({ postMessage: vi.fn() }, { type: 'halley:request', id: 'a', action: 'undo' });
    fromWindow(m.win, { type: 'halley:request', id: 'b', action: 'inspect', body: {} });
    fromWindow(m.win, { type: 'halley:request', id: 'c', action: 'publish' });
    fromWindow(m.win, { type: 'halley:frobnicate', id: 'd', action: 'undo' });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(m.postSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'halley:response' }), '*');
  });

  it('a page that reports nothing is reloaded by loading its route afresh, never by reading the frame', () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html><body>Error</body></html>', {
      status: 500,
      headers: { 'Content-Type': 'text/html' },
    }));
    const m = mount();
    act(() => m.api().handlePreviewLoad());
    act(() => {
      vi.advanceTimersByTime(500);
    });
    act(() => m.api().reloadPreview(true));
    expect(m.replaceSpy).toHaveBeenCalledWith(`${window.location.origin}${PREVIEW_URL}`);
    expect(m.postSpy).not.toHaveBeenCalledWith({ type: 'halley:reload', force: true }, '*');
  });

  it('self-heals a silent page after a mid-SSR abort ("transport was disconnected"), without looping on real code errors', async () => {
    vi.useFakeTimers();
    let astroReady = false;
    let pageHtml = '<pre>[ERROR] transport was disconnected, cannot call "fetchModule"</pre>';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/__editor/health')) {
        return new Response(JSON.stringify({ ok: true, astroReady, astroState: astroReady ? 'ready' : 'starting' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(pageHtml, { status: 500, headers: { 'Content-Type': 'text/html' } });
    });

    const m = mount();
    // A bridged page's load event is not checked
    fromWindow(m.win, { type: 'halley:ready', route: '/' });
    act(() => m.api().handlePreviewLoad());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // A silent load: the app asks for the page itself to tell what it was
    act(() => m.api().handlePreviewLoad());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(fetchSpy.mock.calls.map((c) => String(c[0]))).toEqual([PREVIEW_URL]);

    // Poll #1 while astroReady is false -> does not reload yet
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_200);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(m.replaceSpy).not.toHaveBeenCalled();

    // Poll #2 once astroReady flips true -> reloads the page afresh
    astroReady = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_600);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(m.replaceSpy).toHaveBeenCalledTimes(1);

    // Genuine user template error (not a transport disconnect) -> never polls or reloads
    fetchSpy.mockClear();
    m.replaceSpy.mockClear();
    pageHtml = '<pre>ReferenceError: unknownVar is not defined</pre>';
    act(() => m.api().handlePreviewLoad());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchSpy.mock.calls.map((c) => String(c[0]))).toEqual([PREVIEW_URL]);
    expect(m.replaceSpy).not.toHaveBeenCalled();
  });
});
