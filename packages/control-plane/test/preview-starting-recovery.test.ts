import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { WORKSPACE_HOST_PROTOCOL_VERSION } from '@halley/shared';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { WorkspaceHostDriver } from '../src/drivers/workspace-host-driver.js';
import { GitHubService } from '../src/github/client.js';
import { createControlPlane } from '../src/index.js';
import { STARTING_STATUS_HTML } from '../src/proxy/preview-proxy.js';

function extractInlineScript(html: string): string {
  const m = html.match(/<script>([\s\S]*?)<\/script>/i);
  if (!m?.[1]) throw new Error('No inline <script> found in STARTING_STATUS_HTML');
  return m[1];
}

describe('preview starting status self-recovery & cold-restart reconciliation', () => {
  it('serves STARTING_STATUS_HTML on 503, reloads on halley:reload or health readiness, and surfaces terminal astro crashes', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-preview-503-'));
    try {
      const driver: WorkspaceDriver = {
        ensureRunning: async () => ({
          runnerUrl: 'http://127.0.0.1:59999',
          astroUrl: 'http://127.0.0.1:59998', // closed port -> ECONNREFUSED
          astroBase: '/thecrossing.website',
          baseSha: 'abc1234',
        }),
        stop: async () => {},
        destroy: async () => {},
        duplicateWorkspace: async () => {},
        pushSessionBranch: async () => {},
        fetchIntoSession: async () => {},
      };
      const cfg = {
        ...loadConfig(),
        dataDir: tmp,
        allowedDomains: ['thecrossing.website'],
        devLoginEnabled: true,
      };
      const cp = createControlPlane(cfg, driver);
      try {
        const login = await cp.app.request('/api/auth/dev-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'editor@thecrossing.website', name: 'Editor' }),
        });
        const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
        const createRes = await cp.app.request('/api/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ title: 'mobile' }),
        });
        const { session } = (await createRes.json()) as { session: { id: string } };

        const previewRes = await cp.app.request(`/p/${session.id}/thecrossing.website/`, {
          headers: { Accept: 'text/html', Cookie: cookie },
        });
        expect(previewRes.status).toBe(503);
        const html = await previewRes.text();
        expect(html).toContain('Preview server is starting…');
        expect(html).toBe(STARTING_STATUS_HTML);

        const script = extractInlineScript(html);

        // 1) Reloads immediately when parent posts { type: 'halley:reload' }
        let msgListener: ((e: { origin: string; data: unknown }) => void) | null = null;
        const reload1 = vi.fn();
        const ctx1 = vm.createContext({
          location: {
            origin: 'https://halley.example.com',
            pathname: `/p/${session.id}/thecrossing.website/`,
            href: `https://halley.example.com/p/${session.id}/thecrossing.website/`,
            reload: reload1,
          },
          document: { getElementById: () => null, createElement: () => ({ addEventListener: () => {}, appendChild: () => {} }) },
          window: {
            addEventListener: (type: string, fn: (e: { origin: string; data: unknown }) => void) => {
              if (type === 'message') msgListener = fn;
            },
          },
          sessionStorage: { getItem: () => null, setItem: () => {} },
          fetch: vi.fn(),
          setTimeout: () => 1,
          Array,
          console,
        });
        vm.runInContext(script, ctx1);
        expect(msgListener).toBeTypeOf('function');
        msgListener!({ origin: 'https://evil.example.com', data: { type: 'halley:reload' } });
        expect(reload1).not.toHaveBeenCalled();
        msgListener!({ origin: 'https://halley.example.com', data: { type: 'halley:reload' } });
        expect(reload1).toHaveBeenCalledTimes(1);

        // 2) Auto-polls /p/<id>/__editor/health -> HEAD location.href and reloads once ready
        const timers: Array<() => void> = [];
        const reload2 = vi.fn();
        let astroReady = false;
        let astroState = 'starting';
        let headStatus = 503;
        const fetchMock = vi.fn(async (url: string, init?: { method?: string }) => {
          if (url === `/p/${session.id}/__editor/health`) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, astroReady, astroState }),
            };
          }
          if (init?.method === 'HEAD') {
            return { ok: headStatus < 400, status: headStatus };
          }
          throw new Error(`Unexpected fetch: ${url}`);
        });
        const store = new Map<string, string>();
        const ctx2 = vm.createContext({
          location: {
            origin: 'https://halley.example.com',
            pathname: `/p/${session.id}/thecrossing.website/`,
            href: `https://halley.example.com/p/${session.id}/thecrossing.website/`,
            reload: reload2,
          },
          document: { getElementById: () => null, createElement: () => ({ addEventListener: () => {}, appendChild: () => {} }) },
          window: { addEventListener: () => {} },
          sessionStorage: {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => store.set(k, v),
          },
          fetch: fetchMock,
          setTimeout: (fn: () => void) => {
            timers.push(fn);
            return timers.length;
          },
          Date,
          Math,
          Number,
          String,
          Boolean,
          Array,
          Promise,
          console,
        });
        vm.runInContext(script, ctx2);
        expect(timers.length).toBe(1);

        // Poll #1: astroReady is false -> schedules next poll without reloading
        timers.shift()!();
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
        expect(reload2).not.toHaveBeenCalled();
        expect(timers.length).toBe(1);

        // Poll #2: astroReady is true and HEAD returns 200 -> reloads!
        astroReady = true;
        astroState = 'ready';
        headStatus = 200;
        timers.shift()!();
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
        expect(reload2).toHaveBeenCalledTimes(1);

        // 3) Terminal astroState === 'crashed' stops polling and renders error card + Restart button
        const timers3: Array<() => void> = [];
        const appended: Array<{ tag: string; textContent?: string; children: unknown[]; click?: () => void }> = [];
        const statusRoot = {
          innerHTML: 'Preview server is starting…',
          appendChild: (el: { tag: string; textContent?: string; children: unknown[] }) => appended.push(el),
        };
        const fetchCrash = vi.fn(async (url: string) => {
          if (url === `/p/${session.id}/__editor/health`) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                ok: true,
                astroReady: false,
                astroState: 'crashed',
                logs: ['SyntaxError in astro.config.mjs'],
              }),
            };
          }
          if (url === `/api/sessions/${session.id}/restart`) {
            return { ok: true, status: 200, json: async () => ({}) };
          }
          throw new Error(`Unexpected fetch: ${url}`);
        });
        const ctx3 = vm.createContext({
          location: {
            origin: 'https://halley.example.com',
            pathname: `/p/${session.id}/thecrossing.website/`,
            href: `https://halley.example.com/p/${session.id}/thecrossing.website/`,
            reload: vi.fn(),
          },
          document: {
            getElementById: (id: string) => (id === 'statusRoot' ? statusRoot : null),
            createElement: (tag: string) => {
              const node: {
                tag: string;
                className?: string;
                type?: string;
                disabled?: boolean;
                textContent?: string;
                children: unknown[];
                click?: () => void;
                appendChild: (c: unknown) => void;
                addEventListener: (ev: string, cb: () => void) => void;
              } = {
                tag,
                children: [],
                appendChild: (c) => node.children.push(c),
                addEventListener: (ev, cb) => {
                  if (ev === 'click') node.click = cb;
                },
              };
              return node;
            },
          },
          window: { addEventListener: () => {} },
          sessionStorage: { getItem: () => null, setItem: () => {} },
          fetch: fetchCrash,
          setTimeout: (fn: () => void) => {
            timers3.push(fn);
            return timers3.length;
          },
          Array,
          Boolean,
          Promise,
          console,
        });
        vm.runInContext(script, ctx3);
        timers3.shift()!();
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
        expect(appended).toHaveLength(1);
        expect(timers3).toHaveLength(0); // halted polling
        const btn = appended[0]!.children.find((c) => (c as { tag?: string }).tag === 'button') as {
          textContent?: string;
          click?: () => void;
        };
        expect(btn?.textContent).toBe('Restart preview');
        btn.click!();
        await new Promise((r) => setImmediate(r));
        expect(fetchCrash).toHaveBeenCalledWith(`/api/sessions/${session.id}/restart`, { method: 'POST' });
      } finally {
        cp.dispose();
        cp.db.close();
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('reconciles stale SQLite running sessions on first GET /api/sessions/:id after container restart and never reports stale astroReady', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-cold-restart-'));
    let supervisorUp = false;
    const supServer = http.createServer((req, res) => {
      if (!supervisorUp) {
        req.socket.destroy();
        return;
      }
      if (req.url === '/api/handshake') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, instanceId: 'sup-new', protocolVersion: WORKSPACE_HOST_PROTOCOL_VERSION }));
        return;
      }
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            protocolVersion: WORKSPACE_HOST_PROTOCOL_VERSION,
            instanceId: 'sup-new',
            activeSessionIds: [],
            astroReadySessionIds: [],
            activeCount: 0,
            maxActiveWorkspaces: 5,
            warmPool: { enabled: false, target: 0, ready: 0, warming: 0 },
            buildQueue: { activeSessionId: null, queueLength: 0, queuedSessionIds: [] },
            diskUsage: null,
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => supServer.listen(0, '127.0.0.1', () => r()));
    const supPort = (supServer.address() as AddressInfo).port;

    try {
      const cfg = {
        ...loadConfig(),
        dataDir: tmp,
        allowedDomains: ['thecrossing.website'],
        devLoginEnabled: true,
        workspaceHostUrl: `http://127.0.0.1:${supPort}`,
        workspaceHostSecret: 'shared-secret',
      };
      const driver = new WorkspaceHostDriver(cfg, undefined as never, new GitHubService(cfg));
      // Build control plane with real WorkspaceHostDriver (wired via default constructor)
      void driver;
      const cp = createControlPlane(cfg);
      try {
        const login = await cp.app.request('/api/auth/dev-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'editor@thecrossing.website', name: 'Editor' }),
        });
        const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
        const { user } = (await login.json()) as { user: { id: string } };

        // Simulate session left `running` in SQLite from BEFORE a Synology project stop/rebuild
        const stale = cp.db.createSession({
          id: 'stale-sess-1',
          title: 'mobile',
          slug: 'mobile',
          ownerUserId: user.id,
          repo: cfg.repo,
          baseBranch: 'main',
          workingBranch: 'halley/mobile-stale',
          volumeName: 'vol-stale',
          workspaceTokenHash: 'hash',
        });
        cp.db.transitionSession(stale.id, {
          patch: {
            status: 'running',
            runner_url: 'http://127.0.0.1:49991',
            astro_url: 'http://127.0.0.1:49992',
          },
        });

        // Case A: Supervisor container hasn't finished starting yet -> astroReady MUST be false (never trust stale astro_url)
        const resBeforeUp = await cp.app.request(`/api/sessions/${stale.id}`, {
          headers: { Cookie: cookie },
        });
        expect(resBeforeUp.status).toBe(200);
        const bodyBeforeUp = (await resBeforeUp.json()) as { session: { status: string; astroReady: boolean } };
        expect(bodyBeforeUp.session.astroReady).toBe(false);

        // Case B: Supervisor container is now up with activeSessionIds=[] -> GET /api/sessions/:id reconciles to 'sleeping'!
        supervisorUp = true;
        const resAfterUp = await cp.app.request(`/api/sessions/${stale.id}`, {
          headers: { Cookie: cookie },
        });
        expect(resAfterUp.status).toBe(200);
        const bodyAfterUp = (await resAfterUp.json()) as { session: { status: string; astroReady: boolean } };
        expect(bodyAfterUp.session.status).toBe('sleeping');
        expect(bodyAfterUp.session.astroReady).toBe(false);
      } finally {
        cp.dispose();
        cp.db.close();
      }
    } finally {
      await new Promise<void>((r) => supServer.close(() => r()));
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
