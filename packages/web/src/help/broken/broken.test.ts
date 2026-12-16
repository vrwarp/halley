import { parseHelpDigest } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { runChecks, type CheckStep } from './checks.js';
import { callSheetHtml, CALL_SHEET_FIELDS, officeCardHtml } from './office.js';
import { deviceKind, emailBody, githubIssueHref, mailtoHref, reportText, type ReportFacts } from './report.js';

const res = (status: number, mark: boolean) => new Response('{}', { status, headers: mark ? { 'X-Halley': '1' } : {} });

function deps(opts: { online?: boolean; probe?: 'ok' | 'fail'; ping: () => Promise<Response> }) {
  return {
    onLine: () => opts.online ?? true,
    fetch: (async (url: string) => {
      if (url.startsWith('https://')) {
        if (opts.probe === 'fail') throw new TypeError('blocked');
        return new Response(null, { status: 204 });
      }
      return opts.ping();
    }) as unknown as typeof fetch,
    timeoutMs: 50,
  };
}

describe('the layer-2 check, one link at a time', () => {
  it('the phone offline: says so and checks nothing else', async () => {
    const seen: CheckStep[][] = [];
    const r = await runChecks(deps({ online: false, ping: async () => res(200, true) }), (s) => seen.push(s));
    expect(r.verdict).toBe('phone_offline');
    expect(r.steps.map((s) => s.state)).toEqual(['down', 'skipped', 'skipped']);
    expect(seen[0]!.every((s) => s.state === 'checking')).toBe(true);
  });

  it("Halley's address can't be reached / something else answers / no answer in time / Halley answers", async () => {
    expect((await runChecks(deps({ ping: async () => Promise.reject(new TypeError('Failed to fetch')) }))).verdict).toBe('halley_unreachable');
    const nas = await runChecks(deps({ ping: async () => res(502, false) }));
    expect(nas.verdict).toBe('halley_not_answering');
    expect(nas.steps.map((s) => `${s.link}:${s.state}`)).toEqual(['phone:ok', 'address:ok', 'halley:down']);
    // Halley's own 5xx is also "not answering"
    expect((await runChecks(deps({ ping: async () => res(503, true) }))).verdict).toBe('halley_not_answering');
    const hang = await runChecks(deps({ ping: () => new Promise<Response>(() => {}) }));
    expect(hang.verdict).toBe('halley_not_answering');
    expect(hang.steps[2]!.state).toBe('slow');
    expect((await runChecks(deps({ ping: async () => res(200, true) }))).verdict).toBe('halley_answering');
  });

  it('a blocked outside probe is not "your phone is offline" when Halley’s address answers', async () => {
    const r = await runChecks(deps({ probe: 'fail', ping: async () => res(502, false) }));
    expect(r.verdict).toBe('halley_not_answering');
    expect(r.steps[0]!.state).toBe('ok');
    // Changed by design (fix round 1): the phone says it is online but nothing answered; a Wi-Fi
    // filter looks like this, so Help says it can't tell instead of blaming the phone
    expect((await runChecks(deps({ probe: 'fail', ping: async () => Promise.reject(new TypeError('x')) }))).verdict).toBe('cant_tell');
  });

  it('a timeout at Halley\'s address is "no answer", never "reachable: fine" (fix round 1)', async () => {
    const r = await runChecks(deps({ ping: () => new Promise(() => {}) }, ), () => {});
    expect(r.verdict).toBe('halley_not_answering');
    expect(r.steps[1]!.state).toBe('slow');
    expect(r.steps[2]!.state).toBe('slow');
  });
});

const facts: ReportFacts = { code: 'HLP-7K2Q-M4XA', at: Date.UTC(2026, 11, 15, 9, 14), verdict: 'halley_not_answering', situation: 'server_unreachable', doing: 'Posting the announcement', route: null, device: 'phone' };
const joy = { name: 'Joy', how: 'Church office', email: 'office@church.org' };

describe('telling someone', () => {
  it('Copy report: plain words for the church, and the digest that links back to the full case', () => {
    const text = reportText(facts);
    expect(text).toContain('Halley help report HLP-7K2Q-M4XA');
    expect(text).toContain('What I was doing: Posting the announcement');
    expect(text).toContain("What Help found: Your internet is fine. Halley's server isn't answering.");
    expect(parseHelpDigest(text)?.code).toBe('HLP-7K2Q-M4XA');
  });

  // Changed by design (decision 51): contacts are email only; Text and Call are gone
  it('Email: pre-filled with the code, what they were doing and the time', () => {
    expect(emailBody(facts)).toMatch(/^Halley isn't working for me\. Code HLP-7K2Q-M4XA\. I was posting the announcement\. /);
    expect(mailtoHref(joy, facts)).toMatch(/^mailto:office%40church\.org\?subject=Halley%20help%20HLP-7K2Q-M4XA&body=/);
    expect(mailtoHref({ ...joy, email: null }, facts)).toBeNull();
  });

  it('the admin’s GitHub link carries only the digest (nothing typed, no names)', () => {
    const href = decodeURIComponent(githubIssueHref('vrwarp/halley', facts)!);
    expect(href).toContain('HLPD1 HLP-7K2Q-M4XA');
    expect(href).not.toContain('announcement');
    expect(href).not.toContain('Joy');
    expect(githubIssueHref('not a repo', facts)).toBeNull();
  });

  it('knows the kind of device from the user agent', () => {
    expect(deviceKind('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('phone');
    expect(deviceKind('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('tablet');
    expect(deviceKind('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('desktop');
  });
});

describe("Joy's printed kit", () => {
  it('the office card: who to email (decision 51), what to try, the QR to the help page', () => {
    const html = officeCardHtml({ contacts: [joy], publicUrl: 'https://halley.church.org' });
    expect(html).toContain("Halley isn't working?");
    // Decision 41: Help's ticket stub, so the code is easy to recognise and read out
    expect(html).toContain('data-testid="office-card-stub"');
    expect(html).toContain('Give it when you write.');
    expect(html).toContain('<strong>Joy</strong> · Church office · office@church.org');
    expect(html).not.toMatch(/tel:|sms:|Call or text|Mon to Fri/);
    expect(html).toContain('https://halley.church.org/help');
    expect(html).toContain('<svg');
    expect(officeCardHtml({ contacts: [], publicUrl: 'https://h.example' })).toContain('The person who looks after Halley at your church.');
  });

  it('the call sheet has the same fields as a case, three to a page', () => {
    const html = callSheetHtml({ contacts: [joy], publicUrl: 'https://halley.church.org' });
    for (const f of CALL_SHEET_FIELDS) expect(html.split(f).length - 1).toBe(3);
  });
});
