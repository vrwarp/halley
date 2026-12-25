import { describe, expect, it } from 'vitest';
import {
  formatModelRef,
  AI_KEY_REJECTED_TEXT,
  formatRunFailureMessage,
  isAiKeyRejected,
  parseModelRef,
} from './model-ref.js';

describe('parseModelRef', () => {
  it('parses bare model IDs using defaultProvider', () => {
    expect(parseModelRef('claude-haiku-5-5', 'anthropic')).toEqual({
      provider: 'anthropic',
      modelId: 'claude-haiku-5-5',
    });
    expect(parseModelRef('deepseek-v4.1-flash', 'opencode-go')).toEqual({
      provider: 'opencode-go',
      modelId: 'deepseek-v4.1-flash',
    });
  });

  it('parses explicit provider/modelId prefixes', () => {
    expect(parseModelRef('anthropic/claude-opus-5-5', 'opencode-go')).toEqual({
      provider: 'anthropic',
      modelId: 'claude-opus-5-5',
    });
    expect(parseModelRef('opencode-go/gpt-6-luna', 'anthropic')).toEqual({
      provider: 'opencode-go',
      modelId: 'gpt-6-luna',
    });
  });

  it('rejects empty/whitespace strings, unknown prefixes, nested slashes, and anthropic aliases on opencode-go', () => {
    expect(() => parseModelRef('', 'anthropic')).toThrow(/empty/i);
    expect(() => parseModelRef('   ', 'anthropic')).toThrow(/empty/i);
    expect(() => parseModelRef('openai/gpt-6-luna', 'anthropic')).toThrow(/Unsupported model provider/i);
    expect(() => parseModelRef('opencode/claude-sonnet-5-5', 'opencode-go')).toThrow(/Unsupported model provider/i);
    expect(() => parseModelRef('opencode-go/', 'opencode-go')).toThrow(/Invalid model ID/i);
    expect(() => parseModelRef('opencode-go/a/b', 'opencode-go')).toThrow(/Invalid model ID/i);
    expect(() => parseModelRef('opencode-go/haiku-latest', 'anthropic')).toThrow(/Anthropic family alias/i);
    expect(() => parseModelRef('opus-latest', 'opencode-go')).toThrow(/Anthropic family alias/i);
  });
});

describe('formatModelRef', () => {
  it('omits provider prefix when matching defaultProvider and keeps it when crossing providers', () => {
    expect(formatModelRef({ provider: 'anthropic', modelId: 'opus-latest' }, 'anthropic')).toBe('opus-latest');
    expect(formatModelRef({ provider: 'anthropic', modelId: 'claude-opus-5-5' }, 'opencode-go')).toBe(
      'anthropic/claude-opus-5-5',
    );
    expect(formatModelRef({ provider: 'opencode-go', modelId: 'gpt-6-luna' })).toBe('opencode-go/gpt-6-luna');
  });
});

describe('formatRunFailureMessage', () => {
  it('normalizes quota, ceiling, daily budget, and wrapped SDK JSON messages', () => {
    expect(formatRunFailureMessage('429: {"type":"error","error":{"type":"run_ceiling_reached","message":"[run_ceiling_reached] Stopped"}}')).toContain(
      'cost estimate ceiling',
    );
    expect(
      formatRunFailureMessage(
        '429 {"type":"error","error":{"type":"rate_limit_error","code":"opencode_go_quota_exceeded","message":"OpenCode Go quota exceeded"}}',
      ),
    ).toContain('OpenCode Go quota exceeded');
    expect(
      formatRunFailureMessage(
        '429 {"type":"error","error":{"type":"rate_limit_error","message":"Daily AI budget ($10.00) reached. Ask an admin to grant extra allowance to keep sending requests."}}',
      ),
    ).toBe('Daily AI budget ($10.00) reached. Ask an admin to grant extra allowance to keep sending requests.');
    expect(formatRunFailureMessage('500 {"error":{"message":"Upstream overloaded"}}')).toBe('Upstream overloaded');
  });

  it('says plainly that the AI service refused the key, and says it the same the second time', () => {
    const raw = '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}';
    expect(formatRunFailureMessage(raw)).toBe(AI_KEY_REJECTED_TEXT);
    expect(formatRunFailureMessage('invalid x-api-key')).toBe(AI_KEY_REJECTED_TEXT);
    expect(formatRunFailureMessage(AI_KEY_REJECTED_TEXT)).toBe(AI_KEY_REJECTED_TEXT);
    expect(formatRunFailureMessage('401 {"error":{"message":"Invalid workspace token"}}')).toBe('Invalid workspace token');
    expect(isAiKeyRejected('500 took 401 ms')).toBe(false);
    // some services answer 401 for an empty account too: their own words say what to do
    expect(formatRunFailureMessage('401 {"type":"error","error":{"type":"CreditsError","message":"Insufficient balance"}}')).toBe('Insufficient balance');
  });
});
