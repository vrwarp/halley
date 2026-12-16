// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { overlapsContent } from './tuck.js';

describe('the Help tab tucks away over content (fix round 1 leftover)', () => {
  it('counts what people read or tap under it; not Help itself, not a bare background', () => {
    document.body.innerHTML = '<div id="bg"><div data-help-ui><button id="tab">Help</button></div><div id="card"><a id="link" href="#">Open draft</a><p id="words">Add Christmas Eve service</p></div></div>';
    const $ = (id: string) => document.getElementById(id)!;
    const rect = { left: 0, top: 100, width: 64, height: 44 };
    expect(overlapsContent(rect, () => [$('tab'), $('bg'), document.body])).toBe(false);
    expect(overlapsContent(rect, () => [$('tab'), $('link'), $('card'), $('bg')])).toBe(true);
    expect(overlapsContent(rect, () => [$('tab'), $('words'), $('card')])).toBe(true);
    const bare = document.createElement('div');
    bare.textContent = '';
    expect(overlapsContent(rect, () => [bare])).toBe(false);
  });

  it('fix round 3: text that begins just inside the tab\'s right edge counts (case pages)', () => {
    document.body.innerHTML = '<div id="box"><p id="sent">What was sent</p></div>';
    const $ = (id: string) => document.getElementById(id)!;
    const rect = { left: 0, top: 100, width: 64, height: 44 };
    // Only the tab's right edge (x ≥ 60) is over the words; its middle is over the box's padding
    expect(overlapsContent(rect, (x) => (x >= 60 ? [$('sent'), $('box')] : [$('box')]))).toBe(true);
  });
});
