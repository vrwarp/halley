/**
 * The improved UI under `/next/`: served as static files from the build `current.json` names,
 * the landing redirects (the side belongs to the draft), the Service Worker version that covers
 * both bundles, and the move routes' guards.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WORKSPACE_HOST_PROTOCOL_VERSION } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import { createControlPlane } from '../src/index.js';
import { NextBundle, resolveNextFile, rewriteManifestForNext } from '../src/next-static.js';
import { HALLEY_PREVIEW_SW_JS, renderHalleyServiceWorker } from '../src/proxy/preview-proxy.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const MANIFEST = JSON.stringify({
  id: '/',
  name: 'Halley',
  start_url: '/',
  scope: '/',
  icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }, { src: '/icons/icon-512.png', sizes: '512x512' }],
});

async function writeBundle(root: string, marker: string) {
  await fs.mkdir(path.join(root, 'assets'), { recursive: true });
  await fs.mkdir(path.join(root, 'icons'), { recursive: true });
  await fs.writeFile(path.join(root, 'index.html'), `<!doctype html><title>${marker}</title><script src="assets/app.js"></script>`);
  await fs.writeFile(path.join(root, 'assets', 'app.js'), `console.log(${JSON.stringify(marker)})`);
  await fs.writeFile(path.join(root, 'icons', 'icon-192.png'), 'png');
  await fs.writeFile(path.join(root, 'favicon.svg'), '<svg/>');
  await fs.writeFile(path.join(root, 'offline.html'), `<!doctype html>offline ${marker}`);
  await fs.writeFile(path.join(root, 'manifest.webmanifest'), MANIFEST);
}

async function publishBuild(buildsDir: string, buildId: string, marker: string) {
  await writeBundle(path.join(buildsDir, buildId, 'packages', 'web', 'dist'), marker);
  const entry = { buildId, commit: 'abc', path: buildId, changes: [], createdAt: '2026-12-01T00:00:00Z' };
  // Written beside and renamed, as the builder does
  await fs.writeFile(path.join(buildsDir, 'current.json.tmp'), JSON.stringify(entry));
  await fs.rename(path.join(buildsDir, 'current.json.tmp'), path.join(buildsDir, 'current.json'));
}

async function controlPlane(level: 'off' | 'reports' | 'full', opts: { build?: boolean } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-next-'));
  const buildsDir = path.join(tmp, 'builds');
  const webDistDir = path.join(tmp, 'web-dist');
  await fs.mkdir(buildsDir, { recursive: true });
  await writeBundle(webDistDir, 'ROOT');
  await fs.writeFile(path.join(tmp, 'secret.txt'), 'top secret');
  if (opts.build !== false) await publishBuild(buildsDir, 'b1', 'NEXT-1');
  const world = { canaryUp: true };
  const fetch: FetchFn = async (input) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (href.startsWith('http://canary.test') && !world.canaryUp) throw new Error('connect ECONNREFUSED');
    if (href.endsWith('/health')) {
      return Response.json({ protocolVersion: WORKSPACE_HOST_PROTOCOL_VERSION, instanceId: href, activeSessionIds: [] });
    }
    return new Response('{}', { status: 404 });
  };
  const cp = createControlPlane(
    {
      ...loadConfig(),
      dataDir: tmp,
      buildsDir,
      webDistDir,
      improvementsLevel: level,
      devLoginEnabled: true,
      workspaceHostUrl: 'http://normal.test',
      canaryWorkspaceHostUrl: 'http://canary.test',
    },
    undefined,
    undefined,
    { fetch },
  );
  cleanups.push(async () => {
    await cp.dispose();
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const login = async (email: string) => {
    const res = await cp.app.request('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    expect(res.status).toBe(200);
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
    const user = cp.db.getUserByEmail(email)!;
    return { cookie, user };
  };
  const get = (url: string, cookie?: string, headers: Record<string, string> = {}) =>
    cp.app.request(url, { headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });
  let n = 0;
  const draft = (ownerUserId: string, side: 'normal' | 'improved') => {
    const id = `draft-${++n}`;
    return cp.db.createSession({
      id,
      title: `Draft ${n}`,
      slug: `draft-${n}`,
      ownerUserId,
      repo: 'church/site',
      baseBranch: 'main',
      workingBranch: `halley/draft-${n}`,
      volumeName: `vol-${n}`,
      workspaceTokenHash: `hash-${n}`,
      ...(side === 'improved' ? { side } : {}),
    });
  };
  return { cp, tmp, buildsDir, webDistDir, world, login, get, draft };
}

describe('/next/ static serving', () => {
  it('serves the bundle of the current build, with caching headers', async () => {
    const t = await controlPlane('full');
    const { cookie, user } = await t.login('alice@example.com');
    t.cp.db.setUserSide(user.id, 'improved');

    const index = await t.get('/next/', cookie);
    expect(index.status).toBe(200);
    expect(index.headers.get('content-type')).toMatch(/^text\/html/);
    expect(index.headers.get('cache-control')).toBe('no-cache');
    expect(await index.text()).toContain('NEXT-1');

    const asset = await t.get('/next/assets/app.js');
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toMatch(/^text\/javascript/);
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await asset.text()).toContain('NEXT-1');

    const icon = await t.get('/next/icons/icon-192.png');
    expect(icon.headers.get('content-type')).toBe('image/png');
    expect(icon.headers.get('cache-control')).toBe('public, max-age=86400');
    expect((await t.get('/next/offline.html')).headers.get('cache-control')).toBe('no-cache');

    // The root address keeps serving the control plane's own bundle
    expect(await (await t.get('/assets/app.js')).text()).toContain('ROOT');
  });

  it('rewrites the manifest so the improved UI installs as its own app under /next/', async () => {
    const t = await controlPlane('full');
    const res = await t.get('/next/manifest.webmanifest');
    expect(res.headers.get('content-type')).toMatch(/^application\/manifest\+json/);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    const manifest = (await res.json()) as { id: string; start_url: string; scope: string; icons: Array<{ src: string }> };
    expect(manifest).toMatchObject({ id: '/next/', start_url: '/next/', scope: '/next/' });
    expect(manifest.icons.map((i) => i.src)).toEqual(['/next/icons/icon-192.png', '/next/icons/icon-512.png']);
    // The root manifest is untouched
    expect(((await (await t.get('/manifest.webmanifest')).json()) as { scope: string }).scope).toBe('/');
    // Already-prefixed and relative icon addresses are left alone; broken JSON is served as built
    expect(JSON.parse(rewriteManifestForNext('{"icons":[{"src":"/next/icons/a.png"},{"src":"icons/b.png"}]}')).icons).toEqual([
      { src: '/next/icons/a.png' },
      { src: 'icons/b.png' },
    ]);
    expect(rewriteManifestForNext('{broken')).toBe('{broken');
  });

  it('never leaves the bundle directory', async () => {
    const t = await controlPlane('full');
    const { cookie, user } = await t.login('alice@example.com');
    t.cp.db.setUserSide(user.id, 'improved');
    const root = path.join(t.buildsDir, 'b1', 'packages', 'web', 'dist');
    for (const p of [
      '/next/../../../../../secret.txt',
      '/next/%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/secret.txt',
      '/next/..%2f..%2f..%2f..%2f..%2fsecret.txt',
      '/next/assets/..%5c..%5c..%5csecret.txt',
      '/next/%00secret.txt',
      '/next/%E0%A4%A',
    ]) {
      // (Dot segments are resolved by URL parsing before any route sees them: those land outside /next/)
      const res = await t.get(p, cookie);
      expect(await res.text(), p).not.toContain('top secret');
      if (new URL(p, 'http://h.test').pathname.startsWith('/next/')) expect(res.status, p).toBe(404);
    }
    expect(resolveNextFile(root, '/next/../../../../../secret.txt')).toBeNull();
    expect(resolveNextFile(root, '/next/%2e%2e/secret.txt')).toBeNull();
    expect(resolveNextFile(root, '/next/a%5cb')).toBeNull();
    expect(resolveNextFile(root, '/next/%E0%A4%A')).toBeNull();
    expect(resolveNextFile(root, '/next/assets/app.js')).toBe(path.join(root, 'assets', 'app.js'));

    // A link inside the bundle that points out of it is not followed
    await fs.symlink(path.join(t.tmp, 'secret.txt'), path.join(root, 'assets', 'leak.js'));
    const leak = await t.get('/next/assets/leak.js', cookie);
    expect(leak.status).toBe(404);
    expect(await leak.text()).not.toContain('top secret');
  });

  it('falls back to the app for app addresses, never for a missing asset', async () => {
    const t = await controlPlane('full');
    const { cookie, user } = await t.login('alice@example.com');
    t.cp.db.setUserSide(user.id, 'improved');
    const app = await t.get('/next/some/deep/link', cookie);
    expect(app.status).toBe(200);
    expect(app.headers.get('content-type')).toMatch(/^text\/html/);
    expect(await app.text()).toContain('NEXT-1');
    for (const missing of ['/next/assets/gone.js', '/next/assets/gone.css', '/next/icons/none.png', '/next/x.webmanifest']) {
      expect((await t.get(missing, cookie)).status, missing).toBe(404);
    }
    // A directory is not a file
    expect((await t.get('/next/assets', cookie)).status).toBe(200);
    expect((await t.get('/next', cookie)).headers.get('location')).toBe('/next/');
  });

  it('redirects to the root address when there is no build', async () => {
    const t = await controlPlane('full', { build: false });
    const { cookie, user } = await t.login('alice@example.com');
    t.cp.db.setUserSide(user.id, 'improved');
    for (const p of ['/next/', '/next/assets/app.js', '/next/manifest.webmanifest']) {
      const res = await t.get(`${p}`, cookie);
      expect(res.status, p).toBe(302);
      expect(res.headers.get('location'), p).toBe('/');
    }
    expect((await t.get('/next/?session=s1&page=/about', cookie)).headers.get('location')).toBe('/?session=s1&page=/about');
    // And the root address does not send anyone to /next/
    const root = await t.get('/', cookie);
    expect(root.status).toBe(200);
    expect(await root.text()).toContain('ROOT');
  });

  it('redirects to the root address unless the level is full', async () => {
    for (const level of ['off', 'reports'] as const) {
      const t = await controlPlane(level);
      const { cookie, user } = await t.login('alice@example.com');
      t.cp.db.setUserSide(user.id, 'improved');
      for (const p of ['/next', '/next/', '/next/assets/app.js']) {
        const res = await t.get(p, cookie);
        expect(res.status, `${level} ${p}`).toBe(302);
        expect(res.headers.get('location')).toBe('/');
      }
      const root = await t.get('/', cookie);
      expect(root.status).toBe(200);
      expect(await root.text()).toContain('ROOT');
    }
  });

  it('serves a new build as soon as current.json changes, and none when it becomes invalid', async () => {
    const t = await controlPlane('full');
    const { cookie, user } = await t.login('alice@example.com');
    t.cp.db.setUserSide(user.id, 'improved');
    expect(await (await t.get('/next/', cookie)).text()).toContain('NEXT-1');
    expect(await (await t.get('/next/assets/app.js')).text()).toContain('NEXT-1');

    await publishBuild(t.buildsDir, 'b2', 'NEXT-2');
    expect(await (await t.get('/next/', cookie)).text()).toContain('NEXT-2');
    expect(await (await t.get('/next/assets/app.js')).text()).toContain('NEXT-2');

    // A build path outside the builds directory is ignored
    await fs.writeFile(
      path.join(t.buildsDir, 'current.json'),
      JSON.stringify({ buildId: 'evil', commit: 'x', path: '../web-dist/../..', changes: [], createdAt: '2026-12-02T00:00:00Z' }),
    );
    expect((await t.get('/next/', cookie)).headers.get('location')).toBe('/');
    await fs.writeFile(path.join(t.buildsDir, 'current.json'), '{not json');
    expect((await t.get('/next/assets/app.js')).headers.get('location')).toBe('/');
    await fs.rm(path.join(t.buildsDir, 'current.json'));
    expect((await t.get('/next/', cookie)).headers.get('location')).toBe('/');

    await publishBuild(t.buildsDir, 'b3', 'NEXT-3');
    expect(await (await t.get('/next/', cookie)).text()).toContain('NEXT-3');
  });

  it('NextBundle reads current.json once per change', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-next-bundle-'));
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
    const bundle = new NextBundle(dir);
    expect(await bundle.current()).toBeNull();
    expect(await bundle.indexHtml()).toBe('');
    await publishBuild(dir, 'b1', 'ONE');
    const first = await bundle.current();
    expect(first).toMatchObject({ buildId: 'b1' });
    expect(await bundle.current()).toBe(first); // same object: not re-read
    await publishBuild(dir, 'b2', 'TWO');
    expect((await bundle.current())?.buildId).toBe('b2');
    expect(await bundle.indexHtml()).toContain('TWO');
  });

  it('NextBundle serves the build the launcher returned to when it refused the current one', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-next-bundle-'));
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
    const meta = (buildId: string) =>
      fs.writeFile(
        path.join(dir, buildId, 'halley-build.json'),
        JSON.stringify({ buildId, commit: 'abc', path: buildId, changes: [], createdAt: '2026-12-01T00:00:00Z' }),
      );
    const state = (running: string, failed: string[]) =>
      fs.writeFile(
        path.join(dir, 'canary-state.json'),
        JSON.stringify({ running, lastGood: running === 'image' ? null : running, failed, since: '2026-12-01T00:00:00Z', phase: 'healthy' }),
      );
    const bundle = new NextBundle(dir);
    await publishBuild(dir, 'b1', 'ONE');
    await meta('b1');
    await state('b1', []);
    expect((await bundle.current())?.buildId).toBe('b1');

    // b2 is handed over, does not stay up, and the launcher goes back to b1
    await publishBuild(dir, 'b2', 'TWO');
    await meta('b2');
    expect((await bundle.current())?.buildId).toBe('b2');
    await state('b1', ['b2']);
    expect((await bundle.current())?.buildId).toBe('b1');
    expect(await bundle.indexHtml()).toContain('ONE');

    // Back on the image's own code: there is no improved UI to serve
    await state('image', ['b2']);
    expect(await bundle.current()).toBeNull();

    // The next build that holds is served again
    await publishBuild(dir, 'b3', 'THREE');
    await meta('b3');
    await state('b3', ['b2']);
    expect((await bundle.current())?.buildId).toBe('b3');
  });

  it('leaves /next/ addresses of a previewed site to the preview', async () => {
    const t = await controlPlane('full');
    const { cookie } = await t.login('alice@example.com');
    const res = await t.get('/next/assets/app.js', cookie, { Referer: 'http://halley.test/p/some-session/next/' });
    // Not the improved bundle: the preview proxy answers (here: the draft does not exist)
    expect(await res.text()).not.toContain('NEXT-1');
    expect(res.status).not.toBe(200);
  });
});

describe('landing on the address a draft or a person belongs to', () => {
  it('follows the draft a link names, whichever address was asked', async () => {
    const t = await controlPlane('full');
    const { cookie, user } = await t.login('alice@example.com');
    const improved = t.draft(user.id, 'improved');
    const normal = t.draft(user.id, 'normal');

    // The person is on normal; a link to an improved draft goes to /next/
    const toNext = await t.get(`/?session=${improved.id}&page=/about`, cookie);
    expect(toNext.status).toBe(302);
    expect(toNext.headers.get('location')).toBe(`/next/?session=${improved.id}&page=/about`);
    expect((await t.get(`/next/?session=${improved.id}`, cookie)).status).toBe(200);

    // A normal draft is opened at the root address, also by a person who switched
    t.cp.db.setUserSide(user.id, 'improved');
    const toRoot = await t.get(`/next/?session=${normal.id}`, cookie);
    expect(toRoot.status).toBe(302);
    expect(toRoot.headers.get('location')).toBe(`/?session=${normal.id}`);
    const atRoot = await t.get(`/?session=${normal.id}`, cookie);
    expect(atRoot.status).toBe(200);
    expect(await atRoot.text()).toContain('ROOT');
  });

  it('follows the person when no draft is named', async () => {
    const t = await controlPlane('full');
    const { cookie, user } = await t.login('alice@example.com');
    // On normal: the root address; /next/ sends them back
    expect((await t.get('/', cookie)).status).toBe(200);
    expect((await t.get('/next/?tab=history', cookie)).headers.get('location')).toBe('/?tab=history');
    // Switched: the root address sends them to /next/
    t.cp.db.setUserSide(user.id, 'improved');
    const res = await t.get('/?tab=history', cookie);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/next/?tab=history');
    expect((await t.get('/next/', cookie)).status).toBe(200);
  });

  it('keeps a switched person on the root address while the improved side is unreachable', async () => {
    const t = await controlPlane('full');
    const { cookie, user } = await t.login('alice@example.com');
    t.cp.db.setUserSide(user.id, 'improved');
    t.world.canaryUp = false;
    const res = await t.get('/', cookie);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('ROOT');
  });

  it('does not reveal drafts a person cannot see, and sends signed-out people to the root address', async () => {
    const t = await controlPlane('full');
    const alice = await t.login('alice@example.com');
    const hidden = t.draft(alice.user.id, 'improved');
    t.cp.db.updateSession(hidden.id, { status: 'running' });
    const signedOut = await t.get(`/?session=${hidden.id}`);
    expect(signedOut.status).toBe(200);
    expect(await signedOut.text()).toContain('ROOT');
    const signedOutNext = await t.get(`/next/?session=${hidden.id}`);
    expect(signedOutNext.status).toBe(302);
    expect(signedOutNext.headers.get('location')).toBe(`/?session=${hidden.id}`);
    // An unknown draft id follows the person's own side
    expect((await t.get('/?session=no-such-draft', alice.cookie)).status).toBe(200);
  });
});

describe('the Service Worker covers both bundles', () => {
  const versionOf = (js: string) => /const SW_VERSION = '([0-9a-f]{12})';/.exec(js)![1]!;

  it('its version changes with either bundle and is stable otherwise', () => {
    const base = versionOf(renderHalleyServiceWorker('<root 1>', '<next 1>'));
    expect(versionOf(renderHalleyServiceWorker('<root 1>', '<next 1>'))).toBe(base);
    expect(versionOf(renderHalleyServiceWorker('<root 2>', '<next 1>'))).not.toBe(base);
    expect(versionOf(renderHalleyServiceWorker('<root 1>', '<next 2>'))).not.toBe(base);
    // Without an improved bundle the version is what it was before /next/ existed
    expect(versionOf(renderHalleyServiceWorker('<root 1>'))).toBe(versionOf(renderHalleyServiceWorker('<root 1>', '')));
  });

  it('the served worker rolls when a new improved build goes live', async () => {
    const t = await controlPlane('full');
    const read = async () => {
      const res = await t.get('/halley-preview-sw.js');
      expect(res.headers.get('service-worker-allowed')).toBe('/');
      return versionOf(await res.text());
    };
    const v1 = await read();
    expect(await read()).toBe(v1);
    await publishBuild(t.buildsDir, 'b2', 'NEXT-2');
    const v2 = await read();
    expect(v2).not.toBe(v1);
    await fs.writeFile(path.join(t.webDistDir, 'index.html'), '<!doctype html><title>ROOT-2</title>');
    expect(await read()).not.toBe(v2);
  });

  it('ignores the improved bundle unless the level is full', async () => {
    const off = await controlPlane('off');
    const before = versionOf(await (await off.get('/halley-preview-sw.js')).text());
    await publishBuild(off.buildsDir, 'b2', 'NEXT-2');
    expect(versionOf(await (await off.get('/halley-preview-sw.js')).text())).toBe(before);
  });

  it('caches /next/assets/, has an offline page for /next/ and stays out of previews of a site with /next/ pages', () => {
    expect(HALLEY_PREVIEW_SW_JS).toContain("url.pathname.startsWith(NEXT_PREFIX + 'assets/')");
    expect(HALLEY_PREVIEW_SW_JS).toContain("const NEXT_OFFLINE_URL = '/next/offline.html';");
    expect(HALLEY_PREVIEW_SW_JS).toContain('caches.match(NEXT_OFFLINE_URL)');
    // /next/ is not a reserved top-level path: a preview page under /next/ must still be rewritten
    const reserved = /function isReservedTopLevelPath\(pathname\) \{[\s\S]*?\n\}/.exec(HALLEY_PREVIEW_SW_JS)![0];
    expect(reserved).not.toContain('/next');
    // The worker is valid JavaScript
    expect(() => new Function(renderHalleyServiceWorker('a', 'b'))).not.toThrow();
  });
});

describe('the move routes', () => {
  it('do not exist unless the level is full', async () => {
    const t = await controlPlane('reports');
    const { cookie, user } = await t.login('alice@example.com');
    const s = t.draft(user.id, 'normal');
    for (const p of [`/api/sessions/${s.id}/move`, `/api/sessions/${s.id}/continue-on-normal`]) {
      const res = await t.cp.app.request(p, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: 'improved' }),
      });
      expect(res.status).toBe(404);
    }
    expect(t.cp.moves.enabled).toBe(false);
    expect(await t.cp.runMoveDrill()).toMatchObject({ ok: false });
  });

  it('check sign-in, the request, who is asking and where the draft is', async () => {
    const t = await controlPlane('full');
    const alice = await t.login('alice@example.com');
    const s = t.draft(alice.user.id, 'normal');
    const post = (p: string, cookie: string | null, body: unknown) =>
      t.cp.app.request(p, {
        method: 'POST',
        headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await post(`/api/sessions/${s.id}/move`, null, { to: 'improved' })).status).toBe(401);
    expect((await post('/api/sessions/nope/move', alice.cookie, { to: 'improved' })).status).toBe(404);
    const bad = await post(`/api/sessions/${s.id}/move`, alice.cookie, { to: 'elsewhere' });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/improved.*normal/);

    // Already on normal
    const same = await post(`/api/sessions/${s.id}/move`, alice.cookie, { to: 'normal' });
    expect(same.status).toBe(409);
    expect(((await same.json()) as { error: string }).error).toMatch(/already on the normal version/);
    const cont = await post(`/api/sessions/${s.id}/continue-on-normal`, alice.cookie, {});
    expect(cont.status).toBe(409);

    // The improved side is down: a plain message, and the way out for an improved draft
    t.world.canaryUp = false;
    const down = await post(`/api/sessions/${s.id}/move`, alice.cookie, { to: 'improved' });
    expect(down.status).toBe(503);
    expect(((await down.json()) as { error: string }).error).toMatch(/cannot be reached right now/);
    const improved = t.draft(alice.user.id, 'improved');
    const back = await post(`/api/sessions/${improved.id}/move`, alice.cookie, { to: 'normal' });
    expect(back.status).toBe(503);
    expect(await back.json()).toMatchObject({ canContinueOnNormal: true });
    expect(t.cp.db.getSession(improved.id)!.side).toBe('improved');
  });
});
