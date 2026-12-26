import { describe, expect, it } from 'vitest';
import { GoogleResourceService } from '../src/google-resources.js';

function makeFetch(handlers: Record<string, (url: string) => Response>) {
  return async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    for (const [pattern, fn] of Object.entries(handlers)) {
      if (url.includes(pattern)) return fn(url);
    }
    return new Response('Not Found', { status: 404 });
  };
}

describe('GoogleResourceService', () => {
  it('inspects a public Google Doc, extracts title, generates embed HTML, and downloads Markdown', async () => {
    const svc = new GoogleResourceService({
      fetch: makeFetch({
        '/document/d/1DocTestId12345/preview': () =>
          new Response('<html><head><title>Ministry Handbook - Google Docs</title></head><body>Hello</body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          }),
        '/document/d/1DocTestId12345/export?format=md': () =>
          new Response('# Ministry Handbook\n\nWelcome!', {
            status: 200,
            headers: { 'content-type': 'text/markdown; charset=utf-8' },
          }),
      }),
    });

    const result = await svc.inspect('https://docs.google.com/document/d/1DocTestId12345/edit?usp=sharing');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.resource.kind).toBe('doc');
    expect(result.resource.title).toBe('Ministry Handbook');
    expect(result.resource.visibility).toBe('public');
    expect(result.resource.embedUrl).toBe('https://docs.google.com/document/d/1DocTestId12345/preview');
    expect(result.resource.embedHtml).toContain('<iframe');
    expect(result.resource.downloadStatus).toBe('downloaded');
    expect(result.resource.availableIntents).toEqual(['embed', 'extract', 'link']);
    expect(result.downloadedFile?.mimeType).toBe('text/markdown');
    expect(result.downloadedFile?.bytes.toString('utf8')).toContain('# Ministry Handbook');
  });

  it('inspects a public Google Sheet with gid and exports CSV', async () => {
    const svc = new GoogleResourceService({
      fetch: makeFetch({
        '/spreadsheets/d/1SheetTestId123/htmlembed?gid=42': () =>
          new Response('<html><head><title>CE Schedule 2026 - Google Sheets</title></head></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
        '/spreadsheets/d/1SheetTestId123/export?format=csv&gid=42': () =>
          new Response('Date,Topic\nSep 6,Intro\n', {
            status: 200,
            headers: { 'content-type': 'text/csv' },
          }),
      }),
    });

    const result = await svc.inspect(
      'https://docs.google.com/spreadsheets/d/1SheetTestId123/edit#gid=42',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.resource.title).toBe('CE Schedule 2026');
    expect(result.resource.embedUrl).toBe('https://docs.google.com/spreadsheets/d/1SheetTestId123/htmlembed?gid=42');
    expect(result.resource.downloadLabel).toMatch(/^Table saved/);
    expect(result.downloadedFile?.filename).toBe('CE Schedule 2026.csv');
  });

  it('inspects a public Google Slides deck with allowfullscreen embed and slide text export', async () => {
    const svc = new GoogleResourceService({
      fetch: makeFetch({
        '/presentation/d/1SlideTestId123/embed': () =>
          new Response('<html><head><title>Welcome Slides - Google Slides</title></head></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
        '/presentation/d/1SlideTestId123/export?format=txt': () =>
          new Response('Slide 1: Welcome to Church', {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          }),
      }),
    });

    const result = await svc.inspect(
      'https://docs.google.com/presentation/d/1SlideTestId123/edit#slide=id.p',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.resource.title).toBe('Welcome Slides');
    expect(result.resource.embedHtml).toContain('allowfullscreen="true"');
    expect(result.resource.downloadStatus).toBe('downloaded');
  });

  it('resolves forms.gle shortlinks and detects closed forms', async () => {
    const svc = new GoogleResourceService({
      fetch: makeFetch({
        'forms.gle/abc1234': () =>
          new Response(null, {
            status: 302,
            headers: {
              location: 'https://docs.google.com/forms/d/e/1FAIpQLScTestResponderId/viewform?usp=sf_link',
            },
          }),
        '1FAIpQLScTestResponderId/viewform': () =>
          new Response(
            '<html><head><title>Fall Retreat Sign-Up</title></head><body>The form is no longer accepting responses.</body></html>',
            { status: 200, headers: { 'content-type': 'text/html' } },
          ),
      }),
    });

    const result = await svc.inspect('https://forms.gle/abc1234');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.resource.kind).toBe('form');
    expect(result.resource.title).toBe('Fall Retreat Sign-Up');
    expect(result.resource.visibility).toBe('closed');
    expect(result.resource.embedUrl).toBe(
      'https://docs.google.com/forms/d/e/1FAIpQLScTestResponderId/viewform?embedded=true',
    );
    expect(result.resource.downloadStatus).toBe('not_applicable');
    expect(result.resource.warnings.length).toBeGreaterThan(0);
  });

  it('downloads a public Drive image with default extract intent and skips oversized Drive files', async () => {
    const svc = new GoogleResourceService({
      maxDownloadBytes: 1024,
      fetch: makeFetch({
        '/file/d/1DriveImgId12345/view': () =>
          new Response('<html><head><title>banner.jpg - Google Drive</title></head></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
        'drive.usercontent.google.com/download?id=1DriveImgId12345': () =>
          new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
            status: 200,
            headers: {
              'content-type': 'image/png',
              'content-disposition': 'attachment; filename="retreat-banner.png"',
            },
          }),
        '/file/d/1DriveBigId12345/view': () =>
          new Response('<html><head><title>big-booklet.pdf - Google Drive</title></head></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
        'drive.usercontent.google.com/download?id=1DriveBigId12345': () =>
          new Response(Buffer.alloc(2048), {
            status: 200,
            headers: { 'content-type': 'application/pdf', 'content-length': '2048' },
          }),
      }),
    });

    const img = await svc.inspect('https://drive.google.com/file/d/1DriveImgId12345/view');
    expect(img.ok).toBe(true);
    if (img.ok) {
      expect(img.resource.intent).toBe('extract');
      expect(img.resource.downloadStatus).toBe('downloaded');
      expect(img.downloadedFile?.filename).toBe('retreat-banner.png');
    }

    const big = await svc.inspect('https://drive.google.com/file/d/1DriveBigId12345/view');
    expect(big.ok).toBe(true);
    if (big.ok) {
      expect(big.resource.downloadStatus).toBe('skipped_too_large');
      expect(big.resource.embedUrl).toBe('https://drive.google.com/file/d/1DriveBigId12345/preview');
      expect(big.downloadedFile).toBeUndefined();
    }
  });

  it('detects private links redirecting to accounts.google.com and returns fix steps', async () => {
    const svc = new GoogleResourceService({
      fetch: makeFetch({
        '/document/d/1PrivateDoc12345/preview': () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://accounts.google.com/ServiceLogin?continue=...' },
          }),
      }),
    });

    const result = await svc.inspect('https://docs.google.com/document/d/1PrivateDoc12345/edit');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.resource.visibility).toBe('private');
    expect(result.resource.title).toBe('Private Google Doc');
    expect(result.resource.fixSteps.length).toBeGreaterThanOrEqual(3);
    expect(result.resource.intent).toBe('link');
    expect(result.resource.embedHtml).toBeUndefined();
  });

  it('rejects Drive folders both directly and behind /open?id= redirects, and blocks non-Google redirects', async () => {
    const svc = new GoogleResourceService({
      fetch: makeFetch({
        'drive.google.com/open?id=1FolderBehindOpen': () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://drive.google.com/drive/folders/1FolderBehindOpen' },
          }),
        'forms.gle/evil123': () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://evil.example.com/phish' },
          }),
      }),
    });

    const directFolder = await svc.inspect('https://drive.google.com/drive/folders/1DirectFolderId123');
    expect(directFolder).toMatchObject({ ok: false, reason: 'drive_folder' });

    const indirectFolder = await svc.inspect('https://drive.google.com/open?id=1FolderBehindOpen');
    expect(indirectFolder).toMatchObject({ ok: false, reason: 'drive_folder' });

    const ssrf = await svc.inspect('https://forms.gle/evil123');
    expect(ssrf.ok).toBe(true);
    if (ssrf.ok) {
      expect(ssrf.resource.visibility).toBe('error');
      expect(ssrf.resource.warnings[0]).toContain('redirected outside Google');
    }
  });
});
