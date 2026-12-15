// @vitest-environment happy-dom
/**
 * Replay capture on the device: replay B (Halley's state, words only inside) and replay A (a masked
 * frame of the page: boxes and lengths, inputs without their value, the preview as a labelled box),
 * both through the recorder, and nothing when the recorder has shed the layer.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { toExportableEvent, type HelpDomEvent, type HelpStateEvent } from '@halley/shared';
import { FlightRecorder } from '../recorder.js';
import { MemoryRecorderStore } from '../recorder-store.js';
import { ReplayCapture, hexColour } from './capture.js';

function rect(el: Element, r: { x: number; y: number; w: number; h: number }) {
  (el as HTMLElement).getBoundingClientRect = () => ({ left: r.x, top: r.y, width: r.w, height: r.h, right: r.x + r.w, bottom: r.y + r.h, x: r.x, y: r.y, toJSON: () => ({}) }) as DOMRect;
  (el as HTMLElement).getClientRects = () => [{}] as unknown as DOMRectList;
}

async function setup() {
  document.body.innerHTML = `
    <main>
      <h1>Thornbury Harvest Supper</h1>
      <button data-help-id="editor.publish" disabled>Publish</button>
      <textarea data-testid="composer-input"></textarea>
      <iframe title="Site preview"></iframe>
      <img alt="Margaret" src="/x.png" />
      <div role="alert" data-testid="publish-error">Publish failed for Margaret</div>
    </main>`;
  rect(document.body, { x: 0, y: 0, w: 1000, h: 800 });
  rect(document.querySelector('main')!, { x: 0, y: 0, w: 1000, h: 800 });
  rect(document.querySelector('h1')!, { x: 10, y: 10, w: 400, h: 30 });
  rect(document.querySelector('button')!, { x: 10, y: 50, w: 90, h: 30 });
  rect(document.querySelector('textarea')!, { x: 10, y: 90, w: 300, h: 60 });
  rect(document.querySelector('iframe')!, { x: 320, y: 90, w: 600, h: 500 });
  rect(document.querySelector('img')!, { x: 10, y: 160, w: 100, h: 100 });
  rect(document.querySelector('[role="alert"]')!, { x: 10, y: 270, w: 300, h: 20 });
  (document.querySelector('textarea') as HTMLTextAreaElement).value = 'Please add Cornelius Wetherby';
  const r = new FlightRecorder({ openStore: async () => new MemoryRecorderStore(), local: null, persistStorage: async () => null, memoryUsage: () => null });
  await r.start();
  const cap = new ReplayCapture(r, { stateDelayMs: 0, frameDelayMs: 0, minFrameGapMs: 0 });
  return { r, cap };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('replay capture', () => {
  it('B: records Halley’s own state; the words go only inside', async () => {
    const { r, cap } = await setup();
    cap.set({ draft: { status: 'running', preview: 'ready', changes: 2, publish: 'failed_checks', busy: false, mode: 'edit' }, title: 'Thornbury Harvest Supper', turns: [{ who: 'person', text: 'Please add Cornelius Wetherby' }], help: { card: 'short', rhythm: 'found', line: "That didn't work." } });
    expect(cap.captureState()).toBe(true);
    const ev = r.snapshot().events.find((e) => e.kind === 'state') as HelpStateEvent;
    expect(ev.draft).toEqual({ status: 'running', preview: 'ready', changes: 2, publish: 'failed_checks', busy: false, mode: 'edit' });
    expect(ev.controls).toEqual(expect.arrayContaining([{ label: 'editor.publish', disabled: true }, { label: 'composer-input' }]));
    expect(ev.notices).toEqual(['publish-error']);
    expect(ev.help).toEqual({ card: 'short', rhythm: 'found' });
    expect(ev.inside?.turns?.[0]?.text).toContain('Cornelius');
    expect(JSON.stringify(toExportableEvent(ev))).not.toMatch(/Cornelius|Thornbury|Margaret/);
    // The same state again is not recorded twice
    expect(cap.captureState()).toBe(false);
  });

  it('A: records a masked frame; inputs never with their value; the preview as a labelled box', async () => {
    const { r, cap } = await setup();
    expect(cap.captureFrame('tap')).toBe(true);
    const ev = r.snapshot().events.find((e) => e.kind === 'dom') as HelpDomEvent;
    const by = (tag: string) => ev.nodes.find((n) => n.tag === tag)!;
    expect(by('h1')).toMatchObject({ x: 10, y: 10, w: 400, h: 30, text: 'Thornbury Harvest Supper'.length });
    expect(by('button')).toMatchObject({ label: 'editor.publish', role: 'button', disabled: true });
    expect(by('textarea')).toMatchObject({ input: true, label: 'composer-input' });
    expect(by('iframe')).toMatchObject({ frame: 'preview' });
    expect(by('img')).toMatchObject({ img: true });
    expect(ev.inside?.texts).toContain('Thornbury Harvest Supper');
    expect(JSON.stringify(ev)).not.toContain('Cornelius');
    expect(JSON.stringify(toExportableEvent(ev))).not.toMatch(/Thornbury|Margaret|Cornelius/);
    // Unchanged page: no second frame
    expect(cap.captureFrame('change')).toBe(false);
  });

  it('records nothing for a layer the recorder has shed', async () => {
    const { r, cap } = await setup();
    r.shedMedium('a');
    expect(cap.captureFrame('tap')).toBe(false);
    expect(cap.captureState()).toBe(true);
    r.shedMedium('b');
    cap.set({ title: 'changed' });
    expect(cap.captureState()).toBe(false);
  });

  it('reads Halley’s colours', () => {
    expect(hexColour('rgb(47, 93, 74)')).toBe('#2f5d4a');
    expect(hexColour('rgba(0, 0, 0, 0)')).toBeNull();
    expect(hexColour('transparent')).toBeNull();
  });
});
