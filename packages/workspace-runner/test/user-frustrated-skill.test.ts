import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HalleyPiRuntime, type PiRuntimeOptions } from '../src/pi-runtime.js';
import {
  createUserFrustratedTool,
  helpOfferSummary,
  USER_FRUSTRATED_RESULT,
  USER_FRUSTRATED_TOOL_DESCRIPTION,
  USER_FRUSTRATED_TOOL_NAME,
} from '../src/user-frustrated-skill.js';

const runtimeSource = readFileSync(new URL('../src/pi-runtime.ts', import.meta.url), 'utf8');

describe('user frustrated skill', () => {
  it('defines user_frustrated with the tuned description, word for word', () => {
    const tool = createUserFrustratedTool();
    expect(tool.name).toBe('user_frustrated');
    expect(tool.description).toBe(USER_FRUSTRATED_TOOL_DESCRIPTION);
    expect(tool.description.split('\n')).toEqual([
      'Decide with these questions, in order:',
      "Q1. Is the person upset about the Halley app (the editor, preview, publishing, uploads, signing in), rather than about their website's content? If no, do not call. Someone who is calmly confused or lost needs an explanation: answer with halley_help instead.",
      'Q2. Did something in Halley fail or not behave as expected (an error, nothing happening, not loading, not saving, lost changes, logged out), do they say it is broken or not working, even vaguely or sarcastically, or have they already tried what the help says? If no, use halley_help instead.',
      'Q3. Have you already offered Help in this conversation? If yes, do not call again.',
      'Otherwise call this tool with a one-line summary of what went wrong (or "not sure yet" if they did not say).',
    ]);
  });

  it('takes one string, what_went_wrong', () => {
    expect(createUserFrustratedTool().parameters).toEqual({
      type: 'object',
      properties: { what_went_wrong: { type: 'string', description: 'One line: what went wrong for the person in the Halley app.' } },
      required: ['what_went_wrong'],
      additionalProperties: false,
    });
  });

  it('is registered with the agent next to halley_help, with no role-prompt line of its own', () => {
    expect(runtimeSource).toContain('const userFrustratedTool = createUserFrustratedTool();');
    expect(runtimeSource).toMatch(/halleyHelpTool,\s*userFrustratedTool,\s*\]/);
    expect(runtimeSource).not.toMatch(/USER_FRUSTRATED_ROLE/);
  });

  it('tells the model the card is shown and how to reply', async () => {
    const tool = createUserFrustratedTool();
    const out = await (tool.execute as unknown as (args: unknown) => Promise<{ output: Array<{ type: string; text: string }> }>)({ what_went_wrong: 'Publish failed twice' });
    expect(out.output).toEqual([{ type: 'text', text: USER_FRUSTRATED_RESULT }]);
    expect(USER_FRUSTRATED_RESULT).toBe('The Open Help card is now shown under your reply. Reply to the person briefly and kindly, with one concrete next step.');
  });

  it('keeps the card summary to one short line', () => {
    expect(helpOfferSummary('  Publish\nfailed  twice ')).toBe('Publish failed twice');
    expect(helpOfferSummary('')).toBe('not sure yet');
    expect(helpOfferSummary(undefined)).toBe('not sure yet');
    expect(helpOfferSummary('x'.repeat(500))).toHaveLength(300);
    expect(USER_FRUSTRATED_TOOL_NAME).toBe('user_frustrated');
  });

  it('puts the Open Help card on the tool entry of a replayed transcript, with the summary from the call', () => {
    const runtime = new HalleyPiRuntime({ repoRoot: '/nonexistent', stateDir: '/nonexistent' } as unknown as PiRuntimeOptions) as unknown as {
      mapWatchValue: (v: unknown) => { entries: Array<{ id: string; role: string; toolName?: string; helpOffer?: { summary: string } }> };
    };
    const value = {
      docs: {},
      entries: [
        { id: 'u1', kind: 'pi.user', model: [{ role: 'user', content: [{ type: 'text', text: 'Publish is broken again' }] }] },
        {
          id: 'a1',
          kind: 'pi.assistant',
          model: [{ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'call1', name: 'user_frustrated', arguments: { what_went_wrong: 'Publish failed twice' } }] }],
        },
        { id: 't1', kind: 'pi.tool-result', model: [{ role: 'toolResult', toolCallId: 'call1', toolName: 'user_frustrated', isError: false, content: [{ type: 'text', text: USER_FRUSTRATED_RESULT }] }] },
        { id: 'a2', kind: 'pi.assistant', model: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: "I'm sorry. Try Publish once more." }] }] },
      ],
    };
    const tool = runtime.mapWatchValue(value).entries.find((e) => e.toolName === 'user_frustrated');
    expect(tool?.helpOffer).toEqual({ summary: 'Publish failed twice' });
  });
});
