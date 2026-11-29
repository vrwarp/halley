import type { QueuedMessageDto } from '@halley/shared';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useState } from 'react';
import { parseUserMessageDisplay } from './ChatMessageContent.js';

export function formatQueuedPreview(rawText: string): string {
  const firstLine = rawText.split('\n')[0] ?? '';
  if (firstLine.startsWith('[Halley Page Request] ')) {
    const rest = rawText.slice(firstLine.length).trim();
    const body = parseUserMessageDisplay(rest).body.trim();
    return body ? `New page: ${body}` : 'New page request';
  }
  const body = parseUserMessageDisplay(rawText).body.trim();
  return body || rawText.trim();
}

interface QueuedMessagesShelfProps {
  queuedMessages: QueuedMessageDto[];
  onRemove?: (submissionId: string) => void;
}

/**
 * Hairline-docked warm-stone shelf sitting directly above the chat composer.
 * Defaults to a compact 1-row Peek ("Next ...") to preserve chat viewport height,
 * and expands cleanly when 2+ messages are queued.
 */
export function QueuedMessagesShelf({ queuedMessages, onRemove }: QueuedMessagesShelfProps) {
  const [expanded, setExpanded] = useState(false);

  if (queuedMessages.length === 0) return null;

  const isExpanded = expanded && queuedMessages.length > 1;
  const nextMsg = queuedMessages[0]!;
  const extraCount = queuedMessages.length - 1;

  if (!isExpanded) {
    const preview = formatQueuedPreview(nextMsg.text);
    return (
      <div
        aria-label="Queued messages"
        className="border-t border-[#E7E5E4] bg-[#FAF9F7]"
      >
        <div className="flex min-h-[42px] items-center gap-2 py-0.5 pl-3.5 pr-1.5 text-xs text-stone-800">
          <span className="min-w-[28px] shrink-0 font-mono text-[11px] font-medium text-stone-400">
            {nextMsg.mode === 'steer' ? 'Steer' : 'Next'}
          </span>
          <span className="min-w-0 flex-1 truncate" title={preview}>
            {preview}
          </span>
          {extraCount > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              aria-expanded={false}
              aria-label={`Show ${extraCount} more queued ${extraCount === 1 ? 'message' : 'messages'}`}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[7px] bg-[#EFECE6] px-2 text-[11px] font-semibold text-stone-600 transition hover:bg-[#E5E1D9] hover:text-stone-900"
            >
              <span>+{extraCount}</span>
              <ChevronDown className="h-3 w-3" />
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              onClick={() => onRemove(nextMsg.id)}
              aria-label="Remove queued message"
              className="flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-lg text-stone-500 transition hover:bg-stone-200/70 hover:text-stone-900"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      aria-label="Queued messages"
      className="border-t border-[#E7E5E4] bg-[#FAF9F7]"
    >
      <div className="flex items-center justify-between px-3.5 pt-2 pb-1.5">
        <span className="text-[10.5px] font-bold uppercase tracking-wider text-stone-500">
          Queued ({queuedMessages.length})
        </span>
        <button
          type="button"
          onClick={() => setExpanded(false)}
          aria-expanded={true}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-stone-600 transition hover:bg-stone-200/60 hover:text-stone-900"
        >
          <span>Collapse</span>
          <ChevronUp className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="divide-y divide-[#ECEAE4] border-t border-[#ECEAE4]">
        {queuedMessages.map((msg, idx) => {
          const preview = formatQueuedPreview(msg.text);
          const label =
            msg.mode === 'steer'
              ? 'Steer'
              : idx === 0
                ? 'Next'
                : String(idx + 1);
          return (
            <div
              key={msg.id}
              className="flex min-h-[44px] items-center gap-2 py-0.5 pl-3.5 pr-1.5 text-xs text-stone-800"
            >
              <span className="min-w-[28px] shrink-0 font-mono text-[11px] font-medium text-stone-400 tabular-nums">
                {label}
              </span>
              <span className="min-w-0 flex-1 truncate" title={preview}>
                {preview}
              </span>
              {onRemove && (
                <button
                  type="button"
                  onClick={() => onRemove(msg.id)}
                  aria-label="Remove queued message"
                  className="flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-lg text-stone-500 transition hover:bg-stone-200/70 hover:text-stone-900"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
