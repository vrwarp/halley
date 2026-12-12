/**
 * Contracts for moving a draft between the normal and the improved workspaces host
 * (docs/self-improvement.md, "Draft moves"). Used by the control plane and by the supervisor.
 */
import { z } from 'zod';
import { WorkspaceSideSchema } from './protocol.js';

const HALLEY_BRANCH = z.string().regex(/^halley\/[A-Za-z0-9][A-Za-z0-9._-]*$/, 'expected a halley/* branch');
const FULL_SHA = z.string().regex(/^[0-9a-f]{40}$/, 'expected a full commit id');

/** `POST /api/sessions/:id/move` (browser to control plane). */
export const MoveSessionRequestSchema = z.object({ to: WorkspaceSideSchema });
export type MoveSessionRequest = z.infer<typeof MoveSessionRequestSchema>;

/** Response header of the supervisor's `GET /api/sessions/:id/export`: the workspace's HEAD commit. */
export const MOVE_EXPORT_HEAD_HEADER = 'x-halley-head-sha';
/** Content type of a workspace export (a plain tar stream holding `workspace/` and `state/`). */
export const MOVE_EXPORT_CONTENT_TYPE = 'application/x-tar';

/** Query of the supervisor's `POST /api/sessions/:id/import` (the body is the tar stream). */
export const ImportWorkspaceQuerySchema = z.object({
  /** The HEAD the imported workspace must have; the import is refused and removed otherwise. */
  headSha: FULL_SHA,
  /** `1`: a workspace already on this host under that id is stale and is replaced. */
  replace: z.enum(['0', '1']).optional(),
});

/** What the conversation store looked like after an import. */
export const ConversationStoreStateSchema = z.enum(['ok', 'missing']);
export type ConversationStoreState = z.infer<typeof ConversationStoreStateSchema>;

export const ImportWorkspaceResponseSchema = z.object({
  ok: z.literal(true),
  headSha: FULL_SHA,
  conversationStore: ConversationStoreStateSchema,
});
export type ImportWorkspaceResponse = z.infer<typeof ImportWorkspaceResponseSchema>;

/** Supervisor `POST /api/sessions/:id/create-from-branch`: a workspace from a backed-up branch. */
export const CreateFromBranchRequestSchema = z.object({
  /** Branch in the control plane's mirror holding the draft's files. */
  branch: HALLEY_BRANCH,
  /** Commit to start from; must be on `branch`. */
  sha: FULL_SHA,
  /** Branch the new workspace works on (may equal `branch`). */
  workingBranch: HALLEY_BRANCH,
  baseBranch: z.string().min(1),
  /** Written to `state/handoff-context.txt`, so the new conversation starts from it. */
  handoffNote: z.string().max(40_000).optional(),
  /** A workspace already on this host under that id is stale and is replaced. */
  replace: z.boolean().optional(),
});
export type CreateFromBranchRequest = z.infer<typeof CreateFromBranchRequestSchema>;

export const CreateFromBranchResponseSchema = z.object({ ok: z.literal(true), headSha: FULL_SHA });

/** Where the text of a handoff note came from, in the order they are tried. */
export const HANDOFF_SOURCES = ['capture', 'export', 'salvage', 'git'] as const;
export const HandoffSourceSchema = z.enum(HANDOFF_SOURCES);
export type HandoffSource = z.infer<typeof HandoffSourceSchema>;

/** Why a handoff note was written. */
export const HandoffReasonSchema = z.enum(['move', 'canary_down', 'drill', 'switched_off']);
export type HandoffReason = z.infer<typeof HandoffReasonSchema>;

/** Result of the move drill run after a build goes live. */
export const MoveDrillResultSchema = z.object({
  ok: z.boolean(),
  steps: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string() })),
});
export type MoveDrillResult = z.infer<typeof MoveDrillResultSchema>;
