import type { EditorSessionDto, TranscriptEntryDto } from '@halley/shared';
import { ArrowLeft, Copy, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { errorMessage } from '../lib/retry.js';
import { ChatMessageContent, parseUserMessageDisplay } from './ChatMessageContent.js';

interface Props {
  session: EditorSessionDto;
  retentionDays: number;
  onBack: () => void;
  onOpenSession: (id: string) => void;
}

type ChatState =
  | { kind: 'loading' }
  | { kind: 'ready'; entries: TranscriptEntryDto[] }
  | { kind: 'error'; message: string };

/** What people said to each other: no tool steps, no in-between remarks. */
function readableEntries(entries: TranscriptEntryDto[]): TranscriptEntryDto[] {
  return entries.filter((e) => (e.role === 'user' || e.role === 'assistant') && !e.isIntermediate && e.text.trim());
}

/**
 * An unpublished draft whose files were deleted after the retention time. There is no page to show
 * or edit, so this says what is gone, shows the saved chat, and offers a new draft from the live site.
 */
export function ExpiredDraftView({ session, retentionDays, onBack, onOpenSession }: Props) {
  const [chat, setChat] = useState<ChatState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [continuing, setContinuing] = useState(false);
  const [continueError, setContinueError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setChat({ kind: 'loading' });
    api
      .getTranscript(session.id)
      .then((t) => {
        if (cancelled) return;
        setChat({ kind: 'ready', entries: readableEntries([...(t.priorThread?.entries ?? []), ...t.entries]) });
      })
      .catch((err) => {
        if (!cancelled) setChat({ kind: 'error', message: errorMessage(err, "The chat didn't load.") });
      });
    return () => {
      cancelled = true;
    };
  }, [session.id, attempt]);

  const continueEditing = async () => {
    setContinuing(true);
    setContinueError(null);
    try {
      const { session: next } = await api.duplicateSession(session.id);
      onOpenSession(next.id);
    } catch (err) {
      setContinueError(errorMessage(err, "The new draft didn't start. Please try again."));
      setContinuing(false);
    }
  };

  return (
    <div className="min-h-dvh bg-[#FAF9F7]">
      <header className="flex items-center gap-3 border-b border-stone-200 bg-white px-4 py-3">
        <button
          type="button"
          onClick={onBack}
          title="Back to drafts"
          aria-label="Back to drafts"
          className="rounded-lg p-2 text-stone-600 hover:bg-stone-100"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <h1 className="min-w-0 truncate text-sm font-semibold text-stone-900">{session.title}</h1>
        <span className="shrink-0 rounded-full border border-stone-200 bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-600">
          Expired
        </span>
      </header>
      <main className="mx-auto max-w-2xl space-y-5 px-4 py-6">
        <section className="space-y-3 rounded-xl border border-stone-200 bg-white p-4 text-sm text-stone-700">
          <h2 className="font-semibold text-stone-900">This draft has expired</h2>
          <p>
            Nobody used it for {retentionDays} {retentionDays === 1 ? 'day' : 'days'}, so its unpublished changes were
            deleted. Your live site isn&apos;t affected.
          </p>
          <p>You can start a new draft from the live site. It won&apos;t include the deleted changes.</p>
          <button
            type="button"
            disabled={continuing}
            onClick={() => void continueEditing()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-60"
          >
            {continuing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Copy className="h-3.5 w-3.5" />}
            Continue editing
          </button>
          {continueError && (
            <p role="alert" className="text-red-700">
              {continueError}
            </p>
          )}
        </section>

        <section aria-label="Chat history" className="space-y-3">
          {chat.kind === 'loading' && <Loader2 aria-label="Loading" className="h-4 w-4 animate-spin text-stone-500" />}
          {chat.kind === 'error' && (
            <p role="alert" className="text-sm text-stone-700">
              {chat.message}{' '}
              <button type="button" onClick={() => setAttempt((n) => n + 1)} className="font-semibold underline">
                Try again
              </button>
            </p>
          )}
          {chat.kind === 'ready' && chat.entries.length === 0 && (
            <p className="text-sm text-stone-600">No chat was saved for this draft.</p>
          )}
          {chat.kind === 'ready' &&
            chat.entries.map((entry) =>
              entry.role === 'user' ? (
                <div key={entry.id} className="flex justify-end">
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-stone-700 px-3.5 py-2 text-sm text-white [overflow-wrap:anywhere]">
                    {parseUserMessageDisplay(entry.text).body}
                  </div>
                </div>
              ) : (
                <div key={entry.id} className="rounded-xl bg-white px-3.5 py-2.5 text-sm text-stone-700">
                  <ChatMessageContent text={entry.text} />
                </div>
              ),
            )}
        </section>
      </main>
    </div>
  );
}
