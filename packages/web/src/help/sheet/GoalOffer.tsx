/**
 * Help opened while a goal is paused: "Carry on with: <goal>" first and "Something new" as an equal
 * second answer. Nothing is filed here; either answer opens Help properly.
 */
import { HELP_GOALS, goalCardLine, type HelpGoalState } from '@halley/shared';
import { X } from 'lucide-react';
import { HELP_COLORS as C } from '../HelpProvider.js';

export function GoalOffer({ goal, onCarryOn, onSomethingNew, onClose }: { goal: HelpGoalState; onCarryOn: () => void; onSomethingNew: () => void; onClose: () => void }) {
  const title = HELP_GOALS[goal.goalId]?.title ?? 'your goal';
  return (
    <div data-help-ui className="fixed inset-0 z-[400] flex flex-col justify-end">
      <div className="halley-help-backdrop absolute inset-0 bg-[#1F3A2E]/25" aria-hidden onClick={onClose} />
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Halley Help"
        data-testid="help-goal-offer"
        className="halley-help-sheet relative mx-auto flex w-full max-w-xl flex-col rounded-t-3xl border border-b-0 px-5 pb-6 pt-4 shadow-2xl"
        style={{ background: C.sheet, borderColor: C.border, color: C.ink, paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}
      >
        <header className="flex items-center justify-between">
          <p className="text-sm font-semibold tracking-wide" style={{ color: C.accent }}>
            Halley Help
          </p>
          <button type="button" aria-label="Close Help" data-testid="help-close" onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/70">
            <X className="h-5 w-5" />
          </button>
        </header>
        {/* Within one sitting (decision 63): never "Welcome back" (fix round 5) */}
        <p className="mt-2 text-xl font-semibold leading-snug">What would you like to do?</p>
        <p className="mt-1 text-sm" style={{ color: C.soft }}>
          {goalCardLine(goal)}
        </p>
        <div className="mt-5 grid grid-cols-1 gap-2.5">
          {[
            { id: 'carry_on', label: `Carry on with: ${title}`, onClick: onCarryOn },
            { id: 'something_new', label: 'Something new', onClick: onSomethingNew },
          ].map((a) => (
            <button
              key={a.id}
              type="button"
              data-testid={`help-offer-${a.id}`}
              onClick={a.onClick}
              className="flex min-h-14 w-full items-center rounded-2xl border bg-white px-4 text-left text-base font-medium hover:brightness-[0.98]"
              style={{ borderColor: C.border, color: C.ink }}
            >
              {a.label}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
