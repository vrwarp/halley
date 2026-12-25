// @vitest-environment happy-dom
import type { EditorSessionDto } from '@halley/shared';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getRecorder } from '../help/instance.js';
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
});

describe('usePreviewBridge reloadPreview', () => {
  it('reloads the iframe directly when the loaded page has no client bridge (e.g. 503 starting status)', () => {
    let apiRef: ReturnType<typeof usePreviewBridge> | null = null;
    function Harness() {
      apiRef = usePreviewBridge({
        session: baseSession,
        mode: 'browse',
        persona: 'non-technical',
        isMobile: false,
        onElementContext: () => {},
        onPreviewPointerDown: () => {},
        onPatchSaved: () => {},
      });
      return null;
    }

    render(<Harness />);

    const reloadSpy = vi.fn();
    const postSpy = vi.fn();
    const fallbackDoc = document.implementation.createHTMLDocument('Preview starting…');
    fallbackDoc.body.innerHTML = '<span>Preview server is starting…</span>';
    Object.defineProperty(fallbackDoc, 'readyState', { value: 'complete' });

    (apiRef!.iframeRef as { current: unknown }).current = {
      src: '',
      contentDocument: fallbackDoc,
      contentWindow: {
        location: {
          href: `${window.location.origin}/p/${baseSession.id}/thecrossing.website/`,
          reload: reloadSpy,
        },
        postMessage: postSpy,
      },
    };

    act(() => {
      apiRef!.reloadPreview(true);
    });

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('posts halley:reload when #__halley-bridge-host is mounted so scroll position is preserved', () => {
    let apiRef: ReturnType<typeof usePreviewBridge> | null = null;
    function Harness() {
      apiRef = usePreviewBridge({
        session: baseSession,
        mode: 'browse',
        persona: 'non-technical',
        isMobile: false,
        onElementContext: () => {},
        onPreviewPointerDown: () => {},
        onPatchSaved: () => {},
      });
      return null;
    }

    render(<Harness />);

    const reloadSpy = vi.fn();
    const postSpy = vi.fn();
    const bridgedDoc = document.implementation.createHTMLDocument('Home');
    const hostEl = bridgedDoc.createElement('div');
    hostEl.id = '__halley-bridge-host';
    bridgedDoc.documentElement.appendChild(hostEl);

    (apiRef!.iframeRef as { current: unknown }).current = {
      src: '',
      contentDocument: bridgedDoc,
      contentWindow: {
        location: {
          href: `${window.location.origin}/p/${baseSession.id}/thecrossing.website/`,
          reload: reloadSpy,
        },
        postMessage: postSpy,
      },
    };

    act(() => {
      apiRef!.reloadPreview(true);
    });

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(postSpy).toHaveBeenCalledWith({ type: 'halley:reload', force: true, cause: 'other' }, window.location.origin);
  });

  it('a forced reload during a navigation loads the target instead of reloading the page being left', () => {
    let apiRef: ReturnType<typeof usePreviewBridge> | null = null;
    function Harness() {
      apiRef = usePreviewBridge({
        session: baseSession,
        mode: 'browse',
        persona: 'non-technical',
        isMobile: false,
        onElementContext: () => {},
        onPreviewPointerDown: () => {},
        onPatchSaved: () => {},
      });
      return null;
    }

    render(<Harness />);

    const reloadSpy = vi.fn();
    const replaceSpy = vi.fn();
    const postSpy = vi.fn();
    // The frame still holds the old (bridged) page while the new one loads.
    const oldDoc = document.implementation.createHTMLDocument('Home');
    const hostEl = oldDoc.createElement('div');
    hostEl.id = '__halley-bridge-host';
    oldDoc.documentElement.appendChild(hostEl);
    (apiRef!.iframeRef as { current: unknown }).current = {
      src: '',
      contentDocument: oldDoc,
      contentWindow: {
        location: {
          href: `${window.location.origin}/p/${baseSession.id}/thecrossing.website/`,
          reload: reloadSpy,
          replace: replaceSpy,
        },
        postMessage: postSpy,
      },
    };

    act(() => {
      apiRef!.navigatePreview('/new-page');
    });
    const target = `${window.location.origin}/p/${baseSession.id}/thecrossing.website/new-page`;
    expect(replaceSpy).toHaveBeenLastCalledWith(target);

    act(() => {
      apiRef!.reloadPreview(true);
    });

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(postSpy).not.toHaveBeenCalledWith({ type: 'halley:reload', force: true, cause: 'other' }, window.location.origin);
    expect(replaceSpy).toHaveBeenCalledTimes(2);
    expect(replaceSpy).toHaveBeenLastCalledWith(target);
  });

  it('self-heals via handlePreviewLoad when Vite SSR aborts mid-render ("transport was disconnected"), without looping on real code errors', async () => {
    vi.useFakeTimers();
    let astroReady = false;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true, astroReady, astroState: astroReady ? 'ready' : 'starting' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    try {
      let apiRef: ReturnType<typeof usePreviewBridge> | null = null;
      function Harness() {
        apiRef = usePreviewBridge({
          session: baseSession,
          mode: 'browse',
          persona: 'non-technical',
          isMobile: false,
          onElementContext: () => {},
          onPreviewPointerDown: () => {},
          onPatchSaved: () => {},
        });
        return null;
      }

      render(<Harness />);

      const reloadSpy = vi.fn();
      const viteDisconnectDoc = document.implementation.createHTMLDocument('Error');
      viteDisconnectDoc.body.innerHTML =
        '<pre>[ERROR] transport was disconnected, cannot call "fetchModule"</pre>';
      Object.defineProperty(viteDisconnectDoc, 'readyState', { value: 'complete' });

      (apiRef!.iframeRef as { current: unknown }).current = {
        src: '',
        contentDocument: viteDisconnectDoc,
        contentWindow: {
          location: {
            href: `${window.location.origin}/p/${baseSession.id}/thecrossing.website/`,
            reload: reloadSpy,
          },
          postMessage: vi.fn(),
        },
      };

      act(() => {
        apiRef!.handlePreviewLoad();
      });

      // Poll #1 while astroReady is false -> does not reload yet
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_200);
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(reloadSpy).not.toHaveBeenCalled();

      // Poll #2 once astroReady flips true -> reloads iframe cleanly!
      astroReady = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_600);
      });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(reloadSpy).toHaveBeenCalledTimes(1);

      // Genuine user template error (not a transport disconnect) -> never auto-reloads
      fetchSpy.mockClear();
      reloadSpy.mockClear();
      const syntaxErrorDoc = document.implementation.createHTMLDocument('SyntaxError');
      syntaxErrorDoc.body.innerHTML = '<pre>ReferenceError: unknownVar is not defined</pre>';
      (apiRef!.iframeRef as { current: unknown }).current = {
        src: '',
        contentDocument: syntaxErrorDoc,
        contentWindow: {
          location: {
            href: `${window.location.origin}/p/${baseSession.id}/thecrossing.website/`,
            reload: reloadSpy,
          },
          postMessage: vi.fn(),
        },
      };
      act(() => {
        apiRef!.handlePreviewLoad();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(reloadSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('usePreviewBridge refreshPreview', () => {
  function setup() {
    let api: ReturnType<typeof usePreviewBridge> | null = null;
    function Harness() {
      api = usePreviewBridge({
        session: baseSession,
        mode: 'browse',
        persona: 'non-technical',
        isMobile: false,
        onElementContext: () => {},
        onPreviewPointerDown: () => {},
        onPatchSaved: () => {},
      });
      return null;
    }
    render(<Harness />);
    const doc = document.implementation.createHTMLDocument('Home');
    const host = doc.createElement('div');
    host.id = '__halley-bridge-host';
    doc.documentElement.appendChild(host);
    const posted: Array<{ type: string; id?: number }> = [];
    const contentWindow = {
      location: { href: `${window.location.origin}/p/${baseSession.id}/thecrossing.website/`, reload: vi.fn() },
      postMessage: (m: { type: string; id?: number }) => posted.push(m),
    };
    (api!.iframeRef as { current: unknown }).current = { src: '', contentDocument: doc, contentWindow };
    const answer = (data: unknown) =>
      act(() => {
        const e = new MessageEvent('message', { data, origin: window.location.origin });
        Object.defineProperty(e, 'source', { value: contentWindow });
        window.dispatchEvent(e);
      });
    return { api: () => api!, posted, answer };
  }

  afterEach(() => vi.useRealTimers());

  it('does not reload a page that answers that it is current', () => {
    vi.useFakeTimers();
    const t = setup();
    act(() => t.api().refreshPreview());
    const ask = t.posted.find((m) => m.type === 'halley:refresh')!;
    t.answer({ type: 'halley:refresh-current', id: ask.id });
    act(() => void vi.advanceTimersByTime(60_000));
    expect(t.posted.some((m) => m.type === 'halley:reload')).toBe(false);
  });

  it('reloads regardless when the page does not answer', () => {
    vi.useFakeTimers();
    const t = setup();
    act(() => t.api().refreshPreview());
    act(() => void vi.advanceTimersByTime(10_500));
    expect(t.posted.filter((m) => m.type === 'halley:reload')).toHaveLength(1);
  });

  it('covers a broken page until another one is opened or it works again', () => {
    vi.useFakeTimers();
    const t = setup();
    const frame = t.api().iframeRef.current as unknown as { contentDocument: Document; contentWindow: { location: Record<string, unknown> } };
    const works = frame.contentDocument;
    const broken = document.implementation.createHTMLDocument('Error');
    broken.head.innerHTML = '<script type="module" src="/@vite/client"></script>';
    frame.contentWindow.location.pathname = `/p/${baseSession.id}/thecrossing.website/about`;
    frame.contentWindow.location.replace = () => {};
    (frame as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0 });
    const load = (doc: Document) => {
      frame.contentDocument = doc;
      act(() => t.api().handlePreviewLoad());
    };
    load(broken);
    expect(t.api().pageError).toEqual({ route: '/about', message: '', checking: true });
    act(() => void t.api().navigatePreview('/'));
    expect(t.api().pageError).toBeNull();

    load(broken);
    frame.contentDocument = works;
    t.answer({ type: 'halley:ready', route: '/about' });
    expect(t.api().pageError).toBeNull();
  });

  it('goes to the new address once more when the page being left reloads and cancels that (a rename)', () => {
    vi.useFakeTimers();
    const t = setup();
    const root = `/p/${baseSession.id}/thecrossing.website`;
    const replace = vi.fn();
    const frame = t.api().iframeRef.current as unknown as Record<string, unknown>;
    const loaded = (path: string) => {
      const doc = document.implementation.createHTMLDocument('');
      doc.body.textContent = 'some page';
      frame.contentDocument = doc;
      frame.contentWindow = { location: { href: `${window.location.origin}${root}${path}`, pathname: `${root}${path}`, reload: vi.fn(), replace }, postMessage: vi.fn() };
      act(() => t.api().handlePreviewLoad());
    };
    loaded('/old');
    act(() => void t.api().navigatePreview('/new'));
    replace.mockClear();
    act(() => void vi.advanceTimersByTime(8_000)); // a slow server
    loaded('/old'); // its 404
    expect(replace.mock.calls.map(([to]) => String(to))).toEqual([expect.stringMatching(/\/new\/?$/)]);
    loaded('/old'); // once only: never a loop
    expect(replace).toHaveBeenCalledTimes(1);

    // a page that was reached is left alone, wherever it goes next
    act(() => void t.api().navigatePreview('/new'));
    loaded('/new/');
    replace.mockClear();
    loaded('/elsewhere');
    expect(replace).not.toHaveBeenCalled();
  });

  it('calls a page broken only once it knows why, or after loading it a second time', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ astroReady: true, astroState: 'ready' }));
    const t = setup();
    const location = { pathname: `/p/${baseSession.id}/thecrossing.website/`, href: `${window.location.origin}/p/${baseSession.id}/thecrossing.website/`, reload: vi.fn(), replace: vi.fn() };
    const frame = t.api().iframeRef.current as unknown as Record<string, unknown>;
    frame.contentWindow = { location, postMessage: vi.fn() };
    const load = async (error: string | null) => {
      const doc = document.implementation.createHTMLDocument('Error');
      doc.head.innerHTML = '<script type="module" src="/@vite/client"></script>';
      if (error !== null) {
        const overlay = doc.createElement('vite-error-overlay');
        overlay.attachShadow({ mode: 'open' }).innerHTML = `<p id="message-content">${error}</p>`;
        doc.body.append(overlay);
      }
      frame.contentDocument = doc;
      const before = location.reload.mock.calls.length + location.replace.mock.calls.length;
      act(() => t.api().handlePreviewLoad());
      expect(t.api().pageError?.checking).toBe(true);
      await act(async () => void (await vi.advanceTimersByTimeAsync(6_000)));
      return { error: t.api().pageError, reloaded: location.reload.mock.calls.length + location.replace.mock.calls.length > before };
    };
    // the preview server was stopped while it rendered the page (issue #129)
    expect(await load('The service is no longer running: write EPIPE')).toMatchObject({ error: { checking: true }, reloaded: true });
    // ... and a server that never recovers is not reloaded for ever, whatever the half page reports
    for (let i = 0; i < 2; i++) {
      t.answer({ type: 'halley:ready', route: '/' });
      expect((await load('The service is no longer running')).reloaded).toBe(true);
    }
    expect(await load('The service is no longer running')).toEqual({
      error: { route: '/', message: 'The service is no longer running', checking: false },
      reloaded: false,
    });
    act(() => void t.api().navigatePreview('/'));
    // cut off, no reason given
    expect(await load(null)).toMatchObject({ error: { checking: true }, reloaded: true });
    expect(await load(null)).toEqual({ error: { route: '/', message: '', checking: false }, reloaded: false });
    expect(await load('x is not defined')).toEqual({
      error: { route: '/', message: 'x is not defined', checking: false },
      reloaded: false,
    });
    act(() => void t.api().navigatePreview('/'));
    // the same restart cuts the page off again, now without a reason: still nothing wrong with the page
    expect(await load('The service is no longer running')).toMatchObject({ error: { checking: true }, reloaded: true });
    for (let i = 0; i < 2; i++) expect(await load(null)).toMatchObject({ error: { checking: true }, reloaded: true });
    // ... but not for ever
    expect(await load(null)).toEqual({ error: { route: '/', message: '', checking: false }, reloaded: false });
  });

  it('records why the preview loaded, and when nothing in Halley asked for it', () => {
    vi.useFakeTimers();
    const record = vi.spyOn(getRecorder(), 'record').mockImplementation(() => true);
    const t = setup();
    const location = { pathname: '', href: `${window.location.origin}/p/${baseSession.id}/thecrossing.website/`, reload: vi.fn(), replace: vi.fn() };
    (t.api().iframeRef.current as unknown as Record<string, unknown>).contentWindow = Object.assign(t.api().iframeRef.current!.contentWindow!, { location });
    const frame = t.api().iframeRef.current as unknown as { contentDocument: Document };
    Object.assign(frame, { getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0 }) });
    const nextPage = () => (frame.contentDocument = document.implementation.createHTMLDocument('Page'));
    const load = (next = true) => {
      if (next) nextPage();
      record.mockClear();
      act(() => t.api().handlePreviewLoad());
      vi.advanceTimersByTime(2_000);
      return record.mock.calls.map(([e]) => e).filter((e) => e.kind === 'preview_load');
    };
    expect(load()).toEqual([{ kind: 'preview_load', cause: 'open' }]);
    act(() => t.api().reloadPreview(true, 'button'));
    expect(load()).toEqual([{ kind: 'preview_load', cause: 'button', sinceMs: 2_000 }]);
    t.answer({ type: 'halley:reloading', cause: 'file_change', files: ['src/pages/index.astro'] });
    expect(load()).toEqual([
      { kind: 'preview_load', cause: 'file_change', sinceMs: 2_000, inside: { detail: 'src/pages/index.astro' } },
    ]);
    expect(load()).toMatchObject([{ cause: 'unexplained' }]);
    // the page being left finishes loading first: that is not the load asked for
    act(() => void t.api().navigatePreview('/about'));
    // the page being left reloaded itself, so the editor goes there once more
    t.answer({ type: 'halley:reloading', cause: 'file_change', files: [] });
    expect(load()).toMatchObject([{ cause: 'file_change' }]);
    location.href += 'about';
    nextPage();
    act(() => t.api().reloadPreview(true, 'button'));
    expect(load(false)).toMatchObject([{ cause: 'navigate' }]);
    expect(load()).toMatchObject([{ cause: 'button' }]);
    act(() => t.api().iframeRef.current!.contentDocument!.body.append(Object.assign(document.createElement('div'), { id: '__halley-bridge-host' })));
    t.answer({ type: 'halley:ready', route: '/about' });
    // someone is typing in the page, so it declined: nothing to wait for
    act(() => t.api().reloadPreview(false, 'reconnect'));
    expect(load()).toMatchObject([{ cause: 'unexplained' }]);
    // asked for long ago, and it never happened
    act(() => t.api().reloadPreview(true, 'button'));
    vi.advanceTimersByTime(60_000);
    expect(load()).toMatchObject([{ cause: 'unexplained' }]);
  });

  it('exposes whether live refresh works', () => {
    const t = setup();
    expect(t.api().liveRefresh).toBeNull();
    t.answer({ type: 'halley:hot-status', state: 'degraded', reason: 'socket' });
    expect(t.api().liveRefresh).toBe('degraded');
    t.answer({ type: 'halley:hot-status', state: 'live' });
    expect(t.api().liveRefresh).toBe('live');
  });
});

describe('usePreviewBridge mode requests from the page', () => {
  function setup(onRequestMode: (mode: 'browse' | 'edit') => void) {
    let api: ReturnType<typeof usePreviewBridge> | null = null;
    function Harness() {
      api = usePreviewBridge({
        session: baseSession,
        mode: 'edit',
        persona: 'non-technical',
        isMobile: false,
        onElementContext: () => {},
        onPreviewPointerDown: () => {},
        onRequestMode,
        onPatchSaved: () => {},
      });
      return null;
    }
    render(<Harness />);
    const contentWindow = { location: { href: `${window.location.origin}/p/${baseSession.id}/` }, postMessage: () => {} };
    (api!.iframeRef as { current: unknown }).current = { src: '', contentDocument: null, contentWindow };
    return (data: unknown, source: unknown = contentWindow) =>
      act(() => {
        const e = new MessageEvent('message', { data, origin: window.location.origin });
        Object.defineProperty(e, 'source', { value: source });
        window.dispatchEvent(e);
      });
  }

  it('passes on a request to leave Edit (Esc pressed in the page with nothing selected) as well as one to enter it', () => {
    const onRequestMode = vi.fn();
    const say = setup(onRequestMode);
    say({ type: 'halley:request-mode', mode: 'browse' });
    expect(onRequestMode).toHaveBeenLastCalledWith('browse');
    say({ type: 'halley:request-mode', mode: 'edit' });
    expect(onRequestMode).toHaveBeenLastCalledWith('edit');
    expect(onRequestMode).toHaveBeenCalledTimes(2);
  });

  it('ignores a mode it does not know, and a request that does not come from the preview', () => {
    const onRequestMode = vi.fn();
    const say = setup(onRequestMode);
    say({ type: 'halley:request-mode', mode: 'select' });
    say({ type: 'halley:request-mode', mode: 'browse' }, window);
    expect(onRequestMode).not.toHaveBeenCalled();
  });
});
