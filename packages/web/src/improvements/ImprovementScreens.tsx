import type { ReactNode } from 'react';
import { parseAppRoute, reportsUrl, type AppRoute } from '../lib/app-route.js';
import { ImprovementsAdminPage } from './admin/ImprovementsAdminPage.js';
import { useImprovements } from './ImprovementsContext.js';
import { ReportPage } from './ReportPage.js';
import { ReportsPage } from './ReportsPage.js';
import { WhatChangedPage } from './WhatChangedPage.js';

interface Props {
  route: AppRoute;
  /** What these addresses show when the feature is off (the dashboard). */
  fallback: ReactNode;
  /**
   * Back to where the screen was opened from. When that is not a place `isTarget` accepts (or on
   * a cold deep link) the screen is replaced by `fallbackUrl` (default: the dashboard).
   */
  onBack: (fallbackUrl?: string, isTarget?: (href: string) => boolean) => void;
  onOpenSession: (sessionId: string) => void;
}

/** A report goes back to the list it was opened from: the reports, the improvements area or "What changed". */
function cameFromAList(href: string): boolean {
  const from = parseAppRoute(href);
  return (from.screen === 'reports' && !from.reportId) || from.screen === 'improvements' || from.screen === 'changes';
}

/** The screens behind `/?view=reports`, `/?view=changes` and `/?view=improvements`. */
export function ImprovementScreens({ route, fallback, onBack, onOpenSession }: Props) {
  const { status, ready } = useImprovements();
  if (!ready) {
    return <div className="flex h-dvh items-center justify-center bg-[#FAF9F7] text-sm text-stone-500">Loading Halley…</div>;
  }
  if (!status) return <>{fallback}</>;
  if (route.screen === 'reports') {
    return route.reportId ? (
      <ReportPage key={route.reportId} reportId={route.reportId} onBack={() => onBack(reportsUrl(), cameFromAList)} onOpenSession={onOpenSession} />
    ) : (
      <ReportsPage onBack={() => onBack()} />
    );
  }
  // The rest needs the improved version
  if (route.screen === 'changes' && status.level === 'full') return <WhatChangedPage onBack={() => onBack()} />;
  if (route.screen === 'improvements' && status.role !== 'contributor') {
    return <ImprovementsAdminPage section={route.section} onBack={() => onBack()} onOpenSession={onOpenSession} />;
  }
  return <>{fallback}</>;
}
