import type { SpendStatusDto, UserDto } from '@halley/shared';
import { ArrowLeftRight, ChevronDown, Download, FlaskConical, LifeBuoy, ListChecks, LogOut, PlusSquare, Settings, Share, Wrench, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useImprovements } from '../improvements/ImprovementsContext.js';
import { usePwaInstall } from '../pwa/usePwaInstall.js';

interface AccountMenuProps {
  user: UserDto;
  spend: SpendStatusDto;
  onOpenAdmin: () => void;
  onOpenOptimize?: () => void;
  onLogout: () => void;
}

export function getUserInitials(name: string, email: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  if (parts.length === 1 && parts[0].length >= 2) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  const fallback = (parts[0] || email.split('@')[0] || 'U').trim();
  return fallback.slice(0, 2).toUpperCase();
}

/**
 * Unified 44px avatar/account menu popover for Halley's Dashboard header.
 * Keeps the sticky header calm by housing rare/admin/account actions cleanly
 * on a single vertical text axis with ≥44px touch targets.
 */
/** Fired on `document` when the account menu opens or closes (see `isAccountMenuOpen`). */
export const ACCOUNT_MENU_EVENT = 'halley:account-menu';
export const isAccountMenuOpen = (doc: Document = document): boolean => doc.body.dataset.halleyAccountMenu === 'open';

export function AccountMenu({
  user,
  spend,
  onOpenAdmin,
  onOpenOptimize,
  onLogout,
}: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [showIosTip, setShowIosTip] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const { isStandalone, canPromptInstall, isIosSafari, triggerInstall } = usePwaInstall();

  const showInstallItem = !isStandalone && (canPromptInstall || isIosSafari);
  const initials = getUserInitials(user.name, user.email);
  const totalBudget = spend.dailyCapUsd + spend.extraGrantedUsd;

  // Self-improvement: nothing of this exists while the feature is off (`status` is null)
  const improvements = useImprovements();
  const improvementsStatus = improvements.status;
  const fullImprovements = improvementsStatus?.level === 'full';
  const attention = improvementsStatus
    ? improvementsStatus.openQuestions + (fullImprovements && improvementsStatus.side === 'improved' ? improvementsStatus.unseenChanges : 0)
    : 0;
  const menuItemClass =
    'flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-[13px] font-medium text-stone-800 transition hover:bg-stone-100/80';
  const countBadge = (count: number, label: string) =>
    count > 0 ? (
      <span
        aria-label={label}
        className="ml-auto inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-amber-600 px-1 text-[10px] font-bold leading-none text-white"
      >
        {count > 99 ? '99+' : count}
      </span>
    ) : null;

  // Tells floating notices (the invitation to the improved version) that the menu is open, so
  // they step aside instead of lying over it or under it
  useEffect(() => {
    if (!open) return;
    document.body.dataset.halleyAccountMenu = 'open';
    document.dispatchEvent(new Event(ACCOUNT_MENU_EVENT));
    return () => {
      delete document.body.dataset.halleyAccountMenu;
      document.dispatchEvent(new Event(ACCOUNT_MENU_EVENT));
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setShowIosTip(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setShowIosTip(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleInstallClick = () => {
    if (canPromptInstall) {
      setOpen(false);
      void triggerInstall();
    } else if (isIosSafari) {
      setShowIosTip((prev) => !prev);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((prev) => !prev);
          if (open) setShowIosTip(false);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account menu"
        className={`inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border pl-1.5 pr-2.5 text-[13px] font-medium text-stone-800 transition sm:gap-2 sm:pr-3 ${
          open
            ? 'border-stone-300 bg-[#FAF9F7]'
            : 'border-[#E7E5E4] bg-white hover:border-stone-300 hover:bg-[#FAF9F7]/60'
        }`}
      >
        <span
          className={`flex h-[30px] w-[30px] items-center justify-center rounded-full text-[11px] font-bold tracking-wide ${
            user.isAdmin ? 'bg-[#1C1917] text-amber-200' : 'bg-stone-600 text-[#FAF9F7]'
          }`}
        >
          {initials}
        </span>
        <span className="hidden max-w-[140px] truncate sm:inline">{user.name}</span>
        {attention > 0 && (
          <span
            data-testid="account-attention"
            aria-label={`${attention} ${attention === 1 ? 'thing needs' : 'things need'} your attention`}
            className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-amber-600 px-1 text-[10px] font-bold leading-none text-white"
          >
            {attention > 99 ? '99+' : attention}
          </span>
        )}
        <ChevronDown
          className={`h-3.5 w-3.5 text-stone-500 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Account and workspace options"
          className="absolute right-0 z-30 mt-2 max-h-[calc(100dvh-5rem)] w-[264px] overflow-y-auto rounded-2xl border border-[#E7E5E4] bg-white shadow-xl"
        >
          {/* Identity header */}
          <div className="px-4 pt-3.5 pb-3">
            <p className="truncate text-sm font-semibold text-stone-900">{user.name}</p>
            <p className="mt-0.5 truncate text-xs text-stone-500">{user.email}</p>
          </div>

          {/* Full-width telemetry band aligned to the single left text axis */}
          <div className="flex items-center justify-between border-y border-[#F0EEEB] bg-[#FAF9F7] px-4 py-2.5 text-xs text-stone-600 tabular-nums">
            <span>Daily AI budget</span>
            <strong className="font-semibold text-stone-900">
              ${spend.spentTodayUsd.toFixed(2)} / ${totalBudget.toFixed(0)}
            </strong>
          </div>

          {/* Admin group */}
          {user.isAdmin && (
            <>
              <div className="p-2">
                <p className="px-2 pt-1 pb-1 text-[10px] font-bold uppercase tracking-wider text-stone-400">
                  Admin
                </p>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onOpenAdmin();
                  }}
                  className="flex h-11 w-full items-center gap-2.5 rounded-xl px-2 text-left text-[13px] font-medium text-stone-800 transition hover:bg-stone-100/80"
                >
                  <Settings className="h-4 w-4 shrink-0 text-stone-500" />
                  <span>Admin &amp; team</span>
                </button>
                {onOpenOptimize && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      onOpenOptimize();
                    }}
                    className="flex h-11 w-full items-center gap-2.5 rounded-xl px-2 text-left text-[13px] font-medium text-stone-800 transition hover:bg-stone-100/80"
                  >
                    <Zap className="h-4 w-4 shrink-0 text-amber-700" />
                    <span>Optimize Astro</span>
                  </button>
                )}
              </div>
              <div className="h-px bg-[#F0EEEB]" />
            </>
          )}

          {/* Self-improvement: reporting, following reports, and the improved version */}
          {improvementsStatus && (
            <>
              <div className="p-2">
                <p className="px-2 pt-1 pb-1 text-[10px] font-bold uppercase tracking-wider text-stone-400">
                  Help improve Halley
                </p>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    improvements.openReportDialog();
                  }}
                  className={menuItemClass}
                >
                  <LifeBuoy className="h-4 w-4 shrink-0 text-stone-500" />
                  <span>Report a problem or suggest an improvement</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    improvements.openMyReports();
                  }}
                  className={menuItemClass}
                >
                  <ListChecks className="h-4 w-4 shrink-0 text-stone-500" />
                  <span>My reports</span>
                  {countBadge(
                    improvementsStatus.openQuestions,
                    `${improvementsStatus.openQuestions} ${improvementsStatus.openQuestions === 1 ? 'question' : 'questions'} for you`,
                  )}
                </button>
                {fullImprovements && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpen(false);
                        improvements.openWhatChanged();
                      }}
                      className={menuItemClass}
                    >
                      <FlaskConical className="h-4 w-4 shrink-0 text-stone-500" />
                      <span>What changed</span>
                      {countBadge(
                        improvementsStatus.side === 'improved' ? improvementsStatus.unseenChanges : 0,
                        `${improvementsStatus.unseenChanges} new ${improvementsStatus.unseenChanges === 1 ? 'change' : 'changes'}`,
                      )}
                    </button>
                    {/* While an admin has switched improvements off, nobody is offered the improved version */}
                    {!(improvementsStatus.switchedOff && improvementsStatus.side !== 'improved') && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setOpen(false);
                          improvements.askToSwitchSide(improvementsStatus.side === 'improved' ? 'normal' : 'improved');
                        }}
                        className={menuItemClass}
                      >
                        <ArrowLeftRight className="h-4 w-4 shrink-0 text-stone-500" />
                        <span className="min-w-0">
                          <span className="block">
                            {improvementsStatus.side === 'improved' ? 'Go back to the normal version' : 'Try the improved version'}
                          </span>
                          <span className="block text-[11px] font-normal leading-snug text-stone-500">
                            Changes where your new drafts start
                          </span>
                        </span>
                      </button>
                    )}
                  </>
                )}
                {improvementsStatus.role !== 'contributor' && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      improvements.openImprovementsAdmin();
                    }}
                    className={menuItemClass}
                  >
                    <Wrench className="h-4 w-4 shrink-0 text-stone-500" />
                    <span>Improvements</span>
                    {countBadge(
                      improvementsStatus.editorQuestions,
                      `${improvementsStatus.editorQuestions} waiting for an editor`,
                    )}
                  </button>
                )}
              </div>
              <div className="h-px bg-[#F0EEEB]" />
            </>
          )}

          {/* PWA install fallback */}
          {showInstallItem && (
            <>
              <div className="p-2">
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleInstallClick}
                  className="flex h-11 w-full items-center gap-2.5 rounded-xl px-2 text-left text-[13px] font-medium text-stone-800 transition hover:bg-stone-100/80"
                >
                  <Download className="h-4 w-4 shrink-0 text-stone-500" />
                  <span>Install Halley app</span>
                </button>
                {showIosTip && (
                  <ol className="mx-2 mt-1 mb-1.5 space-y-1.5 rounded-xl bg-[#FAF9F7] p-3 text-xs text-stone-600">
                    <li className="flex items-center gap-2">
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-stone-200/80 text-[10px] font-semibold text-stone-700">
                        1
                      </span>
                      <span className="flex items-center gap-1">
                        Tap <Share className="inline h-3.5 w-3.5 text-stone-800" /> <strong>Share</strong>
                      </span>
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-stone-200/80 text-[10px] font-semibold text-stone-700">
                        2
                      </span>
                      <span className="flex items-center gap-1">
                        Choose <PlusSquare className="inline h-3.5 w-3.5 text-stone-800" />{' '}
                        <strong>Add to Home Screen</strong>
                      </span>
                    </li>
                  </ol>
                )}
              </div>
              <div className="h-px bg-[#F0EEEB]" />
            </>
          )}

          {/* Sign out */}
          <div className="p-2">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onLogout();
              }}
              className="flex h-11 w-full items-center gap-2.5 rounded-xl px-2 text-left text-[13px] font-medium text-red-800 transition hover:bg-red-50/70"
            >
              <LogOut className="h-4 w-4 shrink-0 text-red-700" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
