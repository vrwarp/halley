import { describe, expect, it } from 'vitest';
import {
  estimateEscalationCost,
  resolvePackWithLlm,
  type ConflictEvidencePack,
} from '../src/conflict-protocol.js';

function makePack(): ConflictEvidencePack {
  return {
    path: 'src/pages/about.astro',
    affectedRoute: '/about',
    fileType: 'astro',
    baseContent: '<h1>About</h1>\n<p>Old text</p>\n',
    oursContent: '<h1>About Us</h1>\n<p>Old text</p>\n',
    theirsContent: '<h1>About</h1>\n<p>New text</p>\n',
    isBinary: false,
    upstreamCommits: [],
    localCheckpoints: [],
  };
}

describe('conflict-protocol multi-provider routing', () => {
  it('routes resolvePackWithLlm through caller.completePrompt for opencode-go', async () => {
    let seenProvider = '';
    let seenModelId = '';
    const res = await resolvePackWithLlm('/tmp/unused', makePack(), {
      controlPlaneInternalUrl: 'http://127.0.0.1:9',
      workspaceToken: 'tok',
      provider: 'opencode-go',
      modelId: 'kimi-k2.5',
      thinkingLevel: 'medium',
      purpose: 'conflict',
      completePrompt: async (opts) => {
        seenProvider = opts.provider;
        seenModelId = opts.modelId;
        return {
          ok: true,
          text: JSON.stringify({
            category: 'both_additive',
            confidence: 'high',
            status: 'auto_resolved',
            explanation: 'Merged heading and paragraph cleanly.',
            resolvedContent: '<h1>About Us</h1>\n<p>New text</p>\n',
          }),
          usageUsd: 0.015,
          inputTokens: 500,
          outputTokens: 120,
        };
      },
    });

    expect(seenProvider).toBe('opencode-go');
    expect(seenModelId).toBe('kimi-k2.5');
    expect(res.usageUsd).toBe(0.015);
    expect(res.record.status).toBe('auto_resolved');
    expect(res.record.resolvedContent).toContain('About Us');
    expect(res.record.resolvedContent).toContain('New text');
  });

  it('classifies OpenCode Go quota errors distinctly from run ceiling and daily budget', async () => {
    const quotaRes = await resolvePackWithLlm('/tmp/unused', makePack(), {
      controlPlaneInternalUrl: 'http://127.0.0.1:9',
      workspaceToken: 'tok',
      provider: 'opencode-go',
      modelId: 'kimi-k2.5',
      thinkingLevel: 'medium',
      purpose: 'conflict-escalation',
      completePrompt: async () => ({
        ok: false,
        text: '',
        errorMessage: 'OpenCode Go quota exceeded for this plan period.',
        usageUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
      }),
    });
    expect(quotaRes.stoppedAtCeiling).toBeUndefined();
    expect(quotaRes.record.explanation).toContain('OpenCode Go quota exceeded');

    const ceilingRes = await resolvePackWithLlm('/tmp/unused', makePack(), {
      controlPlaneInternalUrl: 'http://127.0.0.1:9',
      workspaceToken: 'tok',
      provider: 'opencode-go',
      modelId: 'kimi-k2.5',
      thinkingLevel: 'medium',
      purpose: 'conflict-escalation',
      completePrompt: async () => ({
        ok: false,
        text: '',
        errorMessage: '[run_ceiling_reached] Stopped at $2.00',
        usageUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
      }),
    });
    expect(ceilingRes.stoppedAtCeiling).toBe(true);
    expect(ceilingRes.record.explanation).toContain('cost estimate ceiling');
  });

  it('skips Anthropic count_tokens for opencode-go in estimateEscalationCost and uses catalog rates', async () => {
    const estimate = await estimateEscalationCost({
      packs: [makePack()],
      controlPlaneInternalUrl: 'http://127.0.0.1:9', // unreachable — proves count_tokens is skipped
      workspaceToken: 'tok',
      escalationProvider: 'opencode-go',
      escalationModelId: 'kimi-k2.5',
      modelRates: { input: 0.6, output: 3.0 },
      hardCeilingUsd: 2,
      remainingBudgetUsd: 10,
    });
    expect(estimate.estimatedInputTokens).toBeGreaterThan(0);
    expect(estimate.canAfford).toBe(true);
    expect(estimate.exceedsCeiling).toBe(false);
  });
});
