import type { TranscriptEntryDto } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import {
  formatStepTarget,
  hasExpandableDevOutput,
  summarizeMultiStepTargets,
} from './TranscriptBlocks.js';

function makeTool(overrides: Partial<TranscriptEntryDto>): TranscriptEntryDto {
  return {
    id: 't1',
    kind: 'tool',
    role: 'tool',
    text: '',
    toolName: 'edit',
    toolStatus: 'done',
    ...overrides,
  };
}

describe('TranscriptBlocks step formatting', () => {
  it('formats page and image paths into friendly labels for non-technical editors', () => {
    expect(formatStepTarget('edit', 'src/pages/events.astro', 'non-technical')).toBe('Events page');
    expect(formatStepTarget('edit', 'src/pages/index.astro', 'non-technical')).toBe('Homepage');
    expect(formatStepTarget('process_image', 'public/images/hero-banner.webp', 'non-technical')).toBe(
      'hero banner image',
    );
    expect(formatStepTarget('screenshot_page', '/about', 'non-technical')).toBe('About page');
  });

  it('preserves exact paths in developer mode', () => {
    expect(formatStepTarget('edit', 'src/pages/events.astro', 'developer')).toBe(
      'src/pages/events.astro',
    );
  });

  it('summarizes multi-step targets concisely for both personas', () => {
    const steps = [
      makeTool({ id: 't1', toolName: 'edit', toolArgsSummary: 'src/pages/index.astro' }),
      makeTool({ id: 't2', toolName: 'run_checks' }),
    ];
    expect(summarizeMultiStepTargets(steps, 'non-technical')).toBe('Homepage & checks');
    expect(summarizeMultiStepTargets(steps, 'developer')).toBe('index.astro');
  });

  it('only marks developer 1-step blocks expandable when non-redundant output or errors exist', () => {
    expect(
      hasExpandableDevOutput(makeTool({ toolName: 'edit', toolOutput: 'Successfully replaced' })),
    ).toBe(false);
    expect(
      hasExpandableDevOutput(makeTool({ toolName: 'run_checks', toolOutput: '0 errors' })),
    ).toBe(true);
    expect(
      hasExpandableDevOutput(
        makeTool({ toolName: 'edit', toolStatus: 'error', toolOutput: 'ENOENT' }),
      ),
    ).toBe(true);
  });
});
