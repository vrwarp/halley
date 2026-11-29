import { describe, expect, it } from 'vitest';
import {
  buildGoogleWorkspaceSkillPrompt,
  detectActiveGoogleSkillKinds,
} from '../src/google-skill.js';

describe('google-workspace-resources on-demand Pi skill', () => {
  it('returns an empty set and undefined prompt when no Google resources are present (zero token cost)', () => {
    const kinds = detectActiveGoogleSkillKinds({
      texts: ['Please update the Sunday worship time to 10:30 AM on the home page.'],
    });
    expect(kinds.size).toBe(0);
    expect(buildGoogleWorkspaceSkillPrompt(kinds)).toBeUndefined();
  });

  it('detects Google resource kinds from [Google Resource N] headers and raw Google URLs', () => {
    const kinds = detectActiveGoogleSkillKinds({
      texts: [
        '[Google Resource 1] kind=sheet title="CE Schedule" visibility=public intent=embed viewUrl="https://docs.google.com/spreadsheets/d/123/view"',
        'Also link this form: https://forms.gle/tUFUTv8LvMuYKLqB9',
      ],
    });
    expect([...kinds].sort()).toEqual(['form', 'sheet']);

    const prompt = buildGoogleWorkspaceSkillPrompt(kinds);
    expect(prompt).toBeDefined();
    expect(prompt).toContain('Skill: Google Workspace & Drive Resources');
    expect(prompt).toContain('## Google Sheets (`kind=sheet`)');
    expect(prompt).toContain('## Google Forms (`kind=form`)');
    // Unreferenced types are not loaded into the skill section
    expect(prompt).not.toContain('## Google Slides (`kind=slide`)');
    expect(prompt).not.toContain('## Google Docs (`kind=doc`)');
  });

  it('includes Drive file playbook and stage_to_public guidance when drive_file is active', () => {
    const kinds = detectActiveGoogleSkillKinds({
      explicitKinds: ['drive_file', 'doc'],
    });
    const prompt = buildGoogleWorkspaceSkillPrompt(kinds)!;
    expect(prompt).toContain('## Google Docs (`kind=doc`)');
    expect(prompt).toContain('## Google Drive Single Files (`kind=drive_file`)');
    expect(prompt).toContain('stage_to_public');
    expect(prompt).toContain('process_image');
  });
});
