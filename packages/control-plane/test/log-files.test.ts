import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listLogFiles, readCrashNotes, readRestartRecord } from '@halley/shared/log-files';
import { flushLogsSync, logFilesStatus, logger, startLogFiles, stopLogFiles, writeOwnCrashNote } from '../src/log.js';

afterEach(() => stopLogFiles());

describe('control-plane log files', () => {
  it('writes every line to rolling files, counts starts, and leaves a crash note on a fatal exit', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halley-cp-logs-'));
    const quiet = [vi.spyOn(console, 'log').mockImplementation(() => {}), vi.spyOn(console, 'error').mockImplementation(() => {})];
    try {
      startLogFiles(dir);
      startLogFiles(dir);
      expect(readRestartRecord(dir, 'control-plane')?.count).toBe(2);
      logger.info('publish started', { code: 'PUBLISH_START', sessionId: 's1', apiKey: 'should-not-be-written' });
      logger.error('preview did not get ready', { code: 'PREVIEW_READY_TIMEOUT', waitedMs: 60_000 });
      flushLogsSync();
      expect(logFilesStatus()).toMatchObject({ partial: false, droppedLines: 0, root: dir });
      const files = listLogFiles(dir, 'control-plane');
      const text = files.map((f) => fs.readFileSync(f.path, 'utf8')).join('');
      const lines = text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(lines.map((l) => l.code)).toEqual(['PUBLISH_START', 'PREVIEW_READY_TIMEOUT']);
      // code sits right after level, so a person scanning the file sees it first
      expect(Object.keys(lines[1]!).slice(0, 3)).toEqual(['ts', 'level', 'code']);
      expect(text).not.toContain('should-not-be-written');

      writeOwnCrashNote({ exitCode: 1, inFlightRequestIds: ['b-abc-7'], uptimeMs: 1234 });
      const [note] = readCrashNotes(dir);
      expect(note).toMatchObject({ component: 'control-plane', exitCode: 1, inFlightRequestIds: ['b-abc-7'] });
      expect(note!.lastLines.join('\n')).toContain('PREVIEW_READY_TIMEOUT');
    } finally {
      for (const s of quiet) s.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
