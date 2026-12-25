import { z } from 'zod';

export const LLM_PROVIDERS = ['anthropic', 'opencode-go'] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

export const THINKING_LEVELS = ['off', 'low', 'medium', 'high'] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const DEFAULT_MODEL_PROVIDER: LlmProvider = 'anthropic';
export const DEFAULT_MODEL_ID = 'claude-haiku-5-5';
export const DEFAULT_ESCALATION_MODEL_ID = 'claude-opus-5-5';

export const LlmProviderSchema = z.enum(LLM_PROVIDERS);
export const ThinkingLevelSchema = z.enum(THINKING_LEVELS);

export interface ModelRef {
  provider: LlmProvider;
  modelId: string;
}

export const RuntimeModelConfigSchema = z.object({
  configVersion: z.number().int().nonnegative(),
  modelProvider: LlmProviderSchema,
  modelId: z.string().trim().min(1),
  thinkingLevel: ThinkingLevelSchema,
  conflictModelId: z.string().trim().min(1),
  /** Thinking for first-pass conflict resolution. Left out (an older peer): the chat level. */
  conflictThinkingLevel: ThinkingLevelSchema.optional(),
  escalationModelId: z.string().trim().min(1),
  escalationThinkingLevel: ThinkingLevelSchema,
});

export type RuntimeModelConfigDto = z.infer<typeof RuntimeModelConfigSchema>;

export const UpdateRuntimeModelConfigRequestSchema = z.object({
  modelProvider: LlmProviderSchema,
  modelId: z.string().trim().min(1),
  thinkingLevel: ThinkingLevelSchema,
  conflictModelId: z.string().trim().min(1),
  /** Left out: conflict resolution thinks at the chat level. */
  conflictThinkingLevel: ThinkingLevelSchema.optional(),
  escalationModelId: z.string().trim().min(1),
  escalationThinkingLevel: ThinkingLevelSchema,
});

export type UpdateRuntimeModelConfigRequestDto = z.infer<typeof UpdateRuntimeModelConfigRequestSchema>;

export interface CatalogModelCostTierDto {
  inputTokensAbove: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface CatalogModelDto {
  provider: LlmProvider;
  id: string;
  name: string;
  api: 'anthropic-messages' | 'openai-completions' | 'openai-responses' | 'google-generative-ai';
  baseUrl: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  input: Array<'text' | 'image'>;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    tiers?: CatalogModelCostTierDto[];
  };
  compat?: Record<string, unknown>;
  thinkingLevelMap?: Record<string, string | null>;
  inputLimits?: {
    images?: {
      resize?: {
        maxWidth?: number;
        maxHeight?: number;
        maxBytes?: number;
        jpegQuality?: number;
      };
    };
  };
}

export interface AdminModelsResponseDto {
  active: RuntimeModelConfigDto;
  envDefaults: Omit<RuntimeModelConfigDto, 'configVersion'>;
  isOverridden: boolean;
  providers: {
    anthropic: {
      configured: boolean;
      models: CatalogModelDto[];
    };
    'opencode-go': {
      configured: boolean;
      models: CatalogModelDto[];
      catalogSource: 'live' | 'static-fallback';
      fetchedAt: number | null;
      lastError?: string;
    };
  };
}

const ANTHROPIC_FAMILY_ALIASES = new Set(['haiku-latest', 'sonnet-latest', 'opus-latest']);

export function isLlmProvider(val: string): val is LlmProvider {
  return (LLM_PROVIDERS as readonly string[]).includes(val);
}

export function isThinkingLevel(val: string): val is ThinkingLevel {
  return (THINKING_LEVELS as readonly string[]).includes(val);
}

/**
 * Parses a model specification (`"claude-haiku-5-5"` or `"opencode-go/deepseek-v4.1-flash"`)
 * against `defaultProvider`.
 *
 * - Rejects empty/whitespace-only inputs.
 * - Rejects unknown `provider/` prefixes (e.g. `openai/gpt-6-luna`, `opencode/claude-sonnet-5-5`).
 * - Rejects Anthropic family aliases (`haiku-latest`, `sonnet-latest`, `opus-latest`) when
 *   resolved under `opencode-go`.
 */
export function parseModelRef(raw: string, defaultProvider: LlmProvider = DEFAULT_MODEL_PROVIDER): ModelRef {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Model ID cannot be empty.');
  }

  let provider: LlmProvider = defaultProvider;
  let modelId = trimmed;

  const slashIdx = trimmed.indexOf('/');
  if (slashIdx !== -1) {
    const prefix = trimmed.slice(0, slashIdx).trim();
    const rest = trimmed.slice(slashIdx + 1).trim();
    if (!isLlmProvider(prefix)) {
      throw new Error(
        `Unsupported model provider "${prefix}" in "${trimmed}". Expected one of: ${LLM_PROVIDERS.join(', ')}.`,
      );
    }
    if (!rest || rest.includes('/')) {
      throw new Error(`Invalid model ID "${trimmed}": expected "<provider>/<model-id>".`);
    }
    provider = prefix;
    modelId = rest;
  }

  if (provider === 'opencode-go' && ANTHROPIC_FAMILY_ALIASES.has(modelId.toLowerCase())) {
    throw new Error(
      `Anthropic family alias "${modelId}" cannot be used with provider "opencode-go". Use an exact OpenCode Go model ID.`,
    );
  }

  return { provider, modelId };
}

/**
 * Formats a `ModelRef` as a display/config string. Omits the `provider/` prefix when
 * `ref.provider === defaultProvider` to keep single-provider labels concise and backwards-compatible.
 */
export function formatModelRef(ref: ModelRef, defaultProvider?: LlmProvider): string {
  if (defaultProvider && ref.provider === defaultProvider) {
    return ref.modelId;
  }
  return `${ref.provider}/${ref.modelId}`;
}

export const RUN_CEILING_REACHED_MARKER = '[run_ceiling_reached]';
export const OPENCODE_GO_QUOTA_EXCEEDED_TEXT = 'OpenCode Go quota exceeded';

export const AI_KEY_REJECTED_TEXT =
  "The AI service didn't accept Halley's key, so the assistant can't answer. Trying again won't help until an admin puts in a working key.";

/** Whether a failed model call failed because the provider refused Halley's API key. */
export function isAiKeyRejected(raw: string | null | undefined): boolean {
  const text = raw ?? '';
  // A 401 can be about something else: the workspace's own token, no credit left, a model that is off
  if (/workspace token|credit|balance|billing|limit|quota|not supported|model ?error/i.test(text)) return false;
  return /^\s*(?:\w+:\s*)?401\b|authentication_error|invalid (?:x-api-key|api key)|api key is (?:invalid|expired|disabled)/i.test(text);
}

/**
 * Unwraps raw SDK JSON error payloads (e.g. `429: {"type":"error","error":{"message":"..."}}`)
 * and normalizes Halley/OpenCode quota and ceiling errors into clean human-readable prose.
 */
export function formatRunFailureMessage(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return 'The AI model request failed. Please try again.';

  if (isAiKeyRejected(trimmed)) return AI_KEY_REJECTED_TEXT;

  const lower = trimmed.toLowerCase();
  if (lower.includes('run_ceiling_reached') || lower.includes(RUN_CEILING_REACHED_MARKER)) {
    return 'Stopped to stay within the cost estimate ceiling.';
  }
  if (
    lower.includes('opencode_go_quota_exceeded') ||
    lower.includes('opencode go quota exceeded') ||
    lower.includes('gousagelimiterror')
  ) {
    return 'OpenCode Go quota exceeded (5-hour, weekly, or monthly plan limit reached). Wait for the window to reset or ask an admin to switch models in Admin → Models.';
  }
  // "Daily AI editing budget" is how servers before this wording put it
  if (lower.includes('daily ai budget') || lower.includes('daily ai editing budget')) {
    // Preserve the dollar figure if present in a clean sentence
    const budgetMatch = trimmed.match(/Daily AI (?:editing )?budget[^"\n}]*/i);
    if (budgetMatch) return budgetMatch[0].trim();
    return 'Daily AI budget reached. Ask an admin to grant extra allowance to keep sending requests.';
  }

  // Try extracting nested JSON `error.message` from SDK wrappers like `429: {"type":"error","error":{"message":"..."}}`
  const jsonStart = trimmed.indexOf('{');
  const jsonEnd = trimmed.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as {
        message?: unknown;
        error?: { message?: unknown };
      };
      const nested =
        typeof parsed.error?.message === 'string'
          ? parsed.error.message.trim()
          : typeof parsed.message === 'string'
            ? parsed.message.trim()
            : '';
      if (nested) {
        // Re-check extracted message for known markers
        const nestedLower = nested.toLowerCase();
        if (nestedLower.includes('run_ceiling_reached')) {
          return 'Stopped to stay within the cost estimate ceiling.';
        }
        if (
          nestedLower.includes('opencode_go_quota_exceeded') ||
          nestedLower.includes('opencode go quota exceeded') ||
          nestedLower.includes('gousagelimiterror')
        ) {
          return 'OpenCode Go quota exceeded (5-hour, weekly, or monthly plan limit reached). Wait for the window to reset or ask an admin to switch models in Admin → Models.';
        }
        return nested;
      }
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
  }

  return trimmed;
}
