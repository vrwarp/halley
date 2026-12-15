import { PREVIEW_EDITOR_ACTIONS, type PreviewEditorAction } from '@halley/shared';
import { reportIgnored } from './retry.js';

/** The one request the app makes for a `halley:request` from the preview. */
export interface PreviewRequestPlan {
  /** Echoed back in the `halley:response` so the preview can match it; never used for anything else. */
  id: string;
  url: string;
  init: RequestInit;
}

export interface PreviewRequestResult {
  ok: boolean;
  status: number;
  data: unknown;
}

const isEditorAction = (v: unknown): v is PreviewEditorAction =>
  typeof v === 'string' && (PREVIEW_EDITOR_ACTIONS as readonly string[]).includes(v);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Blob);

/**
 * Maps a message from the preview to a request for the draft the app has open, or null to ignore
 * it. Messages from the frame are untrusted: only the fixed list of actions is accepted, each goes
 * to its own fixed endpoint, and nothing in the message names a draft, a path or an endpoint.
 */
export function planPreviewRequest(sessionId: string, msg: unknown): PreviewRequestPlan | null {
  if (!isPlainObject(msg) || msg.type !== 'halley:request') return null;
  const { id, action } = msg;
  if (typeof id !== 'string' || id.length === 0 || id.length > 100) return null;
  const draft = `/api/sessions/${encodeURIComponent(sessionId)}`;
  if (action === 'restart') return { id, url: `${draft}/restart`, init: { method: 'POST' } };
  if (!isEditorAction(action)) return null;
  const url = `${draft}/editor/${action}`;
  switch (action) {
    case 'undo':
    case 'redo':
      return { id, url, init: { method: 'POST' } };
    case 'upload-image': {
      const file = msg.file;
      if (!(file instanceof Blob)) return null;
      const form = new FormData();
      form.append('file', file, file instanceof File ? file.name : 'image');
      if (typeof msg.existingSrc === 'string' && msg.existingSrc) form.append('existingSrc', msg.existingSrc);
      return { id, url, init: { method: 'POST', body: form } };
    }
    case 'patch':
    case 'mutate':
      if (!isPlainObject(msg.body)) return null;
      return {
        id,
        url,
        init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg.body) },
      };
  }
}

/** Makes the request with the app's own session; the result is what the preview is told. */
export async function runPreviewRequest(plan: PreviewRequestPlan): Promise<PreviewRequestResult> {
  let res: Response;
  try {
    res = await fetch(plan.url, { ...plan.init, credentials: 'same-origin' });
  } catch (err) {
    reportIgnored(err, 'preview write request failed (reported to the preview)');
    return { ok: false, status: 0, data: { error: 'Network error while saving' } };
  }
  const raw = await res.text().catch((err: unknown) => {
    reportIgnored(err, 'reading the preview write response failed');
    return '';
  });
  let data: unknown = {};
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch (err) {
      reportIgnored(err, 'preview write response was not JSON');
      data = { error: `Request failed (HTTP ${res.status})` };
    }
  }
  return { ok: res.ok, status: res.status, data };
}
