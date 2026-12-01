import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { doubledPreviewPrefixNote } from '../src/pi-runtime.js';
import { runBuiltLinkCheck } from '../src/verify.js';

async function withDist(files: Record<string, string>, run: (root: string) => Promise<void>): Promise<void> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-built-links-'));
  try {
    for (const [rel, text] of Object.entries(files)) {
      const abs = path.join(tmp, 'dist', rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, text);
    }
    await run(tmp);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

describe('runBuiltLinkCheck', () => {
  it('skips when the site has not been built', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-built-links-'));
    try {
      const res = await runBuiltLinkCheck(tmp, '/thecrossing.website');
      expect(res.passed).toBe(true);
      expect(res.output).toContain('Skipped');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('passes links that resolve to built pages and files under a base subpath', async () => {
    await withDist(
      {
        'index.html': '<a href="/thecrossing.website/resources">R</a><a href="/thecrossing.website/">Home</a>',
        'resources/index.html': [
          '<a href="/thecrossing.website/resources/poetry/?x=1#top">Poetry</a>',
          '<a href="/thecrossing.website/docs/My%20Guide.pdf">Guide</a>',
          '<a href="poetry">Relative</a>',
          '<a href="https://example.org/missing">External</a>',
          '<a href="mailto:hi@example.org">Mail</a>',
          '<a href="#section">Jump</a>',
          '<a href="/another-site/page">Other site on the same host</a>',
          '<script>const t = `<a href="/thecrossing.website/sermons/${slug}">x</a>`;</script>',
        ].join('\n'),
        'resources/poetry.html': '<a href="/thecrossing.website/resources/">Back</a>',
        'docs/My Guide.pdf': 'pdf',
      },
      async (root) => {
        const res = await runBuiltLinkCheck(root, '/thecrossing.website');
        expect(res.output).toContain('all resolve');
        expect(res.passed).toBe(true);
      },
    );
  });

  it('flags a doubled site prefix and names the page that links to it', async () => {
    await withDist(
      {
        'index.html': '<a href="/thecrossing.website/resources">R</a>',
        'resources/index.html': '<h1>Resources</h1>',
        'resources/poetry/index.html':
          '<nav><a class="crumb" href="/thecrossing.website/thecrossing.website/resources">Resources</a></nav>',
      },
      async (root) => {
        const res = await runBuiltLinkCheck(root, '/thecrossing.website/');
        expect(res.passed).toBe(false);
        expect(res.output).toContain('/thecrossing.website/thecrossing.website/resources');
        expect(res.output).toContain('applied twice');
        expect(res.output).toContain('linked from /resources/poetry/');
      },
    );
  });

  it('flags a link to a page that was never built, with and without a base', async () => {
    await withDist(
      {
        'index.html': '<a href="/events">Events</a><a href="/about">About</a>',
        'about/index.html': "<a href='/'>Home</a>",
      },
      async (root) => {
        const res = await runBuiltLinkCheck(root, '/');
        expect(res.passed).toBe(false);
        expect(res.output).toContain('/events: no built page or file');
        expect(res.output).not.toContain('/about');
      },
    );
  });
});

describe('doubledPreviewPrefixNote', () => {
  const base = '/p/cb771679/thecrossing.website';

  it('adds nothing for an ordinary route', () => {
    expect(doubledPreviewPrefixNote('/resources/poetry', base)).toBe('');
    expect(doubledPreviewPrefixNote('/', base)).toBe('');
    expect(doubledPreviewPrefixNote('/p/other', '/')).toBe('');
  });

  it('explains a route that still carries the preview prefix', () => {
    const note = doubledPreviewPrefixNote(`${base}/resources`, `${base}/`);
    expect(note).toContain('site prefix twice');
    expect(note).toContain('meant to open /resources');
    expect(doubledPreviewPrefixNote(base, base)).toContain('meant to open /');
  });
});
