import type { EditProposalMetadata, PageRequestMetadata, PageVisibility, TranscriptEntryDto } from '@halley/shared';
import { AlertCircle, Check, ChevronDown } from 'lucide-react';
import { CheckRepairLine } from './SiteChecksNotice.js';
import { memo } from 'react';
import { ChatMessageContent, parseUserMessageDisplay } from './ChatMessageContent.js';
import { EditProposalCard } from './EditProposalCard.js';
import { OpenHelpCard } from './OpenHelpCard.js';
import { UserMessageBadges } from './UserMessageBadges.js';
import { NewPageCard } from './NewPageCard.js';
import { UserMessageAttachments, type LightboxImageTarget } from './UserMessageAttachments.js';

export type TranscriptDisplayBlock =
  | { kind: 'entry'; entry: TranscriptEntryDto }
  | { kind: 'steps'; id: string; items: TranscriptEntryDto[] };

/**
 * The Open Help card goes under the assistant reply that follows its tool call (the reply is written
 * after the call): each `helpOffer` entry moves to just after the next final assistant entry, or to
 * the end while that reply is still coming.
 */
export function placeHelpOffers(entries: TranscriptEntryDto[]): TranscriptEntryDto[] {
  if (!entries.some((e) => e.helpOffer)) return entries;
  const out: TranscriptEntryDto[] = [];
  let waiting: TranscriptEntryDto[] = [];
  for (const entry of entries) {
    if (entry.helpOffer) {
      waiting.push(entry);
      continue;
    }
    out.push(entry);
    if (entry.role === 'user') {
      out.splice(out.length - 1, 0, ...waiting);
      waiting = [];
    } else if (entry.role === 'assistant' && !entry.isIntermediate && entry.text.trim()) {
      out.push(...waiting);
      waiting = [];
    }
  }
  return [...out, ...waiting];
}

export function groupTranscriptEntries(
  rawEntries: TranscriptEntryDto[],
  collapseIntermediate: boolean,
): TranscriptDisplayBlock[] {
  const entries = placeHelpOffers(rawEntries);
  if (!collapseIntermediate) {
    return entries.map((entry) => ({ kind: 'entry', entry }));
  }
  const blocks: TranscriptDisplayBlock[] = [];
  for (const entry of entries) {
    const isStep =
      (entry.role === 'tool' && !entry.pageRequest && !entry.editProposal && !entry.helpOffer) ||
      (entry.role === 'assistant' && Boolean(entry.isIntermediate));
    if (isStep) {
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === 'steps') {
        prev.items.push(entry);
      } else {
        blocks.push({ kind: 'steps', id: `steps-${entry.id}`, items: [entry] });
      }
    } else {
      blocks.push({ kind: 'entry', entry });
    }
  }
  return blocks;
}

function humanizeSlug(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
}

export function formatStepTarget(
  toolName: string | undefined,
  rawTarget: string | undefined,
  persona: 'non-technical' | 'developer',
): string | null {
  const target = rawTarget?.trim();
  if (!target) return null;

  if (persona === 'developer') {
    return target;
  }

  // Non-technical friendly names for Astro pages, images, and routes
  if (toolName === 'screenshot_page' || toolName === 'create_page' || toolName === 'set_page_visibility') {
    const cleanRoute = target.replace(/^\/+|\/+$/g, '');
    return cleanRoute ? `${humanizeSlug(cleanRoute.split('/').pop() || cleanRoute)} page` : 'Homepage';
  }

  if (toolName === 'rename_session') {
    return `“${target}”`;
  }

  if (toolName === 'process_image') {
    const base = target.split('/').pop() || target;
    const stem = base.replace(/\.[^.]+$/, '');
    return stem ? `${stem.replace(/[-_]+/g, ' ')} image` : 'image';
  }

  // src/pages/events.astro -> Events page; src/pages/index.astro -> Homepage
  const pageMatch = target.match(/(?:^|\/)pages\/(.+?)\.(?:astro|mdx?|html)$/i);
  if (pageMatch?.[1]) {
    const segs = pageMatch[1].split('/').filter(Boolean);
    const last = segs[segs.length - 1] ?? '';
    if (last === 'index' && segs.length === 1) return 'Homepage';
    const labelSeg = last === 'index' ? segs[segs.length - 2] ?? 'index' : last;
    return `${humanizeSlug(labelSeg)} page`;
  }

  // src/components/Header.astro -> Header
  const compMatch = target.match(/(?:^|\/)(?:components|layouts)\/([^/]+)\.[^.]+$/i);
  if (compMatch?.[1]) {
    return `${humanizeSlug(compMatch[1])} section`;
  }

  // Fallback to concise basename
  return target.split('/').pop() || target;
}

export function formatStepVerb(toolName?: string): string {
  switch (toolName) {
    case 'read':
      return 'Read';
    case 'edit':
    case 'write':
      return 'Updated';
    case 'create_page':
      return 'Created';
    case 'set_page_visibility':
      return 'Updated';
    case 'rename_session':
      return 'Renamed thread';
    case 'bash':
      return 'Ran';
    case 'process_image':
      return 'Optimized';
    case 'screenshot_page':
      return 'Inspected';
    case 'run_checks':
      return 'Site health check';
    default:
      return friendlyToolLabel(toolName);
  }
}

export function summarizeMultiStepTargets(
  toolSteps: TranscriptEntryDto[],
  persona: 'non-technical' | 'developer',
): string | null {
  const targets: string[] = [];
  let hasChecks = false;

  for (const step of toolSteps) {
    if (step.toolName === 'run_checks') {
      hasChecks = true;
      continue;
    }
    const formatted = formatStepTarget(step.toolName, step.toolArgsSummary, persona);
    if (!formatted) continue;
    const short =
      persona === 'developer' ? formatted.split('/').pop() || formatted : formatted;
    if (!targets.includes(short)) {
      targets.push(short);
    }
  }

  if (targets.length === 0 && hasChecks) return 'Site checks';
  if (targets.length === 0) return null;

  if (persona === 'developer') {
    const head = targets.slice(0, 2).join(', ');
    return targets.length > 2 ? `${head} +${targets.length - 2}` : head;
  }

  const primary = targets[0]!;
  if (hasChecks) return `${primary} & checks`;
  if (targets.length === 1) return primary;
  if (targets.length === 2) return `${primary} & ${targets[1]}`;
  return `${primary} +${targets.length - 1} more`;
}

export function hasExpandableDevOutput(entry: TranscriptEntryDto): boolean {
  if (entry.toolStatus === 'error') return Boolean(entry.toolOutput?.trim());
  if (entry.toolName === 'run_checks' || entry.toolName === 'bash') {
    return Boolean(entry.toolOutput?.trim());
  }
  return false;
}

function StepLineContent({
  step,
  persona,
}: {
  step: TranscriptEntryDto;
  persona: 'non-technical' | 'developer';
}) {
  const isError = step.toolStatus === 'error';
  const target = formatStepTarget(step.toolName, step.toolArgsSummary, persona);

  if (step.toolName === 'run_checks') {
    return (
      <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
        <span className="truncate">Site health check</span>
        <span className={`shrink-0 text-[11px] font-semibold ${isError ? 'text-red-600' : 'text-emerald-700'}`}>
          {isError ? 'Issue' : 'Passed'}
        </span>
      </span>
    );
  }

  if (!target) {
    return <span className="truncate">{friendlyToolLabel(step.toolName)}</span>;
  }

  return (
    <span className="min-w-0 truncate">
      {formatStepVerb(step.toolName)}{' '}
      {persona === 'developer' ? (
        <code className="rounded bg-[#F5F4F0] px-1 py-0.5 font-mono text-[11px] text-stone-800">
          {target}
        </code>
      ) : (
        <strong className="font-semibold text-stone-800">{target}</strong>
      )}
    </span>
  );
}

interface DesktopTranscriptBlocksProps {
  blocks: TranscriptDisplayBlock[];
  expandedTool: string | null;
  setExpandedTool: (id: string | null) => void;
  pageRequestsMap: Record<string, PageRequestMetadata>;
  liveVisibilityByRoute: Map<string, PageVisibility>;
  knownRoutes: Set<string>;
  persona: 'non-technical' | 'developer';
  canEdit: boolean;
  isBrowseOnly?: boolean;
  spendCapped: boolean;
  astroBase: string;
  onNavigateRoute: (route: string) => void;
  sessionId: string;
  onOpenImage: (target: LightboxImageTarget) => void;
  onRetry: (pageRequestId: string) => Promise<void>;
  onDelete: (route: string) => Promise<void>;
  onStartEditingFromProposal?: (proposal: EditProposalMetadata) => void;
}

/**
 * Memoized transcript message list so keystrokes in the composer input don't
 * re-render every message, markdown parser, and step block on every character.
 */
export const DesktopTranscriptBlocks = memo(function DesktopTranscriptBlocks({
  blocks,
  expandedTool,
  setExpandedTool,
  pageRequestsMap,
  liveVisibilityByRoute,
  knownRoutes,
  persona,
  canEdit,
  isBrowseOnly = false,
  spendCapped,
  astroBase,
  sessionId,
  onOpenImage,
  onNavigateRoute,
  onRetry,
  onDelete,
  onStartEditingFromProposal,
}: DesktopTranscriptBlocksProps) {
  return (
    <>
      {blocks.map((block) => {
        if (block.kind === 'steps') {
          const isOpen = expandedTool === block.id;
          const toolSteps = block.items.filter((i) => i.role === 'tool');
          const commentarySteps = block.items.filter((i) => i.role !== 'tool' && i.text.trim());
          const stepCount = toolSteps.length || block.items.length;

          // Single tool step with no commentary and no error -> quiet borderless non-expandable line
          if (toolSteps.length === 1 && commentarySteps.length === 0 && toolSteps[0]!.toolStatus !== 'error') {
            const single = toolSteps[0]!;
            return (
              <div
                key={block.id}
                className="flex items-center gap-1.5 px-0.5 py-0.5 text-xs text-stone-500"
              >
                <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                <StepLineContent step={single} persona={persona} />
              </div>
            );
          }

          const contextSummary = summarizeMultiStepTargets(toolSteps, persona);

          return (
            <div key={block.id} className="rounded-xl border border-stone-200/80 bg-[#FAF9F7] px-3 py-2 text-xs">
              <button
                type="button"
                onClick={() => setExpandedTool(isOpen ? null : block.id)}
                className="flex w-full items-center justify-between gap-2 text-left text-stone-700"
              >
                <span className="min-w-0 truncate font-semibold text-stone-800">
                  {stepCount === 1
                    ? friendlyToolLabel(toolSteps[0]?.toolName)
                    : `${stepCount} steps`}
                  {contextSummary && (
                    <span className="font-normal text-stone-500"> · {contextSummary}</span>
                  )}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-stone-500 transition-transform duration-150 ${
                    isOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>
              {isOpen && (
                <div className="mt-2 space-y-1.5 border-t border-stone-200/70 pt-2 text-xs text-stone-600">
                  {block.items.map((step) =>
                    step.role === 'tool' ? (
                      <div key={step.id} className="flex items-center gap-1.5">
                        {step.toolStatus === 'error' ? (
                          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-600" />
                        ) : (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                        )}
                        <StepLineContent step={step} persona={persona} />
                      </div>
                    ) : (
                      <p key={step.id} className="text-[11.5px] leading-relaxed text-stone-500">
                        {step.text}
                      </p>
                    ),
                  )}
                </div>
              )}
            </div>
          );
        }

        const entry = block.entry;
        if (entry.role === 'user') {
          if (entry.checkRepair) {
            return (
              <CheckRepairLine
                key={entry.id}
                failedChecks={entry.checkRepair.failedChecks}
                showDetail={persona === 'developer'}
              />
            );
          }
          if (entry.pageRequest) {
            const livePr = pageRequestsMap[entry.pageRequest.pageRequestId] ?? entry.pageRequest;
            return (
              <NewPageCard
                key={entry.id}
                pageRequest={livePr}
                liveVisibility={liveVisibilityByRoute.get(livePr.route)}
                persona={persona}
                canEdit={canEdit}
                spendCapped={spendCapped}
                onNavigateRoute={onNavigateRoute}
                onRetry={onRetry}
                onDelete={onDelete}
              />
            );
          }
          const parsed = parseUserMessageDisplay(entry.text);
          return (
            <div key={entry.id} className="flex flex-col items-end gap-1">
              <UserMessageBadges badges={parsed.badges} email={parsed.email} />
              {parsed.images.length > 0 && (
                <UserMessageAttachments
                  sessionId={sessionId}
                  images={parsed.images}
                  align="end"
                  onOpenImage={onOpenImage}
                />
              )}
              <div className="max-w-[85%] rounded-2xl rounded-tr-sm [overflow-wrap:anywhere] bg-stone-900 px-3.5 py-2 text-sm text-white">
                <p className="whitespace-pre-wrap">{parsed.body}</p>
              </div>
            </div>
          );
        }

        if (entry.role === 'tool') {
          if (entry.helpOffer) return <OpenHelpCard key={entry.id} summary={entry.helpOffer.summary} />;
          if (entry.editProposal) {
            return (
              <EditProposalCard
                key={entry.id}
                proposal={entry.editProposal}
                isBrowseOnly={isBrowseOnly}
                onStartEditing={onStartEditingFromProposal}
              />
            );
          }
          if (entry.pageRequest) {
            const livePr = pageRequestsMap[entry.pageRequest.pageRequestId] ?? entry.pageRequest;
            return (
              <NewPageCard
                key={entry.id}
                pageRequest={livePr}
                liveVisibility={liveVisibilityByRoute.get(livePr.route)}
                persona={persona}
                canEdit={canEdit}
                spendCapped={spendCapped}
                onNavigateRoute={onNavigateRoute}
                onRetry={onRetry}
                onDelete={onDelete}
              />
            );
          }

          // Developer mode: only make 1-step expandable when there is genuine non-redundant output
          if (!hasExpandableDevOutput(entry)) {
            return (
              <div
                key={entry.id}
                className="flex items-center gap-1.5 px-0.5 py-0.5 text-xs text-stone-500"
              >
                <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                <StepLineContent step={entry} persona={persona} />
              </div>
            );
          }

          const isOpen = expandedTool === entry.id;
          return (
            <div key={entry.id} className="rounded-xl border border-stone-200/80 bg-[#FAF9F7] px-3 py-2 text-xs">
              <button
                type="button"
                onClick={() => setExpandedTool(isOpen ? null : entry.id)}
                className="flex w-full items-center justify-between gap-2 text-left text-stone-700"
              >
                <span className="flex min-w-0 flex-1 items-center gap-1.5 font-semibold text-stone-800">
                  <StepLineContent step={entry} persona={persona} />
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-stone-500 transition-transform duration-150 ${
                    isOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>
              {isOpen && entry.toolOutput && (
                <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap rounded-lg border border-stone-200/80 bg-white px-2.5 py-2 font-mono text-[11px] leading-relaxed text-stone-600">
                  {entry.toolOutput}
                </pre>
              )}
            </div>
          );
        }

        return (
          <div key={entry.id}>
            <ChatMessageContent
              text={entry.text}
              onNavigateRoute={onNavigateRoute}
              knownRoutes={knownRoutes}
              astroBase={astroBase}
            />
          </div>
        );
      })}
    </>
  );
});

export function friendlyToolLabel(name?: string): string {
  switch (name) {
    case 'read':
      return 'Read file';
    case 'edit':
    case 'write':
      return 'Updated file';
    case 'create_page':
      return 'Created starter page';
    case 'set_page_visibility':
      return 'Changed page visibility';
    case 'rename_session':
      return 'Renamed thread';
    case 'bash':
      return 'Ran command';
    case 'process_image':
      return 'Optimized image';
    case 'screenshot_page':
      return 'Inspected page layout';
    case 'run_checks':
      return 'Checked site health';
    case 'propose_edit':
      return 'Prepared edit plan';
    default:
      return name || 'Step';
  }
}
