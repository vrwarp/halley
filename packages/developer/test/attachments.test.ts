/** A report's screen capture on its way to the developer's model. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { DEVELOPER_ATTACHMENT_MAX_BYTES } from '@halley/shared';
import { turnContent } from '../src/agent.js';
import { fetchAttachment } from '../src/service.js';

const servers: http.Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((resolve) => s.close(() => resolve()));
});

async function controlPlane(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('turnContent', () => {
  const image = { data: 'aGVsbG8=', mimeType: 'image/png' };

  it('is the message alone when the report has no screen capture', () => {
    expect(turnContent('Please resolve this report.', [], true)).toEqual([{ type: 'text', text: 'Please resolve this report.' }]);
  });

  it('shows the capture to a model that takes images', () => {
    const content = turnContent('Please resolve this report.', [image], true);
    expect(content).toHaveLength(2);
    expect(content[0]).toMatchObject({ type: 'text' });
    expect((content[0] as { text: string }).text).toContain('screen capture the reporter attached follows');
    expect(content[1]).toEqual({ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' });
    expect(turnContent('m', [image, image], true)).toHaveLength(3);
  });

  it('tells a model without eyes that there was one', () => {
    const content = turnContent('Please resolve this report.', [image], false);
    expect(content).toHaveLength(1);
    expect((content[0] as { text: string }).text).toContain('cannot look at images');
  });
});

describe('fetchAttachment', () => {
  it('asks the control plane with the developer token', async () => {
    const seen: Array<{ url?: string; auth?: string }> = [];
    const url = await controlPlane((req, res) => {
      seen.push({ url: req.url, auth: req.headers.authorization });
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(Buffer.from('png-bytes'));
    });
    const bytes = await fetchAttachment(url, 'the-token', 'upload-1');
    expect(bytes?.toString()).toBe('png-bytes');
    expect(seen).toEqual([{ url: '/internal/developer/attachments/upload-1', auth: 'Bearer the-token' }]);
  });

  it('goes on without the capture when it cannot be had', async () => {
    const refused = await controlPlane((_req, res) => {
      res.writeHead(404);
      res.end('{}');
    });
    expect(await fetchAttachment(refused, 't', 'gone')).toBeNull();
    const huge = await controlPlane((_req, res) => {
      res.writeHead(200);
      res.end(Buffer.alloc(DEVELOPER_ATTACHMENT_MAX_BYTES + 1));
    });
    expect(await fetchAttachment(huge, 't', 'big')).toBeNull();
    expect(await fetchAttachment('http://127.0.0.1:1', 't', 'nobody-home')).toBeNull();
  });
});
