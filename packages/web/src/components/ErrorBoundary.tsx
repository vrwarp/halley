import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ErrorCard, type ErrorCardSafety } from '../help/error-card/ErrorCard.js';
import { HELP_OFF, HelpContext, type HelpApi } from '../help/HelpProvider.js';
import { openLiteHelp } from '../help/lite-loader.js';
import { getRecorder } from '../help/instance.js';
import { recordError } from '../help/instrument.js';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  /** The reference code of the frozen case (Halley Help). */
  code: string | null;
  /** Try again pressed and the screen failed again. */
  failedTries: number;
}

/**
 * Top-level boundary: a render-time exception anywhere in the tree shows Halley Help's calm error
 * card (with its reference code) instead of unmounting the whole app to a blank page. Help itself
 * sits above this boundary, so **Get help** works even when the app below has failed.
 */
export class ErrorBoundary extends Component<Props, State> {
  static contextType = HelpContext;
  declare context: HelpApi;
  state: State = { error: null, code: null, failedTries: 0 };
  private tries = 0;

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    // The flight recorder freezes a case, so Help opens already knowing what broke
    const frozen = recordError(error, 'boundary');
    const code = frozen?.code ?? getRecorder().newReferenceCode();
    this.setState({ code, failedTries: this.tries });
    console.error('[halley] Unhandled render error', error, info.componentStack);
  }

  render() {
    const { error, code, failedTries } = this.state;
    if (!error) return this.props.children;
    const safety: ErrorCardSafety = 'server_kept';
    return (
      <ErrorCard
        fullScreen
        code={code}
        safety={safety}
        failedTries={failedTries}
        onTryAgain={() => {
          this.tries += 1;
          this.setState({ error: null });
        }}
        onGetHelp={() =>
          // Help is there: the full sheet. Help isn't (it failed too): its own small bundle
          this.context === HELP_OFF
            ? void openLiteHelp({ mode: 'app_failed', code, situation: 'app_crashed' })
            : this.context.open({ source: 'error_card', code, situation: 'app_crashed', retry: () => window.location.reload() })
        }
        onCarryOn={() => window.location.assign('/')}
        carryOnLabel="Carry on from my drafts"
      />
    );
  }
}

/** "I'll try again by myself in 4 seconds." (never 0 seconds) */
export function retryLine(ms: number): string {
  const n = Math.max(1, Math.round(ms / 1000));
  return `I'll try again by myself in ${n} ${n === 1 ? 'second' : 'seconds'}.`;
}

/**
 * A screen that could not load: Halley Help's error card with Try again (and the countdown to the
 * next automatic try), Get help and Carry on.
 */
export function LoadErrorScreen({
  details = null,
  message,
  retryInMs,
  onRetry,
  onCarryOn,
  carryOnLabel,
  safety = 'server_kept',
}: {
  message: string;
  /** The technical words, folded under "More" on the card (fix round 1). */
  details?: string | null;
  retryInMs: number | null;
  onRetry: () => void;
  onCarryOn?: () => void;
  carryOnLabel?: string;
  safety?: ErrorCardSafety;
}) {
  return (
    <HelpContext.Consumer>
      {(help) => {
        const recorder = getRecorder();
        const frozen = recorder.latestFrozenCase(5 * 60_000);
        const code = frozen?.code ?? null;
        return (
          <ErrorCard
            fullScreen
            testId="load-error"
            code={code}
            safety={safety}
            what={message}
            details={details}
            onTryAgain={onRetry}
            onGetHelp={() => help.open({ source: 'error_card', code, frozen, retry: onRetry })}
            onCarryOn={onCarryOn ?? null}
            carryOnLabel={carryOnLabel}
            footer={
              retryInMs !== null ? (
                <p className="mt-2 text-xs text-[#4B6B5C]">{retryLine(retryInMs)}</p>
              ) : null
            }
          />
        );
      }}
    </HelpContext.Consumer>
  );
}
