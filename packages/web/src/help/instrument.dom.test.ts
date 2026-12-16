// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { getRecorder } from './instance.js';
import { deviceFactsFromUserAgent, installHelpRecorder, recordError, recordScreen } from './instrument.js';
import { MemoryRecorderStore } from './recorder-store.js';

describe('recorder instrumentation', () => {
  it('records taps by role and Halley’s own label only, errors with normalised frames, and freezes a case', async () => {
    const recorder = installHelpRecorder({ local: null, openStore: async () => new MemoryRecorderStore(), memoryUsage: () => null });
    await recorder.start();
    document.body.innerHTML = `
      <button data-help-id="publish-confirm">Publish Ruth’s page</button>
      <button>Ruth Smith</button>
      <button disabled data-testid="Not A Fixed Label">x</button>`;
    for (const b of document.querySelectorAll('button')) {
      if (b.disabled) b.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      else b.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
    const taps = getRecorder()
      .snapshot()
      .events.filter((e) => e.kind === 'tap');
    expect(taps.map((t) => t.kind === 'tap' && { role: t.role, label: t.label, disabled: t.disabled })).toEqual([
      { role: 'button', label: 'publish-confirm', disabled: undefined },
      { role: 'button', label: undefined, disabled: undefined },
      { role: 'button', label: undefined, disabled: true },
    ]);
    expect(JSON.stringify(taps)).not.toContain('Ruth');

    recordScreen('editor', '/?session=:x');
    const err = new TypeError("Cannot read properties of undefined (reading 'title')");
    err.stack = `TypeError: x\n    at render (http://localhost/assets/index-Ab12.js:1:200)`;
    recordError(err, 'boundary');
    const snap = getRecorder().snapshot();
    const ev = snap.events.find((e) => e.kind === 'error');
    expect(ev).toMatchObject({ source: 'boundary', name: 'TypeError', frames: [{ file: 'assets/index-Ab12.js', line: 1, col: 200, fn: 'render' }] });
    expect(ev?.inside?.message).toContain('reading');
    const cases = await getRecorder().listFrozenCases();
    expect(cases[0]!.trigger).toMatchObject({ kind: 'error_boundary', name: 'TypeError' });
    expect(cases[0]!.events.some((e) => e.kind === 'screen')).toBe(true);

    // console.error is recorded (text inside only) and still reaches the console
    console.error('[halley] failed for', 'ruth@example.org');
    const ce = getRecorder().snapshot().events.find((e) => e.kind === 'console_error');
    expect(ce?.inside?.message).toContain('ruth@example.org');
  });

  it('reduces the user agent to coarse facts', () => {
    expect(
      deviceFactsFromUserAgent('Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'),
    ).toEqual({ os: 'ipados', browser: 'safari', browserMajor: 17, deviceClass: 'tablet' });
    expect(
      deviceFactsFromUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15', 5),
    ).toMatchObject({ os: 'ipados', deviceClass: 'tablet' });
    expect(
      deviceFactsFromUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36'),
    ).toEqual({ os: 'android', browser: 'chrome', browserMajor: 124, deviceClass: 'phone' });
    expect(deviceFactsFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 Edg/124.0')).toEqual({
      os: 'windows',
      browser: 'edge',
      browserMajor: 124,
      deviceClass: 'desktop',
    });
  });
});

describe('the app build on the device facts (fix round 1)', () => {
  it('is the main bundle name, so the issue no longer says "app build: unknown"', async () => {
    const { appBuild } = await import('./instrument.js');
    const doc = document.implementation.createHTMLDocument('x');
    const s = doc.createElement('script');
    s.type = 'module';
    s.setAttribute('src', '/assets/index-Ab12Cd34.js');
    doc.head.append(s);
    expect(appBuild(doc)).toBe('index-Ab12Cd34');
    expect(appBuild(document.implementation.createHTMLDocument('y'))).toBeNull();
  });
});
