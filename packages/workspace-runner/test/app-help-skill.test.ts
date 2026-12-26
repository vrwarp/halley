import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  APP_HELP_ROLE_LINE,
  APP_HELP_TOOL_NAME,
  buildAppHelpToolDescription,
  buildHelpToolOutput,
  findHelpDoc,
  renderHelpResult,
} from '../src/app-help-skill.js';
import { HELP_DOCS } from '../src/help-docs.generated.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('app help skill', () => {
  it('compiled help docs match docs/help and their sources exist', () => {
    // Fails with the script's own message when docs/help changed without `pnpm help:build`.
    execFileSync('node', ['scripts/build-help-docs.mjs', '--check'], { cwd: repoRoot, stdio: 'pipe' });
  });

  it('covers the questions the skill exists for', () => {
    const topics = HELP_DOCS.map((d) => d.topic);
    expect(topics).toEqual(expect.arrayContaining(['editing-in-preview', 'publishing']));
    expect(findHelpDoc('editing-in-preview')?.body).toContain('Reusable component — ask Halley to add, move, or delete this');
  });

  it('lists every topic in the tool description and keeps the role prompt to one line', () => {
    const description = buildAppHelpToolDescription();
    for (const d of HELP_DOCS) expect(description).toContain(`- ${d.topic}: ${d.summary}`);
    expect(APP_HELP_ROLE_LINE).toContain(APP_HELP_TOOL_NAME);
    expect(APP_HELP_ROLE_LINE).not.toContain('\n');
  });

  it('keeps developer file paths out of what the agent reads', () => {
    for (const d of HELP_DOCS) {
      const userFacing = d.body.split(/^## Technical notes/m)[0] ?? '';
      expect(userFacing, d.topic).not.toMatch(/packages\/|\.tsx?\b/);
    }
  });

  it('returns the document for a topic and the topic list otherwise', () => {
    const docs = [{ topic: 'publishing', title: 'Publishing', summary: 'What Publish does.', body: 'Body text.', images: [] }];
    const hit = renderHelpResult(' Publishing ', docs);
    expect(hit.found).toBe(true);
    expect(hit.text).toContain('Body text.');
    const miss = renderHelpResult('billing', docs);
    expect(miss.found).toBe(false);
    expect(miss.text).toContain('- publishing: What Publish does.');
  });

  it('hands each screenshot to the model as a labelled image after the text', () => {
    const docs = [
      {
        topic: 'publishing',
        title: 'Publishing',
        summary: 'What Publish does.',
        body: '[Screenshot 1: The Publish window]\n\nBody text.',
        images: [{ file: 'publish.jpg', caption: 'The Publish window' }],
      },
    ];
    const out = buildHelpToolOutput('publishing', docs, { 'publish.jpg': 'QUJD' });
    expect(out.map((b) => b.type)).toEqual(['text', 'text', 'image']);
    expect(out[1]).toEqual({ type: 'text', text: 'Screenshot 1: The Publish window' });
    expect(out[2]).toEqual({ type: 'image', data: 'QUJD', mimeType: 'image/jpeg' });
    expect(buildHelpToolOutput('billing', docs, {})).toHaveLength(1);
  });

  it('ships a real JPEG for every screenshot the shipped documents reference', () => {
    for (const d of HELP_DOCS) {
      const out = buildHelpToolOutput(d.topic);
      const pictures = out.filter((b) => b.type === 'image');
      expect(pictures, d.topic).toHaveLength(d.images.length);
      for (const p of pictures) expect(Buffer.from(p.data, 'base64').subarray(0, 2).toString('hex')).toBe('ffd8');
    }
    expect(HELP_DOCS.some((d) => d.images.length > 0)).toBe(true);
  });
});
