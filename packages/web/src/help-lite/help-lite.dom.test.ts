// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setRecorder } from '../help/instance.js';
import { FlightRecorder } from '../help/recorder.js';
import { memoryTrayStore, setTrayStore, trayItems, type TrayStore } from '../help/tray.js';
import { officeLog } from './office-log.js';
import { closeOverlay, openOverlay } from './overlay.js';
import { startHelpPage } from './page.js';

// Decision 51: contacts are email only
const JOY = { name: 'Joy', how: 'Church office', email: 'office@church.org' };
const CONFIG = { v: 1 as const, at: '', contacts: [JOY], developerName: 'the developer', repo: 'vrwarp/halley', publicUrl: 'https://halley.church.org', jitterMs: 0, practice: null };

let tray: TrayStore;
let halley: 'away' | 'nas' | 'up' = 'nas';
let posts: Array<{ url: string; body: Record<string, unknown> }> = [];

const json = (body: unknown, status = 200, mark = true) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...(mark ? { 'X-Halley': '1' } : {}) } });

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out: ${what}`);
}

beforeEach(() => {
  (window as unknown as { __halleyApp?: boolean }).__halleyApp = true;
  setRecorder(new FlightRecorder({ openStore: undefined, local: null }));
  tray = memoryTrayStore();
  setTrayStore(tray);
  localStorage.setItem('halley.help.config', JSON.stringify(CONFIG));
  localStorage.setItem('halley.help.identity', JSON.stringify({ email: 'ruth@church.org', name: 'Ruth', role: 'editor' }));
  posts = [];
  halley = 'nas';
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://')) return new Response(null, { status: 204 });
    if (url.startsWith('/help-lite/config.json')) return json(CONFIG);
    if (halley === 'away') throw new TypeError('Failed to fetch');
    if (halley === 'nas') return new Response('<h1>502 Bad Gateway</h1>', { status: 502, headers: { 'Content-Type': 'text/html' } });
    if (init?.method === 'POST') {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      return json({ case: {} }, 201);
    }
    return json({ ok: true });
  }) as typeof fetch;
});

afterEach(() => {
  setTrayStore(null);
  closeOverlay();
  document.body.innerHTML = '';
  localStorage.clear();
  sessionStorage.clear();
  location.hash = '';
});

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('the layer-2 help page', () => {
  it('checks one link at a time, gives a plain verdict, keeps the report on the phone and sends it when Halley is back', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    await until(() => byId('help-lite-verdict')?.textContent === "Your internet is fine. Halley's server isn't answering. That isn't your fault.", 'the verdict');
    expect([...document.querySelectorAll('[data-testid="help-lite-checks"] [data-link]')].map((e) => `${e.getAttribute('data-link')}:${e.getAttribute('data-state')}`)).toEqual(['phone:ok', 'address:ok', 'halley:down']);
    expect(byId('help-lite-status')!.textContent).toBe("Simple mode: Halley's server is away. I can still help and send this.");
    // The ways to tell someone, with the admin's contacts (names and emails; decision 51: no phone or hours)
    const code = byId('help-lite-code')!.textContent!;
    expect(decodeURIComponent(byId('help-lite-email')!.getAttribute('href')!)).toContain(code);
    expect(byId('help-lite-email')!.textContent).toBe('Email Joy');
    expect(document.querySelector('a[href^="tel:"], a[href^="sms:"]')).toBeNull();
    expect(byId('help-lite-contacts')!.textContent).toContain('office@church.org');
    // Leave it with Halley: the biggest button, saved on the phone
    byId('help-lite-leave')!.click();
    await until(() => Boolean(byId('help-lite-left')), 'saved');
    const kept = await trayItems(tray);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ kind: 'file', code, body: { source: 'help_page', situation: 'server_unreachable', moment: 'most_broken', queued: { verdict: 'halley_not_answering' } } });
    // Changed by design (decision 63): the identity the phone knew never goes with the report
    expect((kept[0] as { body: { queued: Record<string, unknown> } }).body.queued).not.toHaveProperty('identity');
    await until(() => byId('help-lite-tray')?.getAttribute('data-waiting') === '1', 'the tray');
    // Changed by design (decision 62): the page sends the tray, so the line is the same everywhere
    expect(byId('help-lite-tray-when')!.textContent).toBe("I'll send this as soon as Halley is back while this page is open, or next time you open Halley.");
    expect(byId('help-lite-email-now')!.textContent).toBe('Email Joy now');
    // What they were doing (optional, one tap)
    [...byId('help-lite-doing')!.querySelectorAll('button')].find((b) => b.textContent === 'Publishing')!.click();
    await until(async () => (await trayItems(tray)).length === 2, 'the doing answer');
    // Halley is back: Check again → it answers → the tray goes and empties
    halley = 'up';
    byId('help-lite-try-again')!.click();
    await until(() => byId('help-lite-verdict')?.textContent === 'Halley is answering again.', 'Halley back');
    await until(async () => (await trayItems(tray)).length === 0, 'the tray to empty');
    expect(posts.map((p) => p.url)).toEqual(['/api/help/cases', `/api/help/cases/${code}/enrich`]);
    expect(byId('help-lite-tray')).toBeNull();
    // Fix round 3: it went and Halley answers: "Sent" once, and nothing left to tell or check
    await until(() => byId('help-lite-left')?.textContent === `Your code is ${code}.`, 'the code line');
    expect(byId('help-lite-tell')).toBeNull();
    expect(byId('help-lite-email')).toBeNull();
    expect(byId('help-lite-try-again')).toBeNull();
    // Decision 50: the ending card, with Back to Halley (no automatic return)
    expect(byId('help-lite-ending')!.textContent).toContain('Halley is back, your report went.');
    expect(byId('help-lite-back')!.getAttribute('href')).toBe('/');
  });

  it("fix round 3 (theme D): the page's checks carry the phone's request ids and are recorded as the failed requests they were; so is the page load it stands in for", async () => {
    const seen: Array<{ url: string; id: string | null }> = [];
    const inner = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), id: new Headers(init?.headers).get('X-Request-Id') });
      return inner(input, init);
    }) as typeof fetch;
    const meta = document.createElement('meta');
    meta.name = 'halley-nav';
    meta.content = 'b-swab12cd-3|502|40';
    document.head.append(meta);
    try {
      const root = document.createElement('div');
      document.body.append(root);
      await startHelpPage(root);
      await until(() => byId('help-lite-verdict')?.textContent === "Your internet is fine. Halley's server isn't answering. That isn't your fault.", 'the verdict');
      const ping = seen.find((s) => s.url.startsWith('/api/help/ping'))!;
      expect(ping.id).toMatch(/^b-[A-Za-z0-9]+-\d+$/);
      // Never on the probe outside Halley
      expect(seen.find((s) => s.url.startsWith('https://'))!.id).toBeNull();
      const { getRecorder } = await import('../help/instance.js');
      const reqs = getRecorder().snapshot().events.filter((e) => e.kind === 'request') as Array<{ requestId: string; route: string; outcome: string; status?: number }>;
      expect(reqs).toContainEqual(expect.objectContaining({ requestId: ping.id, route: '/api/help/ping', outcome: 'http_error', status: 502 }));
      expect(reqs).toContainEqual(expect.objectContaining({ requestId: 'b-swab12cd-3', route: '/', outcome: 'http_error', status: 502 }));
      // Left with Halley: the report carries them
      byId('help-lite-leave')!.click();
      await until(() => Boolean(byId('help-lite-left')), 'saved');
      const kept = (await trayItems(tray))[0]!;
      const sent = JSON.stringify(kept.body);
      expect(sent).toContain(ping.id!);
      expect(sent).toContain('b-swab12cd-3');
    } finally {
      meta.remove();
    }
  });

  it('decision 47: a real stop announced before Halley went keeps the practice banner on the help page until Halley is back', async () => {
    const now = Date.now();
    localStorage.setItem('halley.help.practice', JSON.stringify({ state: 'real_stop', label: 'x', since: new Date(now).toISOString(), until: new Date(now + 120_000).toISOString(), by: 'an admin' }));
    halley = 'away';
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    await until(() => Boolean(byId('help-lite-practice')), 'the practice banner from the announcement');
    halley = 'up';
    byId('help-lite-try-again')!.click();
    await until(() => byId('help-lite-verdict')?.textContent === 'Halley is answering again.', 'Halley back');
    await until(() => byId('help-lite-practice') === null, 'the banner to go');
    expect(localStorage.getItem('halley.help.practice')).toBeNull();
  });

  it('fix round 3 (theme F): the rehearsal banner goes once Halley answers and says the rehearsal is over', async () => {
    const meta = document.createElement('meta');
    meta.name = 'halley-practice';
    meta.content = 'server_502';
    document.head.append(meta);
    try {
      const root = document.createElement('div');
      document.body.append(root);
      await startHelpPage(root);
      await until(() => Boolean(byId('help-lite-practice')), 'the practice banner');
      halley = 'up';
      byId('help-lite-try-again')!.click();
      await until(() => byId('help-lite-verdict')?.textContent === 'Halley is answering again.', 'Halley back');
      await until(() => byId('help-lite-practice') === null, 'the banner to go');
    } finally {
      meta.remove();
    }
  });

  it('fix round 3: a report left while the phone was offline is labelled "Your phone was offline", not "Halley wasn\'t answering"', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    try {
      const root = document.createElement('div');
      document.body.append(root);
      await startHelpPage(root);
      await until(() => byId('help-lite-verdict')?.textContent === "Your phone isn't connected to the internet. Halley is probably fine.", 'the verdict');
      byId('help-lite-leave')!.click();
      await until(async () => (await trayItems(tray)).length === 1, 'saved');
      expect((await trayItems(tray))[0]!.label).toBe('Your phone was offline');
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    }
  });

  it('the phone offline: says so (not Halley), and still offers every way to tell someone', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    try {
      const root = document.createElement('div');
      document.body.append(root);
      await startHelpPage(root);
      await until(() => byId('help-lite-verdict')?.textContent === "Your phone isn't connected to the internet. Halley is probably fine.", 'the verdict');
      expect(byId('help-lite-copy')).not.toBeNull();
      expect(byId('help-lite-leave')).not.toBeNull();
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    }
  });

  it('no contacts set by an admin: neutral words, no Text or Call (decision 8: nothing built in)', async () => {
    localStorage.setItem('halley.help.config', JSON.stringify({ ...CONFIG, contacts: [] }));
    globalThis.fetch = vi.fn(async () => new Response('<h1>502</h1>', { status: 502 })) as typeof fetch;
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    await until(() => Boolean(byId('help-lite-contacts')), 'the contacts box');
    expect(byId('help-lite-contacts')!.textContent).toBe('You can also tell the person who looks after Halley at your church.');
    expect(byId('help-lite-email')).toBeNull();
    expect(byId('help-lite-copy')).not.toBeNull();
  });

  it('for admins, a pre-filled GitHub issue with only the digest; for the office, the office log and call sheet', async () => {
    localStorage.setItem('halley.help.identity', JSON.stringify({ email: 'admin@church.org', name: 'Mark', role: 'admin' }));
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    await until(() => Boolean(byId('help-lite-github')), 'the GitHub link');
    expect(decodeURIComponent(byId('help-lite-github')!.getAttribute('href')!)).toMatch(/github\.com\/vrwarp\/halley\/issues\/new\?title=.*HLPD1 HLP-/s);
    expect(byId('help-lite-office')!.textContent).toContain('office log');
  });

  it('an editor who is not one of the contacts does not get the office links (fix round 1)', async () => {
    localStorage.setItem('halley.help.identity', JSON.stringify({ email: 'ruth@church.org', name: 'Ruth', role: 'editor' }));
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    await until(() => Boolean(byId('help-lite-try-again')), 'the page');
    expect(byId('help-lite-office')).toBeNull();
  });
});

describe("Joy's office log", () => {
  it('works with Halley away: the same fields as a case, kept on this computer, sent when Halley is back', async () => {
    halley = 'away';
    const root = document.createElement('div');
    document.body.append(root);
    await officeLog(root, CONFIG);
    (byId('office-log-who') as HTMLInputElement).value = 'Ruth Ashcombe';
    (byId('office-log-how') as HTMLSelectElement).value = 'Phone call';
    (byId('office-log-doing') as HTMLInputElement).value = 'posting the announcement';
    (byId('office-log-what') as HTMLSelectElement).value = 'publish_failed';
    byId('office-log-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => Boolean(byId('office-log-saved')), 'saved');
    const [item] = await trayItems(tray);
    expect(item).toMatchObject({ kind: 'file', label: 'Office log: Ruth Ashcombe', body: { source: 'office_log', onBehalfOf: 'Ruth Ashcombe', situation: 'publish_failed', moment: 'broken' } });
    expect((item!.body as { words: string }).words).toContain('How they reached the office: Phone call');
    await until(() => byId('office-log-list')?.getAttribute('data-waiting') === '1', 'the list');
    halley = 'up';
    window.dispatchEvent(new Event('online'));
    await until(async () => (await trayItems(tray)).length === 0, 'sent');
    expect(posts[0]!.body).toMatchObject({ source: 'office_log', onBehalfOf: 'Ruth Ashcombe' });
  });

  it('reads back what was written, can change it before it goes, and times are choices in this browser\'s own writing (fix round 1)', async () => {
    halley = 'away';
    const root = document.createElement('div');
    document.body.append(root);
    await officeLog(root, CONFIG);
    const when = byId('office-log-when') as HTMLSelectElement;
    expect(when.tagName).toBe('SELECT');
    expect(when.options[0]!.textContent).toMatch(/^Just now \(/);
    (byId('office-log-who') as HTMLInputElement).value = 'Margaret Ellison';
    (byId('office-log-notes') as HTMLTextAreaElement).value = 'A grey pgae saying bad gateway';
    when.value = '30';
    byId('office-log-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => byId('office-log-list')?.getAttribute('data-waiting') === '1', 'the list');
    expect(byId('office-log-entry-words')!.textContent).toBe('A grey pgae saying bad gateway');
    const [item] = await trayItems(tray);
    expect(Math.abs(item!.at - (Date.now() - 30 * 60_000))).toBeLessThan(5_000);
    // What Joy wrote stays with the waiting item; it is not part of what is sent
    expect((item!.body as Record<string, unknown>).officeLog).toBeUndefined();
    byId('office-log-change')!.click();
    await until(() => (byId('office-log-notes') as HTMLTextAreaElement | null)?.value === 'A grey pgae saying bad gateway', 'back in the form');
    expect(await trayItems(tray)).toHaveLength(0);
    (byId('office-log-notes') as HTMLTextAreaElement).value = 'A grey page saying bad gateway';
    byId('office-log-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => byId('office-log-entry-words')?.textContent === 'A grey page saying bad gateway', 'saved again');
  });
});

describe('the help bundle over a broken app', () => {
  it('main scripts failed: the error card, Get help on the scripted cards, the case filed (or kept when Halley is away)', async () => {
    halley = 'away';
    await openOverlay({ mode: 'app_failed', what: "Halley didn't open on this phone." });
    expect(byId('help-lite-verdict')!.textContent).toBe("That didn't work.");
    expect(byId('help-lite-error-card')!.textContent).toContain("You didn't break anything.");
    expect(byId('help-lite-email')).not.toBeNull();
    byId('help-lite-get-help')!.click();
    await until(() => Boolean(byId('help-lite-card')), 'a card');
    byId('help-lite-send-now')!.click();
    await until(() => byId('help-lite-delivery')?.textContent === "Halley's server didn't answer. I'll send this when it's back.", 'kept');
    const [filed, sent] = await trayItems(tray);
    expect(filed).toMatchObject({ kind: 'file', body: { source: 'error_card', situation: 'app_crashed' } });
    expect(sent).toMatchObject({ kind: 'enrich', body: { sentByPerson: true } });
  });

  it('Help failed itself: drops to Copy report / Email …, and logs "help failed at step X" into the case', async () => {
    halley = 'up';
    await openOverlay({ mode: 'help_failed', code: 'HLP-7K2Q-M4XA', filed: true, helpFailedAt: 'repair.running' });
    expect(byId('help-lite-verdict')!.textContent).toBe('Help stopped on this screen.');
    expect(byId('help-lite-copy')).not.toBeNull();
    expect(byId('help-lite-email')).not.toBeNull();
    await until(() => posts.length === 1, 'the failure logged');
    expect(posts[0]).toMatchObject({ url: '/api/help/cases/HLP-7K2Q-M4XA/enrich', body: { helpFailedAt: 'repair.running' } });
  });
});
