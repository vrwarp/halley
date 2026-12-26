/**
 * The preview toolbar at every window width from 640 px (where the desktop layout starts) upwards.
 *
 * Between 640 and about 900 px the page picker used to be drawn over the Browse | Edit switch: on an
 * iPad held upright "Browse" was covered and a tap on it opened the page picker, so Edit could not
 * be left without a keyboard. The toolbar is now one row in which only the page picker gives way.
 * These tests measure the real layout: nothing overlaps, nothing is cut off, and the mode button
 * can be hit, at every width, with Edit off and on, on the home page and on a long page address.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openStubbedEditor, startStubbedApp, type Page, type StubbedApp } from './stubbed-editor.js';

let app: StubbedApp;
beforeAll(async () => {
  app = await startStubbedApp();
});
afterAll(async () => {
  await app?.close();
});

const WIDTHS = [640, 650, 660, 672, 680, 700, 719, 720, 744, 760, 767, 768, 780, 800, 810, 819, 820, 834, 860, 880, 900, 940, 960, 1000, 1023, 1024, 1100, 1280, 1440];

interface Measured {
  toolbarWidth: number;
  /** Furthest one control reaches into the next one (0: none). */
  overlap: number;
  /** Furthest any part of a control sticks out of the control it belongs to. */
  spill: number;
  /** Furthest any control reaches past the toolbar's right padding. */
  cut: number;
  /** Share of the mode button that is on top at its own place (100: all of it can be hit). */
  modeHit: number;
  modeLabel: string;
  screenSizes: boolean;
}

/** Measured in the page; a string so that the test runner does not rewrite it. */
const MEASURE = `(() => {
  const mode = document.querySelector('[data-help-id^="preview.edit-"]');
  const bar = document.querySelector('button[aria-label="Switch page"]').closest('.border-b');
  const row = bar.firstElementChild;
  const br = bar.getBoundingClientRect();
  const kids = [...row.children].filter((el) => el.getBoundingClientRect().width > 0);
  const rects = kids.map((el) => el.getBoundingClientRect());
  let overlap = 0;
  for (let i = 1; i < rects.length; i++) overlap = Math.max(overlap, rects[i - 1].right - rects[i].left);
  let spill = 0;
  for (const el of kids) {
    const r = el.getBoundingClientRect();
    for (const d of el.querySelectorAll('button, span, svg')) {
      const dr = d.getBoundingClientRect();
      if (dr.width === 0 || d.closest('[role="dialog"]')) continue;
      spill = Math.max(spill, dr.right - r.right, r.left - dr.left);
    }
  }
  const cut = Math.max(0, ...rects.map((r) => r.right - (br.right - 14)));
  let hit = 0;
  let total = 0;
  const mr = mode.getBoundingClientRect();
  for (let i = 1; i <= 5; i++) for (let j = 1; j <= 3; j++) {
    const top = document.elementFromPoint(mr.left + (mr.width * i) / 6, mr.top + (mr.height * j) / 4);
    total++;
    if (top && (top === mode || mode.contains(top))) hit++;
  }
  return {
    toolbarWidth: Math.round(br.width),
    overlap: Math.round(overlap * 10) / 10,
    spill: Math.round(spill * 10) / 10,
    cut: Math.round(cut * 10) / 10,
    modeHit: Math.round((hit / total) * 100),
    // the words as drawn (the first child after the icon; the shortcut hint is not part of them)
    modeLabel: mode.querySelector('span').innerText.trim(),
    screenSizes: Boolean(document.querySelector('[aria-label="Preview screen size"]')),
  };
})()`;

async function measureAt(page: Page, width: number): Promise<Measured> {
  await page.setViewportSize({ width, height: 800 });
  // The editor has drawn this width: the screen sizes are there from 820 px and gone below it.
  await page.waitForFunction(
    (w) => window.innerWidth === w && Boolean(document.querySelector('[aria-label="Preview screen size"]')) === w >= 820,
    width,
  );
  return (await page.evaluate(MEASURE)) as Measured;
}

async function expectCleanAtEveryWidth(page: Page, what: string): Promise<void> {
  const problems: string[] = [];
  for (const width of WIDTHS) {
    const m = await measureAt(page, width);
    if (m.overlap > 0.5 || m.spill > 0.5 || m.cut > 0.5 || m.modeHit !== 100) problems.push(`${what} at ${width}px: ${JSON.stringify(m)}`);
  }
  expect(problems).toEqual([]);
}

const editButton = (page: Page) => page.getByRole('button', { name: 'Edit this page', exact: true });
const doneButton = (page: Page) => page.getByRole('button', { name: 'Done editing', exact: true });

describe('Preview toolbar layout', () => {
  it('never overlaps or cuts off its controls from 640 px up, with Edit off and on', async () => {
    const editor = await openStubbedEditor(app);
    try {
      const { page } = editor;
      await editButton(page).waitFor();
      await expectCleanAtEveryWidth(page, 'home page, Edit off');
      await page.setViewportSize({ width: 1280, height: 800 });
      await editButton(page).click();
      await doneButton(page).waitFor();
      await expectCleanAtEveryWidth(page, 'home page, Edit on');
    } finally {
      await editor.close();
    }
  });

  it('gives way with the page picker alone when the page address is long', async () => {
    const long = '/get-connected/discipleship-groups-for-young-adults';
    const editor = await openStubbedEditor(app, { routes: ['/', long] });
    try {
      const { page } = editor;
      await page.getByRole('button', { name: 'Switch page' }).click();
      await page.getByRole('dialog', { name: 'Switch page' }).getByRole('button', { name: long }).click();
      await page.getByRole('button', { name: 'Change page URL' }).waitFor();
      await expectCleanAtEveryWidth(page, 'long address, Edit off');
      await page.setViewportSize({ width: 1280, height: 800 });
      await editButton(page).click();
      await doneButton(page).waitFor();
      await expectCleanAtEveryWidth(page, 'long address, Edit on');
      // the address shortens with an ellipsis; the buttons around it keep their size
      const narrow = await measureAt(page, 768);
      expect(narrow.modeLabel).toBe('Done editing');
    } finally {
      await editor.close();
    }
  });

  it('says "Edit this page" in full on an upright iPad and shortens it only on the narrowest windows', async () => {
    const editor = await openStubbedEditor(app);
    try {
      const { page } = editor;
      await editButton(page).waitFor();
      expect((await measureAt(page, 640)).modeLabel).toBe('Edit');
      for (const width of [744, 768, 810, 820, 834, 1024]) {
        expect((await measureAt(page, width)).modeLabel, `at ${width}px`).toBe('Edit this page');
      }
    } finally {
      await editor.close();
    }
  });

  it('can be switched on and off by touch at the widths where the switch used to be covered', async () => {
    for (const width of [640, 768, 820, 834]) {
      const editor = await openStubbedEditor(app, { viewport: { width, height: 1100 }, touch: true });
      try {
        const { page } = editor;
        const preview = await editor.preview();
        await editButton(page).tap();
        await doneButton(page).waitFor();
        await preview.waitForSelector('#__halley-bridge-host[data-mode="edit"]', { state: 'attached' });
        // the way back used to open the page picker instead
        await doneButton(page).tap();
        await editButton(page).waitFor();
        await preview.waitForSelector('#__halley-bridge-host[data-mode="browse"]', { state: 'attached' });
        expect(await page.getByRole('dialog', { name: 'Switch page' }).count(), `page picker at ${width}px`).toBe(0);
      } finally {
        await editor.close();
      }
    }
  });

  it('keeps the page list and the panels of the page picker inside the narrowest window', async () => {
    const editor = await openStubbedEditor(app, { viewport: { width: 640, height: 720 } });
    try {
      const { page } = editor;
      await page.getByRole('button', { name: 'Switch page' }).click();
      await page.getByRole('dialog', { name: 'Switch page' }).getByRole('button', { name: '/about' }).click();
      await page.getByRole('button', { name: 'Change page URL' }).waitFor();
      const rightEdgeOf = async (text: string) => {
        const box = await page.getByText(text, { exact: true }).locator('xpath=ancestor::*[contains(@class,"absolute")][1]').boundingBox();
        return Math.round(box!.x + box!.width);
      };

      await page.getByRole('button', { name: 'Switch page' }).click();
      expect(await rightEdgeOf('Current page')).toBeLessThanOrEqual(640);
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Page visibility: Public' }).click();
      expect(await rightEdgeOf('This page is currently public')).toBeLessThanOrEqual(640);
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Change page URL' }).click();
      expect(await rightEdgeOf('Change page URL')).toBeLessThanOrEqual(640);
    } finally {
      await editor.close();
    }
  });

  it('keeps Get latest in the … menu where its label has no room, so only one reload icon shows', async () => {
    const editor = await openStubbedEditor(app, { viewport: { width: 767, height: 800 } });
    try {
      const { page } = editor;
      const inBar = page.getByTitle('Bring in the latest updates from the live site');
      const more = page.getByRole('button', { name: 'More actions' });
      const inMenu = page.getByRole('menuitem', { name: /Get latest/ });
      expect(await inBar.isVisible()).toBe(false);
      await more.click();
      const synced = page.waitForRequest((r) => r.method() === 'POST' && /\/sync/.test(r.url()));
      await inMenu.click();
      await synced;

      await page.setViewportSize({ width: 768, height: 800 });
      await inBar.waitFor();
      // The update just started may still be running (the button then says "Updating…"): wait for it to end
      await inBar.filter({ hasText: 'Get latest' }).waitFor();
      await more.click();
      await page.getByRole('menuitem', { name: /Help/ }).waitFor();
      expect(await inMenu.isVisible()).toBe(false);
    } finally {
      await editor.close();
    }
  });

  it('closes an open panel on Esc without leaving Edit', async () => {
    const editor = await openStubbedEditor(app);
    try {
      const { page } = editor;
      await page.getByRole('button', { name: 'Switch page' }).click();
      await page.getByRole('dialog', { name: 'Switch page' }).getByRole('button', { name: '/about' }).click();
      await page.getByRole('button', { name: 'Change page URL' }).waitFor();
      await editButton(page).click();
      await doneButton(page).waitFor();

      for (const [open, shows] of [
        ['Page visibility: Public', 'This page is currently public'],
        ['Change page URL', 'Change page URL'],
        ['Switch page', 'Current page'],
      ] as const) {
        await page.getByRole('button', { name: open }).first().click();
        await page.getByText(shows, { exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await page.getByText(shows, { exact: true }).waitFor({ state: 'detached' });
        expect(await doneButton(page).count(), `Edit after Esc on ${open}`).toBe(1);
      }
      // with nothing open, Esc is the way out of Edit
      await page.keyboard.press('Escape');
      await editButton(page).waitFor();
    } finally {
      await editor.close();
    }
  });

  it('leaves the screen sizes out under 820 px, where the preview is phone-sized anyway, and brings the choice back', async () => {
    const editor = await openStubbedEditor(app, { viewport: { width: 1280, height: 800 } });
    try {
      const { page } = editor;
      const frameWidth = () => page.locator('iframe[title="Live website preview"]').evaluate((el) => Math.round(el.parentElement!.getBoundingClientRect().width));
      const stageWidth = () => page.locator('iframe[title="Live website preview"]').evaluate((el) => Math.round(el.parentElement!.parentElement!.getBoundingClientRect().width));

      await page.getByRole('button', { name: 'Mobile view' }).click();
      await expect.poll(frameWidth).toBe(390);

      // narrower than 820: no screen-size buttons, and the preview fills its space
      expect((await measureAt(page, 819)).screenSizes).toBe(false);
      await expect.poll(async () => (await stageWidth()) - (await frameWidth())).toBeLessThanOrEqual(34);

      // wide again: the buttons are back and so is the choice made before
      expect((await measureAt(page, 820)).screenSizes).toBe(true);
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect.poll(frameWidth).toBe(390);
      expect(await page.getByRole('button', { name: 'Mobile view' }).getAttribute('aria-pressed')).toBe('true');
    } finally {
      await editor.close();
    }
  });
});
