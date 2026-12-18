import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DISABLED_CONTROLS, disabledAnswer } from './disabled.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.resolve(here, '../../../../docs/help');

describe('disabled things explain themselves, from the help documents', () => {
  it('every answer is still said by its help document', () => {
    for (const [helpId, control] of Object.entries(DISABLED_CONTROLS)) {
      const doc = fs.readFileSync(path.join(docsDir, `${control.doc.topic}.md`), 'utf8');
      const title = /^title:\s*(.+)$/m.exec(doc)?.[1]?.trim();
      expect(control.doc.title, `${helpId}: the document's title`).toBe(title);
      for (const [reason, r] of Object.entries(control.reasons)) {
        expect(doc.includes(r.docPhrase), `${helpId}/${reason}: "${r.docPhrase}" in ${control.doc.topic}.md`).toBe(true);
        expect(r.line).not.toMatch(/you (did|forgot)|invalid|error/i);
      }
    }
  });

  it('the controls named here carry their data-help-id in the app', () => {
    const src = path.resolve(here, '..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.tsx') && !p.includes('.test.')) files.push(fs.readFileSync(p, 'utf8'));
      }
    };
    walk(src);
    const all = files.join('\n');
    for (const helpId of Object.keys(DISABLED_CONTROLS)) expect(all.includes(`data-help-id="${helpId}"`), helpId).toBe(true);
  });

  it('answers with the reason the control gives, else its default', () => {
    expect(disabledAnswer('publish-confirm', 'running')).toMatchObject({ reason: 'running', line: expect.stringMatching(/already running/) });
    expect(disabledAnswer('publish-confirm', 'nonsense')).toMatchObject({ reason: null, line: expect.stringMatching(/waits until there are changes/) });
    expect(disabledAnswer('not-a-control')).toBeNull();
    expect(disabledAnswer(null)).toBeNull();
  });
});
