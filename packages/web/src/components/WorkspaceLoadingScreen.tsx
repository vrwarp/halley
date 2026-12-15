import type { BootProgressDto, BootStage, EditorSessionDto } from '@halley/shared';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  PauseCircle,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useHelp } from '../help/HelpProvider.js';
import { getRecorder } from '../help/instance.js';

interface Props {
  session: EditorSessionDto;
  bootProgress: BootProgressDto | null;
  onRetry: () => void;
  onBack: () => void;
}

interface StepDef {
  id: string;
  label: string;
  stages: BootStage[];
}

const COLD_STEPS: StepDef[] = [
  {
    id: 'load',
    label: 'Loading your draft',
    stages: [
      'queued',
      'syncing_repo',
      'checking_image',
      'pulling_image',
      'creating_container',
      'starting_container',
      'cloning_repo',
      'installing_deps',
    ],
  },
  {
    id: 'preview',
    label: 'Starting your preview',
    stages: ['starting_preview', 'starting_ai'],
  },
];

const WARM_STEPS: StepDef[] = [
  {
    id: 'load',
    label: 'Loading your draft',
    stages: ['queued'],
  },
  {
    id: 'preview',
    label: 'Starting your preview',
    stages: ['claiming_warm', 'syncing_repo'],
  },
];

function getStepIndex(steps: StepDef[], stage: BootStage | undefined): number {
  if (!stage) return 0;
  if (stage === 'ready') return steps.length;
  const idx = steps.findIndex((s) => s.stages.includes(stage));
  return idx === -1 ? 0 : idx;
}

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

export function WorkspaceLoadingScreen({ session, bootProgress, onRetry, onBack }: Props) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const help = useHelp();

  const isError = session.status === 'error' || bootProgress?.stage === 'error';
  const isWarmFastPath =
    Boolean(bootProgress?.warmHit) &&
    (bootProgress?.stage === 'claiming_warm' || bootProgress?.stage === 'syncing_repo');

  useEffect(() => {
    if (isError) return;
    const originMs = bootProgress?.startedAt
      ? new Date(bootProgress.startedAt).getTime()
      : Date.now();
    const update = () => {
      const diff = Math.max(0, Math.floor((Date.now() - originMs) / 1000));
      setElapsedSec(diff);
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [bootProgress?.startedAt, isError]);

  const steps = isWarmFastPath ? WARM_STEPS : COLD_STEPS;
  const currentStepIdx = isWarmFastPath ? 1 : getStepIndex(steps, bootProgress?.stage);
  const clampedStepIdx = Math.min(steps.length - 1, Math.max(0, currentStepIdx));
  const currentStepLabel = steps[clampedStepIdx]?.label ?? 'Opening your draft';

  const isCrashLoop = Boolean(bootProgress?.crashLoop);
  const isOom = Boolean(bootProgress?.oom);

  const heading = isError
    ? 'Preview paused'
    : session.status === 'sleeping'
      ? 'Waking up your draft…'
      : 'Opening your draft…';

  const mobileHeading = isError
    ? 'Preview paused'
    : session.status === 'sleeping'
      ? 'Waking draft…'
      : 'Opening draft…';

  const technicalSummary = isOom
    ? 'Memory limit reached; auto-restart paused.'
    : isCrashLoop
      ? 'Auto-restart paused after repeated restarts.'
      : null;

  const errorDetail = [technicalSummary, bootProgress?.detail || session.publishError]
    .filter(Boolean)
    .join('\n');

  const pct = Math.min(95, Math.round(((clampedStepIdx + 0.4) / steps.length) * 100));

  return (
    <div className="flex flex-1 items-center justify-center bg-[#FAF9F7] px-4 py-6 sm:px-6 sm:py-12">
      <div className="w-full max-w-md rounded-2xl border border-[#E7E5E4] bg-white p-5 shadow-xs sm:p-8">
        <div className="flex flex-col items-center text-center">
          {isError ? (
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-amber-200 bg-amber-50 text-amber-700 sm:h-12 sm:w-12">
              <PauseCircle className="h-5 w-5 sm:h-6 sm:w-6" />
            </div>
          ) : (
            <div className="relative flex h-11 w-11 items-center justify-center sm:h-12 sm:w-12">
              <div className="absolute inset-0 rounded-full border-2 border-stone-200" />
              <div className="absolute inset-0 animate-spin rounded-full border-2 border-transparent border-t-amber-600" />
              <Sparkles className="h-4 w-4 text-amber-700" />
            </div>
          )}

          <h1 className="mt-4 font-serif text-xl text-stone-900 sm:mt-5 sm:text-2xl">
            <span className="sm:hidden">{mobileHeading}</span>
            <span className="hidden sm:inline">{heading}</span>
          </h1>
          <p className="mt-1.5 text-sm text-stone-600">
            {isError
              ? 'Your draft is saved and your live website is unaffected.'
              : 'Usually takes a few seconds.'}
          </p>

          {!isError && (
            <div className="mt-1.5 inline-flex items-center gap-2 text-xs text-stone-400 sm:mt-2">
              <span className="font-medium text-stone-600 sm:hidden">
                Step {clampedStepIdx + 1}/{steps.length} · {currentStepLabel}
              </span>
              <span className="font-mono">{formatElapsed(elapsedSec)}</span>
            </div>
          )}
        </div>

        {isError ? (
          <div className="mt-5 space-y-4 sm:mt-6">
            <div className="flex items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={onBack}
                className="min-h-[40px] rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50"
              >
                Back to drafts
              </button>
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reload preview
              </button>
            </div>

            {/* Halley Help: every error is a doorway */}
            <div className="text-center">
              <button
                type="button"
                data-help-id="draft-start.get-help"
                onClick={() => {
                  const frozen = getRecorder().latestFrozenCase(5 * 60_000);
                  help.open({ source: 'error_card', code: frozen?.code ?? null, frozen, situation: 'draft_wont_open', retry: onRetry, workSaved: true });
                }}
                className="min-h-[40px] rounded-xl border border-[#CFE0D5] bg-[#F3F8F5] px-4 py-2 text-xs font-semibold text-[#2F5D4A] hover:bg-[#E3EEE7]"
              >
                Get help
              </button>
            </div>
            {errorDetail && (
              <div className="border-t border-stone-100 pt-3 text-center">
                <button
                  type="button"
                  onClick={() => setShowTechDetails((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-stone-500 hover:text-stone-700"
                >
                  {showTechDetails ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  Technical details
                </button>
                {showTechDetails && (
                  <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-xl border border-stone-200 bg-stone-50 p-3 text-left font-mono text-[11px] text-stone-700">
                    {errorDetail}
                  </pre>
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-stone-100 sm:hidden">
              <div
                className="h-full rounded-full bg-amber-600 transition-all duration-500"
                style={{ width: `${pct}%` }}
              />
            </div>

            <ol className="mt-5 space-y-2.5 border-t border-stone-100 pt-4 sm:mt-6 sm:space-y-3 sm:pt-5">
              {steps.map((step, idx) => {
                const isDone = idx < currentStepIdx;
                const isActive = idx === currentStepIdx;
                return (
                  <li key={step.id} className="flex items-center gap-3 text-left">
                    <div className="shrink-0">
                      {isDone ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      ) : isActive ? (
                        <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
                      ) : (
                        <div className="m-0.5 h-3 w-3 rounded-full border border-stone-300 bg-stone-50" />
                      )}
                    </div>
                    <p
                      className={`text-xs ${
                        isActive
                          ? 'font-semibold text-stone-900'
                          : isDone
                            ? 'text-stone-500'
                            : 'text-stone-400'
                      }`}
                    >
                      {step.label}
                    </p>
                  </li>
                );
              })}
            </ol>

            <p className="mt-6 hidden text-center text-[11px] text-stone-400 sm:block">
              Your changes won&apos;t affect the live website until you publish.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
