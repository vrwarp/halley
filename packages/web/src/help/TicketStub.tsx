/**
 * Decision 41: Halley Help's signature, the ticket stub with the reference code. The same stub on
 * the receipt (the card after sending), in My help and on the case page; the printed office card and
 * the GitHub issue carry it as text (`ticketStubText`). Calm: Help's green, a dashed tear line with
 * two notches, the code large and easy to read out. Screen readers hear "Your reference code" and the
 * code spelled out.
 */
import { spokenCode } from '@halley/shared';
import type { ReactNode } from 'react';

const C = { ink: '#1F3A2E', soft: '#4B6B5C', accent: '#2F5D4A', accentSoft: '#E3EEE7', border: '#CFE0D5', sheet: '#F3F8F5' };

export function TicketStub({ code, size = 'large', caption, testId = 'help-ticket-stub', codeTestId, notch = C.sheet }: { code: string; size?: 'large' | 'small'; caption?: ReactNode; testId?: string; codeTestId?: string; notch?: string }) {
  const large = size === 'large';
  return (
    <div
      role="group"
      aria-label={`Your reference code: ${spokenCode(code)}`}
      data-testid={testId}
      data-help-stub={size}
      className={`relative flex items-stretch overflow-hidden rounded-xl border bg-white ${large ? 'mt-4' : ''}`}
      style={{ borderColor: C.accent, borderWidth: large ? 2 : 1 }}
    >
      <div className={`flex shrink-0 flex-col justify-center ${large ? 'px-3 py-3' : 'px-2 py-1'}`} style={{ background: C.accentSoft, color: C.accent }}>
        <span className={`font-semibold uppercase tracking-wide ${large ? 'text-[11px]' : 'text-[9px]'}`}>Halley</span>
        <span className={`font-semibold uppercase tracking-wide ${large ? 'text-[11px]' : 'text-[9px]'}`}>Help</span>
      </div>
      {/* The tear line, with a notch top and bottom */}
      <div aria-hidden className="relative w-0 border-l-2 border-dashed" style={{ borderColor: C.border }}>
        <span className="absolute -left-[7px] -top-[7px] h-3 w-3 rounded-full" style={{ background: notch, boxShadow: `inset 0 0 0 1px ${C.accent}` }} />
        <span className="absolute -bottom-[7px] -left-[7px] h-3 w-3 rounded-full" style={{ background: notch, boxShadow: `inset 0 0 0 1px ${C.accent}` }} />
      </div>
      <div className={`min-w-0 flex-1 ${large ? 'px-4 py-3 text-center' : 'px-2.5 py-1'}`}>
        {large && (
          <p className="text-sm" style={{ color: C.soft }}>
            Your code
          </p>
        )}
        <p data-testid={codeTestId} className={`select-all font-mono font-semibold ${large ? 'text-2xl tracking-wider' : 'text-sm tracking-wide'}`} style={{ color: large ? C.ink : C.accent }}>
          {code}
        </p>
        {caption && (
          <div className={`${large ? 'mt-1 text-sm' : 'text-xs'}`} style={{ color: C.soft }}>
            {caption}
          </div>
        )}
      </div>
    </div>
  );
}
