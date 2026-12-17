// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { forgetRescued, installRescue, keepRescued, listRescued, rescueToOffer } from './rescue.js';

afterEach(() => {
  window.localStorage.clear();
  document.body.innerHTML = '';
});

describe('rescue: what the person typed, kept safe on the device', () => {
  it('keeps typing from the composer and forms, never passwords or Help’s own fields', async () => {
    installRescue();
    document.body.innerHTML = `
      <textarea data-help-id="composer-input"></textarea>
      <input type="password" name="pw" />
      <div data-help-ui><input type="text" data-testid="help-typed" /></div>`;
    const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) => {
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    type(document.querySelector('textarea')!, "Please add Sunday's notice to the home page");
    type(document.querySelector('input[type=password]')!, 'hunter2-secret-password');
    type(document.querySelector('[data-testid=help-typed]')!, 'words typed into Help itself');
    await new Promise((r) => setTimeout(r, 700));
    const kept = listRescued();
    expect(kept.map((r) => r.key)).toEqual(['composer-input']);
    // Offered back once the box is empty again (the send failed, the page reloaded)
    expect(rescueToOffer()).toBeNull();
    document.querySelector('textarea')!.value = '';
    expect(rescueToOffer()?.text).toBe("Please add Sunday's notice to the home page");
  });

  it('forgets the words of a form that was sent', async () => {
    installRescue();
    document.body.innerHTML = '<form><input type="text" data-help-id="dashboard.title" /></form>';
    const input = document.querySelector('input')!;
    input.value = 'Update the Easter service times';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 700));
    expect(listRescued().map((r) => r.key)).toEqual(['dashboard.title']);
    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(listRescued()).toEqual([]);
  });

  it('forgets words the person cleared, and words that were sent', () => {
    keepRescued('composer-input', '/', 'A long enough message to keep');
    keepRescued('composer-input', '/', '');
    expect(listRescued()).toEqual([]);
    keepRescued('composer-input', '/', 'A long enough message to keep');
    forgetRescued('composer-input');
    expect(listRescued()).toEqual([]);
    // Kept for a day only
    keepRescued('page.title', '/', 'Fall retreat sign-up page', Date.now() - 25 * 60 * 60_000);
    expect(listRescued()).toEqual([]);
  });
});
