// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  dismissCoEditorNotice,
  formatCoEditorNotice,
  isCoEditorDismissed,
  readDismissedCoEditors,
} from './coeditor-dismissal.js';

afterEach(() => {
  window.localStorage.clear();
});

describe('coeditor-dismissal', () => {
  it('persists dismissal across reloads and keeps dismissed for same or fewer overlapping files', () => {
    const initial = readDismissedCoEditors('s-current');
    expect(isCoEditorDismissed(initial, { sessionId: 's-other', overlappingFiles: ['src/pages/about.astro'] })).toBe(
      false,
    );

    const updated = dismissCoEditorNotice('s-current', {
      sessionId: 's-other',
      overlappingFiles: ['src/pages/about.astro', 'src/data/site.ts'],
    });
    expect(
      isCoEditorDismissed(updated, {
        sessionId: 's-other',
        overlappingFiles: ['src/pages/about.astro', 'src/data/site.ts'],
      }),
    ).toBe(true);

    // Survives simulated page reload (fresh read from localStorage)
    const reloaded = readDismissedCoEditors('s-current');
    expect(isCoEditorDismissed(reloaded, { sessionId: 's-other', overlappingFiles: ['src/pages/about.astro'] })).toBe(
      true,
    );

    // Resurfaces if a new overlapping file appears
    expect(
      isCoEditorDismissed(reloaded, {
        sessionId: 's-other',
        overlappingFiles: ['src/pages/about.astro', 'src/pages/contact.astro'],
      }),
    ).toBe(false);

    // Dismissal is scoped per current session
    expect(
      isCoEditorDismissed(readDismissedCoEditors('s-different'), {
        sessionId: 's-other',
        overlappingFiles: ['src/pages/about.astro'],
      }),
    ).toBe(false);
  });

  it('formats co-editor overlap copy for single and multiple overlapping files', () => {
    expect(
      formatCoEditorNotice(
        { ownerName: 'Kevin Zhang', title: 'Edit about', overlappingFiles: ['src/pages/about.astro'] },
        { prefix: true },
      ),
    ).toBe('Heads up: Kevin Zhang also edited a page you\'re changing ("Edit about").');

    expect(
      formatCoEditorNotice(
        {
          ownerName: 'Kevin Zhang',
          title: 'Edit about',
          overlappingFiles: ['src/pages/about.astro', 'src/data/site.ts'],
        },
        { prefix: false },
      ),
    ).toBe('Kevin Zhang also edited 2 pages you\'re changing ("Edit about")');
  });
});
