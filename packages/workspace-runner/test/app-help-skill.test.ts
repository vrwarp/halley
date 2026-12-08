import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  APP_HELP_ROLE_LINE,
  APP_HELP_TOOL_NAME,
  buildAppHelpToolDescription,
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
    expect(findHelpDoc('editing-in-preview')?.body).toContain('Astro component — Ask Halley for structural edits');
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
    const docs = [{ topic: 'publishing', title: 'Publishing', summary: 'What Publish does.', body: 'Body text.' }];
    const hit = renderHelpResult(' Publishing ', docs);
    expect(hit.found).toBe(true);
    expect(hit.text).toContain('Body text.');
    const miss = renderHelpResult('billing', docs);
    expect(miss.found).toBe(false);
    expect(miss.text).toContain('- publishing: What Publish does.');
  });
});
