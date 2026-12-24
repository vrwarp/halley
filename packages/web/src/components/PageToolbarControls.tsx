import {
  slugifyPagePath,
  validateNewPageRoute,
  type PageCreationOptionsDto,
  type PageVisibility,
  type SiteRouteEntryDto,
} from '@halley/shared';
import { Eye, EyeOff, Loader2, Pencil } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { entryVisibility, PAGE_VISIBILITIES, VISIBILITY_DESCRIPTION, VISIBILITY_LABEL } from '../lib/pageVisibility.js';
import { reportIgnored } from '../lib/retry.js';

interface VisibilityPopoverProps {
  sessionId: string;
  currentRoute: string;
  visibility: PageVisibility;
  viewport?: 'desktop' | 'tablet' | 'mobile';
  inline?: boolean;
  className?: string;
  onClose: () => void;
  onVisibilityChanged: (route: string, visibility: PageVisibility) => Promise<void>;
}

export function PageVisibilityPopover({
  sessionId,
  currentRoute,
  visibility,
  viewport,
  inline = false,
  className,
  onClose,
  onVisibilityChanged,
}: VisibilityPopoverProps) {
  const [busy, setBusy] = useState<PageVisibility | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleChoose = async (next: PageVisibility) => {
    if (next === visibility) {
      onClose();
      return;
    }
    setBusy(next);
    setError(null);
    try {
      await api.setPageVisibility(sessionId, currentRoute, next, viewport);
      onClose();
      await onVisibilityChanged(currentRoute, next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update page visibility');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className={
        className ??
        (inline
          ? 'rounded-xl border border-stone-200 bg-white p-3 space-y-2.5'
          : 'absolute left-0 top-9 z-40 w-80 max-w-[calc(100cqw-74px)] rounded-xl border border-stone-200 bg-white p-3 shadow-lg space-y-2.5 @[408px]:max-w-[calc(100cqw-110px)]')
      }
    >
      <p className="text-xs font-semibold text-stone-900">
        This page is currently {VISIBILITY_LABEL[visibility].toLowerCase()}
      </p>
      <div role="radiogroup" aria-label="Page visibility" className="space-y-1.5">
        {PAGE_VISIBILITIES.map((option) => {
          const selected = option === visibility;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={VISIBILITY_LABEL[option]}
              disabled={busy !== null}
              onClick={() => void handleChoose(option)}
              className={`flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition disabled:opacity-60 ${
                selected
                  ? 'border-stone-900 bg-stone-50'
                  : 'border-stone-200 bg-white hover:border-stone-300 hover:bg-stone-50'
              }`}
            >
              <span className="mt-0.5 text-stone-600">
                {busy === option ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : option === 'public' ? (
                  <Eye className="h-3.5 w-3.5" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5" />
                )}
              </span>
              <span>
                <span className="block text-xs font-semibold text-stone-900">{VISIBILITY_LABEL[option]}</span>
                <span className="block text-[11px] leading-relaxed text-stone-500">
                  {VISIBILITY_DESCRIPTION[option]}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {error && <p className="text-[11px] text-red-700">{error}</p>}
      <div className="flex items-center justify-end">
        <button
          type="button"
          disabled={busy !== null}
          onClick={onClose}
          className="rounded-lg px-2.5 py-1.5 text-xs text-stone-500 hover:bg-stone-100"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

interface RenamePopoverProps {
  sessionId: string;
  currentRoute: string;
  inline?: boolean;
  className?: string;
  onClose: () => void;
  onRenamed: (newRoute: string) => Promise<void>;
}

export function PageRenamePopover({
  sessionId,
  currentRoute,
  inline = false,
  className,
  onClose,
  onRenamed,
}: RenamePopoverProps) {
  const [options, setOptions] = useState<PageCreationOptionsDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialParts = useMemo(() => {
    const clean = currentRoute.replace(/\/+$/, '');
    const lastSlash = clean.lastIndexOf('/');
    return {
      section: lastSlash > 0 ? clean.slice(0, lastSlash) : '/',
      leaf: clean.slice(lastSlash + 1),
    };
  }, [currentRoute]);

  const [toSection, setToSection] = useState(initialParts.section);
  const [toSlug, setToSlug] = useState(initialParts.leaf);

  useEffect(() => {
    setToSection(initialParts.section);
    setToSlug(initialParts.leaf);
    setError(null);
  }, [initialParts.section, initialParts.leaf]);

  useEffect(() => {
    let cancelled = false;
    api
      .getPageOptions(sessionId)
      .then((opts) => {
        if (!cancelled) setOptions(opts);
      })
      .catch((err) => {
        // The rename popover still works with free-form section/slug input.
        reportIgnored(err, 'page options unavailable for rename popover');
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const validation = useMemo(() => {
    if (!toSlug.trim()) {
      return {
        valid: false,
        route: toSection === '/' ? '/' : `${toSection}/`,
        normalizedSlug: '',
        error: 'Enter a page address.',
      };
    }
    const existingRoutes = (options?.routes ?? [])
      .map((r) => r.route)
      .filter((r) => r !== currentRoute);
    const res = validateNewPageRoute({
      section: toSection,
      slug: toSlug,
      existingRoutes,
      dynamicPatterns: options?.dynamicPatterns ?? [],
      generatedRoutes: options?.generatedRoutes ?? [],
    });
    if (res.valid && res.route === currentRoute) {
      return {
        ...res,
        valid: false,
        error: 'Enter a different path than the current URL.',
      };
    }
    return res;
  }, [toSection, toSlug, options, currentRoute]);

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validation?.valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.renamePage(sessionId, currentRoute, toSection, validation.normalizedSlug);
      onClose();
      await onRenamed(res.toRoute);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to change page URL');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={handleRenameSubmit}
      className={
        className ??
        (inline
          ? 'rounded-xl border border-stone-200 bg-white p-3 space-y-2.5'
          : 'absolute left-0 top-9 z-40 w-80 max-w-[calc(100cqw-74px)] rounded-xl border border-stone-200 bg-white p-3 shadow-lg space-y-2.5 @[408px]:max-w-[calc(100cqw-110px)]')
      }
    >
      <p className="text-xs font-semibold text-stone-900">Change page URL</p>
      <div className="space-y-2">
        <div>
          <label className="block text-[11px] font-medium text-stone-600 mb-0.5" htmlFor="rename-section">
            Section
          </label>
          <select
            id="rename-section"
            value={toSection}
            onChange={(e) => setToSection(e.target.value)}
            className="w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs text-stone-800 outline-none focus:border-amber-600"
          >
            {(options?.sections ?? [{ section: '/', label: 'Top level (/)' }]).map((s) => (
              <option key={s.section} value={s.section}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-stone-600 mb-0.5" htmlFor="rename-slug">
            Page address
          </label>
          <input
            id="rename-slug"
            type="text"
            value={toSlug}
            onChange={(e) => setToSlug(e.target.value)}
            onBlur={() => setToSlug((v) => slugifyPagePath(v))}
            placeholder="spring-retreat"
            className="w-full rounded-lg border border-stone-300 px-2.5 py-1.5 font-mono text-xs text-stone-900 outline-none focus:border-amber-600"
          />
        </div>
      </div>

      <div className="rounded-lg border border-stone-200 bg-[#FAF9F7] px-2.5 py-1.5 font-mono text-[11px] text-stone-600 truncate">
        {currentRoute} → <span className="font-semibold text-stone-900">{validation?.route || '/'}</span>
      </div>

      {(validation?.error || error) && (
        <p className="text-[11px] text-red-700">{error || validation?.error}</p>
      )}

      <div className="flex items-center justify-end gap-1.5 pt-0.5">
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          className="rounded-lg px-2.5 py-1.5 text-xs text-stone-500 hover:bg-stone-100"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!validation?.valid || busy}
          className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-40"
        >
          {busy && <Loader2 className="h-3 w-3 animate-spin" />}
          Update URL
        </button>
      </div>
    </form>
  );
}

interface Props {
  sessionId: string;
  currentRoute: string;
  currentRouteEntry?: SiteRouteEntryDto;
  canEdit: boolean;
  viewport?: 'desktop' | 'tablet' | 'mobile';
  inlineMobile?: boolean;
  onVisibilityChanged: (route: string, visibility: PageVisibility) => Promise<void>;
  onRenamed: (newRoute: string) => Promise<void>;
}

export function PageToolbarControls({
  sessionId,
  currentRoute,
  currentRouteEntry,
  canEdit,
  viewport,
  inlineMobile = false,
  onVisibilityChanged,
  onRenamed,
}: Props) {
  const [openPopover, setOpenPopover] = useState<'visibility' | 'rename' | null>(null);

  // Close popovers whenever the active route changes
  useEffect(() => {
    setOpenPopover(null);
  }, [currentRoute]);

  const visibility = entryVisibility(currentRouteEntry);
  const isUnlisted = visibility !== 'public';

  if (!canEdit || currentRoute === '/') {
    return null;
  }

  return (
    <div className={inlineMobile ? 'space-y-2.5' : 'relative flex items-center gap-1'}>
      <div className="flex flex-wrap items-center gap-1.5">
        {/* 1. Change hidden / unlisted status */}
        <button
          type="button"
          onClick={() => setOpenPopover((v) => (v === 'visibility' ? null : 'visibility'))}
          title={`Page is ${VISIBILITY_LABEL[visibility].toLowerCase()} — click to change visibility`}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
            isUnlisted
              ? 'border-stone-300 bg-[#EFECE7] text-stone-800 hover:bg-stone-200/80'
              : 'border-stone-200 bg-white text-stone-700 hover:border-stone-300 hover:text-stone-900'
          } ${inlineMobile ? 'min-h-[38px]' : 'px-2 py-1 text-[11px]'}`}
        >
          {isUnlisted ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          <span className={inlineMobile ? '' : 'hidden md:inline'}>
            {VISIBILITY_LABEL[visibility]}
          </span>
        </button>

        {/* 2. Change page URL / path */}
        <button
          type="button"
          onClick={() => setOpenPopover((v) => (v === 'rename' ? null : 'rename'))}
          title="Change page URL"
          aria-label="Change page URL"
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
            openPopover === 'rename'
              ? 'border-stone-400 bg-stone-100 text-stone-900'
              : 'border-stone-200 bg-white text-stone-700 hover:border-stone-300 hover:text-stone-900'
          } ${inlineMobile ? 'min-h-[38px]' : 'px-2 py-1 text-[11px]'}`}
        >
          <Pencil className="h-3.5 w-3.5" />
          <span className={inlineMobile ? '' : 'hidden lg:inline'}>Rename URL</span>
        </button>
      </div>

      {openPopover === 'visibility' && (
        <PageVisibilityPopover
          sessionId={sessionId}
          currentRoute={currentRoute}
          visibility={visibility}
          viewport={viewport}
          inline={inlineMobile}
          onClose={() => setOpenPopover(null)}
          onVisibilityChanged={onVisibilityChanged}
        />
      )}

      {openPopover === 'rename' && (
        <PageRenamePopover
          sessionId={sessionId}
          currentRoute={currentRoute}
          inline={inlineMobile}
          onClose={() => setOpenPopover(null)}
          onRenamed={onRenamed}
        />
      )}
    </div>
  );
}
