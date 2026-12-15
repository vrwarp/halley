/**
 * Halley Help evidence on the workspaces side: runners' output reaches rolling log files, and an
 * unexpected runner exit leaves a crash note (exit reason, last lines, request ids in flight).
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listLogFiles, readCrashNotes } from '@halley/shared/log-files';

async function until(fn: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('condition not met in time');
}

describe('durable runner evidence', () => {
  it('writes runner lines to files and a crash note when a runner is killed', async () => {
    const { createWorkspaceSupervisor } = await import('../src/supervisor.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-durable-'));
    const logDir = path.join(tmp, 'logs');
    const cp = http.createServer((_req, res) => res.end('{}'));
    await new Promise<void>((r) => cp.listen(0, '127.0.0.1', () => r()));
    const cpUrl = `http://127.0.0.1:${(cp.address() as net.AddressInfo).port}`;
    try {
      const sessionId = 'sess-durable';
      const wsDir = path.join(tmp, 'sessions', sessionId, 'workspace');
      await fs.mkdir(path.join(wsDir, '.git'), { recursive: true });
      await fs.writeFile(path.join(wsDir, 'package.json'), '{"name":"t"}');
      const info = path.join(tmp, 'pid');
      const fakeRunner = path.join(tmp, 'fake-runner.mjs');
      await fs.writeFile(
        fakeRunner,
        `import http from 'node:http'; import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(info)}, String(process.pid));
console.log(JSON.stringify({ ts: new Date().toISOString(), level: 'info', msg: 'publish build started', sessionId: process.env.HALLEY_SESSION_ID, requestId: 'b-dev1-42' }));
console.error('astro: a plain warning line');
console.log(JSON.stringify({ ts: new Date().toISOString(), level: 'info', msg: 'token check', sessionId: process.env.HALLEY_SESSION_ID, token: 'secret-value-123' }));
http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, protocolVersion: 2, astroReady: true, astroState: 'ready', originalBase: '/', previewBase: '/', token: 'tok' })); }).listen(Number(process.env.RUNNER_PORT), '127.0.0.1');
`,
      );
      const sup = createWorkspaceSupervisor({
        workspacesDir: tmp,
        controlPlaneInternalUrl: cpUrl,
        repo: 'test/site',
        baseBranch: 'main',
        modelId: 'haiku-latest',
        thinkingLevel: 'off',
        gitBotName: 'Bot',
        gitBotEmail: 'bot@x.test',
        warmPoolSize: 0,
        maxActiveWorkspaces: 5,
        runnerEntry: fakeRunner,
        bindHost: '127.0.0.1',
        logDir,
      });
      const start = await sup.app.request(`/api/sessions/${sessionId}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseBranch: 'main', workingBranch: 'halley/t', baseSha: 'abc1234', workspaceToken: 'tok' }),
      });
      expect(start.status, await start.text()).toBe(200);
      const pid = Number(await fs.readFile(info, 'utf8'));
      process.kill(pid, 'SIGKILL');
      await until(async () => readCrashNotes(logDir).length > 0);

      const [note] = readCrashNotes(logDir);
      expect(note).toMatchObject({ component: 'runner', id: sessionId, signal: 'SIGKILL', oom: true, inFlightRequestIds: ['b-dev1-42'] });
      expect(note!.lastLines.join('\n')).toContain('publish build started');
      expect(note!.lastLines.join('\n')).not.toContain('secret-value-123');

      const files = listLogFiles(logDir, 'runner');
      expect(files.length).toBe(1);
      const lines = (await fs.readFile(files[0]!.path, 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(lines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ msg: 'publish build started', requestId: 'b-dev1-42', sessionId }),
          expect.objectContaining({ msg: 'astro: a plain warning line', sessionId, stream: 'stderr' }),
          expect.objectContaining({ msg: 'token check', token: '[redacted]' }),
        ]),
      );
      await sup.stopAll();
    } finally {
      await new Promise<void>((r) => cp.close(() => r()));
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});
