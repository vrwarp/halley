import { HELP_EVENT_SCHEMA_VERSION, type HelpEvent } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { questionSimilarity, StruggleWatcher, type StruggleSignal } from './struggle.js';

const ev = (t: number, rest: Record<string, unknown>) => ({ v: HELP_EVENT_SCHEMA_VERSION, t, seq: t, ...rest }) as HelpEvent;

function watcher() {
  const got: StruggleSignal[] = [];
  let now = 0;
  const w = new StruggleWatcher((s) => got.push(s), () => now);
  return { w, got, at: (t: number) => (now = t) };
}

describe('struggle detection', () => {
  it('repeated taps on the same control', () => {
    const { w, got } = watcher();
    w.noteEvent(ev(0, { kind: 'screen', screen: 'editor', route: '/?session=:x' }));
    for (let i = 0; i < 3; i++) w.noteEvent(ev(1000 + i * 500, { kind: 'tap', role: 'button', label: 'publish-confirm' }));
    expect(got).toEqual([]);
    w.noteEvent(ev(3000, { kind: 'tap', role: 'button', label: 'publish-confirm' }));
    expect(got).toEqual([{ kind: 'repeated_taps', route: '/?session=:x', helpId: 'publish-confirm' }]);
  });

  it('taps spread out are not struggle', () => {
    const { w, got } = watcher();
    for (let i = 0; i < 6; i++) w.noteEvent(ev(i * 5000, { kind: 'tap', role: 'button', label: 'x' }));
    expect(got).toEqual([]);
  });

  it('a disabled control tapped twice', () => {
    const { w, got } = watcher();
    w.noteEvent(ev(0, { kind: 'tap', role: 'button', label: 'chat.undo', disabled: true }));
    w.noteEvent(ev(5000, { kind: 'tap', role: 'button', label: 'chat.undo', disabled: true }));
    expect(got.map((g) => g.kind)).toEqual(['disabled_tapped']);
  });

  it('undo loops', () => {
    const { w, got } = watcher();
    for (let i = 0; i < 3; i++) w.noteEvent(ev(i * 10_000, { kind: 'intent', action: 'change.undo' }));
    expect(got.map((g) => g.kind)).toEqual(['undo_loop']);
  });

  it('back and forth between two screens', () => {
    const { w, got } = watcher();
    ['/', '/?view=admin', '/', '/?view=admin', '/'].forEach((route, i) => w.noteEvent(ev(i * 3000, { kind: 'screen', screen: 's', route })));
    expect(got.map((g) => g.kind)).toEqual(['back_and_forth']);
  });

  it('the same question asked to the assistant three times', () => {
    const { w, got, at } = watcher();
    at(0);
    w.noteAssistantQuestion('Change the service time to 10am');
    at(60_000);
    w.noteAssistantQuestion('change the service time to 10am!');
    expect(got).toEqual([]);
    at(120_000);
    w.noteAssistantQuestion('please change the service time to 10am');
    expect(got.map((g) => g.kind)).toEqual(['same_question']);
    expect(questionSimilarity('a b c', 'x y z')).toBe(0);
  });

  it('the same kind of struggle is reported at most once in five minutes', () => {
    const { w, got } = watcher();
    for (let i = 0; i < 8; i++) w.noteEvent(ev(i * 100, { kind: 'tap', role: 'button', label: 'x' }));
    expect(got).toHaveLength(1);
  });
});

describe('no struggle where repeated taps are the work (fix round 1)', () => {
  it('stepping through a replay, the Help board and the admin screens are quiet', async () => {
    const { struggleQuietHere } = await import('./struggle.js');
    expect(struggleQuietHere('help-admin', null)).toBe(true);
    expect(struggleQuietHere('help', null)).toBe(true);
    expect(struggleQuietHere('admin', null)).toBe(true);
    expect(struggleQuietHere('editor', null)).toBe(false);
    const doc = { querySelector: (sel: string) => (sel.includes('replay') ? {} : null) } as unknown as Document;
    expect(struggleQuietHere('editor', doc)).toBe(true);
  });
});
