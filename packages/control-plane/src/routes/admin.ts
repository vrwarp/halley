import { AdminAllowlistCreateSchema, AdminGrantExtraSchema, AdminSpendCapSchema, AdminUserRoleSchema } from '@halley/shared';
import { readJsonObject } from '../http-body.js';
import { logger, recentLogLines } from '../log.js';
import { type App, type ControlPlaneContext } from '../control-plane-context.js';

/** Registers the admin (users, allowlist, spend caps, optimize advisor). */
export function register(app: App, ctx: ControlPlaneContext) {
  const { config, db, auth, driver, optimizeService, evictUserInaccessibleSockets } = ctx;
  // Admin routes
  app.get('/api/admin/overview', auth.requireAdmin, (c) => {
    return c.json({
      allowlist: db.listAllowlist(),
      users: db.listUsers(),
      dailyCapUsd: db.getDailyCapUsd(),
      todaySpend: db.listTodaySpendByUser(),
      spendByPurpose: db.listTodaySpendByPurpose(),
      sessions: db.listSessions().map((s) => db.toSessionDto(s, c.get('user'))),
    });
  });

  app.post('/api/admin/allowlist', auth.requireAdmin, async (c) => {
    const rawBody = await readJsonObject(c);
    const parsed = AdminAllowlistCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid allowlist entry' }, 400);
    }
    const entry = db.addAllowlist(parsed.data.kind, parsed.data.value, c.get('user').email, parsed.data.role ?? 'editor');
    return c.json({ entry }, 201);
  });

  app.delete('/api/admin/allowlist/:id', auth.requireAdmin, (c) => {
    db.removeAllowlist(c.req.param('id')!);
    return c.json({ ok: true });
  });

  app.post('/api/admin/cap', auth.requireAdmin, async (c) => {
    const rawBody = await readJsonObject(c);
    const parsed = AdminSpendCapSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid daily cap' }, 400);
    }
    db.setDailyCapUsd(parsed.data.dailyCapUsd);
    return c.json({ dailyCapUsd: db.getDailyCapUsd() });
  });

  app.post('/api/admin/users/:id/grant-extra', auth.requireAdmin, async (c) => {
    const rawBody = await readJsonObject(c);
    const parsed = AdminGrantExtraSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid extra allowance' }, 400);
    }
    db.grantExtraSpend(c.req.param('id')!, parsed.data.extraUsd ?? 10);
    return c.json({ ok: true });
  });

  app.post('/api/admin/users/:id/admin', auth.requireAdmin, async (c) => {
    const body = (await c.req.json()) as { isAdmin: boolean };
    db.setUserAdmin(c.req.param('id')!, Boolean(body.isAdmin));
    return c.json({ ok: true });
  });

  app.post('/api/admin/users/:id/role', auth.requireAdmin, async (c) => {
    const rawBody = await readJsonObject(c);
    const parsed = AdminUserRoleSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid role' }, 400);
    }
    const targetId = c.req.param('id')!;
    const result = db.setUserRole(targetId, parsed.data.role);
    if (!result.ok) {
      return c.json({ error: result.error }, result.error === 'User not found' ? 404 : 400);
    }
    evictUserInaccessibleSockets(targetId);
    return c.json({ ok: true, user: result.user });
  });

  app.post('/api/admin/sessions/:id/sleep', auth.requireAdmin, async (c) => {
    const s = db.getVisibleSession(c.req.param('id')!, c.get('user'));
    if (!s) return c.json({ error: 'Not found' }, 404);
    await driver.stop(s);
    return c.json({ ok: true });
  });

  // Optimize Astro (Admin-only Halley Readiness & Speed Advisor)
  app.get('/api/admin/optimize/latest', auth.requireAdmin, (c) => {
    return c.json(optimizeService.getLatestOverview());
  });

  app.post('/api/admin/optimize/scan', auth.requireAdmin, async (c) => {
    const body = (await readJsonObject(c)) as { force?: boolean };
    try {
      const report = await optimizeService.runStaticScan({ force: Boolean(body.force) });
      const activeModels = ctx.modelConfigStore.getActive();
      return c.json({
        report,
        defaultModelId: activeModels.modelId,
        escalationModelId: activeModels.escalationModelId,
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to scan repository' },
        500,
      );
    }
  });

  app.post('/api/admin/optimize/ai-estimate', auth.requireAdmin, async (c) => {
    const body = (await readJsonObject(c)) as { sha?: string };
    if (!body.sha) return c.json({ error: 'Missing sha' }, 400);
    try {
      const estimate = await optimizeService.estimateDeepAiReview(body.sha, c.get('user'));
      return c.json({ estimate });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to estimate Deep AI Review' },
        400,
      );
    }
  });

  app.post('/api/admin/optimize/ai-review', auth.requireAdmin, async (c) => {
    const body = (await readJsonObject(c)) as { sha?: string };
    if (!body.sha) return c.json({ error: 'Missing sha' }, 400);
    try {
      const report = await optimizeService.runDeepAiReview(body.sha, c.get('user'));
      return c.json({ report });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Deep AI Review failed' },
        400,
      );
    }
  });

  app.post('/api/admin/optimize/workflow-branch', auth.requireAdmin, async (c) => {
    const body = (await readJsonObject(c)) as { sha?: string; findingIds?: string[] };
    if (!body.sha || !Array.isArray(body.findingIds)) {
      return c.json({ error: 'Missing sha or findingIds' }, 400);
    }
    try {
      const result = await optimizeService.createWorkflowBranch(c.get('user'), {
        sha: body.sha,
        findingIds: body.findingIds.map(String),
      });
      return c.json({ result }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Failed to create the workflow branch' }, 400);
    }
  });

  app.post('/api/admin/optimize/create-draft', auth.requireAdmin, async (c) => {
    const body = (await readJsonObject(c)) as {
      sha?: string;
      findingIds?: string[];
      useEscalationModel?: boolean;
      title?: string;
    };
    if (!body.sha || !Array.isArray(body.findingIds)) {
      return c.json({ error: 'Missing sha or findingIds' }, 400);
    }
    try {
      const session = await optimizeService.createOptimizationDraft(c.get('user'), {
        sha: body.sha,
        findingIds: body.findingIds,
        useEscalationModel: body.useEscalationModel,
        title: body.title,
      });
      return c.json({ session }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to create Optimization Draft' },
        400,
      );
    }
  });

  // Recent log lines of the control plane and the developer, for an admin without access to the server
  app.get('/api/admin/logs', auth.requireAdmin, async (c) => {
    const now = new Date(ctx.clock.now()).toISOString();
    const out = [
      `Halley logs, downloaded ${now}. The most recent lines of each service, oldest first.`,
      'Keys and tokens are blanked. It can still hold names, email addresses and the text of reports: share it with care.',
      '',
      '=== control plane ===',
      ...recentLogLines(),
    ];
    const improvements = ctx.improvements;
    if (improvements?.level === 'full' && improvements.developerClient.logs) {
      const lines = await improvements.developerClient.logs();
      out.push('', '=== developer ===', ...(lines ?? ['(the developer did not answer)']));
    }
    logger.info('admin: logs downloaded', { userId: c.get('user').id });
    return new Response(`${out.join('\n')}\n`, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="halley-logs-${now.slice(0, 19).replace(/[:T]/g, '-')}.txt"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // Runtime Model & Provider Switcher (SQLite-persisted, applied live to all active & warm runners)
  app.get('/api/admin/models', auth.requireAdmin, async (c) => {
    const force = c.req.query('refresh') === 'true';
    const goState = await ctx.modelCatalog.ensureGoCatalogFresh({ force });
    return c.json({
      active: ctx.modelConfigStore.getActive(),
      envDefaults: ctx.modelConfigStore.getEnvDefaults(),
      isOverridden: ctx.modelConfigStore.getIsOverridden(),
      providers: {
        anthropic: {
          configured: Boolean(config.anthropicApiKey),
          models: ctx.modelCatalog.getAnthropicModels(),
        },
        'opencode-go': {
          configured: Boolean(config.opencodeApiKey),
          models: goState.models,
          catalogSource: goState.catalogSource,
          fetchedAt: goState.fetchedAt,
          ...(goState.lastError ? { lastError: goState.lastError } : {}),
        },
      },
    });
  });

  app.put('/api/admin/models', auth.requireAdmin, async (c) => {
    const { UpdateRuntimeModelConfigRequestSchema, parseModelRef } = await import('@halley/shared');
    const raw = await readJsonObject(c);
    const parsed = UpdateRuntimeModelConfigRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') },
        400,
      );
    }
    const nextReq = parsed.data;
    await ctx.modelCatalog.ensureGoCatalogFresh();

    for (const [role, val] of [
      ['Chat model', nextReq.modelId],
      ['Conflict model', nextReq.conflictModelId],
      ['Escalation model', nextReq.escalationModelId],
    ] as const) {
      let ref;
      try {
        ref = parseModelRef(val, nextReq.modelProvider);
      } catch (err) {
        return c.json({ error: `${role}: ${err instanceof Error ? err.message : String(err)}` }, 400);
      }
      if (ref.provider === 'anthropic' && !config.anthropicApiKey) {
        return c.json({ error: `${role}: ANTHROPIC_API_KEY is not configured on the server.` }, 400);
      }
      if (ref.provider === 'opencode-go' && !config.opencodeApiKey) {
        return c.json({ error: `${role}: OPENCODE_API_KEY is not configured on the server.` }, 400);
      }
      if (!ctx.modelCatalog.isVisionModel(ref)) {
        return c.json(
          { error: `${role}: "${ref.provider}/${ref.modelId}" is not a vision-enabled model in the active catalog.` },
          400,
        );
      }
    }

    const active = ctx.modelConfigStore.update(nextReq);
    const propagation = (await driver.broadcastModelConfig?.(active)) ?? {
      updatedSessions: 0,
      updatedWarmSlots: 0,
    };
    return c.json({ ok: true, active, isOverridden: true, propagation });
  });

  app.delete('/api/admin/models', auth.requireAdmin, async (c) => {
    const active = ctx.modelConfigStore.reset();
    const propagation = (await driver.broadcastModelConfig?.(active)) ?? {
      updatedSessions: 0,
      updatedWarmSlots: 0,
    };
    return c.json({ ok: true, active, isOverridden: false, propagation });
  });
}
