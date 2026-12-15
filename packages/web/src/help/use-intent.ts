import { useEffect } from 'react';
import { getRecorder } from './instance.js';

/** Records Halley's name for what the person set out to do when a dialog or screen opens. */
export function useIntentOnMount(action: string): void {
  useEffect(() => {
    getRecorder().recordIntent(action);
  }, [action]);
}
