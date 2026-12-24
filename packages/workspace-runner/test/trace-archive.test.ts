import { Hono } from 'hono';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import type { DebugTraceDto } from '@halley/shared';
import type { RunnerContext } from '../src/runner-context.js';
import { registerAgentRoutes } from '../src/routes/agent.js';
import type { TraceImageCollector } from '../src/trace-archive.js';

const PIXELS = Buffer.from([1, 2, 3, 4, 5]);

function appWith(piRuntime: unknown): Hono {
  const app = new Hono();
  registerAgentRoutes(app, { piRuntime } as unknown as RunnerContext);
  return app;
}

const post = (app: Hono, body: unknown) =>
  app.request('/internal/debug/trace/archive', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('POST /internal/debug/trace/archive', () => {
  it('returns a compressed trace.json with the logs, and the images as files', async () => {
    const text = 'the same words again and again. '.repeat(2_000);
    const app = appWith({
      getDebugTrace: async (images: TraceImageCollector) => ({
        entries: [
          {
            id: '1',
            kind: 'pi.user',
            role: 'user',
            text,
            images: [
              images.add({ data: PIXELS.toString('base64'), mimeType: 'image/jpeg' }, 1, 'user'),
              images.add({ data: PIXELS.toString('base64'), mimeType: 'image/png' }, 1, '../../odd name'),
            ],
          },
        ],
      }),
    });
    const res = await post(app, { recentLogs: ['line one'] });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.length).toBeLessThan(text.length / 10);

    const zip = await JSZip.loadAsync(bytes);
    expect(Object.keys(zip.files).sort()).toEqual([
      'images/001-entry1-user.jpg',
      'images/002-entry1--odd-name.png',
      'trace.json',
    ]);
    const trace = JSON.parse(await zip.file('trace.json')!.async('string')) as DebugTraceDto;
    expect(trace.recentLogs).toEqual(['line one']);
    expect(trace.entries[0]!.text).toBe(text);
    expect(trace.entries[0]!.images![0]).toEqual({ path: 'images/001-entry1-user.jpg', mimeType: 'image/jpeg', bytes: 5 });
    expect(await zip.file(trace.entries[0]!.images![0]!.path)!.async('nodebuffer')).toEqual(PIXELS);
  });

  it('answers 503 while the agent is not ready', async () => {
    expect((await post(appWith(null), {})).status).toBe(503);
  });
});
