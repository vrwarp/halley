import { useState } from 'react';
import type { AppSide } from '../lib/app-route.js';
import { improvementsApi, plainError } from './api.js';
import { ConfirmDialog } from './Dialog.js';

interface Props {
  to: AppSide;
  onCancel: () => void;
  /** The choice was saved; the caller loads that version's screens. */
  onSwitched: (side: AppSide) => void;
}

/** Explains what switching versions means before doing it (`POST /api/improvements/side`). */
export function SwitchSideDialog({ to, onCancel, onSwitched }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await improvementsApi.setSide(to);
      onSwitched(res.side);
    } catch (err) {
      setError(plainError(err, 'That did not work. You are still on the same version; please try again.'));
      setBusy(false);
    }
  };

  return to === 'improved' ? (
    <ConfirmDialog
      title="Try the improved version?"
      confirmLabel="Try the improved version"
      cancelLabel="Not now"
      busy={busy}
      error={error}
      onConfirm={() => void confirm()}
      onCancel={onCancel}
    >
      <p>The improved version of Halley has every change people here have asked for. It is a trial and may still change.</p>
      <ul className="list-disc space-y-1 pl-5 text-[13px]">
        <li>New drafts you start will open on the improved version.</li>
        <li>Drafts you already have stay where they are, unless you move them yourself.</li>
        <li>The screen will reload. You can go back to the normal version at any time from this menu.</li>
      </ul>
    </ConfirmDialog>
  ) : (
    <ConfirmDialog
      title="Go back to the normal version?"
      confirmLabel="Go back to the normal version"
      cancelLabel="Stay here"
      busy={busy}
      error={error}
      onConfirm={() => void confirm()}
      onCancel={onCancel}
    >
      <p>New drafts you start will open on the normal version of Halley again.</p>
      <ul className="list-disc space-y-1 pl-5 text-[13px]">
        <li>Drafts you already have on the improved version stay there, unless you move them yourself.</li>
        <li>The screen will reload. You can come back to the improved version at any time.</li>
      </ul>
    </ConfirmDialog>
  );
}
