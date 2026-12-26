import { formatModelRef, type AdminModelsResponseDto, type CatalogModelDto, type ThinkingLevel } from '@halley/shared';

/** How much a model thinks before it answers: the choices of every thinking picker in Admin. */
export const THINKING_OPTIONS: Array<{ value: ThinkingLevel; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

/**
 * The AI models an admin can pick from, by provider (as `GET /api/admin/models` sends them). One
 * list for every model picker in Admin: the editing models, and Help's own model with Help's settings.
 */
export type ModelCatalog = AdminModelsResponseDto['providers'];

function formatModelOptionLabel(m: CatalogModelDto): string {
  const ctxK = Math.round(m.contextWindow / 1000);
  const price =
    m.cost.input > 0 || m.cost.output > 0
      ? `$${m.cost.input}/$${m.cost.output} per MTok${m.provider === 'opencode-go' ? ' (estimated cap)' : ''}`
      : 'included';
  return `${m.name} (${ctxK}k · ${price})`;
}

/** Every model in the catalogue as `provider/modelId`: the values the options below carry. */
export function catalogModelRefs(catalog: ModelCatalog | null | undefined): Set<string> {
  return new Set([
    ...(catalog?.anthropic.models ?? []).map((m) => formatModelRef({ provider: 'anthropic', modelId: m.id })),
    ...(catalog?.['opencode-go'].models ?? []).map((m) => formatModelRef({ provider: 'opencode-go', modelId: m.id })),
  ]);
}

/** The options of a model picker, grouped by provider. A provider without an API key is listed but cannot be picked. */
export function ModelOptionGroups({ catalog }: { catalog: ModelCatalog | null | undefined }) {
  const anthropicConfigured = catalog?.anthropic.configured ?? false;
  const goConfigured = catalog?.['opencode-go'].configured ?? false;
  return (
    <>
      <optgroup label={`Anthropic${anthropicConfigured ? '' : ' (API key not configured)'}`}>
        {(catalog?.anthropic.models ?? []).map((m) => {
          const refStr = formatModelRef({ provider: 'anthropic', modelId: m.id });
          return (
            <option key={refStr} value={refStr} disabled={!anthropicConfigured}>
              {formatModelOptionLabel(m)}
            </option>
          );
        })}
      </optgroup>
      <optgroup label={`OpenCode Go${goConfigured ? '' : ' (API key not configured)'}`}>
        {(catalog?.['opencode-go'].models ?? []).map((m) => {
          const refStr = formatModelRef({ provider: 'opencode-go', modelId: m.id });
          return (
            <option key={refStr} value={refStr} disabled={!goConfigured}>
              {formatModelOptionLabel(m)}
            </option>
          );
        })}
      </optgroup>
    </>
  );
}
