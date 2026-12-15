import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HELP_EVENT_SCHEMA_VERSION, HELP_SITUATION_IDS, type FrozenCase } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { allowanceLine, clockTime } from './account.js';
import { DISABLED_CONTROLS, disabledAnswer } from './disabled.js';
import { fingerprintOf, matchFrozenCase } from './match.js';
import { SITUATIONS } from './situations.js';

const docsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../docs/help');

const fc = (trigger: FrozenCase['trigger']): FrozenCase => ({ v: HELP_EVENT_SCHEMA_VERSION, code: 'HLP-7K2Q-M4XA', createdAt: 0, expiresAt: 1, deviceId: '7K', trigger, events: [] });

describe('the scripted brain', () => {
  it('has a tree for every situation (at least twenty), each with something to try', () => {
    expect(HELP_SITUATION_IDS.length).toBeGreaterThanOrEqual(20);
    for (const id of HELP_SITUATION_IDS) {
      expect(SITUATIONS[id]?.id).toBe(id);
    }
  });

  it('matches frozen-case evidence by error code, route and step (fingerprints-lite)', () => {
    expect(fingerprintOf(fc({ kind: 'http_5xx', status: 502, route: '/api/sessions/:x/publish', action: 'publish.start' }))).toEqual({
      code: '502',
      route: '/api/sessions/:x/publish',
      step: 'publish.start',
    });
    const m = (t: FrozenCase['trigger']) => matchFrozenCase(fc(t));
    expect(m({ kind: 'http_5xx', status: 502, route: '/api/sessions/:x/publish', action: 'publish.start' })).toEqual({ situation: 'publish_failed', known: true, fix: null });
    expect(m({ kind: 'manual', status: 409, route: '/api/sessions/:x/publish' })).toMatchObject({ situation: 'publish_failed', fix: 'someone_else' });
    expect(m({ kind: 'http_5xx', status: 413, route: '/api/sessions/:x/uploads', action: 'image.upload' })).toMatchObject({ situation: 'upload_failed', fix: 'too_big' });
    expect(m({ kind: 'http_5xx', status: 401, route: '/api/sessions' })).toMatchObject({ situation: 'signed_out' });
    expect(m({ kind: 'network_error', route: '/p/:x/*' })).toMatchObject({ situation: 'preview_not_loading' });
    expect(m({ kind: 'request_hanging', route: '/api/whatever' })).toMatchObject({ situation: 'slow' });
    expect(m({ kind: 'error_boundary', name: 'TypeError' })).toMatchObject({ situation: 'app_crashed', known: true });
    expect(m({ kind: 'http_5xx', status: 503, route: '/api/auth/me' })).toMatchObject({ situation: 'server_unreachable' });
    expect(m({ kind: 'http_5xx', status: 500, route: '/api/somewhere' })).toEqual({ situation: 'general', known: false, fix: null });
    expect(matchFrozenCase(null)).toBeNull();
  });

  it('gives plain account answers from the real allowance', () => {
    const sevenPm = new Date(2026, 11, 15, 19, 0, 0).toISOString();
    expect(clockTime(sevenPm)).toBe('7pm');
    expect(clockTime(new Date(2026, 11, 15, 9, 30).toISOString())).toBe('9:30am');
    expect(clockTime(new Date(2026, 11, 16, 0, 0).toISOString())).toBe('midnight');
    const allowance = (capped: boolean) => ({
      assistant: { capped, spentTodayUsd: 10, dailyCapUsd: 10, resetsAt: sevenPm },
      help: { capped: false, spentTodayUsd: 0, dailyCapUsd: 0.5, resetsAt: sevenPm },
    });
    expect(allowanceLine(allowance(true))).toBe('The assistant has done its work for today; it comes back at 7pm.');
    expect(allowanceLine(allowance(false))).toBeNull();
    expect(allowanceLine(null)).toBeNull();
  });
});

describe('disabled things explain themselves, from the help documents', () => {
  it('every answer is still said by its help document', () => {
    for (const [helpId, control] of Object.entries(DISABLED_CONTROLS)) {
      const doc = fs.readFileSync(path.join(docsDir, `${control.doc.topic}.md`), 'utf8');
      const title = /^title:\s*(.+)$/m.exec(doc)?.[1]?.trim();
      expect(control.doc.title, `${helpId}: the document's title`).toBe(title);
      for (const [reason, r] of Object.entries(control.reasons)) {
        expect(doc.includes(r.docPhrase), `${helpId}/${reason}: "${r.docPhrase}" in ${control.doc.topic}.md`).toBe(true);
        expect(r.line).not.toMatch(/you (did|forgot)|invalid|error/i);
      }
    }
  });

  it('the controls named here carry their data-help-id in the app', () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.tsx') && !p.includes('.test.')) files.push(fs.readFileSync(p, 'utf8'));
      }
    };
    walk(src);
    const all = files.join('\n');
    for (const helpId of Object.keys(DISABLED_CONTROLS)) expect(all.includes(`data-help-id="${helpId}"`), helpId).toBe(true);
  });

  it('answers with the reason the control gives, else its default', () => {
    expect(disabledAnswer('publish-confirm', 'running')).toMatchObject({ reason: 'running', line: expect.stringMatching(/already running/) });
    expect(disabledAnswer('publish-confirm', 'nonsense')).toMatchObject({ reason: null, line: expect.stringMatching(/waits until there are changes/) });
    expect(disabledAnswer('not-a-control')).toBeNull();
    expect(disabledAnswer(null)).toBeNull();
  });
});
