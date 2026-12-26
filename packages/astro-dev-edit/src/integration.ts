import type { IncomingMessage, ServerResponse } from 'node:http';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';
import { inspectAstroElement } from './ast-classifier.js';
import { buildClientBridgeScript, EARLY_OBSERVER_SCRIPT } from './client-bridge.js';
import { PerFileMutex, type AsyncFileLock } from './file-lock.js';
import { listSiteImages } from './images.js';
import { mutateAstroElement, type ElementMutation } from './mutations.js';
import { discoverSiteRoutes } from './routes.js';
import { patchStaticSpan } from './serializer.js';
import { formatAstroVersions, getAstroCompat } from './compat.js';
import { isMissingPathError, warnUnexpected } from './diagnostics.js';
import { resolveRepoStylePresets } from './style-presets.js';
import { EditUndoStack } from './undo-stack.js';
import { sha256 } from './ast-classifier.js';
import { buildHotClientScript } from './hot-client.js';
import {
  HOT_CHANGE_EVENT,
  HOT_PING_EVENT,
  HOT_PONG_EVENT,
  HotJournal,
  isIgnoredForRefresh,
  type HotChangeKind,
  DATA_STORE,
} from './hot-journal.js';

export interface HalleyDevEditOptions {
  repoRoot: string;
  previewBase: string;
  originalBase: string;
  /**
   * When false (used when running under workspace-runner v2), `/__editor/inspect`,
   * `/__editor/patch`, and `/__editor/routes` are served directly by `workspace-runner`
   * so all file mutations share a single OS-process lock. `GET /__editor/health`
   * remains enabled for deterministic HTTP readiness polling.
   */
  enableLocalEndpoints?: boolean;
  fileLock?: AsyncFileLock;
  isReadOnly?: () => boolean;
  onPatched?: (event: { file: string; loc: string }) => void;
  onPatchedWebhookUrl?: string;
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function realPathOr(p: string): string {
  try {
    return fsSync.realpathSync(p);
  } catch (err) {
    if (!isMissingPathError(err)) warnUnexpected(`paths: failed to resolve ${p}`, err);
    return p;
  }
}

export function resolveEditorRelFile(repoRoot: string, rawFile: string): string {
  const root = path.resolve(repoRoot);
  const abs = path.resolve(root, rawFile);
  let rel = path.relative(root, abs);
  // Astro names source files by their real path, so behind a symlinked root (macOS /var, a linked
  // DATA_DIR) a file of this repo looks foreign until both sides are resolved
  if (rel.split(path.sep)[0] === '..') rel = path.relative(realPathOr(root), realPathOr(abs));
  return rel.split(path.sep).join('/');
}

const TAILWIND_SCAN_FILE_RE =
  /\.(?:astro|mdx?|tsx?|jsx?|mjs|cjs|mts|cts|html|vue|svelte|json|css|scss|sass|less|styl|stylus|pcss|postcss|svg|ya?ml|toml)$/i;
const ASTRO_SCOPED_STYLE_RE = /^(.*\.astro)\?(?:.*&)?astro\b/i;

interface ViteModuleNodeLike {
  url?: string;
}

interface ViteModuleGraphLike {
  idToModuleMap?: Map<string, ViteModuleNodeLike>;
  getModuleById?: (id: string) => ViteModuleNodeLike | undefined;
  getModulesByFile?: (file: string) => Set<ViteModuleNodeLike> | undefined;
  invalidateModule?: (mod: unknown) => void;
}

export interface ViteServerLike {
  moduleGraph?: ViteModuleGraphLike;
  environments?: Record<string, { moduleGraph?: ViteModuleGraphLike } | undefined>;
  ssrLoadModule?: (url: string) => Promise<Record<string, unknown>>;
}

const INLINE_CSS_QUERY_RE = /(?:[?&])inline(?:$|&)/;
const CSS_MODULE_ID_RE = /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss)(?:$|[?&])/i;

function unwrapViteDevId(rawId: string): string {
  return rawId.startsWith('/@id/') ? rawId.slice(5).replace('__x00__', '\0') : rawId;
}

function toInlineCssModuleId(modUrl: string): string {
  if (INLINE_CSS_QUERY_RE.test(modUrl)) return modUrl;
  return modUrl.includes('?') ? modUrl.replace('?', '?inline&') : `${modUrl}?inline`;
}

/**
 * Invalidates modified file module nodes (and compiled `.css` modules when Tailwind/style inputs
 * change) across Vite's legacy `moduleGraph` and Vite 6+ SSR/client `environments`.
 *
 * Runs synchronously on the watcher event, ahead of Vite's own (async) HMR handling, so a page
 * requested right after a write never renders from the old module. It also covers sites whose dev
 * server runs with `server.hmr: false`, where Vite skips `add` and `unlink` events altogether.
 */
export function invalidateCssModulesForFile(
  server: ViteServerLike,
  repoRoot: string,
  filePath: string,
): number {
  const abs = path.isAbsolute(filePath)
    ? path.resolve(filePath)
    : path.resolve(repoRoot, filePath);
  const rel = path.relative(path.resolve(repoRoot), abs).split(path.sep).join('/');
  if (isIgnoredForRefresh(rel)) return 0;

  const invalidateCss = TAILWIND_SCAN_FILE_RE.test(rel);
  let invalidated = 0;
  const invalidateGraph = (graph?: ViteModuleGraphLike) => {
    if (!graph || typeof graph.invalidateModule !== 'function') return;
    const seenInGraph = new Set<unknown>();
    const fileMods = graph.getModulesByFile?.(abs);
    if (fileMods) {
      for (const mod of fileMods) {
        if (seenInGraph.has(mod)) continue;
        seenInGraph.add(mod);
        graph.invalidateModule(mod);
        invalidated += 1;
      }
    }
    if (!invalidateCss || !graph.idToModuleMap) return;
    for (const [id, mod] of graph.idToModuleMap.entries()) {
      if (!id.includes('.css') || seenInGraph.has(mod)) continue;
      seenInGraph.add(mod);
      graph.invalidateModule(mod);
      invalidated += 1;
    }
  };

  invalidateGraph(server.moduleGraph);
  if (server.environments) {
    for (const env of Object.values(server.environments)) {
      invalidateGraph(env?.moduleGraph);
    }
  }
  return invalidated;
}

function findKnownViteModule(server: ViteServerLike, unwrappedId: string): ViteModuleNodeLike | undefined {
  const direct =
    server.moduleGraph?.getModuleById?.(unwrappedId) ??
    server.moduleGraph?.idToModuleMap?.get(unwrappedId);
  if (direct) return direct;
  if (server.environments) {
    for (const env of Object.values(server.environments)) {
      const found =
        env?.moduleGraph?.getModuleById?.(unwrappedId) ??
        env?.moduleGraph?.idToModuleMap?.get(unwrappedId);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * Re-evaluates active `<style data-vite-dev-id="...">` CSS modules on demand after an inline
 * template/style edit so newly used Tailwind v4 utility classes and scoped styles apply in-place
 * without waiting on Chokidar or reloading the page.
 */
export async function compileFreshViteStyles(
  server: ViteServerLike,
  repoRoot: string,
  changedFile: string,
  rawIds: string[],
): Promise<Array<{ id: string; css: string }>> {
  invalidateCssModulesForFile(server, repoRoot, changedFile || 'src/pages/index.astro');
  if (typeof server.ssrLoadModule !== 'function') return [];

  const out: Array<{ id: string; css: string }> = [];
  const uniqueIds = Array.from(new Set(rawIds.filter((s) => typeof s === 'string' && s.length > 0))).slice(0, 64);
  const refreshedAstroOwners = new Set<string>();

  for (const rawId of uniqueIds) {
    const unwrapped = unwrapViteDevId(rawId);
    if (!CSS_MODULE_ID_RE.test(unwrapped)) continue;
    const knownMod = findKnownViteModule(server, unwrapped);
    if (!knownMod) continue;

    // `astro:build` clears `astroFileToCompileMetadata` for style-only `.astro` edits in its
    // `handleHotUpdate` hook, which may not have run yet (or at all with `server.hmr: false`).
    // Re-evaluating the owning `.astro`
    // module first forces `compileAstro` to refresh its cached `css[]` metadata before `?inline` loads.
    const astroOwnerMatch = (knownMod.url || unwrapped).match(ASTRO_SCOPED_STYLE_RE);
    const astroOwnerId = astroOwnerMatch?.[1];
    if (astroOwnerId && !refreshedAstroOwners.has(astroOwnerId)) {
      refreshedAstroOwners.add(astroOwnerId);
      const ownerMod = findKnownViteModule(server, astroOwnerId);
      if (ownerMod) {
        server.moduleGraph?.invalidateModule?.(ownerMod);
        if (server.environments) {
          for (const env of Object.values(server.environments)) {
            env?.moduleGraph?.invalidateModule?.(ownerMod);
          }
        }
        try {
          await server.ssrLoadModule(astroOwnerId);
        } catch (err) {
          warnUnexpected(`styles: failed to refresh owning Astro module (${astroOwnerId})`, err);
        }
      }
    }

    const inlineId = toInlineCssModuleId(knownMod.url || unwrapped);
    const cachedInline = findKnownViteModule(server, inlineId);
    if (cachedInline) {
      server.moduleGraph?.invalidateModule?.(cachedInline);
      if (server.environments) {
        for (const env of Object.values(server.environments)) {
          env?.moduleGraph?.invalidateModule?.(cachedInline);
        }
      }
    }

    try {
      const loaded = await server.ssrLoadModule(inlineId);
      if (typeof loaded?.default === 'string') {
        out.push({ id: rawId, css: loaded.default });
      }
    } catch (err) {
      warnUnexpected(`styles: failed to reload Vite CSS module (${rawId})`, err);
    }
  }
  return out;
}

const CONTENT_CONFIG_CANDIDATES = [
  'src/content.config.mjs',
  'src/content.config.js',
  'src/content.config.mts',
  'src/content.config.ts',
  'src/content.config.cjs',
  'src/content.config.cts',
  'src/content/config.mjs',
  'src/content/config.js',
  'src/content/config.mts',
  'src/content/config.ts',
  'src/content/config.cjs',
  'src/content/config.cts',
] as const;

const USER_ASTRO_CONFIG_CANDIDATES = [
  'astro.config.mjs',
  'astro.config.mts',
  'astro.config.ts',
  'astro.config.js',
  'astro.config.cjs',
  'astro.config.cts',
] as const;

/**
 * Prevents Astro 5's parallel `content.config.*` + content data-file race (`astro:content-imports`
 * calling `ssrLoadModule(contentConfig)` on a data-file watcher event before Vite has processed the
 * `change` event for `content.config.*`, pairing the stale V1 module from Vite's `moduleGraph` with
 * the fresh V2 sha256 digest read from disk and poisoning `ContentLayer.#lastConfigDigest`).
 *
 * Prepended to `server.watcher`'s `'all'` event so any on-disk change to `src/content.config.*`
 * (or `src/content/config.*`) synchronously invalidates its Vite SSR/environment module nodes
 * before Astro's own watcher listeners execute.
 */
export function createContentConfigInvalidator(
  server: ViteServerLike,
  repoRoot: string,
): (changedFile?: string) => number {
  const resolvedRoot = path.resolve(repoRoot);
  const candidateAbsPaths = CONTENT_CONFIG_CANDIDATES.map((rel) => path.resolve(resolvedRoot, rel));
  const candidateSet = new Set<string>(candidateAbsPaths);

  const readSignature = (): { absPath: string | null; signature: string } => {
    for (const abs of candidateAbsPaths) {
      try {
        const st = fsSync.statSync(abs);
        if (st.isFile()) {
          return { absPath: abs, signature: `${abs}:${st.mtimeMs}:${st.size}` };
        }
      } catch (err) {
        if (!isMissingPathError(err)) {
          warnUnexpected(`content-config: failed to stat ${abs}`, err);
        }
      }
    }
    return { absPath: null, signature: 'none' };
  };

  let last = readSignature();

  return (changedFile?: string): number => {
    const next = readSignature();
    const changedAbs =
      typeof changedFile === 'string' && changedFile.length > 0
        ? path.isAbsolute(changedFile)
          ? path.resolve(changedFile)
          : path.resolve(resolvedRoot, changedFile)
        : null;
    const directConfigEvent = changedAbs !== null && candidateSet.has(changedAbs);

    if (next.signature === last.signature && !directConfigEvent) {
      return 0;
    }

    const targets = new Set<string>();
    if (last.absPath) targets.add(last.absPath);
    if (next.absPath) targets.add(next.absPath);
    if (directConfigEvent && changedAbs) targets.add(changedAbs);
    last = next;

    let invalidated = 0;
    const invalidateGraph = (graph?: ViteModuleGraphLike) => {
      if (!graph || typeof graph.invalidateModule !== 'function') return;
      const seenInGraph = new Set<unknown>();
      const mark = (mod: ViteModuleNodeLike | undefined) => {
        if (!mod || seenInGraph.has(mod)) return;
        seenInGraph.add(mod);
        graph.invalidateModule!(mod);
        invalidated += 1;
      };
      for (const target of targets) {
        const byFile = graph.getModulesByFile?.(target);
        if (byFile) {
          for (const mod of byFile) mark(mod);
        }
        mark(graph.getModuleById?.(target));
        mark(graph.idToModuleMap?.get(target));
        if (graph.idToModuleMap) {
          const queryPrefix = `${target}?`;
          for (const [id, mod] of graph.idToModuleMap.entries()) {
            if (id === target || id.startsWith(queryPrefix)) {
              mark(mod);
            }
          }
        }
      }
    };

    invalidateGraph(server.moduleGraph);
    if (server.environments) {
      for (const env of Object.values(server.environments)) {
        invalidateGraph(env?.moduleGraph);
      }
    }
    return invalidated;
  };
}

export function halleyDevEdit(options: HalleyDevEditOptions): AstroIntegration {
  let repoRoot = path.resolve(options.repoRoot);
  const fileLock = options.fileLock ?? new PerFileMutex();
  const undoStack = new EditUndoStack();
  /** When the dev server's file watcher last reported each file (absolute path). */
  const lastFsEventAt = new Map<string, number>();
  /**
   * Undo/redo rewrite a file and the preview then reloads (no in-place DOM step on that load). If
   * the reload reaches Astro before its watcher has seen the write, Astro renders the old page; so
   * reply only once the watcher has reported the file (or after a short cap), plus a beat for the
   * hot-update handlers that run on that event.
   */
  const waitForWatcher = async (absFile: string, since: number, capMs = 1500): Promise<void> => {
    const deadline = Date.now() + capMs;
    while (Date.now() < deadline) {
      if ((lastFsEventAt.get(absFile) ?? 0) >= since) {
        await new Promise((r) => setTimeout(r, 50));
        return;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const enableLocalEndpoints = options.enableLocalEndpoints ?? true;
  const normalizedPreviewBase =
    options.previewBase === '/' ? '' : options.previewBase.replace(/\/$/, '');

  return {
    name: '@halley/astro-dev-edit',
    hooks: {
      'astro:config:setup': async ({ config, command, injectScript, updateConfig, addWatchFile }) => {
        if (command !== 'dev') return;

        // The watcher and Vite's module graph spell paths the way Astro's own root does. When the
        // repo is reached through a symlink that can differ from the option, and nothing would match.
        const astroRoot = config?.root ? path.resolve(fileURLToPath(config.root)) : repoRoot;
        if (realPathOr(astroRoot) === realPathOr(repoRoot)) repoRoot = astroRoot;

        // When Halley launches `astro dev --config <wrapper.mjs>`, Astro's container restart check
        // only watches `inlineConfig.configFile` plus `settings.watchFiles`. Register the repo's own
        // `astro.config.*` so mid-turn edits to sitemap filters or integrations auto-reload `astro dev`.
        for (const rel of USER_ASTRO_CONFIG_CANDIDATES) {
          const candidateAbs = path.resolve(repoRoot, rel);
          try {
            if (fsSync.statSync(candidateAbs).isFile()) {
              addWatchFile(candidateAbs);
            }
          } catch (err) {
            if (!isMissingPathError(err)) {
              warnUnexpected(`config-watch: failed to stat ${candidateAbs}`, err);
            }
          }
        }

        // The site's Astro (which emits data-astro-source-loc) and the compiler bundled here
        // (which the classifier parses with) may differ: log both, and disable inline editing
        // when the combination is unsupported rather than risk writing to the wrong span.
        const compat = await getAstroCompat(repoRoot);
        console.info(`[halley-dev-edit] ${formatAstroVersions(compat)}`);
        if (compat.disabledReason) console.warn(`[halley-dev-edit] ${compat.disabledReason}`);

        updateConfig({
          vite: {
            server: {
              watch: {
                // Atomic writes (`writeFileAtomic`, page operations) and live `node_modules` detaches
                // create transient `.halley-tmp-*`, `.tmp-*`, and `.node_modules.{tmp,old}-*` paths:
                // unignored, Astro's route/file scanner stats them mid-rename (ENOENT / watch storms).
                ignored: [
                  '**/dist/**',
                  '**/.git/**',
                  '**/*.halley-tmp-*',
                  '**/*.tmp-*',
                  '**/.node_modules.tmp-*/**',
                  '**/.node_modules.old-*/**',
                ],
              },
            },
          },
        });

        // First: it must be in place before Vite's client module opens its WebSocket
        injectScript('head-inline', buildHotClientScript(options.previewBase));
        injectScript('head-inline', EARLY_OBSERVER_SCRIPT);
        injectScript(
          'head-inline',
          `if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',()=>{${buildClientBridgeScript(options.previewBase)}});}else{${buildClientBridgeScript(options.previewBase)}}`,
        );
      },
      'astro:server:setup': ({ server }) => {
        const syncContentConfig = createContentConfigInvalidator(
          server as unknown as ViteServerLike,
          repoRoot,
        );
        const onPreWatcherAll = (_eventName: unknown, changedFile: unknown) => {
          if (typeof changedFile === 'string' && changedFile.length > 0) {
            syncContentConfig(changedFile);
          }
        };
        const watcherEmitter = server.watcher as unknown as {
          prependListener?: (event: string, listener: (...args: unknown[]) => void) => void;
          on: (event: string, listener: (...args: unknown[]) => void) => void;
        };
        if (typeof watcherEmitter.prependListener === 'function') {
          watcherEmitter.prependListener('all', onPreWatcherAll);
        } else {
          watcherEmitter.on('all', onPreWatcherAll);
        }

        const journal = new HotJournal(repoRoot, {
          onChange: (change) => {
            server.ws.send({ type: 'custom', event: HOT_CHANGE_EVENT, data: { bootId: journal.bootId, ...change } });
          },
          replay: (kind, absFile) => {
            if (!absFile.endsWith(DATA_STORE)) console.warn(`[halley-dev-edit] file watcher missed a change; replaying it: ${kind} ${absFile}`);
            // chokidar emits both forms; Vite and Astro listen to one or the other
            server.watcher.emit(kind, absFile);
            server.watcher.emit('all', kind, absFile);
          },
        });
        journal.start().catch((err) => warnUnexpected('hot-journal: baseline scan failed', err));
        server.httpServer?.once('listening', () => journal.serving());

        const onFsEvent = (kind: HotChangeKind) => (changedFile: string) => {
          lastFsEventAt.set(path.resolve(changedFile), Date.now());
          invalidateCssModulesForFile(server as unknown as ViteServerLike, repoRoot, changedFile);
          journal.record(kind, changedFile);
        };
        server.watcher.on('add', onFsEvent('add'));
        server.watcher.on('change', onFsEvent('change'));
        server.watcher.on('unlink', onFsEvent('unlink'));

        // The preview's heartbeat. An answer proves the whole round trip, not just an open socket,
        // and carries whatever the page missed.
        server.ws.on(HOT_PING_EVENT, (data: { id?: unknown; since?: unknown; scan?: unknown }, client) => {
          const answer = () =>
            client.send(HOT_PONG_EVENT, { id: data?.id, ...journal.snapshot(Number(data?.since ?? NaN)) });
          if (!data?.scan) return answer();
          journal
            .reconcile()
            .catch((err) => warnUnexpected('hot-journal: scan failed', err))
            .finally(answer);
        });

        server.middlewares.use(async (req, res, next) => {
          const urlPath = (req.url ?? '').split('?')[0] ?? '';
          const stripped =
            normalizedPreviewBase && urlPath.startsWith(normalizedPreviewBase)
              ? urlPath.slice(normalizedPreviewBase.length) || '/'
              : urlPath;

          if (req.method === 'GET' && stripped === '/__editor/health') {
            sendJson(res, 200, { ok: true });
            return;
          }

          // Lets a page know which revision it was rendered from (readable through the browser's
          // navigation timing). Taken before rendering, so it can only be too old, never too new
          // (content collections: see DATA_STORE in hot-journal.ts).
          if (req.method === 'GET' && (req.headers.accept ?? '').includes('text/html')) {
            const { bootId, revision } = journal.current;
            res.setHeader('Server-Timing', `halley-rev;desc="${bootId}:${revision}"`);
          }

          if (req.method === 'GET' && stripped === '/__editor/hot') {
            const since = new URL(req.url ?? '', 'http://localhost').searchParams.get('since');
            await journal.reconcile().catch((err) => warnUnexpected('hot-journal: scan failed', err));
            res.setHeader('Cache-Control', 'no-store');
            sendJson(res, 200, { ok: true, ...journal.snapshot(since === null ? undefined : Number(since)) });
            return;
          }

          if (req.method === 'POST' && stripped === '/__editor/styles') {
            try {
              const body = await readJsonBody<{ file?: string; ids?: string[] }>(req);
              const styles = await compileFreshViteStyles(
                server as unknown as ViteServerLike,
                repoRoot,
                typeof body.file === 'string' ? body.file : '',
                Array.isArray(body.ids) ? body.ids : [],
              );
              sendJson(res, 200, { styles });
            } catch (err) {
              warnUnexpected('styles: malformed /__editor/styles request', err);
              sendJson(res, 400, { styles: [], error: 'Failed to compile styles' });
            }
            return;
          }

          if (!enableLocalEndpoints) {
            next();
            return;
          }

          if (req.method === 'GET' && stripped === '/__editor/routes') {
            const routes = await discoverSiteRoutes(repoRoot);
            sendJson(res, 200, { routes });
            return;
          }

          if (req.method === 'GET' && stripped === '/__editor/images') {
            const images = await listSiteImages(repoRoot);
            sendJson(res, 200, { images });
            return;
          }

          if (req.method === 'POST' && stripped === '/__editor/inspect') {
            try {
              const body = await readJsonBody<{ file: string; loc: string }>(req);
              const relFile = resolveEditorRelFile(repoRoot, body.file);
              if (relFile.startsWith('..') || relFile === '.github' || relFile.startsWith('.github/')) {
                sendJson(res, 200, { editability: 'dynamic', reason: 'Protected path' });
                return;
              }
              const abs = path.resolve(repoRoot, relFile);
              const [source, stylePresets] = await Promise.all([
                fs.readFile(abs, 'utf8'),
                resolveRepoStylePresets(repoRoot),
              ]);
              const inspected = await inspectAstroElement(source, body.loc, {
                file: relFile,
                disabledReason: (await getAstroCompat(repoRoot)).disabledReason,
                stylePresets,
              });
              if (!inspected) {
                sendJson(res, 200, { editability: 'dynamic', reason: 'Could not locate this item in the page' });
                return;
              }
              sendJson(res, 200, {
                editability: inspected.editability,
                reason: inspected.reason,
                snapshotHash: inspected.snapshotHash,
                fileHash: inspected.fileHash,
                contentHash: inspected.contentHash,
                outerSnapshotHash: inspected.outerSnapshotHash,
                tagName: inspected.tagName,
                context: inspected.context,
                capabilities: inspected.capabilities,
              });
            } catch (err) {
              sendJson(res, 400, {
                editability: 'dynamic',
                error: err instanceof Error ? err.message : 'Inspect failed',
              });
            }
            return;
          }

          if (req.method === 'POST' && stripped === '/__editor/patch') {
            if (options.isReadOnly?.()) {
              sendJson(res, 403, { error: 'This draft is read-only' });
              return;
            }
            try {
              const body = await readJsonBody<{
                file: string;
                loc: string;
                expectedHash: string;
                fileHash?: string;
                contentHash?: string;
                newHtml: string;
              }>(req);
              const relFile = resolveEditorRelFile(repoRoot, body.file);
              const result = await patchStaticSpan({
                repoRoot: repoRoot,
                relFile,
                loc: body.loc,
                expectedHash: body.expectedHash,
                expectedFileHash: typeof body.fileHash === 'string' ? body.fileHash : undefined,
                expectedContentHash: typeof body.contentHash === 'string' ? body.contentHash : undefined,
                newHtml: body.newHtml,
                previewBase: options.previewBase,
                originalBase: options.originalBase,
                fileLock,
              });
              if (!result.ok) {
                sendJson(res, result.code, { error: result.error });
                return;
              }
              const undoId = undoStack.record({
                relFile,
                summary: `Inline edit in ${relFile}`,
                beforeSource: result.beforeSource,
                afterSource: result.afterSource,
              });
              options.onPatched?.({ file: relFile, loc: result.newLoc });
              if (options.onPatchedWebhookUrl) {
                void fetch(options.onPatchedWebhookUrl, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ file: relFile, loc: result.newLoc }),
                }).catch((err) => warnUnexpected('onPatched webhook delivery failed', err));
              }
              sendJson(res, 200, {
                ok: true,
                undoId,
                updatedSource: result.updatedSource,
                newHash: result.newHash,
                newOuterHash: result.newOuterHash,
                newLoc: result.newLoc,
                newFileHash: result.newFileHash,
                previousFileHash: sha256(result.beforeSource),
                relFile,
                newContentHash: result.newContentHash,
                relocated: result.relocated,
                subtreeLocs: result.subtreeLocs,
                topLineDelta: result.topLineDelta,
                afterLine: result.afterLine,
                afterLineDelta: result.afterLineDelta,
                sameLineEndCol: result.sameLineEndCol,
                sameLineByteDelta: result.sameLineByteDelta,
              });
            } catch (err) {
              sendJson(res, 500, {
                error: err instanceof Error ? err.message : 'Could not save edit',
              });
            }
            return;
          }

          if (req.method === 'POST' && stripped === '/__editor/mutate') {
            if (options.isReadOnly?.()) {
              sendJson(res, 403, { error: 'This draft is read-only' });
              return;
            }
            try {
              const body = await readJsonBody<{
                file: string;
                loc: string;
                expectedOuterHash: string;
                fileHash?: string;
                coalesceKey?: string;
                mutation: ElementMutation;
              }>(req);
              const relFile = resolveEditorRelFile(repoRoot, body.file);
              const result = await mutateAstroElement({
                repoRoot: repoRoot,
                relFile,
                loc: body.loc,
                expectedOuterHash: body.expectedOuterHash,
                expectedFileHash: typeof body.fileHash === 'string' ? body.fileHash : undefined,
                mutation: body.mutation,
                previewBase: options.previewBase,
                originalBase: options.originalBase,
                fileLock,
              });
              if (!result.ok) {
                sendJson(res, result.code, { error: result.error });
                return;
              }
              const coalesceKey = typeof body.coalesceKey === 'string' && body.coalesceKey.length <= 160
                ? body.coalesceKey
                : undefined;
              const undoId = undoStack.record({
                relFile,
                summary: result.summary,
                beforeSource: result.beforeSource,
                afterSource: result.afterSource,
                ...(coalesceKey ? { coalesceKey } : {}),
              });
              options.onPatched?.({ file: relFile, loc: result.newLoc });
              sendJson(res, 200, {
                ok: true,
                undoId,
                kind: result.kind,
                summary: result.summary,
                newLoc: result.newLoc,
                newHash: result.newHash,
                newOuterHash: result.newOuterHash,
                newFileHash: result.newFileHash,
                previousFileHash: sha256(result.beforeSource),
                relFile,
                relocated: result.relocated,
                topLineDelta: result.topLineDelta,
                afterLine: result.afterLine,
                afterLineDelta: result.afterLineDelta,
                sameLineEndCol: result.sameLineEndCol,
                sameLineByteDelta: result.sameLineByteDelta,
                prevSubtreeLocs: result.prevSubtreeLocs,
                subtreeLocs: result.subtreeLocs,
                prevSwappedSubtreeLocs: result.prevSwappedSubtreeLocs,
                swappedSubtreeLocs: result.swappedSubtreeLocs,
                appliedClass: result.appliedClass,
                insertedHtml: result.insertedHtml,
                resolvedHref: result.resolvedHref,
                resolvedSrc: result.resolvedSrc,
                appliedTarget: result.appliedTarget,
                appliedRel: result.appliedRel,
                appliedAlt: result.appliedAlt,
              });
            } catch (err) {
              sendJson(res, 500, {
                error: err instanceof Error ? err.message : 'Could not apply change',
              });
            }
            return;
          }

          if (req.method === 'POST' && stripped === '/__editor/undo') {
            if (options.isReadOnly?.()) {
              sendJson(res, 403, { error: 'This draft is read-only' });
              return;
            }
            const startedAt = Date.now();
            const result = await undoStack.undo(repoRoot, fileLock);
            if (!result.ok) {
              sendJson(res, result.code, { error: result.error, canUndo: result.canUndo, canRedo: result.canRedo });
              return;
            }
            await waitForWatcher(path.resolve(repoRoot, result.relFile), startedAt);
            sendJson(res, 200, result);
            return;
          }

          if (req.method === 'POST' && stripped === '/__editor/redo') {
            if (options.isReadOnly?.()) {
              sendJson(res, 403, { error: 'This draft is read-only' });
              return;
            }
            const startedAt = Date.now();
            const result = await undoStack.redo(repoRoot, fileLock);
            if (!result.ok) {
              sendJson(res, result.code, { error: result.error, canUndo: result.canUndo, canRedo: result.canRedo });
              return;
            }
            await waitForWatcher(path.resolve(repoRoot, result.relFile), startedAt);
            sendJson(res, 200, result);
            return;
          }

          next();
        });
      },
    },
  };
}
