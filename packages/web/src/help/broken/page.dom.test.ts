// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { makeReferenceCode } from '@halley/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setRecorder } from '../instance.js';
import { FlightRecorder } from '../recorder.js';
import { memoryTrayStore, setTrayStore, trayItems, type TrayStore } from '../tray.js';
import { officeLog } from './case-form.js';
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
  document.body.innerHTML = '';
  localStorage.clear();
  sessionStorage.clear();
  location.hash = '';
  history.replaceState(null, '', '/');
});

/** A real code, as Halley shows them. */
const GIVEN = makeReferenceCode({ atMs: Date.now(), deviceId: '7K' });

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const typeInto = (id: string, value: string) => {
  const el = byId(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  el.value = value;
};

describe('the broken-day page at /help', () => {
  it('checks one link at a time, gives a plain verdict, keeps the report on the phone and sends it when Halley is back', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    await until(() => byId('help-lite-verdict')?.textContent === "Your internet is fine. Halley's server isn't answering.", 'the verdict');
    expect([...document.querySelectorAll('[data-testid="help-lite-checks"] [data-link]')].map((e) => `${e.getAttribute('data-link')}:${e.getAttribute('data-state')}`)).toEqual(['phone:ok', 'address:ok', 'halley:down']);
    // Changed by design (fix round 5): it says it waits, as the line under the button does
    // Changed by design (fix round 6): when it goes is said once, under the button
    expect(byId('help-lite-status')!.textContent).toBe("Simple mode: Halley's server is away. I can still help.");
    // The ways to tell someone, with the admin's contacts (names and emails; decision 51: no phone or hours)
    const code = byId('help-lite-code')!.textContent!;
    expect(decodeURIComponent(byId('help-lite-email')!.getAttribute('href')!)).toContain(code);
    expect(byId('help-lite-email')!.textContent).toBe('Email Joy');
    expect(document.querySelector('a[href^="tel:"], a[href^="sms:"]')).toBeNull();
    expect(byId('help-lite-contacts')!.textContent).toContain('office@church.org');
    // Changed by design (decision 58): what they were doing is in the one case form, folded under
    // "Add details (optional)", and goes with the case (it was a one-tap question after leaving)
    expect(byId('case-form-details')!.querySelector('summary')!.textContent).toBe('Add details (optional)');
    typeInto('case-form-doing', 'Publishing');
    // Leave it with Halley: the biggest button, saved on the phone
    byId('help-lite-leave')!.click();
    await until(() => Boolean(byId('help-lite-left')), 'saved');
    const kept = await trayItems(tray);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ kind: 'file', code, body: { source: 'help_page', situation: 'server_unreachable', moment: 'most_broken', words: 'What they were trying to do: Publishing', queued: { verdict: 'halley_not_answering' } } });
    // Fix round 7: the page's verdict is kept as the page showed it (its reassurance is its own line)
    expect((kept[0] as { body: { answers: Array<{ card: string; label: string }> } }).body.answers.find((x) => x.card === 'help_page.verdict')!.label).toBe("Your internet is fine. Halley's server isn't answering.");
    // Changed by design (decision 63): the identity the phone knew never goes with the report
    expect((kept[0] as { body: { queued: Record<string, unknown> } }).body.queued).not.toHaveProperty('identity');
    await until(() => byId('help-lite-tray')?.getAttribute('data-waiting') === '1', 'the tray');
    // Changed by design (decision 62): the page sends the tray, so the line is the same everywhere
    expect(byId('help-lite-tray-when')!.textContent).toBe("I'll send this as soon as Halley is back while this page is open, or next time you open Halley.");
    // Fix round 4: one Email Joy on the page while it waits (the tell panel's), and the code once
    expect(document.querySelectorAll('[data-testid="help-lite-email"], [data-testid="help-lite-email-now"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-testid="help-lite-code"]')).toHaveLength(0);
    // Halley is back: Check again → it answers → the tray goes and empties
    halley = 'up';
    byId('help-lite-try-again')!.click();
    await until(async () => (await trayItems(tray)).length === 0, 'the tray to empty');
    expect(posts.map((p) => p.url)).toEqual(['/api/help/cases']);
    expect(byId('help-lite-tray')).toBeNull();
    // Fix round 3: it went and Halley answers: "Sent" once, and nothing left to tell or check
    // Decision 79: the code as Help's ticket stub
    await until(() => byId('help-lite-left-code')?.textContent === code, 'the code line');
    expect(byId('help-lite-left')!.querySelector('[data-help-stub]')).not.toBeNull();
    expect(byId('help-lite-tell')).toBeNull();
    expect(byId('help-lite-email')).toBeNull();
    expect(byId('help-lite-try-again')).toBeNull();
    // Decision 50: the ending card, with Back to Halley (no automatic return)
    expect(byId('help-lite-ending')!.textContent).toContain('Halley is back, your report went.');
    expect(byId('help-lite-back')!.getAttribute('href')).toBe('/');
    // Fix round 4: said once: no status line or verdict repeating it above the ending card
    expect(byId('help-lite-status')).toBeNull();
    expect(byId('help-lite-verdict')).toBeNull();
  });

  it("fix round 4: sent here because Halley's own page failed, with the server answering: the app didn't open on this phone; Reload or clear this phone's copy; never \"again\" or \"back\"", async () => {
    halley = 'up';
    const before = location.href;
    history.replaceState(null, '', '/help?from=boot');
    try {
      const root = document.createElement('div');
      document.body.append(root);
      await startHelpPage(root);
      await until(() => byId('help-lite-verdict')?.textContent === "Halley's server is answering, but Halley didn't open on this phone. You didn't break anything.", 'the verdict');
      expect(root.textContent).not.toContain('answering again');
      expect(byId('help-lite-status')).toBeNull();
      // No big Open Halley back into the same failure: Reload, and the existing repair
      expect(byId('help-lite-open-halley')).toBeNull();
      expect(byId('help-lite-reload')!.getAttribute('href')).toBe('/');
      expect(byId('help-lite-clear-copy')!.textContent).toBe("Clear this phone's copy of Halley");
      // Fix round 5: clearing never sounds like losing work
      expect(byId('help-lite-cleared')!.textContent).toBe('Your drafts are safe on Halley.');
      expect(byId('help-lite-leave')!.textContent).toBe('Send it to Halley');
      byId('help-lite-leave')!.click();
      await until(async () => posts.length === 1, 'sent');
      const body = posts[0]!.body as { situation: string; moment: string; queued: { verdict: string } };
      expect(body).toMatchObject({ situation: 'app_crashed', moment: 'broken', queued: { verdict: 'app_failed' } });
      await until(() => byId('help-lite-status')?.textContent === 'Sent. Joy and the developer have it.', 'sent');
      expect(root.textContent).not.toContain('Halley is back');
      expect(byId('help-lite-ending')).toBeNull();
      // Fix round 5: once it went, Reload is the one thing left
      expect(byId('help-lite-clear-copy')).toBeNull();
      expect(byId('help-lite-reload')).not.toBeNull();
    } finally {
      history.replaceState(null, '', before);
    }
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
      await until(() => byId('help-lite-verdict')?.textContent === "Your internet is fine. Halley's server isn't answering.", 'the verdict');
      const ping = seen.find((s) => s.url.startsWith('/api/help/ping'))!;
      expect(ping.id).toMatch(/^b-[A-Za-z0-9]+-\d+$/);
      // Never on the probe outside Halley
      expect(seen.find((s) => s.url.startsWith('https://'))!.id).toBeNull();
      const { getRecorder } = await import('../instance.js');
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
      // Fix round 5: the tray waits for the phone, and the phone coming back is what ends it, not "Halley is back"
      await until(() => byId('help-lite-tray-when') !== null, 'the tray');
      expect(byId('help-lite-tray-when')!.textContent).toContain('when your phone is back online');
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
      halley = 'up';
      byId('help-lite-try-again')!.click();
      await until(() => byId('help-lite-ending') !== null, 'the ending');
      expect(byId('help-lite-ending')!.textContent).toContain('Your phone is back online. Your report went.');
      expect(byId('help-lite-ending')!.textContent).not.toContain('Halley is back');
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

  it('for admins, the office log (decision 70: no GitHub digest link)', async () => {
    localStorage.setItem('halley.help.identity', JSON.stringify({ email: 'admin@church.org', name: 'Mark', role: 'admin' }));
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    await until(() => Boolean(byId('help-lite-office')), 'the office links');
    expect(byId('help-lite-github')).toBeNull();
    expect(byId('help-lite-office')!.textContent).toContain('office log');
  });

  // Changed by design (decision 80): the office log's link is for everyone on /help, since during an
  // outage the page can't know who you are (fix round 1 had kept it from editors who aren't contacts)
  it('an editor who is not one of the contacts gets the office log link too (decision 80)', async () => {
    localStorage.setItem('halley.help.identity', JSON.stringify({ email: 'ruth@church.org', name: 'Ruth', role: 'editor' }));
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    await until(() => Boolean(byId('help-lite-try-again')), 'the page');
    expect(byId('help-lite-office')!.textContent).toBe('For the office: office log');
  });

  it('a phone that never signed in gets the office log link too (decision 80)', async () => {
    localStorage.removeItem('halley.help.identity');
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    await until(() => Boolean(byId('help-lite-try-again')), 'the page');
    expect(byId('help-lite-office')!.textContent).toBe('For the office: office log');
  });
});

describe("Joy's office log: the page's case form, its office version (decisions 58 and 68)", () => {
  it('works with Halley away: the same fields as a case, the same Leave it with Halley and waiting tray, sent when Halley is back', async () => {
    halley = 'away';
    const root = document.createElement('div');
    document.body.append(root);
    await officeLog(root, CONFIG);
    (byId('case-form-who') as HTMLInputElement).value = 'Ruth Ashcombe';
    (byId('case-form-how') as HTMLSelectElement).value = 'Phone call';
    (byId('case-form-doing') as HTMLInputElement).value = 'posting the announcement';
    (byId('case-form-what') as HTMLSelectElement).value = 'publish_failed';
    byId('case-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => Boolean(byId('office-log-saved')), 'saved');
    const [item] = await trayItems(tray);
    expect(item).toMatchObject({ kind: 'file', label: 'For Ruth Ashcombe', body: { source: 'office_log', onBehalfOf: 'Ruth Ashcombe', situation: 'publish_failed', moment: 'broken' } });
    expect((item!.body as { words: string }).words).toBe('How they reached the office: Phone call\nWhat they were trying to do: posting the announcement');
    expect(byId('case-form-details')).toBeNull();
    // Decision 68: the page's button and the page's waiting tray, no "Save to the log" or list of its own
    expect(byId('office-log-save')!.textContent).toBe('Leave it with Halley');
    expect(byId('office-log-list')).toBeNull();
    await until(() => byId('help-lite-tray')?.getAttribute('data-waiting') === '1', 'the tray');
    halley = 'up';
    window.dispatchEvent(new Event('online'));
    await until(async () => (await trayItems(tray)).length === 0, 'sent');
    expect(posts[0]!.body).toMatchObject({ source: 'office_log', onBehalfOf: 'Ruth Ashcombe' });
    // Fix round 9: the office log says it went, as a phone's next visit does
    await until(() => byId('office-log-saved')?.textContent === `Sent: Ruth Ashcombe's report (${item!.code}) is in Halley.`, 'the sent line');
  });

  it('fix round 10: left open on a computer that stays online, it sends on its own 30 s retry and says so', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    try {
      halley = 'nas';
      const root = document.createElement('div');
      document.body.append(root);
      await officeLog(root, CONFIG);
      (byId('case-form-who') as HTMLInputElement).value = 'Bea Lindqvist';
      (byId('case-form-how') as HTMLSelectElement).value = 'Phone call';
      byId('case-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await until(() => byId('help-lite-tray')?.getAttribute('data-waiting') === '1', 'the tray');
      const [item] = await trayItems(tray);
      // Halley answers again; no reload, no 'online' event
      halley = 'up';
      vi.advanceTimersByTime(30_000);
      await until(async () => (await trayItems(tray)).length === 0, 'sent by the retry');
      expect(posts[0]!.body).toMatchObject({ source: 'office_log', onBehalfOf: 'Bea Lindqvist' });
      await until(() => byId('office-log-saved')?.textContent === `Sent: Bea Lindqvist's report (${item!.code}) is in Halley.`, 'the sent line');
    } finally {
      vi.useRealTimers();
    }
  });

  it('fix round 10: an entry left waiting from before goes when the log opens, and the log says so', async () => {
    halley = 'nas';
    const first = document.createElement('div');
    document.body.append(first);
    await officeLog(first, CONFIG);
    (byId('case-form-who') as HTMLInputElement).value = 'Bea Lindqvist';
    byId('case-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => byId('help-lite-tray')?.getAttribute('data-waiting') === '1', 'the tray');
    const [item] = await trayItems(tray);
    // The page is opened again (a new log on the same computer's tray) once Halley answers
    document.body.innerHTML = '';
    halley = 'up';
    const again = document.createElement('div');
    document.body.append(again);
    await officeLog(again, CONFIG);
    await until(() => again.querySelector('[data-testid="office-log-saved"]')?.textContent === `Sent: Bea Lindqvist's report (${item!.code}) is in Halley.`, 'the sent line at load');
  });

  it("decision 68: when Halley answers, pick a person from Halley's list; the case is theirs. Times are choices in this browser's own writing", async () => {
    halley = 'up';
    const inner = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('/api/help/board/people') ? json({ people: [{ email: 'margaret@church.org', name: 'Margaret Ellison' }] }) : inner(input, init),
    ) as typeof fetch;
    const root = document.createElement('div');
    document.body.append(root);
    await officeLog(root, CONFIG);
    expect([...byId('case-form-people')!.querySelectorAll('option')].map((o) => o.value)).toEqual(['Margaret Ellison']);
    const when = byId('case-form-when') as HTMLSelectElement;
    expect(when.options[0]!.textContent).toMatch(/^Just now \(/);
    (byId('case-form-who') as HTMLInputElement).value = 'Margaret Ellison';
    when.value = '30';
    byId('case-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => posts.length === 1, 'sent');
    expect(posts[0]!.body).toMatchObject({ source: 'office_log', onBehalfOf: 'Margaret Ellison', forPerson: 'margaret@church.org' });
    expect(Math.abs((posts[0]!.body as { queued: { at: number } }).queued.at - (Date.now() - 30 * 60_000))).toBeLessThan(5_000);
  });
});

// Changed by design (decision 58): there is no help bundle drawn over a broken app (its two tests,
// the error card on the scripted cards and "Help stopped" in the bundle, went with it). The app sends
// people to this page instead (help-fallback.dom.test.tsx), and the page's case form takes over what the
// server-rendered /help form did for a phone that never opened Halley.
describe('the one case form, for a phone that never opened Halley (decision 58)', () => {
  it('Halley answers: "Send it to Halley" files at once, with what happened, a name, their code and their own words', async () => {
    halley = 'up';
    localStorage.clear();
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    // Changed by design (fix round 5): a phone that never saw Halley away hears no "again"
    await until(() => byId('help-lite-verdict')?.textContent === 'Halley is answering.', 'the verdict');
    expect(byId('help-lite-leave')!.textContent).toBe('Send it to Halley');
    expect(byId('help-lite-open-halley')!.getAttribute('href')).toBe('/');
    typeInto('case-form-what', 'cannot_sign_in');
    typeInto('case-form-who', 'Ruth');
    typeInto('case-form-code', GIVEN.toLowerCase());
    typeInto('case-form-notes', 'It says my link is old');
    byId('help-lite-leave')!.click();
    await until(() => posts.length === 1, 'sent');
    expect(posts[0]).toMatchObject({ url: '/api/help/cases', body: { code: GIVEN, source: 'help_page', situation: 'cannot_sign_in', moment: 'stuck', words: 'Name given: Ruth\nIt says my link is old' } });
    await until(() => byId('help-lite-left-code')?.textContent === GIVEN, 'the code line');
    // Decision 50: the ending card once it went and Halley answers
    await until(() => Boolean(byId('help-lite-ending')), 'the ending card');
  });

  it("decision 44: sent here by the app's error card (/help?code=…), the page's case keeps that code", async () => {
    history.replaceState(null, '', `/help?code=${GIVEN}`);
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    await until(() => byId('help-lite-code')?.textContent === GIVEN, 'the code');
  });

  it("every request the page makes to Halley carries the phone's request id (the chain stays, decision 58)", async () => {
    const seen: Array<{ url: string; id: string | null }> = [];
    const inner = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), id: new Headers(init?.headers).get('X-Request-Id') });
      return inner(input, init);
    }) as typeof fetch;
    halley = 'up';
    const root = document.createElement('div');
    document.body.append(root);
    await startHelpPage(root);
    // Changed by design (fix round 5): a phone that never saw Halley away hears no "again"
    await until(() => byId('help-lite-verdict')?.textContent === 'Halley is answering.', 'the verdict');
    byId('help-lite-leave')!.click();
    await until(() => posts.length >= 1, 'sent');
    await until(() => seen.some((x) => x.url.startsWith('/help-lite/config.json')), 'the settings read');
    const halleys = seen.filter((x) => !x.url.startsWith('https://'));
    for (const route of ['/api/help/ping', '/api/help/practice/now', '/help-lite/config.json', '/api/help/cases']) expect(halleys.some((x) => x.url.startsWith(route)), route).toBe(true);
    for (const x of halleys) expect(x.id, x.url).toMatch(/^b-[A-Za-z0-9]+-\d+$/);
  });
});
