import {
  formatModelRef,
  parseModelRef,
  type AdminModelsResponseDto,
  type CatalogModelDto,
  type LlmProvider,
  type ThinkingLevel,
} from '@halley/shared';
import { AlertTriangle, Check, Cpu, Loader2, RefreshCw, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { helpApi } from '../help/api.js';
import type { HelpSettings } from '@halley/shared';

const THINKING_OPTIONS: Array<{ value: ThinkingLevel; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

function formatModelOptionLabel(m: CatalogModelDto): string {
  const ctxK = Math.round(m.contextWindow / 1000);
  const price =
    m.cost.input > 0 || m.cost.output > 0
      ? `$${m.cost.input}/$${m.cost.output} per MTok${m.provider === 'opencode-go' ? ' (notional cap)' : ''}`
      : 'included';
  return `${m.name} (${ctxK}k · ${price})`;
}

export function AdminModelsPanel() {
  const [data, setData] = useState<AdminModelsResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Form state — stored as canonical `provider/modelId` strings for easy dropdown binding
  const [chatRef, setChatRef] = useState('');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>('medium');
  const [conflictRef, setConflictRef] = useState('');
  const [escalationRef, setEscalationRef] = useState('');
  const [escalationThinking, setEscalationThinking] = useState<ThinkingLevel>('medium');
  // Halley Help's own model (kept with Help's settings; empty = follow the install)
  const [help, setHelp] = useState<HelpSettings | null>(null);
  const [helpRef, setHelpRef] = useState('');

  const syncForm = (res: AdminModelsResponseDto) => {
    setData(res);
    const cfg = res.active;
    setChatRef(formatModelRef({ provider: cfg.modelProvider, modelId: cfg.modelId }));
    setThinkingLevel(cfg.thinkingLevel);
    setConflictRef(formatModelRef(parseModelRef(cfg.conflictModelId, cfg.modelProvider)));
    setEscalationRef(formatModelRef(parseModelRef(cfg.escalationModelId, cfg.modelProvider)));
    setEscalationThinking(cfg.escalationThinkingLevel);
  };

  const load = async (refresh = false) => {
    if (refresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await api.adminGetModels(refresh);
      syncForm(res);
      if (refresh) setNotice('Refreshed OpenCode Go model catalog.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load AI model settings');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void load(false);
    helpApi
      .settings()
      .then((h) => {
        setHelp(h);
        setHelpRef(h.model ?? '');
      })
      .catch((err) => console.warn("[halley] admin: Help's settings could not be read", err));
  }, []);

  const handleSave = async () => {
    if (!chatRef || !conflictRef || !escalationRef) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const parsedChat = parseModelRef(chatRef, data?.active.modelProvider ?? 'anthropic');
      const res = await api.adminUpdateModels({
        modelProvider: parsedChat.provider,
        modelId: parsedChat.modelId,
        conflictModelId: conflictRef,
        escalationModelId: escalationRef,
        thinkingLevel,
        escalationThinkingLevel: escalationThinking,
      });
      syncForm(res);
      if (help && (help.model ?? '') !== helpRef) {
        const saved = await helpApi.saveSettings({ helpDailyCapUsd: help.helpDailyCapUsd, developerName: help.developerName, model: helpRef || null });
        setHelp(saved);
      }
      setNotice('Saved model settings and pushed live to running sessions.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save model settings');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.adminResetModels();
      syncForm(res);
      setNotice('Reset to .env defaults and pushed live to running sessions.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset model settings');
    } finally {
      setResetting(false);
    }
  };

  const renderModelSelect = (
    id: string,
    value: string,
    onChange: (next: string) => void,
  ) => {
    const anthropicModels = data?.providers.anthropic.models ?? [];
    const goModels = data?.providers['opencode-go'].models ?? [];
    const allKeys = new Set([
      ...anthropicModels.map((m) => formatModelRef({ provider: 'anthropic', modelId: m.id })),
      ...goModels.map((m) => formatModelRef({ provider: 'opencode-go', modelId: m.id })),
    ]);
    const hasCurrent = value && allKeys.has(value);
    const anthropicConfigured = data?.providers.anthropic.configured ?? false;
    const goConfigured = data?.providers['opencode-go'].configured ?? false;

    return (
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-800 outline-none focus:border-amber-600"
      >
        {!hasCurrent && value && (
          <option value={value}>{value} (current)</option>
        )}
        <optgroup label={`Anthropic${anthropicConfigured ? '' : ' (API key not configured)'}`}>
          {anthropicModels.map((m) => {
            const refStr = formatModelRef({ provider: 'anthropic', modelId: m.id });
            return (
              <option key={refStr} value={refStr} disabled={!anthropicConfigured}>
                {formatModelOptionLabel(m)}
              </option>
            );
          })}
        </optgroup>
        <optgroup label={`OpenCode Go${goConfigured ? '' : ' (API key not configured)'}`}>
          {goModels.map((m) => {
            const refStr = formatModelRef({ provider: 'opencode-go', modelId: m.id });
            return (
              <option key={refStr} value={refStr} disabled={!goConfigured}>
                {formatModelOptionLabel(m)}
              </option>
            );
          })}
        </optgroup>
      </select>
    );
  };

  const renderModelOptions = () => {
    const anthropicConfigured = data?.providers.anthropic.configured ?? false;
    const goConfigured = data?.providers['opencode-go'].configured ?? false;
    return (
      <>
        <optgroup label={`Anthropic${anthropicConfigured ? '' : ' (API key not configured)'}`}>
          {(data?.providers.anthropic.models ?? []).map((m) => {
            const refStr = formatModelRef({ provider: 'anthropic', modelId: m.id });
            return (
              <option key={refStr} value={refStr} disabled={!anthropicConfigured}>
                {formatModelOptionLabel(m)}
              </option>
            );
          })}
        </optgroup>
        <optgroup label={`OpenCode Go${goConfigured ? '' : ' (API key not configured)'}`}>
          {(data?.providers['opencode-go'].models ?? []).map((m) => {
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
  };

  const renderProviderBadge = (provider: LlmProvider, label: string) => {
    const configured = data?.providers[provider].configured ?? false;
    return (
      <span
        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
          configured
            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
            : 'bg-stone-100 text-stone-500 border border-stone-200'
        }`}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${configured ? 'bg-emerald-500' : 'bg-stone-400'}`}
        />
        {label}: {configured ? 'Ready' : 'Not configured'}
      </span>
    );
  };

  return (
    <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-amber-700" />
            <h2 className="text-base font-semibold text-stone-900">AI Models &amp; Providers</h2>
          </div>
          <p className="mt-1 text-xs text-stone-600">
            Choose vision-verified models from Anthropic or OpenCode Go for chat, conflict resolution, and advanced escalation. Changes apply immediately to active sessions.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data && renderProviderBadge('anthropic', 'Anthropic')}
          {data && renderProviderBadge('opencode-go', 'OpenCode Go')}
          {data && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${
                data.isOverridden
                  ? 'bg-amber-50 text-amber-900 border-amber-200'
                  : 'bg-stone-50 text-stone-600 border-stone-200'
              }`}
            >
              {data.isOverridden ? 'Admin override active' : 'Using .env defaults'}
            </span>
          )}
        </div>
      </div>

      {data?.providers['opencode-go'].catalogSource === 'static-fallback' &&
        data.providers['opencode-go'].configured && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <div>
              <strong>Using fallback OpenCode Go model list.</strong> Live discovery from{' '}
              <code className="font-mono text-[11px]">/v1/models</code> did not respond. Click{' '}
              <em>Refresh Go Models</em> to retry.
            </div>
          </div>
        )}

      {error && (
        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
          {error}
        </div>
      )}

      {notice && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
          <Check className="h-3.5 w-3.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {loading ? (
        <div className="mt-5 flex items-center gap-2 text-xs text-stone-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading model catalog…
        </div>
      ) : (
        <div className="mt-5 space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            <div className="md:col-span-2">
              <label htmlFor="admin-chat-model" className="block text-xs font-medium text-stone-700 mb-1">
                Chat &amp; Editing Model
              </label>
              {renderModelSelect('admin-chat-model', chatRef, setChatRef)}
            </div>
            <div>
              <label htmlFor="admin-chat-thinking" className="block text-xs font-medium text-stone-700 mb-1">
                Chat Thinking
              </label>
              <select
                id="admin-chat-thinking"
                value={thinkingLevel}
                onChange={(e) => setThinkingLevel(e.target.value as ThinkingLevel)}
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-800 outline-none focus:border-amber-600"
              >
                {THINKING_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="admin-conflict-model" className="block text-xs font-medium text-stone-700 mb-1">
              Conflict Resolution Model
            </label>
            {renderModelSelect('admin-conflict-model', conflictRef, setConflictRef)}
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div className="md:col-span-2">
              <label htmlFor="admin-escalation-model" className="block text-xs font-medium text-stone-700 mb-1">
                Escalation / Advanced Model
              </label>
              {renderModelSelect('admin-escalation-model', escalationRef, setEscalationRef)}
            </div>
            <div>
              <label htmlFor="admin-escalation-thinking" className="block text-xs font-medium text-stone-700 mb-1">
                Escalation Thinking
              </label>
              <select
                id="admin-escalation-thinking"
                value={escalationThinking}
                onChange={(e) => setEscalationThinking(e.target.value as ThinkingLevel)}
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-800 outline-none focus:border-amber-600"
              >
                {THINKING_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {help && (
            <div data-testid="admin-help-model">
              <label htmlFor="admin-help-model" className="block text-xs font-medium text-stone-700 mb-1">
                Halley Help Model
              </label>
              <select
                id="admin-help-model"
                value={helpRef}
                onChange={(e) => setHelpRef(e.target.value)}
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-800 outline-none focus:border-amber-600"
              >
                <option value="">Follow the install (now: {help.modelInUse === 'none' ? 'no AI, simple mode' : help.modelInUse})</option>
                {renderModelOptions()}
              </select>
              <p className="mt-1 text-[11px] text-stone-500">Help's agent uses its own daily allowance (set in Halley Help), never the editing allowance.</p>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-stone-100">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || resetting}
                className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save &amp; Apply Live
              </button>
              <button
                type="button"
                onClick={() => void load(true)}
                disabled={refreshing || saving || resetting}
                className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                Refresh Go Models
              </button>
            </div>

            {data?.isOverridden && (
              <button
                type="button"
                onClick={() => void handleReset()}
                disabled={resetting || saving}
                className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-medium text-stone-600 hover:bg-stone-50 hover:text-stone-900 disabled:opacity-50"
              >
                {resetting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                Reset to .env defaults
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
