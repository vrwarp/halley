import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

const src = (rel: string) => fileURLToPath(new URL(`../${rel}`, import.meta.url));

const nodeWebStorageOff = process.allowedNodeEnvironmentFlags.has('--experimental-webstorage')
  ? ['--no-experimental-webstorage']
  : [];

// Resolve workspace packages to their TypeScript sources so `vitest run` works on a clean tree
// (no prior `pnpm build`). Package exports still point at dist for real consumers.
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      // Node 25 has its own `localStorage`, which hides the one from happy-dom and does not work without a file
      poolOptions: { forks: { execArgv: nodeWebStorageOff } },
      setupFiles: [src('web/src/test-setup.ts')],
    },
    resolve: {
      alias: [
        { find: /^@halley\/shared\/auth$/, replacement: src('shared/src/auth.ts') },
        { find: /^@halley\/shared\/log-files$/, replacement: src('shared/src/log-files.ts') },
        { find: /^@halley\/shared$/, replacement: src('shared/src/index.ts') },
      ],
    },
  }),
);
