// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { planPreviewRequest, runPreviewRequest } from './preview-requests.js';

const SID = 'sess-open';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('planPreviewRequest', () => {
  it('maps each allowed action to its fixed endpoint for the draft the app has open', () => {
    const body = { file: 'src/pages/index.astro', loc: '3:5', newHtml: 'x' };
    expect(planPreviewRequest(SID, { type: 'halley:request', id: 'a', action: 'patch', body })).toEqual({
      id: 'a',
      url: `/api/sessions/${SID}/editor/patch`,
      init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    });
    expect(planPreviewRequest(SID, { type: 'halley:request', id: 'b', action: 'mutate', body: { mutation: {} } })?.url).toBe(
      `/api/sessions/${SID}/editor/mutate`,
    );
    expect(planPreviewRequest(SID, { type: 'halley:request', id: 'c', action: 'undo' })).toEqual({
      id: 'c',
      url: `/api/sessions/${SID}/editor/undo`,
      init: { method: 'POST' },
    });
    expect(planPreviewRequest(SID, { type: 'halley:request', id: 'd', action: 'redo' })?.url).toBe(
      `/api/sessions/${SID}/editor/redo`,
    );
    expect(planPreviewRequest(SID, { type: 'halley:request', id: 'e', action: 'restart' })).toEqual({
      id: 'e',
      url: `/api/sessions/${SID}/restart`,
      init: { method: 'POST' },
    });
  });

  it('uploads the file passed in the message as the form the runner expects', () => {
    const file = new File([new Uint8Array([1, 2])], 'photo.png', { type: 'image/png' });
    const plan = planPreviewRequest(SID, {
      type: 'halley:request',
      id: 'u',
      action: 'upload-image',
      file,
      existingSrc: '/images/old.png',
    });
    expect(plan?.url).toBe(`/api/sessions/${SID}/editor/upload-image`);
    const form = plan?.init.body as FormData;
    expect((form.get('file') as File).name).toBe('photo.png');
    expect(form.get('existingSrc')).toBe('/images/old.png');
    // No file, no request
    expect(planPreviewRequest(SID, { type: 'halley:request', id: 'u', action: 'upload-image', file: 'x' })).toBeNull();
  });

  it('never takes a draft id, path or endpoint from the message', () => {
    const plan = planPreviewRequest(SID, {
      type: 'halley:request',
      id: 'x',
      action: 'patch',
      body: { file: 'a', loc: '1:1' },
      sessionId: 'someone-elses-draft',
      draft: 'someone-elses-draft',
      url: '/api/admin/users',
      endpoint: '/api/sessions/other/editor/patch',
      path: '../../admin',
    });
    expect(plan?.url).toBe(`/api/sessions/${SID}/editor/patch`);
    // The draft id the app has open is escaped, never spliced raw
    expect(planPreviewRequest('a/../b', { type: 'halley:request', id: 'x', action: 'undo' })?.url).toBe(
      '/api/sessions/a%2F..%2Fb/editor/undo',
    );
  });

  it('ignores unknown types and actions and malformed requests', () => {
    const ignored: unknown[] = [
      null,
      'halley:request',
      [],
      { type: 'halley:ready', id: 'x', action: 'patch', body: {} },
      { type: 'halley:request', id: 'x', action: 'inspect', body: {} },
      { type: 'halley:request', id: 'x', action: 'health' },
      { type: 'halley:request', id: 'x', action: '../restart' },
      { type: 'halley:request', id: 'x', action: 'delete' },
      { type: 'halley:request', id: 'x', action: 'toString' },
      { type: 'halley:request', id: 'x', action: 'constructor' },
      { type: 'halley:request', id: 'x', action: 'patch' }, // no body
      { type: 'halley:request', id: 'x', action: 'patch', body: ['a'] },
      { type: 'halley:request', id: 'x', action: 'mutate', body: 'raw' },
      { type: 'halley:request', action: 'undo' }, // no id
      { type: 'halley:request', id: 7, action: 'undo' },
      { type: 'halley:request', id: 'x'.repeat(101), action: 'undo' },
    ];
    for (const msg of ignored) expect(planPreviewRequest(SID, msg), JSON.stringify(msg)).toBeNull();
  });
});

describe('runPreviewRequest', () => {
  it('reports the status and JSON of the answer, refusals included', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ error: 'Read-only preview' }), { status: 403 }));
    const result = await runPreviewRequest({ id: 'a', url: `/api/sessions/${SID}/editor/undo`, init: { method: 'POST' } });
    expect(result).toEqual({ ok: false, status: 403, data: { error: 'Read-only preview' } });
    expect(fetchSpy).toHaveBeenCalledWith(`/api/sessions/${SID}/editor/undo`, { method: 'POST', credentials: 'same-origin' });
  });

  it('turns a network failure into an answer the preview shows', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const result = await runPreviewRequest({ id: 'a', url: '/x', init: { method: 'POST' } });
    expect(result).toEqual({ ok: false, status: 0, data: { error: 'Network error while saving' } });
  });
});
