import { describe, expect, it } from 'vitest';
import { generatePreviewKey } from './auth.js';
import { isPreviewKey, parsePreviewSegment, previewBasePath, redactPreviewKeys } from './preview-key.js';

describe('preview key', () => {
  it('is 22 URL-safe random characters', () => {
    const a = generatePreviewKey();
    const b = generatePreviewKey();
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(isPreviewKey(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('splits <draft>~<key> and refuses anything without a well-formed key', () => {
    const key = generatePreviewKey();
    expect(previewBasePath('d1', key)).toBe(`/p/d1~${key}`);
    expect(parsePreviewSegment(`d1~${key}`)).toEqual({ draftId: 'd1', key });
    expect(parsePreviewSegment(`d1%7E${key}`)).toEqual({ draftId: 'd1', key });
    for (const bad of ['d1', `~${key}`, 'd1~', 'd1~short', `d1~${key}x`, `d1~${key.slice(1)}!`, '%E0%A4%A']) {
      expect(parsePreviewSegment(bad), bad).toBeNull();
    }
  });

  it('blanks the key of every preview address in a text', () => {
    const key = generatePreviewKey();
    const text = `GET /p/abc~${key}/about then "http://h/p/def~${key}" and /p/plain/`;
    const out = redactPreviewKeys(text);
    expect(out).not.toContain(key);
    expect(out).toBe('GET /p/abc~[redacted]/about then "http://h/p/def~[redacted]" and /p/plain/');
  });
});
