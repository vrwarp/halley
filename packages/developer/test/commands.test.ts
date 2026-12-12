/**
 * The environment of everything that runs repository code, and where an offline install finds
 * its packages.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { configureToolEnv, resolveCommands, resolvePnpmStoreDir, storeDirFromStorePath, toolEnv } from '../src/commands.js';

afterEach(() => configureToolEnv({}));

describe('pnpm store of the developer', () => {
  it('reads the store directory from what `pnpm store path` prints', () => {
    expect(storeDirFromStorePath('/root/.local/share/pnpm/store/v10\n')).toBe('/root/.local/share/pnpm/store');
    expect(storeDirFromStorePath('/pnpm/store/v3/')).toBe('/pnpm/store');
    expect(storeDirFromStorePath('/data/my-store')).toBe('/data/my-store');
  });

  it('prefers the explicit setting, and leaves a pnpm setting of the environment alone', async () => {
    expect(await resolvePnpmStoreDir({ HALLEY_DEVELOPER_PNPM_STORE: '/srv/store' })).toBe('/srv/store');
    expect(await resolvePnpmStoreDir({ npm_config_store_dir: '/elsewhere', PATH: process.env.PATH })).toBe('');
    expect(await resolvePnpmStoreDir({ NPM_CONFIG_STORE_DIR: '/elsewhere', PATH: process.env.PATH })).toBe('');
  });

  it('finds the store this checkout was installed from', async () => {
    const dir = await resolvePnpmStoreDir({ PATH: process.env.PATH, HOME: process.env.HOME });
    // Where pnpm is not on PATH there is nothing to find; otherwise it is the directory above `vNN`
    if (dir) expect(dir).not.toMatch(/[\\/]v\d+$/);
  });

  it('names the store in every tool environment, so an install works on any disk', () => {
    configureToolEnv({ pnpmStoreDir: '/srv/store', dataDir: '/data/developer' });
    const env = toolEnv({ EXTRA: '1' });
    // An explicit pnpm setting of the developer's own environment wins over the one found
    expect(env.npm_config_store_dir).toBe(process.env.npm_config_store_dir ?? '/srv/store');
    expect(env.HALLEY_DEVELOPER_DATA_DIR).toBe('/data/developer');
    expect(env.npm_config_offline).toBe('true');
    expect(env.EXTRA).toBe('1');
    configureToolEnv({});
    expect(toolEnv().HALLEY_DEVELOPER_DATA_DIR).toBeUndefined();
  });

  it('never passes the developer token on', () => {
    const saved = process.env.HALLEY_DEVELOPER_TOKEN;
    process.env.HALLEY_DEVELOPER_TOKEN = 'secret';
    try {
      expect(toolEnv().HALLEY_DEVELOPER_TOKEN).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.HALLEY_DEVELOPER_TOKEN;
      else process.env.HALLEY_DEVELOPER_TOKEN = saved;
    }
  });
});

describe('project commands', () => {
  it('has a command for running single test files, and takes overrides by key', () => {
    expect(resolveCommands().testFiles.cmd).toEqual(['pnpm', 'exec', 'vitest', 'run']);
    const narrowed = resolveCommands({ test: { cmd: ['pnpm', '--filter', '@halley/web', 'test'], timeoutMs: 1000 } });
    expect(narrowed.test.cmd).toContain('@halley/web');
    expect(narrowed.install.cmd).toEqual(['pnpm', 'install', '--offline', '--frozen-lockfile']);
  });
});
