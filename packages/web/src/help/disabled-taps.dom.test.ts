// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { disabledAnswerAt } from './disabled.js';

/** What lies under the finger, top first (as `elementsFromPoint` gives it). */
function under(...els: Element[]): Document {
  return Object.assign(Object.create(document), { elementsFromPoint: () => els }) as Document;
}

function page() {
  document.body.innerHTML = `
    <div id="card"><span data-help-id="dashboard.new-edit"><button id="new" disabled><span id="label">New edit</span></button></span></div>
    <div id="menu" role="menu"><button id="item" role="menuitem">Help cases</button></div>
    <div id="backdrop"></div>`;
  const $ = (id: string) => document.getElementById(id)!;
  return { newEdit: $('new'), label: $('label'), card: $('card'), item: $('item'), menu: $('menu'), backdrop: $('backdrop') };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('a tap on a greyed-out button, and only on it', () => {
  it('answers a tap on the disabled button itself, or on its label', () => {
    const p = page();
    expect(disabledAnswerAt(under(p.newEdit, p.card), p.newEdit, 0, 0)?.helpId).toBe('dashboard.new-edit');
    expect(disabledAnswerAt(under(p.label, p.newEdit, p.card), p.label, 0, 0)?.helpId).toBe('dashboard.new-edit');
  });

  it('answers when the disabled button takes no pointer events and its container is on top', () => {
    const p = page();
    expect(disabledAnswerAt(under(p.card, p.newEdit), p.card, 0, 0)?.helpId).toBe('dashboard.new-edit');
  });

  it('a menu item over the disabled button is a tap on the menu (Help cases over New edit)', () => {
    const p = page();
    expect(disabledAnswerAt(under(p.item, p.menu, p.newEdit, p.card), p.item, 0, 0)).toBeNull();
  });

  it('a backdrop or menu panel covering the disabled button is not a tap on it', () => {
    const p = page();
    expect(disabledAnswerAt(under(p.backdrop, p.newEdit, p.card), p.backdrop, 0, 0)).toBeNull();
    expect(disabledAnswerAt(under(p.menu, p.newEdit, p.card), p.menu, 0, 0)).toBeNull();
  });
});
