import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { DEVELOPER_PROTOCOL_VERSION } from '@halley/shared';
import { loadCommandsFile } from './commands.js';
import { logger } from './log.js';
import { createDeveloperService, loadConfig } from './service.js';

export { createDeveloperService, loadConfig } from './service.js';
export type { DeveloperConfig, DeveloperServiceOptions } from './service.js';
export { classifyChange } from './rules.js';
export { checkCompatibility, evaluateCompat } from './compat.js';
export { DEFAULT_COMMANDS, resolveCommands } from './commands.js';
export type { ProjectCommands } from './commands.js';

async function main(): Promise<void> {
  const config = loadConfig();
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.mkdir(config.buildsDir, { recursive: true });
  const commands = await loadCommandsFile(config.commandsFile);
  const service = createDeveloperService({ config, commands });
  await service.recover();

  const server = serve({ fetch: service.app.fetch, port: config.port, hostname: config.bindHost });
  logger.info('developer: listening', {
    port: config.port,
    protocol: DEVELOPER_PROTOCOL_VERSION,
    dataDir: config.dataDir,
    buildsDir: config.buildsDir,
    baseBranch: config.codeBaseBranch,
    runE2e: config.runE2e,
    tokenFromEnv: Boolean(config.token),
  });

  let shuttingDown = false;
  const shutdown = (code: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const hardExit = setTimeout(() => process.exit(code || 1), 30_000);
    hardExit.unref();
    void service.stop().finally(() => {
      server.close();
      process.exit(code);
    });
  };
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  process.on('uncaughtException', (err) => {
    logger.error('developer: uncaughtException; shutting down', { err });
    shutdown(1);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('developer: unhandledRejection', { err: reason });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  void main().catch((err) => {
    logger.error('developer: failed to start', { err });
    process.exit(1);
  });
}
