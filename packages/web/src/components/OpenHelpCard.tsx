import { LifeBuoy } from 'lucide-react';
import { useHelp } from '../help/HelpProvider.js';

/**
 * Under the assistant's reply when the person seems let down by Halley itself (the assistant's
 * `user_frustrated` tool): one tap opens Halley Help, which starts from the assistant's summary.
 */
export function OpenHelpCard({ summary }: { summary: string }) {
  const help = useHelp();
  return (
    <div data-testid="open-help-card" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#CFE0D5] bg-[#F3F8F5] px-3 py-2.5 text-sm text-[#1F3A2E]">
      <span className="flex min-w-0 items-center gap-2">
        <LifeBuoy className="h-4 w-4 shrink-0 text-[#2F5D4A]" />
        <span>Want to tell the developer? Help will collect what happened.</span>
      </span>
      <button
        type="button"
        data-testid="open-help-button"
        onClick={() => help.open({ source: 'chat', summary })}
        className="min-h-9 shrink-0 rounded-xl bg-[#2F5D4A] px-3 text-sm font-semibold text-white hover:brightness-110"
      >
        Open Help
      </button>
    </div>
  );
}
