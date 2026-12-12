/**
 * The explicit, typed context route modules receive from the composition root
 * (createControlPlane in index.ts). Each module exports `register(app, ctx)`.
 */
import type { BootProgressDto, ChatServerMessage, UserDto } from '@halley/shared';
import type { Context, Hono } from 'hono';
import type { WebSocket } from 'ws';
import type { AuthService } from './auth/google.js';
import type { Clock, ControlPlaneDeps, IdGenerator } from './clock.js';
import type { HalleyConfig } from './config.js';
import type { ControlPlaneDb, SessionRecord } from './db.js';
import type { WorkspaceDriver } from './drivers/workspace-driver.js';
import type { RoutingWorkspaceDriver } from './drivers/routing-driver.js';
import type { WorkspaceHostDriver } from './drivers/workspace-host-driver.js';
import type { GitHubService } from './github/client.js';
import type { EmailService } from './email/service.js';
import type { ImprovementsService } from './improvements/service.js';
import type { GoogleResourceService } from './google-resources.js';
import type { createPreviewProxy } from './proxy/preview-proxy.js';
import type { ModelCatalogService, RuntimeModelConfigStore } from './proxy/model-catalog.js';
import type { OptimizeService } from './routes/optimize.js';
import type { PublishService } from './routes/publish.js';
import type { RunnerClient } from './runner-client.js';
import type { ScreenshotService } from './screenshot-service.js';
import type { SessionSafetyService } from './session-safety.js';
import type { PublishSnapshotService } from './publish-snapshots.js';
import type { DraftMoveService } from './moves.js';
import type { NextBundle } from './next-static.js';

export type Env = {
  Variables: {
    user: UserDto;
  };
};

export type App = Hono<Env>;

/** Pre-PR publish steps: the draft must not change under the checks, so the editor is locked. */
export const PUBLISH_LOCKED_STATES = new Set(['rebasing', 'resolving_conflicts', 'verifying', 'pushing_pr']);

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'edit'
  );
}

/** Inputs of an Undo draft's revert-start, persisted until it succeeds (editor_sessions.revert_pending_json). */
export interface PendingRevert {
  shas: string[];
  targetTitle: string;
  srcSessionId: string | null;
}

export type SessionEditCheck =
  | { error: string; status: 404 | 403 | 409; session?: undefined; user?: undefined }
  | { session: SessionRecord; user: UserDto; error?: undefined; status?: undefined };

export interface ControlPlaneContext {
  config: HalleyConfig;
  deps: ControlPlaneDeps;
  clock: Clock;
  randomUUID: IdGenerator;
  nowIso: () => string;
  /** Workspace-runner fetch through the injected transport (adds correlation headers). */
  runnerFetch: RunnerClient['runnerFetch'];
  db: ControlPlaneDb;
  auth: AuthService;
  github: GitHubService;
  /** The built-in supervisor driver, or null when a custom driver was injected. */
  hostDriver: WorkspaceHostDriver | null;
  /**
   * The normal/canary router, only when `HALLEY_IMPROVEMENTS=full` and no custom driver was
   * injected; `driver` is then this same object.
   */
  routingDriver: RoutingWorkspaceDriver | null;
  driver: WorkspaceDriver;
  /** Branch backup after checkpoints and transcript capture after agent turns. */
  sessionSafety: SessionSafetyService;
  /** Open chat sockets per session (entries are removed with their last socket). */
  browserWsBySession: Map<string, Set<WebSocket>>;
  /** Maps each open chat socket to its authenticated userId (for mid-session role-demotion eviction). */
  browserWsUserBySocket: WeakMap<WebSocket, string>;
  /** Immediately closes open chat sockets belonging to `userId` for sessions they can no longer view. */
  evictUserInaccessibleSockets: (userId: string) => void;
  broadcastToSession: (sessionId: string, msg: ChatServerMessage) => void;
  enrichSessionDto: (
    s: SessionRecord,
    user: UserDto,
    commentSummary?: { count: number; lastComment: import('@halley/shared').ProposalLastCommentDto | null },
  ) => ReturnType<ControlPlaneDb['toSessionDto']> & {
    astroReady: boolean;
    bootProgress: BootProgressDto | null;
    proposalCommentCount?: number;
    proposalLastComment?: import('@halley/shared').ProposalLastCommentDto | null;
  };
  convertAndBroadcastIfRevert: (sessionId: string) => ReturnType<ControlPlaneDb['convertRevertSession']>;
  publishService: PublishService;
  optimizeService: OptimizeService;
  screenshotService: ScreenshotService;
  publishSnapshots: PublishSnapshotService;
  googleResources: GoogleResourceService;
  modelCatalog: ModelCatalogService;
  modelConfigStore: RuntimeModelConfigStore;
  /** Email intake (set right after the context is built). */
  email?: EmailService;
  /** Self-improvement; absent when `HALLEY_IMPROVEMENTS=off`. */
  improvements?: ImprovementsService;
  /** Draft moves between the normal and the improved side (set by routes/moves.ts). */
  moves?: DraftMoveService;
  /** The improved UI's web bundle under `/next/` (set by next-static.ts). */
  nextBundle?: NextBundle;
  /** Owner/admin check for routes that change a draft (409 if contributor proposal is locked for review). */
  requireSessionEdit: (c: Context<Env>) => Promise<SessionEditCheck>;
  /** Decoupled publish check: owner (if editor), reviewer on submitted proposal, or staff editor/admin. */
  requireSessionPublish: (c: Context<Env>) => Promise<SessionEditCheck>;
  /** Allows either edit OR publish rights (used for publish-preflight sync routes). */
  requireSessionPublishOrEdit: (c: Context<Env>) => Promise<SessionEditCheck>;
  /** Bounded sessionId -> dismissed newBaseSha map so sync/dismiss works even against older workspace runners. */
  dismissedMergeReviews: Map<string, string>;
  recordDismissedMergeReview: (sessionId: string, newBaseSha: string) => void;
}

/** Values one route module produces for another (wired explicitly by the composition root). */
export interface ControlPlaneExtras {
  previewProxy: ReturnType<typeof createPreviewProxy>;
  resumePendingRevert: (sessionId: string) => Promise<string | null>;
}
