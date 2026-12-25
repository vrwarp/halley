import path from 'node:path';
import type { Hono } from 'hono';
import { ensureGitRerere, runLockedGit } from '../checkpoints-and-git.js';
import { pathExists } from '../fs-util.js';
import { ignore, readJsonBodyOrEmpty } from '../log.js';
import { computeDependencyHash, readNodeModulesMeta } from '../nm-cache.js';
import type { RunnerContext } from '../runner-context.js';

/**
 * Session control from the supervisor / control plane: token, astro restart, warm-slot claim,
 * read-only, persona, owner. Registered by createRunner (see RunnerContext).
 */
export function registerSessionRoutes(app: Hono, ctx: RunnerContext): void {
  const {
    config,
    REPO_ROOT,
    STATE_DIR,
    BASE_BRANCH,
    gitIdentity,
    savePersistedSessionMeta,
    saveMetaLogged,
    cancelSpeculativeVerify,
    broadcast,
    astroManager,
    runnerNmCache,
  } = ctx;
  app.post('/internal/token', async (c) => {
    const body = (await readJsonBodyOrEmpty(c)) as {
      workspaceToken?: string;
      hostSecret?: string;
    };
    if (body.hostSecret?.trim()) {
      ctx.activeHostSecret = body.hostSecret.trim();
    }
    if (!body.workspaceToken || !body.workspaceToken.trim()) {
      return c.json({ error: 'Missing workspaceToken' }, 400);
    }
    ctx.workspaceToken = body.workspaceToken.trim();
    return c.json({ ok: true });
  });

  app.post('/internal/astro/restart', async (c) => {
    const ownedPause = !ctx.currentPreviewPaused;
    if (ownedPause) {
      ctx.currentPreviewPaused = true;
      ctx.currentPreviewPauseReason = 'Restarting preview server…';
      broadcast({ type: 'preview_paused', paused: true, reason: 'Restarting preview server…' });
    }
    try {
      await astroManager.restart();
    } finally {
      if (ownedPause) {
        ctx.currentPreviewPaused = false;
        ctx.currentPreviewPauseReason = undefined;
        broadcast({ type: 'preview_paused', paused: false });
      }
    }
    const astro = astroManager.getStatus();
    return c.json({
      ok: true,
      astroReady: astro.ready,
      astroState: astro.state,
    });
  });

  async function applyRuntimeModelConfig(
    cfg: import('@halley/shared').RuntimeModelConfigDto | undefined,
  ): Promise<void> {
    if (!cfg) return;
    if (cfg.configVersion < ctx.modelConfigVersion) return;
    ctx.modelConfigVersion = cfg.configVersion;
    ctx.MODEL_PROVIDER = cfg.modelProvider;
    ctx.MODEL_ID = cfg.modelId;
    ctx.CONFLICT_MODEL = cfg.conflictModelId;
    ctx.ESCALATION_MODEL = cfg.escalationModelId;
    ctx.THINKING_LEVEL = cfg.thinkingLevel;
    ctx.CONFLICT_THINKING_LEVEL = cfg.conflictThinkingLevel ?? cfg.thinkingLevel;
    await ctx.piRuntime?.updateDefaultModel?.(cfg);
  }

  app.post('/internal/model-config', async (c) => {
    const body = (await c.req.json()) as {
      modelConfig?: import('@halley/shared').RuntimeModelConfigDto;
    };
    if (!body.modelConfig) {
      return c.json({ error: 'Missing modelConfig' }, 400);
    }
    await applyRuntimeModelConfig(body.modelConfig);
    return c.json({ ok: true, configVersion: ctx.modelConfigVersion });
  });

  /**
   * Binds a pre-warmed standby workspace to a real user session.
   * When `syncFromMirror` is false (normal case since supervisor recycles standby slots when
   * `origin/main` advances), performs a zero-file-churn `git symbolic-ref` branch rename so
   * Chokidar fires zero events and pre-rendered Vite/Tailwind JIT caches stay hot!
   */
  app.post('/internal/claim', async (c) => {
    const body = (await c.req.json()) as {
      workingBranch: string;
      baseBranch?: string;
      editorName?: string;
      editorEmail?: string;
      persona?: 'non-technical' | 'developer';
      readOnly?: boolean;
      browseOnly?: boolean;
      syncFromMirror?: boolean;
      mirrorPath?: string;
      workspaceToken?: string;
      hostSecret?: string;
      modelConfig?: import('@halley/shared').RuntimeModelConfigDto;
    };

    if (body.workspaceToken?.trim()) {
      ctx.workspaceToken = body.workspaceToken.trim();
    }
    if (body.hostSecret?.trim()) {
      ctx.activeHostSecret = body.hostSecret.trim();
    }
    if (body.modelConfig) {
      await applyRuntimeModelConfig(body.modelConfig);
    }

    const targetBaseBranch = body.baseBranch || BASE_BRANCH;
    const mirrorPath = body.mirrorPath || config.mirrorPath;
    let needsAstroRestart = false;

    if (body.syncFromMirror) {
      const hasMirror = await pathExists(path.join(mirrorPath, 'HEAD'), 'runner: probe git mirror');
      if (hasMirror) {
        const oldHead = (await runLockedGit(REPO_ROOT, ['rev-parse', 'HEAD'])).stdout.trim();
        await runLockedGit(
          REPO_ROOT,
          ['fetch', mirrorPath, `+refs/heads/${targetBaseBranch}:refs/remotes/origin/${targetBaseBranch}`],
          undefined,
          30_000,
        );
        const changedStatusOut = await runLockedGit(REPO_ROOT, [
          'diff',
          '--name-status',
          oldHead,
          `origin/${targetBaseBranch}`,
        ]);
        const changedList: string[] = [];
        let deletedSourceFile = false;
        const CLAIM_SOURCE_RE = /\.(?:astro|mdx?|tsx?|jsx?|mjs|cjs|css|scss|sass|less|vue|svelte)$/i;
        const CLAIM_CONTENT_CONFIG_RE =
          /^src\/content(?:\.config|\/config)\.(?:mjs|mts|cjs|cts|js|ts)$/i;
        for (const rawLine of changedStatusOut.stdout.split(/\r?\n/)) {
          if (!rawLine) continue;
          const parts = rawLine.split('\t');
          const status = parts[0] ?? '';
          const paths = parts.slice(1).filter(Boolean);
          changedList.push(...paths);
          if ((status === 'D' || status.startsWith('R')) && paths[0] && CLAIM_SOURCE_RE.test(paths[0])) {
            deletedSourceFile = true;
          }
        }

        const touchedDepFiles = changedList.some(
          (f) =>
            f === 'package.json' ||
            f === 'package-lock.json' ||
            f === 'pnpm-lock.yaml' ||
            f === '.npmrc',
        );
        const changedConfig =
          deletedSourceFile ||
          changedList.some((f) => f.startsWith('astro.config.') || CLAIM_CONTENT_CONFIG_RE.test(f));
        if (changedConfig) {
          needsAstroRestart = true;
          await astroManager.pause().catch((e) => ignore(e, 'runner: pause astro dev before config change'));
        }

        await runLockedGit(REPO_ROOT, [
          'checkout',
          '-B',
          body.workingBranch,
          `origin/${targetBaseBranch}`,
        ]);

        if (touchedDepFiles) {
          const [nextHash, nmMeta] = await Promise.all([
            computeDependencyHash(REPO_ROOT),
            readNodeModulesMeta(STATE_DIR),
          ]);
          if (nextHash && (!nmMeta || nmMeta.hash !== nextHash || nmMeta.integrity)) {
            needsAstroRestart = true;
            await astroManager.pause().catch((e) => ignore(e, 'runner: pause astro dev before dependency change'));
            await runnerNmCache.ensureSessionNodeModules({
              workspaceDir: REPO_ROOT,
              stateDir: STATE_DIR,
              devLocalRepo: config.devLocalRepo,
            });
          }
        }
        await ctx.piRuntime?.reloadAgentsMd().catch((e) => ignore(e, 'runner: reload AGENTS.md'));
      } else {
        const curSha = (await runLockedGit(REPO_ROOT, ['rev-parse', 'HEAD'])).stdout.trim();
        await runLockedGit(REPO_ROOT, ['update-ref', `refs/heads/${body.workingBranch}`, curSha]);
        await runLockedGit(REPO_ROOT, ['symbolic-ref', 'HEAD', `refs/heads/${body.workingBranch}`]);
      }
    } else {
      // Zero working-tree churn branch rename
      const curSha = (await runLockedGit(REPO_ROOT, ['rev-parse', 'HEAD'])).stdout.trim();
      await runLockedGit(REPO_ROOT, ['update-ref', `refs/heads/${body.workingBranch}`, curSha]);
      await runLockedGit(REPO_ROOT, ['symbolic-ref', 'HEAD', `refs/heads/${body.workingBranch}`]);
    }

    if (needsAstroRestart) {
      await astroManager.restart().catch((e) => ignore(e, 'runner: restart astro dev after claim'));
    }

    await ensureGitRerere(REPO_ROOT).catch((e) => ignore(e, 'runner: enable git rerere'));
    ctx.baseSha = (await runLockedGit(REPO_ROOT, ['rev-parse', 'HEAD'])).stdout.trim();
    if (body.editorName) gitIdentity.editorName = body.editorName;
    if (body.editorEmail) gitIdentity.editorEmail = body.editorEmail;
    if (body.persona === 'developer' || body.persona === 'non-technical') {
      ctx.persona = body.persona;
    }
    if (typeof body.readOnly === 'boolean') {
      ctx.readOnly = body.readOnly;
    }
    if (typeof body.browseOnly === 'boolean') {
      ctx.browseOnly = body.browseOnly;
    }
    await savePersistedSessionMeta();

    const astroStatus = astroManager.getStatus();
    return c.json({
      ok: true,
      baseSha: ctx.baseSha,
      originalBase: astroStatus.originalBase || ctx.originalBase,
      previewBase: astroStatus.previewBase || ctx.previewBase,
    });
  });

  app.post('/internal/promote', async (c) => {
    if (ctx.readOnly) return c.json({ error: 'Read-only' }, 403);
    const body = (await readJsonBodyOrEmpty(c)) as { workingBranch?: string };
    const workingBranch = body.workingBranch?.trim();
    if (!workingBranch) return c.json({ error: 'Missing workingBranch' }, 400);

    // Rename the current branch cleanly without touching the working tree
    const curBranchRes = await runLockedGit(REPO_ROOT, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const curBranch = curBranchRes.stdout.trim();
    if (curBranch && curBranch !== 'HEAD' && curBranch !== workingBranch) {
      const renameRes = await runLockedGit(REPO_ROOT, ['branch', '-m', curBranch, workingBranch]);
      if (renameRes.code !== 0) {
        const headSha = (await runLockedGit(REPO_ROOT, ['rev-parse', 'HEAD'])).stdout.trim();
        await runLockedGit(REPO_ROOT, ['update-ref', `refs/heads/${workingBranch}`, headSha]);
        await runLockedGit(REPO_ROOT, ['symbolic-ref', 'HEAD', `refs/heads/${workingBranch}`]);
      }
    } else if (!curBranch || curBranch === 'HEAD') {
      const headSha = (await runLockedGit(REPO_ROOT, ['rev-parse', 'HEAD'])).stdout.trim();
      await runLockedGit(REPO_ROOT, ['update-ref', `refs/heads/${workingBranch}`, headSha]);
      await runLockedGit(REPO_ROOT, ['symbolic-ref', 'HEAD', `refs/heads/${workingBranch}`]);
    }

    ctx.browseOnly = false;
    await savePersistedSessionMeta();
    return c.json({ ok: true, workingBranch, browseOnly: false });
  });

  app.post('/internal/promote/apply', async (c) => {
    if (ctx.readOnly || ctx.browseOnly) return c.json({ error: 'Session is not editable' }, 403);
    const body = (await readJsonBodyOrEmpty(c)) as { applyPrompt?: string };
    const applyPrompt = body.applyPrompt?.trim();
    if (!applyPrompt) return c.json({ error: 'Missing applyPrompt' }, 400);
    if (!ctx.piRuntime) return c.json({ error: 'AI runtime not ready' }, 503);
    await ctx.piRuntime.submitUserInput({
      requestId: ctx.randomUUID(),
      text: applyPrompt,
      contextChips: [],
      attachments: [],
      googleResources: [],
    });
    return c.json({ ok: true });
  });

  app.post('/internal/read-only', async (c) => {
    const body = (await c.req.json()) as { readOnly: boolean };
    ctx.readOnly = Boolean(body.readOnly);
    if (ctx.readOnly) cancelSpeculativeVerify();
    await saveMetaLogged('state change');
    return c.json({ ok: true, readOnly: ctx.readOnly });
  });

  app.post('/internal/persona', async (c) => {
    const body = (await c.req.json()) as { persona?: string };
    ctx.persona = body.persona === 'developer' ? 'developer' : 'non-technical';
    await saveMetaLogged('state change');
    return c.json({ ok: true, persona: ctx.persona });
  });

  app.post('/internal/owner', async (c) => {
    const body = (await c.req.json()) as {
      editorName?: string;
      editorEmail?: string;
      persona?: string;
    };
    if (body.editorName?.trim()) gitIdentity.editorName = body.editorName.trim();
    if (body.editorEmail?.trim()) gitIdentity.editorEmail = body.editorEmail.trim();
    if (body.persona === 'developer' || body.persona === 'non-technical') {
      ctx.persona = body.persona;
    }
    await saveMetaLogged('state change');
    return c.json({ ok: true });
  });
}
