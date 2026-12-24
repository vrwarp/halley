/**
 * The offer shown where plain text or a picture is clicked in Browse ("Change this heading?").
 *
 * A click on a heading in Browse used to do nothing at all, which left people thinking the preview
 * could not be edited. It now answers with "Edit it" (the editor switches to Edit with that piece
 * selected) and "Ask AI" (the piece is attached to the chat). These tests run the real preview
 * bridge in a small page and check which clicks get the offer, and what its buttons do.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openStubbedEditor, src, startStubbedApp, type Frame, type Page, type StubbedApp, type StubbedEditor } from './stubbed-editor.js';

let app: StubbedApp;
beforeAll(async () => {
  app = await startStubbedApp();
});
afterAll(async () => {
  await app?.close();
});

const PIXEL = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22200%22 height=%22120%22%3E%3Crect width=%22200%22 height=%22120%22 fill=%22%23888%22/%3E%3C/svg%3E';

/** A page with one of everything a click can land on. */
const body = (route: string) => `
<main ${src('5:3')}>
  <h1 id="h" ${src('6:5')}>Welcome to <span id="accent" ${src('6:20')}>our community</span></h1>
  <p id="p" ${src('7:5')}>Join us every Sunday morning at 10am.</p>
  <p id="auto" ${src('8:5')}>Filled in <span id="auto-part" ${src('8:17')}>automatically</span></p>
  <p ${src('9:5')}><a id="link" href="/p/e1/about" ${src('9:8')}>About this church</a></p>
  <button id="button" type="button" ${src('10:5')}>Open menu</button>
  <div id="card" style="cursor:pointer" ${src('11:5')}><p id="card-text" ${src('11:20')}>A card the page opens itself</p></div>
  <img id="img" src="${PIXEL}" width="200" height="120" alt="The building" ${src('12:5')} />
  <div id="blank" style="height:160px" ${src('13:5')}></div>
  <p id="where">${route}</p>
</main>`;

/** Line 8 is filled in by the site; everything else is plain text that can be typed in. */
const inspect = (loc: string) =>
  loc === '8:5'
    ? { editability: 'dynamic', reason: 'Contains dynamic Astro expression' }
    : { editability: 'editable-static', snapshotHash: 'h', fileHash: 'f', contentHash: 'c' };

/** What the offer shows, read from the bridge's own layer in the preview. */
const OFFER = `(() => {
  const root = document.getElementById('__halley-bridge-host').shadowRoot;
  const offer = root.querySelector('.offer');
  const box = root.querySelector('.offer-box').getBoundingClientRect();
  const r = offer.getBoundingClientRect();
  return {
    open: offer.classList.contains('open'),
    docked: offer.classList.contains('touch'),
    question: root.querySelector('.offer-q').textContent,
    buttons: [...offer.querySelectorAll('button')].map((b) => b.textContent.trim() || b.getAttribute('aria-label')),
    top: Math.round(r.top),
    bottom: Math.round(r.bottom),
    outline: { left: Math.round(box.left), top: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) },
  };
})()`;
interface Offer {
  open: boolean;
  docked: boolean;
  question: string;
  buttons: string[];
  top: number;
  bottom: number;
  outline: { left: number; top: number; width: number; height: number };
}
const offerOf = async (preview: Frame) => (await preview.evaluate(OFFER)) as Offer;
const offerOpen = (preview: Frame) => preview.evaluate(`document.getElementById('__halley-bridge-host').shadowRoot.querySelector('.offer').classList.contains('open')`);
const pressOffer = (preview: Frame, which: 'edit' | 'ask' | 'close') => preview.locator(`#__halley-bridge-host button[data-offer="${which}"]`).click();

const editButton = (page: Page) => page.getByRole('button', { name: 'Edit this page', exact: true });
const doneButton = (page: Page) => page.getByRole('button', { name: 'Done editing', exact: true });

async function open(opts: Parameters<typeof openStubbedEditor>[1] = {}): Promise<StubbedEditor & { frame: Frame }> {
  const editor = await openStubbedEditor(app, { previewBody: body, inspect, ...opts });
  const frame = await editor.preview();
  await frame.waitForSelector('#h');
  return { ...editor, frame };
}

describe('Click offer in Browse', () => {
  it('answers a click on a heading, a paragraph or a picture, and outlines the piece', async () => {
    const { page, frame, close } = await open();
    try {
      await editButton(page).waitFor();
      expect(await offerOpen(frame)).toBe(false);

      await frame.locator('#h').click({ position: { x: 20, y: 12 } });
      await expect.poll(() => offerOpen(frame)).toBe(true);
      let offer = await offerOf(frame);
      expect(offer.question).toBe('Change this heading?');
      expect(offer.buttons).toEqual(['Edit it', 'Ask AI', 'Close']);
      expect(offer.docked).toBe(false);
      const h1 = await frame.locator('#h').boundingBox();
      const frameBox = await page.locator('iframe[title="Live website preview"]').boundingBox();
      // the outline hugs the heading (a few pixels of room around it), and the offer sits just under it
      expect(offer.outline.width).toBeGreaterThanOrEqual(Math.round(h1!.width));
      expect(offer.outline.width).toBeLessThanOrEqual(Math.round(h1!.width) + 10);
      expect(offer.top).toBeGreaterThanOrEqual(Math.round(h1!.y - frameBox!.y + h1!.height));

      // a click on a word inside the heading is about the whole heading (as in Edit)
      await frame.locator('#accent').click();
      await expect.poll(async () => (await offerOf(frame)).question).toBe('Change this heading?');
      expect((await offerOf(frame)).outline.width).toBeGreaterThanOrEqual(Math.round(h1!.width));

      // (the offer sits just under the heading, over the start of the next line: close it first)
      await pressOffer(frame, 'close');
      await frame.locator('#p').click();
      await expect.poll(async () => (await offerOf(frame)).question).toBe('Change this text?');

      await pressOffer(frame, 'close');
      await frame.locator('#img').click();
      await expect.poll(async () => (await offerOf(frame)).question).toBe('Change this picture?');

      // text the site fills in: the offer is about the part that was clicked, not the paragraph
      await pressOffer(frame, 'close');
      await frame.locator('#auto-part').click();
      await expect.poll(async () => (await offerOf(frame)).outline.width).toBeLessThan(200);
      expect((await offerOf(frame)).question).toBe('Change this text?');

      // nothing changed the mode
      expect(await editButton(page).count()).toBe(1);
    } finally {
      await close();
    }
  });

  it('leaves links, buttons, things the page reacts to and empty space alone', async () => {
    const { page, frame, preview, close } = await open();
    try {
      await frame.locator('#button').click();
      await frame.locator('#card-text').click();
      await frame.locator('#blank').click();
      expect(await offerOpen(frame)).toBe(false);

      // an open offer goes away on a click elsewhere, on Esc, and when a word is double-clicked to copy it
      await frame.locator('#p').click();
      await expect.poll(() => offerOpen(frame)).toBe(true);
      await frame.locator('#blank').click();
      await expect.poll(() => offerOpen(frame)).toBe(false);

      await frame.locator('#p').click();
      await expect.poll(() => offerOpen(frame)).toBe(true);
      await page.keyboard.press('Escape');
      await expect.poll(() => offerOpen(frame)).toBe(false);
      expect(await editButton(page).count()).toBe(1);

      await frame.locator('#p').dblclick({ position: { x: 8, y: 8 } }); // on the word "Join"
      await expect.poll(() => offerOpen(frame)).toBe(false);
      expect(String(await frame.evaluate('String(window.getSelection())')).trim()).not.toBe('');
      await frame.evaluate('window.getSelection().removeAllRanges()');

      await frame.locator('#p').click();
      await expect.poll(() => offerOpen(frame)).toBe(true);
      await pressOffer(frame, 'close');
      await expect.poll(() => offerOpen(frame)).toBe(false);

      // a link still goes to its page
      await frame.locator('#link').click();
      await expect.poll(async () => (await preview()).locator('#where').textContent()).toBe('/about');
      expect(await offerOpen(await preview())).toBe(false);
    } finally {
      await close();
    }
  });

  it('"Edit it" switches to Edit with the piece selected and the caret where the click was', async () => {
    const { page, frame, close } = await open();
    try {
      await frame.locator('#h').click({ position: { x: 20, y: 12 } });
      await expect.poll(() => offerOpen(frame)).toBe(true);
      await pressOffer(frame, 'edit');

      await doneButton(page).waitFor();
      await frame.waitForSelector('#__halley-bridge-host[data-mode="edit"]', { state: 'attached' });
      await frame.waitForSelector('#h[contenteditable="true"]');
      expect(await offerOpen(frame)).toBe(false);
      const caret = await frame.evaluate(`(() => { const s = window.getSelection(); return Boolean(s && s.rangeCount && document.getElementById('h').contains(s.anchorNode)); })()`);
      expect(caret).toBe(true);
      // typing goes into the heading
      await page.keyboard.type('X');
      expect(await frame.locator('#h').textContent()).toContain('X');

      // back in Browse the heading is plain again
      await page.keyboard.press('Escape');
      await doneButton(page).click();
      await editButton(page).waitFor();
      await frame.waitForSelector('#__halley-bridge-host[data-mode="browse"]', { state: 'attached' });
    } finally {
      await close();
    }
  });

  it('"Ask AI" attaches the piece to the chat and stays in Browse', async () => {
    const { page, frame, close } = await open();
    try {
      await frame.locator('#p').click();
      await expect.poll(() => offerOpen(frame)).toBe(true);
      await pressOffer(frame, 'ask');

      await page.getByText('1 selection attached').waitFor();
      await page.getByText(/Text: Join us every Sunday/).waitFor();
      expect(await offerOpen(frame)).toBe(false);
      expect(await editButton(page).count()).toBe(1);
    } finally {
      await close();
    }
  });

  it('is not shown where the page cannot be edited', async () => {
    for (const session of [{ canEdit: false, canPublish: false }, { id: 'b1', kind: 'browse' }]) {
      const { frame, close } = await open({
        session,
        previewBody: (route) => body(route).replaceAll('/p/e1/', `/p/${(session as { id?: string }).id ?? 'e1'}/`),
      });
      try {
        await frame.locator('#h').click();
        await frame.locator('#p').click();
        await frame.locator('#img').click();
        expect(await offerOpen(frame), JSON.stringify(session)).toBe(false);
      } finally {
        await close();
      }
    }
  });

  it('on a phone docks at the bottom, and "Edit it" turns on the phone\'s Edit', async () => {
    const { page, frame, close } = await open({ viewport: { width: 390, height: 760 }, touch: true });
    try {
      const modeSwitch = page.locator('[role="group"][aria-label="Preview interaction mode"]:visible');
      await modeSwitch.waitFor();
      await frame.locator('#h').tap();
      await expect.poll(() => offerOpen(frame)).toBe(true);
      const offer = await offerOf(frame);
      expect(offer.question).toBe('Change this heading?');
      expect(offer.docked).toBe(true);
      const viewportHeight = await frame.evaluate('window.innerHeight');
      expect(offer.bottom).toBeGreaterThan(Number(viewportHeight) - 60);

      await frame.locator('#__halley-bridge-host button[data-offer="edit"]').tap();
      await frame.waitForSelector('#__halley-bridge-host[data-mode="edit"]', { state: 'attached' });
      await expect.poll(() => modeSwitch.getByRole('button', { name: 'Edit', exact: true }).getAttribute('aria-pressed')).toBe('true');
      // on a phone the piece is selected; typing starts with its own Edit text button
      await frame.locator('#__halley-bridge-host .toolbar.open').waitFor();
      expect(await frame.locator('#h[contenteditable="true"]').count()).toBe(0);
    } finally {
      await close();
    }
  });
});

describe('Opening hint', () => {
  it('offers the two ways to change a page, and "Edit it yourself" turns Edit on', async () => {
    const { page, frame, close } = await open();
    try {
      await page.getByText('Two ways to change this page').waitFor();
      await page.getByText('Ask Halley', { exact: true }).waitFor();
      const card = page.getByRole('button', { name: /Edit it yourself/ });
      expect(await card.getAttribute('aria-pressed')).toBe('false');
      await card.click();
      await doneButton(page).waitFor();
      await frame.waitForSelector('#__halley-bridge-host[data-mode="edit"]', { state: 'attached' });
      expect(await card.getAttribute('aria-pressed')).toBe('true');
    } finally {
      await close();
    }
  });

  it('in a Browse & Ask conversation points to Start editing instead', async () => {
    const { page, close } = await open({ session: { id: 'b1', kind: 'browse' } });
    try {
      await page.getByText('Ask Halley about this site. To change something, press').waitFor();
      expect(await page.getByText('Two ways to change this page').count()).toBe(0);
      expect(await page.getByRole('button', { name: /Edit it yourself/ }).count()).toBe(0);
    } finally {
      await close();
    }
  });
});
