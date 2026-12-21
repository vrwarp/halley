import { HELP_EVENT_SCHEMA_VERSION, type FrozenCase } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { failureCodes, momentOf, situationOf, whereWords } from './situation.js';

const fc = (trigger: FrozenCase['trigger']): FrozenCase => ({ v: HELP_EVENT_SCHEMA_VERSION, code: 'HLP-7K2Q-M4XA', createdAt: 0, expiresAt: 1, deviceId: '7K', trigger, events: [] });

describe('what a case is about', () => {
  it('reads the situation from the failure: status, route and step', () => {
    const s = (t: FrozenCase['trigger']) => situationOf(fc(t));
    expect(s({ kind: 'http_5xx', status: 502, route: '/api/sessions/:x/publish', action: 'publish.start' })).toBe('publish_failed');
    expect(s({ kind: 'http_5xx', status: 413, route: '/api/sessions/:x/uploads', action: 'image.upload' })).toBe('upload_failed');
    expect(s({ kind: 'http_5xx', status: 401, route: '/api/sessions' })).toBe('signed_out');
    expect(s({ kind: 'network_error', route: '/p/:x/*' })).toBe('preview_not_loading');
    expect(s({ kind: 'request_hanging', route: '/api/whatever' })).toBe('slow');
    expect(s({ kind: 'error_boundary', name: 'TypeError' })).toBe('app_crashed');
    expect(s({ kind: 'http_5xx', status: 503, route: '/api/auth/me' })).toBe('server_unreachable');
    expect(s({ kind: 'http_5xx', status: 500, route: '/api/somewhere' })).toBe('general');
    expect(s({ kind: 'manual', action: 'publish.start' })).toBe('general');
    expect(situationOf(null)).toBe('general');
  });

  it('gives the moment and the failure as codes for the agent', () => {
    expect(momentOf('publish_failed')).toBe('broken');
    // Help opened from the menu with nothing failed on screen is a problem report, not "stuck"
    expect(momentOf('general')).toBe('broken');
    expect(failureCodes(fc({ kind: 'http_5xx', status: 502, route: '/api/sessions/:x/publish', action: 'publish.start' }))).toBe('502 /api/sessions/:x/publish publish.start');
    expect(failureCodes(fc({ kind: 'manual' }))).toBeNull();
  });
});

describe('where the person is, in plain words for Help\'s agent', () => {
  it('names the screen and says when no draft is open', () => {
    expect(whereWords('dashboard', '/')).toBe('On the dashboard: the list of drafts, Browse & Ask, and the Start a new website edit box. No draft is open.');
    expect(whereWords('dashboard', '/?tab=history')).toContain('showing the History tab');
    expect(whereWords('editor', '/?session=:x')).toMatch(/^In a draft \(the editor\)/);
    expect(whereWords(null, null)).toBeNull();
  });
});
